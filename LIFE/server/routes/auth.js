/**
 * L.I.F.E. Authentication Routes
 * Login (with server-side lockout), logout (token revocation), current user, password change.
 */

import express from 'express';
import { audit } from '../lib/audit.js';
import bcrypt from 'bcryptjs';
import { prepare } from '../db.js';
import { generateToken, authenticate } from '../middleware/auth.js';
import { validatePassword, handle } from '../lib/validate.js';
import { verifyPassword, hashPassword } from '../lib/passwords.js';

const router = express.Router();

// Compared against when the username doesn't exist, to keep timing uniform.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer-not-a-password', 10);

// ---- Failed-login lockout ----
// Per account: 5 wrong passwords lock that username for 5 minutes.
// Per client address: a higher limit slows down guessing across many usernames. It is skipped for
// the computer itself (127.0.0.1): locally every request comes from there, so one trainee's typos
// would otherwise lock every account on the PC, including the admin.
const MAX_FAILED_PER_USER = 5;
const MAX_FAILED_PER_ADDRESS = 20;
const LOCKOUT_MS = 5 * 60 * 1000;
const MAX_TRACKED_KEYS = 10_000;
const failedAttempts = new Map(); // key -> { count, lockedUntil, lastFailure }

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function lockoutKeys(req, username) {
    const keys = [{ key: `user:${String(username).toLowerCase()}`, max: MAX_FAILED_PER_USER }];
    if (req.ip && !LOOPBACK.has(req.ip)) keys.push({ key: `ip:${req.ip}`, max: MAX_FAILED_PER_ADDRESS });
    return keys;
}

function lockedForMs(keys) {
    const now = Date.now();
    let remaining = 0;
    for (const { key } of keys) {
        const entry = failedAttempts.get(key);
        if (entry?.lockedUntil && entry.lockedUntil > now) {
            remaining = Math.max(remaining, entry.lockedUntil - now);
        }
    }
    return remaining;
}

/** Keep memory bounded: drop expired entries, then the oldest ones if still too many. */
function pruneFailures(now) {
    if (failedAttempts.size < MAX_TRACKED_KEYS) return;
    for (const [key, entry] of failedAttempts) {
        if (entry.lockedUntil <= now && now - entry.lastFailure > LOCKOUT_MS) failedAttempts.delete(key);
    }
    for (const key of failedAttempts.keys()) {
        if (failedAttempts.size < MAX_TRACKED_KEYS) break;
        failedAttempts.delete(key); // Map keeps insertion order: oldest first
    }
}

function recordFailure(keys) {
    const now = Date.now();
    pruneFailures(now);
    for (const { key, max } of keys) {
        const entry = failedAttempts.get(key) || { count: 0, lockedUntil: 0, lastFailure: 0 };
        // Forget old failures after the lockout window.
        if (now - entry.lastFailure > LOCKOUT_MS) entry.count = 0;
        entry.count += 1;
        entry.lastFailure = now;
        if (entry.count >= max) {
            entry.lockedUntil = now + LOCKOUT_MS;
            entry.count = 0;
        }
        failedAttempts.set(key, entry);
    }
}

function clearFailures(keys) {
    // A correct sign-in also clears the address counter, so a classroom sharing one internet
    // connection is not locked out by ordinary typos spread over many students.
    for (const { key } of keys) failedAttempts.delete(key);
}

export function resetLoginLockouts() {
    failedAttempts.clear();
}

function publicUser(user) {
    return {
        user_id: user.user_id,
        username: user.username,
        role: user.role,
        trainee_id: user.trainee_id ?? null,
        is_active: Boolean(user.is_active),
        must_change_password: Boolean(user.must_change_password),
        created_at: user.created_at,
    };
}

/**
 * POST /api/auth/login
 * Passwords are checked on a worker thread (lib/passwords.js): on the main thread every sign-in
 * froze the whole server (about 0.1 s on a laptop, over a second on a small cloud instance).
 */
