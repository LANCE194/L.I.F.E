/**
 * L.I.F.E. Messages: private one-to-one chat between accounts.
 *
 * Who can talk to whom:
 *   administrator <-> trainer, administrator <-> administrator, administrator <-> trainee
 *   trainer <-> trainer, trainer <-> trainee
 *   trainees cannot message other trainees (their privacy is kept, as on the leaderboard).
 * Once sections are used, a trainer and a trainee can message each other only when the trainee is
 * in one of that trainer's sections (administrators can still message everyone).
 *
 *   GET    /api/messages/contacts          people the caller can message, with the last message and unread count
 *   GET    /api/messages/unread            { unread } for the menu badge
 *   GET    /api/messages/with/:userId      the conversation (latest 300 messages); marks received ones as read
 *   POST   /api/messages/with/:userId      { body } -> send a message
 *   DELETE /api/messages/:id               delete a message you sent
 *
 * Messages are stored on the training laptop's database only; they are never sent anywhere else.
 */

import express from 'express';
import { prepare } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { practiceAccess } from '../middleware/roles.js';
import { fail, handle, optionalString } from '../lib/validate.js';
import { canSeeTrainee, sectioningOn } from '../lib/sections.js';

const router = express.Router();
router.use(authenticate, practiceAccess);

export const MESSAGE_MAX_LENGTH = 2000;

/** True when an account with role `from` may message an account with role `to`. */
export function canMessage(from, to) {
    if (from === 'trainee') return to === 'trainer' || to === 'admin';
    return ['admin', 'trainer', 'trainee'].includes(to);
}

/** canMessage plus sections: a trainer and a trainee must share a section once sections are used. */
function allowed(user, row) {
    if (!canMessage(user.role, row.role)) return false;
    if (user.role === 'trainer' && row.role === 'trainee') return canSeeTrainee(user, row.trainee_id);
    if (user.role === 'trainee' && row.role === 'trainer') {
        return !sectioningOn() || canSeeTrainee({ role: 'trainer', userId: row.user_id }, user.traineeId);
    }
    return true;
}

const contactRow = `
    SELECT u.user_id, u.username, u.role, u.is_active, u.trainee_id, t.full_name, t.organization,
           (SELECT name FROM sections WHERE section_id = t.section_id) AS section_name
    FROM users u LEFT JOIN trainees t ON t.trainee_id = u.trainee_id
`;
const toContact = row => ({
    user_id: row.user_id,
    username: row.username,
    role: row.role,
    name: row.full_name || row.username,
    organization: row.organization || null,
    section: row.section_name || null,
});

function contactFor(req, userId) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) fail('Invalid account');
    const row = prepare(`${contactRow} WHERE u.user_id = ?`).get(id);
    if (!row || id === req.user.userId || !row.is_active || !allowed(req.user, row)) {
        const err = new Error('You cannot send messages to this account');
        err.status = 403;
        throw err;
    }
    return toContact(row);
}

router.get('/contacts', (req, res) => {
    const me = req.user.userId;
    const rows = prepare(`${contactRow} WHERE u.is_active = 1 AND u.user_id <> ? ORDER BY u.role, COALESCE(t.full_name, u.username)`).all(me)
        .filter(row => allowed(req.user, row));
    const last = prepare(`
        SELECT message_id, sender_id, recipient_id, body, created_at FROM messages
        WHERE message_id IN (
            SELECT MAX(message_id) FROM messages WHERE sender_id = ? OR recipient_id = ?
            GROUP BY CASE WHEN sender_id = ? THEN recipient_id ELSE sender_id END
        )
    `).all(me, me, me);
    const lastBy = new Map(last.map(m => [m.sender_id === me ? m.recipient_id : m.sender_id, m]));
    const unread = new Map(prepare('SELECT sender_id, COUNT(*) AS n FROM messages WHERE recipient_id = ? AND read_at IS NULL GROUP BY sender_id').all(me)
        .map(row => [row.sender_id, row.n]));
    const contacts = rows.map(row => {
        const message = lastBy.get(row.user_id);
        return {
            ...toContact(row),
            unread: unread.get(row.user_id) ?? 0,
            last_message: message ? { body: message.body.slice(0, 140), created_at: message.created_at, from_me: message.sender_id === me } : null,
        };
    });
    // Conversations with the newest message first, then everyone else by role and name.
    contacts.sort((a, b) => {
        if (a.last_message && b.last_message) return b.last_message.created_at.localeCompare(a.last_message.created_at);
        if (a.last_message || b.last_message) return a.last_message ? -1 : 1;
        return 0;
    });
    res.json({ contacts });
});

router.get('/unread', (req, res) => {
    res.json({ unread: prepare('SELECT COUNT(*) AS n FROM messages WHERE recipient_id = ? AND read_at IS NULL').get(req.user.userId).n });
});

const conversation = (me, other) => prepare(`
    SELECT * FROM (
        SELECT message_id, sender_id, recipient_id, body, created_at, read_at FROM messages
        WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)
        ORDER BY message_id DESC LIMIT 300
    ) ORDER BY message_id
`).all(me, other, other, me).map(m => ({ ...m, from_me: m.sender_id === me }));

router.get('/with/:userId', handle(async (req, res) => {
    const contact = contactFor(req, req.params.userId);
    prepare("UPDATE messages SET read_at = datetime('now') WHERE recipient_id = ? AND sender_id = ? AND read_at IS NULL")
        .run(req.user.userId, contact.user_id);
    res.json({ contact, messages: conversation(req.user.userId, contact.user_id) });
}));

router.post('/with/:userId', handle(async (req, res) => {
    const contact = contactFor(req, req.params.userId);
    const body = optionalString(req.body?.body, 'Message', { maxLength: MESSAGE_MAX_LENGTH, required: true });
    const { lastInsertRowid } = prepare('INSERT INTO messages (sender_id, recipient_id, body) VALUES (?, ?, ?)')
        .run(req.user.userId, contact.user_id, body);
    const message = prepare('SELECT message_id, sender_id, recipient_id, body, created_at, read_at FROM messages WHERE message_id = ?').get(lastInsertRowid);
    res.status(201).json({ message: { ...message, from_me: true } });
}));

router.delete('/:id', handle(async (req, res) => {
    const id = Number(req.params.id);
    const message = Number.isInteger(id) ? prepare('SELECT sender_id FROM messages WHERE message_id = ?').get(id) : null;
    if (!message) return res.status(404).json({ error: 'Message not found' });
    if (message.sender_id !== req.user.userId) return res.status(403).json({ error: 'You can delete only your own messages' });
    prepare('DELETE FROM messages WHERE message_id = ?').run(id);
    res.json({ deleted: true });
}));

export default router;