router.post('/login', handle(async (req, res) => {
    const { username, password } = req.body || {};

    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
        return res.status(400).json({ error: 'Username and password required' });
    }

    const keys = lockoutKeys(req, username.trim());
    const lockedMs = lockedForMs(keys);
    if (lockedMs > 0) {
        const seconds = Math.ceil(lockedMs / 1000);
        res.setHeader('Retry-After', String(seconds));
        return res.status(429).json({
            error: `Too many failed attempts. Try again in ${Math.ceil(seconds / 60)} minute(s).`,
            retry_after_sec: seconds,
        });
    }

    // Usernames are unique ignoring case, so "Client.Paul" signs in as "client.paul"
    // (phones and browsers often capitalize the first letter).
    const user = prepare('SELECT * FROM users WHERE lower(username) = lower(?) AND is_active = 1').get(username.trim());
    // Always run a bcrypt comparison so response time doesn't reveal whether the user exists.
    const hash = user?.password_hash || DUMMY_HASH;
    // Count the attempt against the account before the (asynchronous) check, so many guesses
    // sent at the same moment still hit the account lockout; a correct password removes it again.
    // The address counter only grows on a real failure, so a class sharing one internet address
    // can sign in all at once.
    const [accountKey, ...addressKeys] = keys;
    recordFailure([accountKey]);
    const validPassword = (await verifyPassword(password, hash)) && Boolean(user);

    if (!validPassword) {
        recordFailure(addressKeys);
        audit(user ? { userId: user.user_id, username: user.username } : null, 'auth.login_failed', `Username "${username.trim().slice(0, 40)}"`, user ? 'Wrong password' : 'Unknown or inactive username');
        return res.status(401).json({ error: 'Invalid username or password' });
    }

    clearFailures(keys);
    audit({ userId: user.user_id, username: user.username }, 'auth.login', `${user.role} account`);
    res.json({ token: generateToken(user), user: publicUser(user) });
}));

/**
 * GET /api/auth/me
 */
router.get('/me', authenticate, (req, res) => {
    const user = prepare(
        'SELECT user_id, username, role, trainee_id, is_active, must_change_password, created_at FROM users WHERE user_id = ?'
    ).get(req.user.userId);

    if (!user) {
        return res.status(404).json({ error: 'User not found' });
    }

    res.json({ user: publicUser(user) });
});

/**
 * POST /api/auth/logout
 * Revokes every token issued to this user.
 */
router.post('/logout', authenticate, (req, res) => {
    prepare('UPDATE users SET token_version = token_version + 1 WHERE user_id = ?').run(req.user.userId);
    res.json({ message: 'Logged out successfully' });
});

/**
 * POST /api/auth/change-password
 * Returns a fresh token because older tokens are revoked.
 */
router.post('/change-password', authenticate, handle(async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};

    if (typeof currentPassword !== 'string' || !currentPassword) {
        return res.status(400).json({ error: 'Current password is required' });
    }
    validatePassword(newPassword, 'New password');
    if (newPassword === currentPassword) {
        return res.status(400).json({ error: 'New password must be different from the current password' });
    }

    const user = prepare('SELECT * FROM users WHERE user_id = ?').get(req.user.userId);
    if (!user) {
        return res.status(404).json({ error: 'User not found' });
    }

    if (!(await verifyPassword(currentPassword, user.password_hash))) {
        return res.status(400).json({ error: 'Current password is incorrect', code: 'WRONG_PASSWORD' });
    }

    prepare(`
        UPDATE users
        SET password_hash = ?, must_change_password = 0, token_version = token_version + 1
        WHERE user_id = ?
    `).run(await hashPassword(newPassword), user.user_id);

    const updated = prepare('SELECT * FROM users WHERE user_id = ?').get(user.user_id);
    audit(req.user, 'auth.password_changed', `${user.role} account`);
    res.json({ message: 'Password changed successfully', token: generateToken(updated), user: publicUser(updated) });
}));

export default router;
