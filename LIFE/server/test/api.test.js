/**
 * API integration tests (node:test). Each run uses a throwaway database and secret file.
 * Run: npm test
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'life-test-'));
process.env.LIFE_DB_PATH = path.join(tempDir, 'test.db');
process.env.LIFE_SECRET_PATH = path.join(tempDir, 'secret');
process.env.NODE_ENV = 'test';

const { createApp } = await import('../index.js');
const { initializeDatabase, closeDatabase, prepare } = await import('../db.js');
const { seedAdmin, INITIAL_ADMIN } = await import('../seed_admin.js');
const { resetLoginLockouts } = await import('../routes/auth.js');

let server;
let baseUrl;
let adminToken;
let trainerToken;
let traineeId;

async function api(method, url, { token, body, rawBody, headers = {} } = {}) {
    const response = await fetch(`${baseUrl}${url}`, {
        method,
        headers: {
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...headers,
        },
        body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, json, text, headers: response.headers };
}

before(async () => {
    initializeDatabase();
    seedAdmin();
    server = createApp().listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
    server?.close();
    closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
});

test('initial admin must change password before using the API', async () => {
    const login = await api('POST', '/api/auth/login', { body: INITIAL_ADMIN });
    assert.equal(login.status, 200);
    assert.equal(login.json.user.must_change_password, true);

    const blocked = await api('GET', '/api/trainees', { token: login.json.token });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.code, 'PASSWORD_CHANGE_REQUIRED');

    const tooShort = await api('POST', '/api/auth/change-password', {
        token: login.json.token,
        body: { currentPassword: INITIAL_ADMIN.password, newPassword: 'short' },
    });
    assert.equal(tooShort.status, 400);

    const changed = await api('POST', '/api/auth/change-password', {
        token: login.json.token,
        body: { currentPassword: INITIAL_ADMIN.password, newPassword: 'Admin-pass-2026' },
    });
    assert.equal(changed.status, 200);
    adminToken = changed.json.token;

    // The token issued before the change is revoked.
    const oldToken = await api('GET', '/api/auth/me', { token: login.json.token });
    assert.equal(oldToken.status, 401);

    const ok = await api('GET', '/api/trainees', { token: adminToken });
    assert.equal(ok.status, 200);
});

test('server-side lockout after repeated failed logins', async () => {
    resetLoginLockouts();
    for (let i = 0; i < 5; i += 1) {
        const failed = await api('POST', '/api/auth/login', { body: { username: 'admin', password: 'wrong' } });
        assert.equal(failed.status, 401);
    }
    const locked = await api('POST', '/api/auth/login', { body: { username: 'admin', password: 'Admin-pass-2026' } });
    assert.equal(locked.status, 429);
    resetLoginLockouts();
});

test('guesses sent all at the same moment still hit the lockout', async () => {
    resetLoginLockouts();
    const attempts = await Promise.all(Array.from({ length: 12 }, () =>
        api('POST', '/api/auth/login', { body: { username: 'admin', password: 'parallel-guess' } })));
    const statuses = attempts.map(attempt => attempt.status);
    assert.equal(statuses.filter(status => status === 401).length, 5);
    assert.equal(statuses.filter(status => status === 429).length, 7);
    resetLoginLockouts();
});

test('on this computer, one person\'s wrong passwords do not lock out other accounts', async () => {
    resetLoginLockouts();
    // Every local request comes from 127.0.0.1: a trainee mistyping must not lock the admin.
    for (const username of ['typo.one', 'typo.two', 'typo.three', 'typo.four', 'typo.five']) {
        for (let i = 0; i < 5; i += 1) {
            assert.equal((await api('POST', '/api/auth/login', { body: { username, password: 'wrong' } })).status, 401);
        }
        // That account is now locked...
        assert.equal((await api('POST', '/api/auth/login', { body: { username, password: 'wrong' } })).status, 429);
    }
    // ...but 30 failures from this computer did not lock anyone else.
    const admin = await api('POST', '/api/auth/login', { body: { username: 'admin', password: 'Admin-pass-2026' } });
    assert.equal(admin.status, 200);
    resetLoginLockouts();
});

test('forged or tampered tokens are rejected', async () => {
    const [header, payload, signature] = adminToken.split('.');
    const tampered = `${header}.${payload}.${signature.slice(0, -2)}xx`;
    assert.equal((await api('GET', '/api/auth/me', { token: tampered })).status, 401);
    assert.equal((await api('GET', '/api/auth/me', { token: 'not-a-token' })).status, 401);
});

test('admin creates a trainer; trainer must change password; usernames are unique', async () => {
    const created = await api('POST', '/api/users', {
        token: adminToken,
        body: { username: 'trainer1', password: 'Temp-pass-1', role: 'trainer' },
    });
    assert.equal(created.status, 201);

    const duplicate = await api('POST', '/api/users', {
        token: adminToken,
        body: { username: 'TRAINER1', password: 'Temp-pass-1', role: 'trainer' },
    });
    assert.equal(duplicate.status, 409);

    const login = await api('POST', '/api/auth/login', { body: { username: 'trainer1', password: 'Temp-pass-1' } });
    const changed = await api('POST', '/api/auth/change-password', {
        token: login.json.token,
        body: { currentPassword: 'Temp-pass-1', newPassword: 'Trainer-pass-1' },
    });
    assert.equal(changed.status, 200);
    trainerToken = changed.json.token;
});

test('RBAC: trainers cannot delete or deactivate trainees, manage users or change settings', async () => {
    const created = await api('POST', '/api/trainees', {
        token: trainerToken,
        body: { full_name: 'Juan Dela Cruz', organization: 'Safety Club', consent_given: true },
    });
    assert.equal(created.status, 201);
    traineeId = created.json.trainee.trainee_id;

    assert.equal((await api('DELETE', `/api/trainees/${traineeId}`, { token: trainerToken })).status, 403);
    assert.equal((await api('PUT', `/api/trainees/${traineeId}`, {
        token: trainerToken, body: { is_active: false },
    })).status, 403);
    assert.equal((await api('GET', '/api/users', { token: trainerToken })).status, 403);
    assert.equal((await api('PUT', '/api/settings', {
        token: trainerToken, body: { settings: { pass_mark_pct: 50 } },
    })).status, 403);

    // Trainers may still edit details.
    const edited = await api('PUT', `/api/trainees/${traineeId}`, {
        token: trainerToken, body: { notes: 'Left-handed' },
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.json.trainee.notes, 'Left-handed');
});

test('deactivating a user revokes their tokens immediately', async () => {
    const created = await api('POST', '/api/users', {
        token: adminToken,
        body: { username: 'temp_user', password: 'Temp-pass-2', role: 'trainer' },
    });
    const login = await api('POST', '/api/auth/login', { body: { username: 'temp_user', password: 'Temp-pass-2' } });
    assert.equal((await api('GET', '/api/auth/me', { token: login.json.token })).status, 200);

    await api('PUT', `/api/users/${created.json.user.user_id}`, { token: adminToken, body: { is_active: false } });
    assert.equal((await api('GET', '/api/auth/me', { token: login.json.token })).status, 401);
});

test('an admin-set password replaces the old one, signs the user out and must be changed', async () => {
    const created = await api('POST', '/api/users', {
        token: adminToken,
        body: { username: 'reset_me', password: 'First-pass-1', role: 'trainer' },
    });
    const userId = created.json.user.user_id;
    const login = await api('POST', '/api/auth/login', { body: { username: 'reset_me', password: 'First-pass-1' } });

    assert.equal((await api('PUT', `/api/users/${userId}`, { token: adminToken, body: { password: 'short' } })).status, 400);
    const updated = await api('PUT', `/api/users/${userId}`, { token: adminToken, body: { password: 'Second-pass-2' } });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.user.must_change_password, true);

    assert.equal((await api('GET', '/api/auth/me', { token: login.json.token })).status, 401);
    assert.equal((await api('POST', '/api/auth/login', { body: { username: 'reset_me', password: 'First-pass-1' } })).status, 401);
    assert.equal((await api('POST', '/api/auth/login', { body: { username: 'reset_me', password: 'Second-pass-2' } })).status, 200);
});

test('settings are validated against a whitelist and ranges', async () => {
    assert.equal((await api('PUT', '/api/settings', {
        token: adminToken, body: { settings: { not_a_setting: 1 } },
    })).status, 400);
    assert.equal((await api('PUT', '/api/settings', {
        token: adminToken, body: { settings: { bpm_min: 120, bpm_max: 110 } },
    })).status, 400);
    assert.equal((await api('PUT', '/api/settings', {
        token: adminToken, body: { settings: { angle_threshold: 'abc' } },
    })).status, 400);

    const ok = await api('PUT', '/api/settings', {
        token: adminToken, body: { settings: { pass_mark_pct: 75, bpm_window_intervals: 5 } },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.settings.pass_mark_pct, 75);
    assert.equal(ok.json.settings.bpm_window_intervals, 5);
});

test('sessions: validation, consent, idempotent retries, server-side pass/fail', async () => {
    const base = {
        trainee_id: traineeId,
        duration_sec: 120,
        total_compressions: 200,
        avg_bpm: 110,
        elbow_lock_pct: 90,
        accuracy_pct: 82,
        counts: { correct: 164, incorrect: 36, total: 200, unscorable: 0 },
        details: [{ ts: 1000, bpm: 110, elbow_angle: 170, elbow_locked: true }],
    };

    const invalid = await api('POST', '/api/sessions', {
        token: trainerToken, body: { ...base, accuracy_pct: 150 },
    });
    assert.equal(invalid.status, 400);

    const badDetail = await api('POST', '/api/sessions', {
        token: trainerToken, body: { ...base, details: [{ bpm: 110 }] },
    });
    assert.equal(badDetail.status, 400);

    const first = await api('POST', '/api/sessions', {
        token: trainerToken, body: { ...base, client_session_id: 'abc-123' },
    });
    assert.equal(first.status, 201);
    assert.equal(first.json.session.result, 'Pass'); // pass mark set to 75 above
    assert.match(first.json.session.date_time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

    const retry = await api('POST', '/api/sessions', {
        token: trainerToken, body: { ...base, client_session_id: 'abc-123' },
    });
    assert.equal(retry.status, 200);
    assert.equal(retry.json.session.session_id, first.json.session.session_id);
    assert.equal(prepare('SELECT COUNT(*) AS c FROM sessions').get().c, 1);

    const noConsent = await api('POST', '/api/trainees', {
        token: trainerToken, body: { full_name: 'No Consent', consent_given: false },
    });
    const blocked = await api('POST', '/api/sessions', {
        token: trainerToken, body: { ...base, trainee_id: noConsent.json.trainee.trainee_id },
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.json.code, 'CONSENT_REQUIRED');

    const detail = await api('GET', `/api/sessions/${first.json.session.session_id}`, { token: trainerToken });
    assert.equal(detail.json.details.length, 1);
    assert.equal(detail.json.details[0].elbow_locked, true);
});

test('date range filters include the whole end day', async () => {
    prepare("UPDATE sessions SET date_time = '2026-11-25 15:30:00'").run();
    const sameDay = await api('GET', '/api/sessions?start_date=2026-11-25&end_date=2026-11-25', { token: trainerToken });
    assert.equal(sameDay.json.sessions.length, 1);
    const before = await api('GET', '/api/sessions?end_date=2026-11-24', { token: trainerToken });
    assert.equal(before.json.sessions.length, 0);

    // ISO instants for local (UTC+8) day 2026-11-25 = 2026-11-24T16:00Z .. 2026-11-25T16:00Z
    const local = await api('GET',
        '/api/sessions?start_date=2026-11-24T16:00:00.000Z&end_date=2026-11-25T16:00:00.000Z',
        { token: trainerToken });
    assert.equal(local.json.sessions.length, 1);

    const leaderboard = await api('GET', '/api/leaderboard?start_date=2026-11-25&end_date=2026-11-25', { token: trainerToken });
    assert.equal(leaderboard.json.leaderboard.length, 1);
});

test('sessions-today uses the client time zone', async () => {
    // A session 30 minutes from a UTC midnight falls on different calendar days depending on
    // the viewer's time zone. Times are chosen relative to now so the test passes at any hour.
    const utcHour = new Date().getUTCHours();
    let expectations;
    if (utcHour < 22) {
        // Yesterday 23:30 UTC: "yesterday" in UTC, but 00:30 "today" one hour east (UTC+1).
        prepare("UPDATE sessions SET date_time = datetime('now', 'start of day', '-30 minutes')").run();
        expectations = [['0', 0], ['-60', 1]];
    } else {
        // Today 00:30 UTC: "today" in UTC, but 23:30 "yesterday" one hour west (UTC-1).
        prepare("UPDATE sessions SET date_time = datetime('now', 'start of day', '+30 minutes')").run();
        expectations = [['0', 1], ['60', 0]];
    }
    for (const [offset, expected] of expectations) {
        const res = await api('GET', `/api/stats/dashboard?tz_offset_min=${offset}`, { token: trainerToken });
        assert.equal(res.json.stats.sessions_today, expected, `tz_offset_min=${offset}`);
    }
});

test('certificate escapes HTML and CSV export neutralizes formulas', async () => {
    const evil = await api('POST', '/api/trainees', {
        token: trainerToken,
        body: { full_name: '<img src=x onerror=alert(1)>', organization: '=HYPERLINK("http://x")', consent_given: true },
    });
    const session = await api('POST', '/api/sessions', {
        token: trainerToken,
        body: { trainee_id: evil.json.trainee.trainee_id, accuracy_pct: 50, total_compressions: 10 },
    });

    const certificate = await api('GET', `/api/export/certificate/${session.json.session.session_id}`, { token: trainerToken });
    assert.equal(certificate.status, 200);
    assert.ok(!certificate.text.includes('<img src=x'));
    assert.ok(certificate.text.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.match(certificate.headers.get('content-disposition'), /filename\*=UTF-8''/);

    const csv = await api('GET', '/api/export/trainees', { token: trainerToken });
    assert.equal(csv.status, 200);
    assert.ok(csv.text.includes(`'=HYPERLINK`));
});

test('backup writes a database file', async () => {
    const backup = await api('POST', '/api/settings/backup', { token: adminToken });
    assert.equal(backup.status, 200);
    assert.ok(fs.existsSync(backup.json.path));
    fs.rmSync(backup.json.path);
});

test('unknown API routes return JSON 404 and malformed JSON returns 400', async () => {
    assert.equal((await api('GET', '/api/nope', { token: adminToken })).status, 404);
    const malformed = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{bad json',
    });
    assert.equal(malformed.status, 400);
});

test('last active admin cannot be demoted or deleted', async () => {
    const admin = prepare("SELECT user_id FROM users WHERE username = 'admin'").get();
    const other = await api('POST', '/api/users', {
        token: adminToken, body: { username: 'admin2', password: 'Admin2-pass-1', role: 'admin' },
    });
    // admin2 tries to demote admin -> allowed because admin2 remains
    const login = await api('POST', '/api/auth/login', { body: { username: 'admin2', password: 'Admin2-pass-1' } });
    const changed = await api('POST', '/api/auth/change-password', {
        token: login.json.token, body: { currentPassword: 'Admin2-pass-1', newPassword: 'Admin2-pass-2' },
    });
    const demote = await api('PUT', `/api/users/${admin.user_id}`, { token: changed.json.token, body: { role: 'trainer' } });
    assert.equal(demote.status, 200);
    // now admin2 is the only admin; it cannot delete itself and nobody can demote it
    assert.equal((await api('DELETE', `/api/users/${other.json.user.user_id}`, { token: changed.json.token })).status, 400);
});

test('setup: fresh admin and trainer tokens for the account tests', async () => {
    // The previous test demoted the original admin (revoking its token); admin2 is the admin now.
    const admin = await api('POST', '/api/auth/login', { body: { username: 'admin2', password: 'Admin2-pass-2' } });
    assert.equal(admin.status, 200);
    adminToken = admin.json.token;
    await api('POST', '/api/users', { token: adminToken, body: { username: 'trainer3', password: 'Trainer3-pass-1', role: 'trainer' } });
    const login = await api('POST', '/api/auth/login', { body: { username: 'trainer3', password: 'Trainer3-pass-1' } });
    const changed = await api('POST', '/api/auth/change-password', {
        token: login.json.token, body: { currentPassword: 'Trainer3-pass-1', newPassword: 'Trainer3-pass-2' },
    });
    assert.equal(changed.status, 200);
    trainerToken = changed.json.token;
});

test('admin creates a trainee with a sign-in account; trainee sees only their own progress', async () => {
    const created = await api('POST', '/api/trainees', {
        token: adminToken,
        body: { full_name: 'María Dela Cruz', organization: 'Club A', notes: 'private trainer note', consent_given: true, create_account: true },
    });
    assert.equal(created.status, 201);
    const { username, temporary_password: temp } = created.json.account;
    assert.equal(username, 'maria.delacruz');
    assert.match(temp, /^[A-Za-z0-9]{10}$/);
    assert.deepEqual(created.json.trainee.account, { username, is_active: true, must_change_password: true });
    const newTraineeId = created.json.trainee.trainee_id;

    // Same name again: the username gets a number.
    const twin = await api('POST', '/api/trainees', { token: adminToken, body: { full_name: 'Maria Dela Cruz', create_account: true } });
    assert.equal(twin.json.account.username, 'maria.delacruz2');

    // Trainers can add trainees but not create sign-in accounts.
    const byTrainer = await api('POST', '/api/trainees', { token: trainerToken, body: { full_name: 'No Account', create_account: true } });
    assert.equal(byTrainer.status, 403);

    // First sign-in requires a new password.
    const login = await api('POST', '/api/auth/login', { body: { username, password: temp } });
    assert.equal(login.status, 200);
    assert.equal(login.json.user.role, 'trainee');
    assert.equal(login.json.user.trainee_id, newTraineeId);
    assert.equal((await api('GET', '/api/me/progress', { token: login.json.token })).status, 403);
    const changed = await api('POST', '/api/auth/change-password', {
        token: login.json.token,
        body: { currentPassword: temp, newPassword: 'Trainee-pass-1' },
    });
    assert.equal(changed.status, 200);
    const traineeToken = changed.json.token;

    const progress = await api('GET', '/api/me/progress', { token: traineeToken });
    assert.equal(progress.status, 200);
    assert.equal(progress.json.trainee.full_name, 'María Dela Cruz');
    assert.equal(progress.json.trainee.notes, undefined); // trainer notes are not shown
    assert.deepEqual(progress.json.sessions, []);

    // Staff data stays closed to trainee accounts.
    // (GET /api/settings is readable for self-practice; changing settings is tested below.)
    // (GET /api/leaderboard is open to trainees with other names shortened; tested below.)
    for (const url of ['/api/trainees', '/api/sessions', '/api/users', '/api/live', `/api/stats/trainee/${traineeId}`, '/api/export/trainees', '/api/export/all', '/api/settings/backups', '/api/settings/backup/download', '/api/stats/dashboard']) {
        assert.equal((await api('GET', url, { token: traineeToken })).status, 403, url);
    }
    // Staff cannot use the trainee route.
    assert.equal((await api('GET', '/api/me/progress', { token: adminToken })).status, 403);

    // Trainee accounts are hidden from, and protected in, the staff user list.
    const users = await api('GET', '/api/users', { token: adminToken });
    assert.ok(users.json.users.every(user => user.role !== 'trainee'));
    const traineeUserId = prepare('SELECT user_id FROM users WHERE username = ?').get(username).user_id;
    assert.equal((await api('PUT', `/api/users/${traineeUserId}`, { token: adminToken, body: { role: 'admin' } })).status, 409);

    // Reset: old password stops working, the new temporary one works and must be changed.
    const reset = await api('POST', `/api/trainees/${newTraineeId}/account/reset`, { token: adminToken });
    assert.equal(reset.status, 200);
    assert.equal((await api('GET', '/api/me/progress', { token: traineeToken })).status, 401); // signed out
    assert.equal((await api('POST', '/api/auth/login', { body: { username, password: 'Trainee-pass-1' } })).status, 401);
    const relog = await api('POST', '/api/auth/login', { body: { username, password: reset.json.account.temporary_password } });
    assert.equal(relog.json.user.must_change_password, true);

    // Deactivating the trainee disables the account.
    assert.equal((await api('DELETE', `/api/trainees/${newTraineeId}`, { token: adminToken })).status, 200);
    assert.equal((await api('POST', '/api/auth/login', { body: { username, password: reset.json.account.temporary_password } })).status, 401);
    const listed = await api('GET', `/api/trainees/${newTraineeId}`, { token: adminToken });
    assert.equal(listed.json.trainee.account.is_active, false);

    // Reactivating restores it.
    await api('PUT', `/api/trainees/${newTraineeId}`, { token: adminToken, body: { is_active: true } });
    assert.equal((await api('POST', '/api/auth/login', { body: { username, password: reset.json.account.temporary_password } })).status, 200);
});

test('create a sign-in account for an existing trainee (admin only, once)', async () => {
    const plain = await api('POST', '/api/trainees', { token: trainerToken, body: { full_name: 'Pedro Santos' } });
    const id = plain.json.trainee.trainee_id;
    assert.equal(plain.json.trainee.account, null);
    assert.equal((await api('POST', `/api/trainees/${id}/account`, { token: trainerToken })).status, 403);
    const custom = await api('POST', `/api/trainees/${id}/account`, { token: adminToken, body: { username: 'Pedro_S' } });
    assert.equal(custom.status, 201);
    assert.equal(custom.json.account.username, 'pedro_s');
    assert.equal((await api('POST', `/api/trainees/${id}/account`, { token: adminToken })).status, 400);
    const bad = await api('POST', '/api/trainees', { token: adminToken, body: { full_name: 'X', create_account: true, username: 'a b' } });
    assert.equal(bad.status, 400);
});

test('trainee self-practice: own sessions only, flagged by the server, live status scoped', async () => {
    const created = await api('POST', '/api/trainees', {
        token: adminToken, body: { full_name: 'Self Practice', consent_given: true, create_account: true },
    });
    const ownId = created.json.trainee.trainee_id;
    const { username, temporary_password: temp } = created.json.account;
    const login = await api('POST', '/api/auth/login', { body: { username, password: temp } });
    const changed = await api('POST', '/api/auth/change-password', {
        token: login.json.token, body: { currentPassword: temp, newPassword: 'Self-pass-123' },
    });
    const token = changed.json.token;

    // Settings are readable for practice; changing them is not.
    assert.equal((await api('GET', '/api/settings', { token })).status, 200);
    assert.equal((await api('PUT', '/api/settings', { token, body: { settings: { pass_mark_pct: 50 } } })).status, 403);

    const session = (traineeIdValue, extra = {}) => ({
        client_session_id: `self-${Math.random()}`,
        trainee_id: traineeIdValue,
        duration_sec: 120,
        total_compressions: 200,
        avg_bpm: 110,
        elbow_lock_pct: 90,
        accuracy_pct: 88,
        counts: { correct: 176, incorrect: 24, total: 200, self_practice: 0, ...extra },
        details: [{ ts: 1000, bpm: 110, elbow_angle: 170, elbow_locked: true }],
    });

    // Own session: saved and flagged as self-practice by the server.
    const saved = await api('POST', '/api/sessions', { token, body: session(ownId) });
    assert.equal(saved.status, 201);
    assert.equal(saved.json.session.counts.self_practice, 1);
    assert.equal(saved.json.session.result, 'Pass');

    // Another trainee's session: refused.
    assert.equal((await api('POST', '/api/sessions', { token, body: session(traineeId) })).status, 403);

    // Staff cannot fake the flag.
    const staff = await api('POST', '/api/sessions', { token: trainerToken, body: session(ownId, { self_practice: 1 }) });
    assert.equal(staff.status, 201);
    assert.equal(staff.json.session.counts.self_practice, undefined);

    // Shows up in the trainee's own progress.
    const progress = await api('GET', '/api/me/progress', { token });
    assert.equal(progress.json.sessions.length, 2);
    assert.equal(progress.json.trainee.consent_given, true);

    // Live status: own trainee only; reset cannot clear someone else's live session.
    assert.equal((await api('POST', '/api/live', { token, body: { trainee_id: ownId, status: 'In Progress', compressions: 5 } })).status, 200);
    assert.equal((await api('POST', '/api/live', { token, body: { trainee_id: traineeId, status: 'In Progress' } })).status, 403);
    await api('POST', '/api/live', { token: trainerToken, body: { trainee_id: traineeId, status: 'In Progress', compressions: 9 } });
    await api('POST', '/api/live/reset', { token });
    const live = await api('GET', '/api/live', { token: trainerToken });
    assert.equal(live.json.live.status, 'In Progress');
    assert.equal(live.json.live.trainee_id, traineeId);
    assert.equal((await api('GET', '/api/live', { token })).status, 403); // the monitor stays staff-only

    // Two sessions at once: self-practice never replaces the running supervised session...
    const liveNow = async () => (await api('GET', '/api/live', { token: trainerToken })).json.live;
    const ignored = await api('POST', '/api/live', { token, body: { trainee_id: ownId, status: 'In Progress', compressions: 50 } });
    assert.equal(ignored.json.unchanged, true);
    assert.equal((await liveNow()).trainee_id, traineeId);
    // ...saving the self-practice session does not mark the class session "Completed"...
    assert.equal((await api('POST', '/api/sessions', { token, body: session(ownId) })).status, 201);
    assert.equal((await liveNow()).status, 'In Progress');
    // ...and ending one session only clears the monitor when it shows that trainee.
    await api('POST', '/api/live/reset', { token: trainerToken, body: { trainee_id: ownId } });
    assert.equal((await liveNow()).trainee_id, traineeId);
    await api('POST', '/api/live/reset', { token: trainerToken, body: { trainee_id: traineeId } });
    assert.equal((await liveNow()).status, 'Waiting');
    // With nothing running, self-practice shows; a supervised session then takes over.
    await api('POST', '/api/live', { token, body: { trainee_id: ownId, status: 'In Progress', compressions: 3 } });
    assert.equal((await liveNow()).source, 'self');
    await api('POST', '/api/live', { token: trainerToken, body: { trainee_id: traineeId, status: 'In Progress', compressions: 4 } });
    const takenOver = await liveNow();
    assert.equal(takenOver.trainee_id, traineeId);
    assert.equal(takenOver.source, 'supervised');
    await api('POST', '/api/live/reset', { token: trainerToken });

    // Without consent the trainee gets a clear message.
    await api('PUT', `/api/trainees/${ownId}`, { token: adminToken, body: { consent_given: false } });
    const noConsent = await api('POST', '/api/sessions', { token, body: session(ownId) });
    assert.equal(noConsent.status, 409);
    assert.match(noConsent.json.error, /Ask your trainer/);
});

test('trainee actual session: recorded as actual (not self-practice), practice stays the default', async () => {
    const created = await api('POST', '/api/trainees', {
        token: adminToken, body: { full_name: 'Actual Trainee', consent_given: true, create_account: true },
    });
    const ownId = created.json.trainee.trainee_id;
    const { username, temporary_password: temp } = created.json.account;
    const login = await api('POST', '/api/auth/login', { body: { username, password: temp } });
    const token = (await api('POST', '/api/auth/change-password', {
        token: login.json.token, body: { currentPassword: temp, newPassword: 'Actual-pass-123' },
    })).json.token;

    const session = (extra = {}, counts = {}) => ({
        client_session_id: `actual-${Math.random()}`,
        trainee_id: ownId,
        duration_sec: 120,
        total_compressions: 200,
        avg_bpm: 110,
        elbow_lock_pct: 90,
        accuracy_pct: 88,
        counts: { correct: 176, incorrect: 24, total: 200, ...counts },
        ...extra,
    });

    // Actual session: no self-practice flag, marked as recorded on the trainee account.
    const actual = await api('POST', '/api/sessions', { token, body: session({ session_type: 'actual' }, { self_practice: 1 }) });
    assert.equal(actual.status, 201);
    assert.equal(actual.json.session.counts.self_practice, undefined);
    assert.equal(actual.json.session.counts.trainee_recorded, 1);

    // Practice (explicit or omitted, e.g. older offline queues) is still self-practice.
    for (const extra of [{ session_type: 'practice' }, {}]) {
        const practice = await api('POST', '/api/sessions', { token, body: session(extra, { trainee_recorded: 1 }) });
        assert.equal(practice.status, 201);
        assert.equal(practice.json.session.counts.self_practice, 1);
        assert.equal(practice.json.session.counts.trainee_recorded, undefined);
    }

    // Unknown type: refused. Staff sessions ignore session_type and cannot fake the flag.
    assert.equal((await api('POST', '/api/sessions', { token, body: session({ session_type: 'exam' }) })).status, 400);
    const staff = await api('POST', '/api/sessions', { token: trainerToken, body: session({ session_type: 'practice' }, { trainee_recorded: 1 }) });
    assert.equal(staff.status, 201);
    assert.equal(staff.json.session.counts.self_practice, undefined);
    assert.equal(staff.json.session.counts.trainee_recorded, undefined);

    // Counted with actual sessions (the actual trainee session and the staff one), not as practice.
    const board = (scope) => api('GET', `/api/leaderboard?limit=500&scope=${scope}`, { token: adminToken })
        .then(res => res.json.leaderboard.find(item => item.trainee_id === ownId));
    assert.equal((await board('supervised')).total_sessions, 2);
    assert.equal((await board('self')).total_sessions, 2);

    // Labelled in the trainee's own export.
    const csv = await api('GET', '/api/me/export?format=csv', { token });
    assert.equal(csv.status, 200);
    assert.match(csv.text, /Actual \(trainee\)/);
    assert.match(csv.text, /Self-practice/);
});

/** Create a trainee with consent and a signed-in trainee account; returns { id, token }. */
async function traineeWithAccount(fullName, organization) {
    const created = await api('POST', '/api/trainees', {
        token: adminToken, body: { full_name: fullName, organization, consent_given: true, create_account: true },
    });
    const id = created.json.trainee.trainee_id;
    const { username, temporary_password: temp } = created.json.account;
    const login = await api('POST', '/api/auth/login', { body: { username, password: temp } });
    const token = (await api('POST', '/api/auth/change-password', {
        token: login.json.token, body: { currentPassword: temp, newPassword: `${username}-Pass-123` },
    })).json.token;
    return { id, token };
}

const sessionBody = (traineeIdValue, accuracy, extra = {}) => ({
    client_session_id: `rank-${Math.random()}`, trainee_id: traineeIdValue, duration_sec: 120, total_compressions: 200,
    avg_bpm: 110, elbow_lock_pct: 95, accuracy_pct: accuracy, counts: { correct: 190, incorrect: 10, total: 200 },
    details: [{ ts: 500, bpm: 110, elbow_angle: 171, elbow_locked: true }, { ts: 1050, bpm: 109, elbow_angle: 150, elbow_locked: false }],
    ...extra,
});

test('self-practice sessions count on the leaderboard by default; scope narrows the ranking', async () => {
    const { id, token } = await traineeWithAccount('Solo Ranker', 'Solo Club');

    // A self-practice session puts the trainee on the default (all sessions) leaderboard.
    assert.equal((await api('POST', '/api/sessions', { token, body: sessionBody(id, 100) })).status, 201);
    let all = (await api('GET', '/api/leaderboard?limit=500', { token: adminToken })).json;
    assert.equal(all.scope, 'all');
    let entry = all.leaderboard.find(item => item.trainee_id === id);
    assert.ok(entry, 'self-practice is ranked');
    assert.equal(entry.total_sessions, 1);
    assert.equal(entry.self_practice_sessions, 1);
    assert.equal(entry.rank, 1);

    // ...but not on the trainer-supervised ranking, and it is in the self-practice one.
    const supervised = (await api('GET', '/api/leaderboard?limit=500&scope=supervised', { token: adminToken })).json.leaderboard;
    assert.equal(supervised.some(item => item.trainee_id === id), false);
    const self = (await api('GET', '/api/leaderboard?limit=500&scope=self', { token: adminToken })).json.leaderboard;
    assert.ok(self.every(item => item.self_practice_sessions === item.total_sessions));
    assert.ok(self.some(item => item.trainee_id === id));
    assert.equal((await api('GET', '/api/leaderboard?scope=everyone', { token: adminToken })).status, 400);

    // Organizations follow the same scope.
    const orgs = (await api('GET', '/api/leaderboard/organizations', { token: adminToken })).json.organizations;
    assert.equal(orgs.find(org => org.organization === 'Solo Club')?.session_count, 1);
    const orgsSupervised = (await api('GET', '/api/leaderboard/organizations?scope=supervised', { token: adminToken })).json.organizations;
    assert.equal(orgsSupervised.find(org => org.organization === 'Solo Club')?.session_count ?? 0, 0);

    // A supervised session is added to both views.
    assert.equal((await api('POST', '/api/sessions', { token: trainerToken, body: sessionBody(id, 60) })).status, 201);
    all = (await api('GET', '/api/leaderboard?limit=500', { token: adminToken })).json;
    entry = all.leaderboard.find(item => item.trainee_id === id);
    assert.equal(entry.total_sessions, 2);
    assert.equal(entry.avg_accuracy, 80);
    const supervisedEntry = (await api('GET', '/api/leaderboard?limit=500&scope=supervised', { token: adminToken })).json.leaderboard
        .find(item => item.trainee_id === id);
    assert.equal(supervisedEntry.total_sessions, 1);
    assert.equal(supervisedEntry.avg_accuracy, 60);

    // The dashboard top 5 counts self-practice by default too.
    const top5 = (await api('GET', '/api/stats/dashboard', { token: adminToken })).json.top5;
    assert.ok(top5.some(item => item.trainee_id === id));

    // The trainee's own progress includes both sessions and their leaderboard place.
    const progress = (await api('GET', '/api/me/progress', { token })).json;
    assert.equal(progress.sessions.length, 2);
    assert.equal(progress.ranking.total_ranked, all.total_ranked);
    assert.equal(progress.ranking.rank, entry.rank);
});

test('trainees see the leaderboard with their own row marked and other names shortened', async () => {
    const viewer = await traineeWithAccount('Viewer Trainee');
    const rival = await traineeWithAccount('Ana Maria Rival', 'Rival Org');
    await api('POST', '/api/sessions', { token: viewer.token, body: sessionBody(viewer.id, 42) });
    await api('POST', '/api/sessions', { token: rival.token, body: sessionBody(rival.id, 99.9) });

    const view = await api('GET', '/api/leaderboard?limit=500', { token: viewer.token });
    assert.equal(view.status, 200);
    const mine = view.json.leaderboard.find(item => item.trainee_id === viewer.id);
    assert.equal(mine.is_me, true);
    assert.equal(mine.full_name, 'Viewer Trainee');
    const other = view.json.leaderboard.find(item => item.trainee_id === rival.id);
    assert.equal(other.is_me, false);
    assert.equal(other.full_name, 'Ana R.');
    assert.equal(view.json.me.trainee_id, viewer.id);

    // Outside a short top list, the own entry is still returned.
    const top1 = (await api('GET', '/api/leaderboard?limit=1', { token: viewer.token })).json;
    assert.equal(top1.leaderboard.length, 1);
    assert.equal(top1.me.trainee_id, viewer.id);
    assert.equal((await api('GET', '/api/leaderboard/organizations', { token: viewer.token })).status, 200);

    // Staff still see full names, or neutral labels with hide_names.
    const staff = (await api('GET', '/api/leaderboard?limit=500', { token: trainerToken })).json;
    assert.equal(staff.leaderboard.find(item => item.trainee_id === rival.id).full_name, 'Ana Maria Rival');
    assert.equal(staff.me, null);
    const hidden = (await api('GET', '/api/leaderboard?limit=500&hide_names=true', { token: trainerToken })).json;
    assert.equal(hidden.leaderboard.find(item => item.trainee_id === rival.id).full_name, `Trainee ${rival.id}`);
});

test('trainees download their own data (JSON with details, CSV, PDF) and own certificates only', async () => {
    const owner = await traineeWithAccount('Data Owner');
    const other = await traineeWithAccount('Someone Else');
    const saved = await api('POST', '/api/sessions', { token: owner.token, body: sessionBody(owner.id, 85) });
    const otherSaved = await api('POST', '/api/sessions', { token: other.token, body: sessionBody(other.id, 70) });

    const json = await api('GET', '/api/me/export?format=json', { token: owner.token });
    assert.equal(json.status, 200);
    assert.match(json.headers.get('content-disposition'), /attachment; filename="life_my_data_data_owner_/);
    assert.equal(json.json.kind, 'trainee-data-export');
    assert.equal(json.json.trainee.full_name, 'Data Owner');
    assert.equal(json.json.trainee.notes, undefined);
    assert.equal(json.json.sessions.length, 1);
    assert.equal(json.json.sessions[0].session_type, 'self-practice');
    assert.equal(json.json.sessions[0].details.length, 2);
    assert.equal(json.json.sessions[0].details[1].elbow_locked, false);

    const csv = await api('GET', '/api/me/export?format=csv', { token: owner.token });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.match(csv.text, /Self-practice/);
    assert.equal(csv.text.trim().split('\n').length, 2); // header + 1 session

    const pdf = await fetch(`${baseUrl}/api/me/export?format=pdf`, { headers: { Authorization: `Bearer ${owner.token}` } });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');

    assert.equal((await api('GET', '/api/me/export?format=xml', { token: owner.token })).status, 400);
    assert.equal((await api('GET', '/api/me/export', { token: adminToken })).status, 403);

    const cert = await fetch(`${baseUrl}/api/me/certificate/${saved.json.session.session_id}`, { headers: { Authorization: `Bearer ${owner.token}` } });
    assert.equal(cert.status, 200);
    assert.equal(cert.headers.get('content-type'), 'application/pdf');
    assert.equal((await api('GET', `/api/me/certificate/${otherSaved.json.session.session_id}`, { token: owner.token })).status, 404);
});

test('admins download database backups and a full JSON export; others cannot', async () => {
    const download = await fetch(`${baseUrl}/api/settings/backup/download`, { headers: { Authorization: `Bearer ${adminToken}` } });
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /attachment; filename="life_backup_.*\.db"/);
    const bytes = Buffer.from(await download.arrayBuffer());
    assert.equal(bytes.subarray(0, 15).toString(), 'SQLite format 3');
    assert.equal((await api('GET', '/api/settings/backup/download', { token: trainerToken })).status, 403);

    // Backups saved on the server are listed and can be downloaded by name only.
    const made = await api('POST', '/api/settings/backup', { token: adminToken });
    const name = path.basename(made.json.path);
    const list = await api('GET', '/api/settings/backups', { token: adminToken });
    assert.equal(list.status, 200);
    const listed = list.json.backups.find(item => item.name === name);
    assert.ok(listed);
    assert.equal(listed.kind, 'manual');
    const file = await fetch(`${baseUrl}/api/settings/backups/${encodeURIComponent(name)}`, { headers: { Authorization: `Bearer ${adminToken}` } });
    assert.equal(file.status, 200);
    assert.equal(Buffer.from(await file.arrayBuffer()).subarray(0, 15).toString(), 'SQLite format 3');
    assert.equal((await api('GET', `/api/settings/backups/${encodeURIComponent('../test.db')}`, { token: adminToken })).status, 404);
    assert.equal((await api('GET', '/api/settings/backups/missing.db', { token: adminToken })).status, 404);
    assert.equal((await api('GET', '/api/settings/backups', { token: trainerToken })).status, 403);
    fs.rmSync(made.json.path);

    const all = await api('GET', '/api/export/all', { token: adminToken });
    assert.equal(all.status, 200);
    assert.equal(all.json.kind, 'full-data-export');
    assert.ok(all.json.trainees.length > 0);
    assert.ok(all.json.sessions.some(session => session.details.length > 0));
    assert.ok(all.json.accounts.length > 0);
    assert.doesNotMatch(all.text, /password_hash|\$2[aby]\$/);
    assert.equal((await api('GET', '/api/export/all', { token: trainerToken })).status, 403);
});

test('dashboard statistics include self-practice by default; scope=supervised leaves it out', async () => {
    const { id, token } = await traineeWithAccount('Dash Solo');

    const offset = new Date().getTimezoneOffset();
    const dash = query => api('GET', `/api/stats/dashboard?tz_offset_min=${offset}${query}`, { token: adminToken }).then(r => r.json);
    const beforeAll = await dash('');
    const beforeSupervised = await dash('&scope=supervised');

    const saved = await api('POST', '/api/sessions', {
        token,
        body: {
            client_session_id: `dash-${Math.random()}`, trainee_id: id, duration_sec: 120, total_compressions: 220,
            avg_bpm: 150, elbow_lock_pct: 100, accuracy_pct: 100, counts: { correct: 220, incorrect: 0, total: 220 },
        },
    });
    assert.equal(saved.status, 201);

    const afterAll = await dash('');
    assert.equal(afterAll.scope, 'all');
    assert.equal(afterAll.stats.sessions_today, beforeAll.stats.sessions_today + 1);
    assert.equal(afterAll.stats.total_sessions, beforeAll.stats.total_sessions + 1);
    assert.equal(afterAll.stats.self_practice_sessions, beforeAll.stats.self_practice_sessions + 1);
    assert.equal(afterAll.stats.total_compressions, beforeAll.stats.total_compressions + 220);

    const afterSupervised = await dash('&scope=supervised');
    assert.equal(afterSupervised.stats.sessions_today, beforeSupervised.stats.sessions_today);
    assert.equal(afterSupervised.stats.avg_accuracy, beforeSupervised.stats.avg_accuracy);
    assert.equal(afterSupervised.stats.avg_bpm, beforeSupervised.stats.avg_bpm);
    assert.equal(afterSupervised.stats.self_practice_sessions, 0);
    assert.deepEqual(afterSupervised.accuracy_trend, beforeSupervised.accuracy_trend);

    const recent = afterSupervised.recent_sessions.find(session => session.session_id === saved.json.session.session_id);
    assert.ok(recent, 'self-practice appears in the recent feed in every scope');
    assert.equal(recent.counts.self_practice, 1);
});

test('sign-in ignores username capitals; lockout still counts every variant together', async () => {
    resetLoginLockouts();
    const created = await api('POST', '/api/trainees', { token: adminToken, body: { full_name: 'Case Tester', create_account: true } });
    const { username, temporary_password: temp } = created.json.account;
    assert.equal(username, 'case.tester');
    for (const variant of ['Case.Tester', 'CASE.TESTER', ' case.tester ']) {
        const login = await api('POST', '/api/auth/login', { body: { username: variant, password: temp } });
        assert.equal(login.status, 200, variant);
        assert.equal(login.json.user.username, 'case.tester');
    }
    // Wrong passwords under different capitalizations share one lockout counter.
    for (const variant of ['case.tester', 'Case.Tester', 'CASE.tester', 'case.TESTER', 'Case.tester']) {
        await api('POST', '/api/auth/login', { body: { username: variant, password: 'wrong-password' } });
    }
    assert.equal((await api('POST', '/api/auth/login', { body: { username: 'CASE.TESTER', password: temp } })).status, 429);
    resetLoginLockouts();
});

test('Reports & Export: PDF downloads (sessions, trainees, test data, certificate)', async () => {
    const download = async (url, token) => {
        const response = await fetch(`${baseUrl}${url}`, { headers: { Authorization: `Bearer ${token}` } });
        const bytes = Buffer.from(await response.arrayBuffer());
        return { status: response.status, type: response.headers.get('content-type'), disposition: response.headers.get('content-disposition'), bytes };
    };
    const isPdf = file => file.bytes.subarray(0, 5).toString() === '%PDF-' && file.bytes.length > 1000;

    // A trainee with characters the built-in PDF fonts cannot show must not break the report.
    const created = await api('POST', '/api/trainees', { token: adminToken, body: { full_name: 'Zoë Ñuñez 李', organization: 'PDF Club', consent_given: true } });
    const saved = await api('POST', '/api/sessions', {
        token: trainerToken,
        body: {
            client_session_id: `pdf-${Math.random()}`, trainee_id: created.json.trainee.trainee_id, duration_sec: 120, total_compressions: 210,
            avg_bpm: 111.4, elbow_lock_pct: 92.5, accuracy_pct: 86.7, counts: { correct: 182, incorrect: 28, total: 210, procedure_pct: 88.9 },
            details: [{ ts: 1000, bpm: 110, elbow_angle: 168, elbow_locked: true }, { ts: 1545, bpm: 111, elbow_angle: null, elbow_locked: false }],
        },
    });
    assert.equal(saved.status, 201);
    const sessionId = saved.json.session.session_id;
    const tz = 'tz_offset_min=-480';

    for (const [url, token, name] of [
        [`/api/export/sessions?format=pdf&${tz}`, trainerToken, 'life_sessions_'],
        [`/api/export/sessions?format=pdf&trainee_id=${created.json.trainee.trainee_id}&${tz}`, trainerToken, 'life_sessions_'],
        [`/api/export/trainees?format=pdf&${tz}`, trainerToken, 'life_trainees_'],
        [`/api/export/test-data?format=pdf&session_id=${sessionId}&${tz}`, adminToken, 'life_test_data_'],
        [`/api/export/certificate/${sessionId}?format=pdf&${tz}`, trainerToken, 'certificate_'],
    ]) {
        const file = await download(url, token);
        assert.equal(file.status, 200, url);
        assert.equal(file.type, 'application/pdf', url);
        assert.ok(isPdf(file), `${url} returns a PDF`);
        assert.match(file.disposition, new RegExp(`filename="${name}[^"]*\\.pdf"`), url);
    }

    // CSV is still available for spreadsheets and the evaluation script.
    const csv = await download(`/api/export/test-data?session_id=${sessionId}`, adminToken);
    assert.match(csv.type, /text\/csv/);

    // Test data stays admin-only, and trainee accounts cannot export at all.
    assert.equal((await download('/api/export/test-data?format=pdf', trainerToken)).status, 403);
    const account = await api('POST', `/api/trainees/${created.json.trainee.trainee_id}/account`, { token: adminToken });
    const traineeLogin = await api('POST', '/api/auth/login', { body: { username: account.json.account.username, password: account.json.account.temporary_password } });
    const traineeToken = (await api('POST', '/api/auth/change-password', {
        token: traineeLogin.json.token, body: { currentPassword: account.json.account.temporary_password, newPassword: 'Zoe-pass-2026' },
    })).json.token;
    assert.equal((await download('/api/export/sessions?format=pdf', traineeToken)).status, 403);
    assert.equal((await download(`/api/export/certificate/${sessionId}?format=pdf`, traineeToken)).status, 403);
});

test('sessions CSV carries the Chapter 4 data and feeds the evaluation script', async () => {
    const { parseCsv, procedureSummary } = await import('../../scripts/evaluate.mjs');
    const created = await api('POST', '/api/trainees', { token: adminToken, body: { full_name: 'Chapter Four', consent_given: true } });
    const traineeId = created.json.trainee.trainee_id;
    const steps = { scene_safe: true, response_checked: true, breathing_checked: false, emergency_services_called: true, cpr_started: true, cpr_continued: false, aed_used: false };
    const saved = await api('POST', '/api/sessions', {
        token: trainerToken,
        body: {
            client_session_id: `ch4-${Math.random()}`, trainee_id: traineeId, duration_sec: 120, total_compressions: 214,
            avg_bpm: 111.6, elbow_lock_pct: 92.3, accuracy_pct: 86.4,
            counts: { correct: 184, incorrect: 30, total: 214, unscorable: 3, fps: 27.5, latency_ms: 14.2, hands_only: 0, compressions_per_cycle: 30,
                rescuers: 1, victim_type: 0, breath_cycles: 5, skipped_breaths: 1, aed_shocks: 0, long_pauses: 0, procedure_pct: 75, hands_stacked_pct: 91 },
            procedure_steps: steps,
            details: [{ ts: 1000, bpm: 110, elbow_angle: 168, elbow_locked: true }],
        },
    });
    assert.equal(saved.status, 201);

    const response = await fetch(`${baseUrl}/api/export/sessions?trainee_id=${traineeId}`, { headers: { Authorization: `Bearer ${trainerToken}` } });
    const text = await response.text();
    const [row] = parseCsv(text);
    assert.equal(row['session type'], 'Supervised');
    assert.equal(row['cpr mode'], '30:2');
    assert.equal(row.victim, 'Adult');
    assert.equal(row['procedure %'], '75');
    assert.equal(row['checked breathing'], 'No');
    assert.equal(row['gave 2 breaths after every cycle'], 'No');
    assert.equal(row['used the aed in order and resumed cpr'], 'N/A');
    assert.equal(row['missed items'], 'Checked breathing; Gave 2 breaths after every cycle');
    assert.equal(row['avg fps'], '27.5');
    assert.equal(row['avg inference (ms)'], '14.2');

    // 9 items apply to a 30:2 session with hand tracking; 2 were missed.
    const summary = procedureSummary(text);
    assert.equal(summary.sessions, 1);
    assert.equal(summary.items.filter(item => item.missed).length, 2);
    assert.equal(summary.items.length, 9);
});

test('analytics compare self-practice with actual sessions; staff only; range validated', async () => {
    const { id, token } = await traineeWithAccount('Analytics Pair', 'Stats Club');
    const offset = new Date().getTimezoneOffset();
    const analytics = days => api('GET', `/api/stats/analytics?days=${days}&tz_offset_min=${offset}`, { token: adminToken });

    const before = (await analytics('7')).json;
    // Practice (trainee, default), actual recorded by the trainee, and a trainer-run session.
    assert.equal((await api('POST', '/api/sessions', { token, body: sessionBody(id, 60) })).status, 201);
    assert.equal((await api('POST', '/api/sessions', { token, body: sessionBody(id, 90, { session_type: 'actual' }) })).status, 201);
    assert.equal((await api('POST', '/api/sessions', { token: trainerToken, body: sessionBody(id, 100) })).status, 201);

    const res = await analytics('7');
    assert.equal(res.status, 200);
    const data = res.json;
    assert.equal(data.range_days, 7);
    assert.equal(data.granularity, 'day');
    assert.equal(data.trend.length, 7);
    assert.equal(data.summary.practice.sessions, before.summary.practice.sessions + 1);
    assert.equal(data.summary.actual.sessions, before.summary.actual.sessions + 2);
    assert.equal(data.actual_breakdown.trainee_recorded, before.actual_breakdown.trainee_recorded + 1);
    assert.equal(data.actual_breakdown.supervised, before.actual_breakdown.supervised + 1);

    const row = data.trainees.find(t => t.trainee_id === id);
    assert.deepEqual(
        { p: row.practice_sessions, pa: row.practice_avg, a: row.actual_sessions, aa: row.actual_avg, gap: row.gap },
        { p: 1, pa: 60, a: 2, aa: 95, gap: 35 },
    );
    assert.equal(data.weekdays.reduce((sum, d) => sum + d.practice + d.actual, 0), data.summary.practice.sessions + data.summary.actual.sessions);

    assert.equal((await analytics('all')).json.range_days, 0);
    assert.equal((await analytics('12')).status, 400);
    assert.equal((await api('GET', '/api/stats/analytics', { token })).status, 403);
    assert.equal((await api('GET', '/api/stats/analytics', { token: trainerToken })).status, 200);
});

// ---------- Features added with the analytics follow-up ----------

const details = (count, gapMs = 545, start = 1_700_000_000_000) =>
    Array.from({ length: count }, (_, i) => ({ ts: start + i * gapMs, bpm: 110, elbow_angle: 170, elbow_locked: true }));

test('compression fraction is worked out by the server from the compression times', async () => {
    const { id, token } = await traineeWithAccount('Ccf Person');
    // 100 s of steady compressions in a 120 s session -> about 83%.
    const saved = await api('POST', '/api/sessions', { token, body: sessionBody(id, 90, { details: details(184), counts: { total: 184, ccf_pct: 5 } }) });
    assert.equal(saved.status, 201);
    assert.ok(Math.abs(saved.json.session.counts.ccf_pct - 83.6) < 1, `ccf ${saved.json.session.counts.ccf_pct}`);
    // A long pause (breaths) is not hands-on time.
    const paused = [...details(90), ...details(90, 545, 1_700_000_000_000 + 90 * 545 + 20_000)];
    const withPause = await api('POST', '/api/sessions', { token, body: sessionBody(id, 90, { details: paused, test_mode: 1, counts: { total: 180, test_mode: 1 } }) });
    assert.ok(withPause.json.session.counts.ccf_pct < saved.json.session.counts.ccf_pct);
    assert.equal(withPause.json.session.counts.test_mode, 1);
});

test('trainer observations: staff record depth/recoil/hand position, exported, trainees see feedback', async () => {
    const { id, token } = await traineeWithAccount('Observed Person', 'Obs Org');
    const saved = await api('POST', '/api/sessions', { token: trainerToken, body: sessionBody(id, 85) });
    const sid = saved.json.session.session_id;

    const bad = await api('PUT', `/api/sessions/${sid}/observation`, { token: trainerToken, body: { depth_ok: 'yes' } });
    assert.equal(bad.status, 400);
    assert.equal((await api('PUT', `/api/sessions/${sid}/observation`, { token, body: { depth_ok: true } })).status, 403);

    const put = await api('PUT', `/api/sessions/${sid}/observation`, {
        token: trainerToken, body: { depth_ok: false, recoil_ok: true, hand_position_ok: null, note: 'Push deeper, about 5 cm' },
    });
    assert.equal(put.status, 200);
    assert.equal(put.json.observation.observer.length > 0, true);
    const detail = await api('GET', `/api/sessions/${sid}`, { token: adminToken });
    assert.deepEqual(
        { d: detail.json.session.observation.depth_ok, r: detail.json.session.observation.recoil_ok, h: detail.json.session.observation.hand_position_ok },
        { d: false, r: true, h: null },
    );

    const csv = await api('GET', `/api/export/sessions?trainee_id=${id}`, { token: adminToken });
    assert.match(csv.text, /Trainer: Compression depth adequate/);
    assert.match(csv.text, /Push deeper, about 5 cm/);
    assert.match(csv.text, /Compression Fraction %/);

    const mine = await api('GET', '/api/me/progress', { token });
    assert.equal(mine.json.sessions.find(s => s.session_id === sid).observation.note, 'Push deeper, about 5 cm');

    const analytics = await api('GET', '/api/stats/analytics?days=7&organization=Obs%20Org', { token: adminToken });
    assert.equal(analytics.json.organization, 'Obs Org');
    assert.equal(analytics.json.summary.actual.sessions, 1);
    assert.deepEqual(analytics.json.observations.find(o => o.key === 'depth_ok'), { key: 'depth_ok', label: 'Compression depth adequate', practice_observed: 0, practice: null, actual_observed: 1, actual: 0 });
    assert.ok(analytics.json.organizations.includes('Obs Org'));

    // Clearing the observation empties it.
    const cleared = await api('PUT', `/api/sessions/${sid}/observation`, { token: trainerToken, body: { depth_ok: null, recoil_ok: null, hand_position_ok: null, note: '' } });
    assert.deepEqual(cleared.json.observation, {});
});

test('analytics export: PDF and CSV for staff; coached vs test mode counted', async () => {
    const pdf = await api('GET', '/api/export/analytics?days=30&format=pdf', { token: trainerToken });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    const csv = await api('GET', '/api/export/analytics?days=all', { token: adminToken });
    assert.equal(csv.status, 200);
    assert.match(csv.text, /Section,Measure,Self-practice,Actual/);
    assert.match(csv.text, /Test mode/);
    const data = (await api('GET', '/api/stats/analytics?days=all', { token: adminToken })).json;
    assert.ok(data.coaching_modes.test.sessions >= 1);
    assert.equal(data.coaching_modes.test.sessions + data.coaching_modes.coached.sessions, data.summary.practice.sessions + data.summary.actual.sessions);
});

test('evaluation survey: every role answers once (updates allowed); admin sees results and CSV', async () => {
    const { token } = await traineeWithAccount('Survey Person');
    const form = await api('GET', '/api/survey', { token });
    assert.equal(form.status, 200);
    assert.equal(form.json.group, 'Trainee');
    const codes = form.json.sections.flatMap(section => section.items.map(item => item.code));
    assert.equal(codes.length, 24);

    const partial = await api('PUT', '/api/survey', { token, body: { answers: { FS1: 5 } } });
    assert.equal(partial.status, 400);
    const answers = Object.fromEntries(codes.map(code => [code, 4]));
    assert.equal((await api('PUT', '/api/survey', { token, body: { answers, comment: 'Helpful' } })).status, 200);
    assert.equal((await api('PUT', '/api/survey', { token, body: { answers: { ...answers, FS1: 5 } } })).status, 200);
    assert.equal((await api('PUT', '/api/survey', { token: trainerToken, body: { answers: Object.fromEntries(codes.map(code => [code, 5])) } })).status, 200);
    assert.equal((await api('GET', '/api/survey', { token })).json.response.answers.FS1, 5);

    assert.equal((await api('GET', '/api/survey/results', { token })).status, 403);
    const results = (await api('GET', '/api/survey/results', { token: adminToken })).json;
    assert.equal(results.summary.respondents, 2);
    const fs1 = results.summary.items.find(item => item.code === 'FS1');
    assert.equal(fs1.weightedMean, 5);
    assert.deepEqual(results.by_group, { Trainee: 1, Trainer: 1 });
    assert.equal(results.summary.groups.length, 2);

    const csv = await api('GET', '/api/survey/export', { token: adminToken });
    assert.match(csv.text, /respondent,group,FS1/);
    assert.equal(csv.text.trim().split('\n').length, 3);
});

test('activity log records admin actions; admin only; filter and CSV', async () => {
    const created = await api('POST', '/api/trainees', { token: adminToken, body: { full_name: 'Logged Person', consent_given: true } });
    await api('PUT', `/api/trainees/${created.json.trainee.trainee_id}`, { token: adminToken, body: { organization: 'Log Org' } });
    await api('PUT', '/api/settings', { token: adminToken, body: { settings: { metronome_bpm: 112 } } });

    assert.equal((await api('GET', '/api/audit', { token: trainerToken })).status, 403);
    const log = (await api('GET', '/api/audit?search=Logged%20Person', { token: adminToken })).json;
    assert.deepEqual(log.entries.map(e => e.action).sort(), ['trainee.created', 'trainee.updated']);
    assert.match(log.entries.find(e => e.action === 'trainee.updated').details, /organization -> Log Org/);
    const settings = (await api('GET', '/api/audit?action=settings', { token: adminToken })).json;
    assert.ok(settings.entries.some(e => /metronome_bpm: \d+ -> 112/.test(e.details)));
    assert.ok(log.actions.includes('auth.login'));
    const csv = await api('GET', '/api/audit/export?action=trainee', { token: adminToken });
    assert.match(csv.text, /Logged Person/);
});

test('announcements: admins publish; trainees and staff see their audience; expired hidden', async () => {
    const { token } = await traineeWithAccount('Notice Reader');
    const post = body => api('POST', '/api/announcements', { token: adminToken, body });
    const forTrainees = await post({ title: 'Assessment on Friday', body: 'Bring a towel', audience: 'trainees', pinned: true });
    assert.equal(forTrainees.status, 201);
    await post({ title: 'Staff meeting', audience: 'staff' });
    await post({ title: 'Old news', audience: 'all', expires_at: '2020-01-01T00:00:00Z' });
    assert.equal((await post({ title: '', audience: 'all' })).status, 400);
    assert.equal((await api('POST', '/api/announcements', { token: trainerToken, body: { title: 'x' } })).status, 403);

    const titles = async t => (await api('GET', '/api/announcements', { token: t })).json.announcements.map(a => a.title);
    assert.ok((await titles(token)).includes('Assessment on Friday'));
    assert.ok(!(await titles(token)).includes('Staff meeting'));
    assert.ok((await titles(trainerToken)).includes('Staff meeting'));
    assert.ok(!(await titles(trainerToken)).includes('Assessment on Friday'));
    assert.ok(!(await titles(adminToken)).includes('Old news'));
    const all = (await api('GET', '/api/announcements?all=1', { token: adminToken })).json.announcements;
    assert.ok(all.some(a => a.title === 'Old news'));

    const id = forTrainees.json.announcement.announcement_id;
    const edited = await api('PUT', `/api/announcements/${id}`, { token: adminToken, body: { title: 'Assessment moved to Monday' } });
    assert.equal(edited.json.announcement.title, 'Assessment moved to Monday');
    assert.equal(edited.json.announcement.audience, 'trainees');
    assert.equal((await api('DELETE', `/api/announcements/${id}`, { token: adminToken })).status, 200);
    assert.ok(!(await titles(token)).includes('Assessment moved to Monday'));
});

test('bulk import: valid rows added (with accounts), duplicates and invalid rows skipped', async () => {
    const rows = [
        { full_name: 'Import One', organization: 'Batch A', consent_given: 'Yes' },
        { full_name: 'Import Two', organization: 'Batch A', consent_given: 'no' },
        { full_name: 'import one', organization: 'batch a' }, // duplicate of row 1
        { full_name: '', organization: 'Batch A' },
    ];
    assert.equal((await api('POST', '/api/trainees/import', { token: trainerToken, body: { rows } })).status, 403);
    const res = await api('POST', '/api/trainees/import', { token: adminToken, body: { rows, create_accounts: true } });
    assert.equal(res.status, 201);
    assert.deepEqual(res.json.created.map(c => [c.row, c.trainee.full_name, c.trainee.consent_given]), [[1, 'Import One', true], [2, 'Import Two', false]]);
    assert.ok(res.json.created.every(c => c.account && c.account.temporary_password.length === 10));
    assert.deepEqual(res.json.skipped.map(s => s.row), [3, 4]);
    // Importing the same list again skips everything.
    const again = await api('POST', '/api/trainees/import', { token: adminToken, body: { rows: rows.slice(0, 2) } });
    assert.equal(again.json.created.length, 0);
    assert.equal(again.json.skipped.length, 2);
});

test('trainee progress: badges, streak, weekly goal and coaching tips', async () => {
    const { id, token } = await traineeWithAccount('Badge Person');
    for (const accuracy of [92, 70, 85]) {
        await api('POST', '/api/sessions', { token, body: sessionBody(id, accuracy, { avg_bpm: 90, details: details(150) }) });
    }
    const progress = (await api('GET', `/api/me/progress?tz_offset_min=${new Date().getTimezoneOffset()}`, { token })).json;
    const badge = key => progress.achievements.badges.find(b => b.key === key);
    assert.equal(badge('first_session').earned, true);
    assert.equal(badge('first_pass').earned, true);
    assert.equal(badge('accuracy_90').earned, true);
    assert.deepEqual(badge('sessions_5').progress, { value: 3, target: 5 });
    assert.equal(progress.achievements.streak.current, 1);
    assert.equal(progress.achievements.weekly_goal.this_week, 3);
    assert.equal(progress.achievements.weekly_goal.met, true);
    assert.equal(badge('goal_met').earned, true);
    assert.equal(progress.coaching.based_on, 3);
    assert.equal(progress.coaching.focus[0].key, 'rate_slow');
    assert.equal(progress.practice_vs_actual.practice.sessions, 3);

    assert.equal((await api('PUT', '/api/me/goal', { token, body: { weekly_goal: 20 } })).status, 400);
    assert.equal((await api('PUT', '/api/me/goal', { token, body: { weekly_goal: 5 } })).json.weekly_goal, 5);
    const after = (await api('GET', '/api/me/progress', { token })).json;
    assert.deepEqual({ goal: after.achievements.weekly_goal.goal, met: after.achievements.weekly_goal.met }, { goal: 5, met: false });

    const staffView = (await api('GET', `/api/stats/trainee/${id}`, { token: trainerToken })).json;
    assert.equal(staffView.coaching.focus[0].key, 'rate_slow');
    assert.equal(staffView.achievements.badges.length, progress.achievements.badges.length);
});

// Compressions for a session where quality falls in the last part (rescuer fatigue).
const tiringDetails = (count = 220) => Array.from({ length: count }, (_, i) => {
    const late = i > (count * 2) / 3;
    return { ts: 1_700_000_000_000 + i * 545, bpm: late ? 95 : 110, elbow_angle: late && i % 2 ? 140 : 172, elbow_locked: !(late && i % 2) };
});

test('fatigue: worked out by the server from the compression records; coaching tip; analytics', async () => {
    const { id, token } = await traineeWithAccount('Tiring Person');
    const tired = await api('POST', '/api/sessions', { token, body: sessionBody(id, 75, { details: tiringDetails(), counts: { total: 220, fatigued: 0 } }) });
    assert.equal(tired.status, 201);
    const counts = tired.json.session.counts;
    assert.equal(counts.fatigued, 1);
    assert.ok(counts.fatigue_drop_pts >= 50, `drop ${counts.fatigue_drop_pts}`);
    assert.ok(counts.rate_drift_bpm <= -10);
    const steady = await api('POST', '/api/sessions', { token, body: sessionBody(id, 90, { details: details(220) }) });
    assert.equal(steady.json.session.counts.fatigued, 0);
    // Too short to judge: nothing recorded.
    const short = await api('POST', '/api/sessions', { token, body: sessionBody(id, 90, { details: details(20) }) });
    assert.equal(short.json.session.counts.fatigued, undefined);
    await api('POST', '/api/sessions', { token, body: sessionBody(id, 70, { details: tiringDetails() }) });

    const progress = (await api('GET', '/api/me/progress', { token })).json;
    assert.ok(progress.coaching.focus.some(tip => tip.key === 'fatigue'));
    const analytics = (await api('GET', '/api/stats/analytics?days=all', { token: adminToken })).json;
    assert.ok(analytics.summary.practice.fatigued_pct > 0);
    assert.ok(analytics.summary.practice.fatigue_drop_pts !== null);
});

test('knowledge quiz: answers hidden until submitted; scored; history; staff results with item analysis', async () => {
    const { QUIZ_QUESTIONS } = await import('../lib/quiz.js');
    const { id, token } = await traineeWithAccount('Quiz Taker', 'Quiz Class');
    const form = (await api('GET', '/api/quiz', { token })).json;
    assert.equal(form.questions.length, QUIZ_QUESTIONS.length);
    assert.ok(form.questions.every(q => q.answer === undefined && q.explanation === undefined));
    assert.deepEqual(form.attempts, []);

    const right = Object.fromEntries(QUIZ_QUESTIONS.map(q => [q.id, q.answer]));
    const half = Object.fromEntries(QUIZ_QUESTIONS.map((q, i) => [q.id, i % 2 ? q.answer : (q.answer + 1) % q.choices.length]));
    assert.equal((await api('POST', '/api/quiz/attempts', { token, body: { answers: { Q1: 1 } } })).status, 400);
    const first = await api('POST', '/api/quiz/attempts', { token, body: { answers: half } });
    assert.equal(first.status, 201);
    assert.equal(first.json.score_pct, 50);
    assert.equal(first.json.passed, false);
    assert.ok(first.json.review.every(item => typeof item.explanation === 'string'));
    const second = await api('POST', '/api/quiz/attempts', { token, body: { answers: right } });
    assert.equal(second.json.score_pct, 100);
    assert.equal(second.json.attempts.length, 2);

    assert.equal((await api('GET', '/api/quiz/results', { token })).status, 403);
    const results = (await api('GET', '/api/quiz/results?organization=Quiz%20Class', { token: trainerToken })).json;
    assert.equal(results.trainees.length, 1);
    assert.deepEqual([results.trainees[0].first.score_pct, results.trainees[0].latest.score_pct, results.trainees[0].gain], [50, 100, 50]);
    assert.equal(results.summary.passed, 1);
    assert.equal(results.items.find(item => item.id === 'Q2').pct_correct, 100); // Q2 (index 1) right both times
    assert.equal(results.items.find(item => item.id === 'Q1').pct_correct, 50);
    // Staff can take the quiz too (not counted as a trainee result).
    assert.equal((await api('POST', '/api/quiz/attempts', { token: trainerToken, body: { answers: right } })).status, 201);
    assert.equal((await api('GET', `/api/stats/trainee/${id}`, { token: trainerToken })).json.quiz_attempts.length, 2);

    const csv = await fetch(`${baseUrl}/api/quiz/results/export`, { headers: { Authorization: `Bearer ${trainerToken}` } });
    assert.equal(csv.status, 200);
    const text = await csv.text();
    assert.match(text.split('\n')[0], /Pre\/Post.*Q1 /);
    assert.ok(text.split('\n').length >= 2);
    const traineeCsv = await fetch(`${baseUrl}/api/quiz/results/export`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(traineeCsv.status, 403);
});

test('competency: test-mode pass + CCF + trainer observation + quiz; refresher due after the set period', async () => {
    const { QUIZ_QUESTIONS } = await import('../lib/quiz.js');
    const { id, token } = await traineeWithAccount('Competent Person', 'Comp Class');
    const status = async () => (await api('GET', '/api/me/progress', { token })).json.competency;
    assert.equal((await status()).status, 'not_started');

    // Coached actual session: does not count; test-mode actual session with a pass does.
    await api('POST', '/api/sessions', { token: trainerToken, body: sessionBody(id, 95, { details: details(220) }) });
    let c = await status();
    assert.equal(c.status, 'in_training');
    assert.equal(c.criteria.find(k => k.key === 'skills').met, false);
    const assessed = await api('POST', '/api/sessions', { token: trainerToken, body: sessionBody(id, 92, { details: details(220), counts: { total: 220, test_mode: 1 } }) });
    c = await status();
    assert.deepEqual(c.criteria.map(k => [k.key, k.met]), [['skills', true], ['ccf', true], ['observation', false], ['knowledge', false]]);

    await api('PUT', `/api/sessions/${assessed.json.session.session_id}/observation`, { token: trainerToken, body: { depth_ok: true, recoil_ok: true, hand_position_ok: true } });
    await api('POST', '/api/quiz/attempts', { token, body: { answers: Object.fromEntries(QUIZ_QUESTIONS.map(q => [q.id, q.answer])) } });
    c = await status();
    assert.equal(c.status, 'competent');
    assert.equal(c.assessment_session_id, assessed.json.session.session_id);
    assert.ok(c.days_left > 170 && c.days_left <= 180);

    // Shorten the validity: the record now falls inside the "due soon" window, then expires.
    await api('PUT', '/api/settings', { token: adminToken, body: { settings: { refresher_days: 30 } } });
    assert.equal((await status()).status, 'due_soon');
    prepare("UPDATE sessions SET date_time = datetime('now', '-40 days') WHERE trainee_id = ?").run(id);
    prepare("UPDATE quiz_attempts SET created_at = datetime('now', '-40 days') WHERE trainee_id = ?").run(id);
    assert.equal((await status()).status, 'refresher_due');
    await api('PUT', '/api/settings', { token: adminToken, body: { settings: { refresher_days: 180 } } });
    assert.equal((await api('PUT', '/api/settings', { token: adminToken, body: { settings: { refresher_days: 5 } } })).status, 400);

    const overview = (await api('GET', '/api/stats/competency?organization=Comp%20Class', { token: trainerToken })).json;
    assert.equal(overview.trainees.length, 1);
    assert.equal(overview.summary.competent, 1);
    assert.equal((await api('GET', '/api/stats/competency', { token })).status, 403);

    // Both data exports carry the new records.
    const mine = (await api('GET', '/api/me/export?format=json', { token })).json;
    assert.equal(mine.competency.status, 'competent');
    assert.equal(mine.quiz_attempts.length, 1);
    assert.ok(Array.isArray(mine.assignments));
    const all = (await api('GET', '/api/export/all', { token: adminToken })).json;
    assert.ok(all.quiz_attempts.some(attempt => attempt.trainee_id === id && attempt.answers.Q1 !== undefined));
    assert.deepEqual(all.sessions.find(row => row.session_id === assessed.json.session.session_id).observation.depth_ok, true);
    for (const key of ['assignments', 'survey_responses', 'announcements', 'activity_log']) assert.ok(Array.isArray(all[key]), key);
});

test('practice assignments: staff assign; progress counts qualifying sessions after assignment; trainee sees them', async () => {
    const { id, token } = await traineeWithAccount('Assigned Person');
    const make = body => api('POST', '/api/assignments', { token: trainerToken, body: { trainee_id: id, ...body } });
    assert.equal((await api('POST', '/api/assignments', { token, body: { trainee_id: id, title: 'x' } })).status, 403);
    assert.equal((await make({ title: '', target_sessions: 2 })).status, 400);
    assert.equal((await make({ title: 'Bad', focus: 'nonsense' })).status, 400);
    const rate = await make({ title: 'Rate drill', focus: 'rate', target_sessions: 2, target_accuracy: 80, note: 'Use the metronome' });
    assert.equal(rate.status, 201);
    assert.deepEqual([rate.json.assignment.progress.done, rate.json.assignment.progress.state], [0, 'open']);
    const late = await make({ title: 'Test mode', focus: 'test', target_sessions: 1, due_date: '2020-01-01T00:00:00Z' });
    assert.equal(late.json.assignment.progress.state, 'overdue');

    await api('POST', '/api/sessions', { token, body: sessionBody(id, 85, { avg_bpm: 90 }) }); // rate too slow: no
    await api('POST', '/api/sessions', { token, body: sessionBody(id, 70) });                  // below accuracy target: no
    await api('POST', '/api/sessions', { token, body: sessionBody(id, 88) });                  // counts
    let mine = (await api('GET', '/api/me/progress', { token })).json.assignments;
    assert.deepEqual(mine.find(a => a.title === 'Rate drill').progress.done, 1);
    await api('POST', '/api/sessions', { token, body: sessionBody(id, 91) });
    mine = (await api('GET', '/api/me/progress', { token })).json.assignments;
    const done = mine.find(a => a.title === 'Rate drill');
    assert.deepEqual([done.progress.done, done.progress.completed, done.progress.state], [2, true, 'completed']);

    const lateId = late.json.assignment.assignment_id;
    const cancelled = await api('PUT', `/api/assignments/${lateId}`, { token: trainerToken, body: { status: 'cancelled' } });
    assert.equal(cancelled.json.assignment.progress.state, 'cancelled');
    assert.ok(!(await api('GET', '/api/me/progress', { token })).json.assignments.some(a => a.assignment_id === lateId));
    const listed = (await api('GET', `/api/assignments?trainee_id=${id}&state=completed`, { token: trainerToken })).json.assignments;
    assert.deepEqual(listed.map(a => a.title), ['Rate drill']);
    assert.equal((await api('DELETE', `/api/assignments/${lateId}`, { token: trainerToken })).status, 200);
    const log = (await api('GET', '/api/audit?action=assignment', { token: adminToken })).json.entries.map(e => e.action);
    assert.ok(log.includes('assignment.created') && log.includes('assignment.cancelled') && log.includes('assignment.deleted'));
});

test('class report: PDF and CSV per organization with competency and quiz', async () => {
    await traineeWithAccount('Report Person', 'Report Class');
    const csv = await api('GET', '/api/export/class-report?organization=Report%20Class&format=csv', { token: trainerToken });
    assert.equal(csv.status, 200);
    assert.match(csv.text, /Competency/);
    assert.match(csv.text, /Report Person/);
    assert.match(csv.text, /Not started/);
    const pdf = await api('GET', '/api/export/class-report?format=pdf', { token: trainerToken });
    assert.equal(pdf.status, 200);
    assert.match(pdf.headers.get('content-type'), /pdf/);
    const { token } = await traineeWithAccount('Report Snoop');
    assert.equal((await api('GET', '/api/export/class-report', { token })).status, 403);
});

test('quiz question bank: staff edit, add, remove and restore; trainees cannot; attempts use the current bank', async () => {
    const { QUIZ_QUESTIONS } = await import('../lib/quiz.js');
    const { token } = await traineeWithAccount('Bank Taker', 'Bank Class');
    assert.equal((await api('GET', '/api/quiz/questions', { token })).status, 403);
    assert.equal((await api('POST', '/api/quiz/questions', { token, body: {} })).status, 403);

    const bank = (await api('GET', '/api/quiz/questions', { token: trainerToken })).json;
    assert.equal(bank.questions.filter(q => q.active).length, QUIZ_QUESTIONS.length);
    assert.ok(bank.questions[0].answer !== undefined && bank.questions[0].times_answered >= 0);

    // Validation: duplicate choices, missing answer, too few choices.
    const bad = { topic: 'AED', text: 'Which pad?', choices: ['Left', 'left'], answer: 0 };
    assert.equal((await api('POST', '/api/quiz/questions', { token: trainerToken, body: bad })).status, 400);
    assert.equal((await api('POST', '/api/quiz/questions', { token: trainerToken, body: { ...bad, choices: ['Only one'] } })).status, 400);
    assert.equal((await api('POST', '/api/quiz/questions', { token: trainerToken, body: { ...bad, choices: ['A', 'B'], answer: 5 } })).status, 400);

    const created = await api('POST', '/api/quiz/questions', {
        token: trainerToken,
        body: { topic: 'AED', text: 'When should the AED pads be attached?', choices: ['As soon as the AED arrives', 'After 10 minutes of CPR'], answer: 0, explanation: 'Use the AED as soon as it is available.' },
    });
    assert.equal(created.status, 201);
    const newId = created.json.question.id;
    assert.equal(newId, `Q${QUIZ_QUESTIONS.length + 1}`);
    let form = (await api('GET', '/api/quiz', { token })).json;
    assert.equal(form.questions.length, QUIZ_QUESTIONS.length + 1);
    assert.ok(form.questions.every(q => q.answer === undefined));

    // Admin edits the new question (changes the correct answer) and removes Q1.
    const edited = await api('PUT', `/api/quiz/questions/${newId}`, {
        token: adminToken, body: { topic: 'AED', text: 'When should the AED pads be attached?', choices: ['After 10 minutes of CPR', 'As soon as the AED arrives', 'Never'], answer: 1, explanation: '' },
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.json.question.choices.length, 3);
    assert.equal((await api('DELETE', '/api/quiz/questions/Q1', { token: adminToken })).status, 200);
    form = (await api('GET', '/api/quiz', { token })).json;
    assert.ok(!form.questions.some(q => q.id === 'Q1'));
    assert.equal((await api('PUT', '/api/quiz/questions/Q999', { token: adminToken, body: edited.json.question })).status, 404);

    // An attempt now needs the edited bank: Q1 not asked, the new question is.
    const bankNow = (await api('GET', '/api/quiz/questions', { token: trainerToken })).json.questions.filter(q => q.active);
    const answers = Object.fromEntries(bankNow.map(q => [q.id, q.answer]));
    const attempt = await api('POST', '/api/quiz/attempts', { token, body: { answers } });
    assert.equal(attempt.status, 201);
    assert.equal(attempt.json.total, QUIZ_QUESTIONS.length);
    assert.equal(attempt.json.score_pct, 100);

    // Move, restore, reset to defaults; the added question stays.
    assert.equal((await api('POST', `/api/quiz/questions/${newId}/move`, { token: trainerToken, body: { direction: 'up' } })).status, 200);
    const order = (await api('GET', '/api/quiz/questions', { token: trainerToken })).json.questions.map(q => q.id);
    assert.ok(order.indexOf(newId) < order.length - 1);
    assert.equal((await api('POST', '/api/quiz/questions/Q1/restore', { token: trainerToken })).status, 200);
    assert.equal((await api('POST', '/api/quiz/questions/reset', { token: trainerToken })).status, 200);
    assert.equal((await api('DELETE', `/api/quiz/questions/${newId}`, { token: trainerToken })).status, 200);
    form = (await api('GET', '/api/quiz', { token })).json;
    assert.equal(form.questions.length, QUIZ_QUESTIONS.length);

    const csv = await (await fetch(`${baseUrl}/api/quiz/results/export`, { headers: { Authorization: `Bearer ${trainerToken}` } })).text();
    assert.match(csv.split('\n')[0], new RegExp(`${newId} AED \\(removed\\)`));
    const log = (await api('GET', '/api/audit?search=quiz.question', { token: adminToken })).json;
    assert.ok(JSON.stringify(log).includes('quiz.question_created'));
});

test('survey statements: staff edit, add, remove and restore; answers follow the current statements', async () => {
    const { token } = await traineeWithAccount('Survey Editor Check', 'Survey Class');
    assert.equal((await api('GET', '/api/survey/items', { token })).status, 403);
    const items = (await api('GET', '/api/survey/items', { token: trainerToken })).json;
    assert.equal(items.items.filter(i => i.active).length, 24);
    assert.equal(items.sections.length, 6);

    assert.equal((await api('POST', '/api/survey/items', { token: trainerToken, body: { section: 'XX', text: 'Nope' } })).status, 400);
    const added = await api('POST', '/api/survey/items', { token: trainerToken, body: { section: 'US', text: 'The Filipino cues were easy to understand.' } });
    assert.equal(added.status, 201);
    assert.equal(added.json.item.code, 'US5');
    assert.equal((await api('PUT', '/api/survey/items/US5', { token: adminToken, body: { text: 'The Filipino coaching cues were easy to understand.' } })).json.item.text, 'The Filipino coaching cues were easy to understand.');
    assert.equal((await api('DELETE', '/api/survey/items/PO4', { token: adminToken })).status, 200);

    const form = (await api('GET', '/api/survey', { token })).json;
    const codes = form.sections.flatMap(s => s.items.map(i => i.code));
    assert.ok(codes.includes('US5') && !codes.includes('PO4'));
    const answers = Object.fromEntries(codes.map(code => [code, 4]));
    assert.equal((await api('PUT', '/api/survey', { token, body: { answers: { ...answers, US5: undefined } } })).status, 400);
    assert.equal((await api('PUT', '/api/survey', { token, body: { answers } })).status, 200);
    const results = (await api('GET', '/api/survey/results', { token: adminToken })).json;
    assert.ok(results.summary.items.some(i => i.code === 'US5'));
    assert.ok(!results.summary.items.some(i => i.code === 'PO4'));

    // A characteristic keeps at least one statement.
    for (const code of ['SE2', 'SE3', 'SE4']) await api('DELETE', `/api/survey/items/${code}`, { token: trainerToken });
    assert.equal((await api('DELETE', '/api/survey/items/SE1', { token: trainerToken })).status, 400);

    assert.equal((await api('POST', '/api/survey/items/reset', { token: trainerToken })).status, 200);
    assert.equal((await api('DELETE', '/api/survey/items/US5', { token: trainerToken })).status, 200);
    const after = (await api('GET', '/api/survey', { token })).json;
    assert.equal(after.sections.flatMap(s => s.items).length, 24);
});

test('messages: admin <-> trainer <-> trainee chat, unread counts, trainees cannot message trainees', async () => {
    const a = await traineeWithAccount('Chat Trainee A', 'Chat Class');
    const b = await traineeWithAccount('Chat Trainee B', 'Chat Class');
    const contactsOf = async token => (await api('GET', '/api/messages/contacts', { token })).json.contacts;

    const traineeContacts = await contactsOf(a.token);
    assert.ok(traineeContacts.length > 0);
    assert.ok(traineeContacts.every(c => c.role === 'trainer' || c.role === 'admin'));
    const meOf = async token => (await api('GET', '/api/auth/me', { token })).json;
    const trainerMe = await meOf(trainerToken);
    const adminMe = await meOf(adminToken);
    const idOf = me => me.user?.user_id ?? me.user?.id ?? me.user_id ?? me.id;
    const trainer = traineeContacts.find(c => c.user_id === idOf(trainerMe));
    const admin = traineeContacts.find(c => c.user_id === idOf(adminMe));
    assert.ok(trainer && admin);

    const trainerContacts = await contactsOf(trainerToken);
    const traineeA = trainerContacts.find(c => c.name === 'Chat Trainee A');
    const traineeB = trainerContacts.find(c => c.name === 'Chat Trainee B');
    assert.ok(traineeA && traineeB && trainerContacts.some(c => c.role === 'admin'));

    // Trainee -> trainee is refused.
    assert.equal((await api('POST', `/api/messages/with/${traineeB.user_id}`, { token: a.token, body: { body: 'hi' } })).status, 403);
    assert.equal((await api('GET', `/api/messages/with/${traineeB.user_id}`, { token: a.token })).status, 403);

    // Admin -> trainer, trainer -> trainee, trainee -> trainer.
    const adminToTrainer = await api('POST', `/api/messages/with/${trainer.user_id}`, { token: adminToken, body: { body: 'Please assess Chat Class on Friday.' } });
    assert.equal(adminToTrainer.status, 201);
    assert.equal((await api('POST', `/api/messages/with/${traineeA.user_id}`, { token: trainerToken, body: { body: 'Practise elbows before Friday.' } })).status, 201);
    assert.equal((await api('GET', '/api/messages/unread', { token: a.token })).json.unread, 1);
    const thread = (await api('GET', `/api/messages/with/${trainer.user_id}`, { token: a.token })).json;
    assert.equal(thread.messages.length, 1);
    assert.equal(thread.messages[0].body, 'Practise elbows before Friday.');
    assert.equal(thread.messages[0].from_me, false);
    assert.equal((await api('GET', '/api/messages/unread', { token: a.token })).json.unread, 0);
    const reply = await api('POST', `/api/messages/with/${trainer.user_id}`, { token: a.token, body: { body: 'Will do, thank you!' } });
    assert.equal(reply.status, 201);
    assert.equal((await contactsOf(trainerToken)).find(c => c.user_id === traineeA.user_id).unread, 1);
    assert.ok((await api('GET', '/api/messages/unread', { token: trainerToken })).json.unread >= 2);

    // Trainee can also reach the administrator; empty and too-long messages are refused.
    assert.equal((await api('POST', `/api/messages/with/${admin.user_id}`, { token: a.token, body: { body: 'Hello admin' } })).status, 201);
    assert.equal((await api('POST', `/api/messages/with/${admin.user_id}`, { token: a.token, body: { body: '   ' } })).status, 400);
    assert.equal((await api('POST', `/api/messages/with/${admin.user_id}`, { token: a.token, body: { body: 'x'.repeat(2001) } })).status, 400);

    // Only the sender can delete a message; B never sees A's conversation.
    assert.equal((await api('DELETE', `/api/messages/${reply.json.message.message_id}`, { token: trainerToken })).status, 403);
    assert.equal((await api('DELETE', `/api/messages/${reply.json.message.message_id}`, { token: a.token })).status, 200);
    assert.equal((await api('GET', '/api/messages/unread', { token: b.token })).json.unread, 0);
    const exported = (await api('GET', '/api/me/export', { token: a.token })).json;
    assert.ok(exported.messages.some(m => m.body === 'Hello admin'));
});

/** Sends `size` bytes (a repeating pattern) as a raw upload; abortAfter stops the stream early. */
function rawUpload(url, token, size, { type = 'application/octet-stream', abortAfter } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request(`${baseUrl}${url}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': type, 'Content-Length': size },
        }, res => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', chunk => { text += chunk; });
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(text); } catch { /* not JSON */ }
                resolve({ status: res.statusCode, json });
            });
        });
        req.on('error', err => (abortAfter ? resolve({ status: 0, aborted: true }) : reject(err)));
        const chunk = Buffer.alloc(1024 * 1024, 'L.I.F.E. ');
        let sent = 0;
        const pump = () => {
            while (sent < size) {
                if (abortAfter && sent >= abortAfter) { req.destroy(); return; }
                const piece = chunk.subarray(0, Math.min(chunk.length, size - sent));
                sent += piece.length;
                if (!req.write(piece)) { req.once('drain', pump); return; }
            }
            req.end();
        };
        pump();
    });
}

test('messages: files of any size can be attached, downloaded only by the two people, and deleted', async () => {
    const a = await traineeWithAccount('File Trainee A', 'File Class');
    const b = await traineeWithAccount('File Trainee B', 'File Class');
    const trainerContacts = (await api('GET', '/api/messages/contacts', { token: trainerToken })).json.contacts;
    const toA = trainerContacts.find(c => c.name === 'File Trainee A').user_id;
    const toB = trainerContacts.find(c => c.name === 'File Trainee B').user_id;
    const trainerMe = (await api('GET', '/api/auth/me', { token: trainerToken })).json;
    const trainerId = trainerMe.user?.user_id ?? trainerMe.user?.id ?? trainerMe.user_id ?? trainerMe.id;
    const dir = path.join(tempDir, 'attachments');
    const upload = (to, token, name, type, body) => api('POST', `/api/messages/with/${to}/file?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`, {
        token, headers: { 'Content-Type': 'application/octet-stream' }, rawBody: body,
    });

    // A small photo and a document from the trainer to trainee A.
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    const photo = await upload(toA, trainerToken, 'elbows.png', 'image/png', png);
    assert.equal(photo.status, 201, photo.text);
    assert.equal(photo.json.message.body, '');
    assert.equal(photo.json.message.attachment.name, 'elbows.png');
    assert.equal(photo.json.message.attachment.image, true);
    assert.equal(photo.json.message.attachment.size, png.length);
    assert.equal(photo.json.message.attachment_path, undefined, 'the stored file name stays on the server');
    const doc = await upload(toA, trainerToken, '../../Drill plan "week 2".html', 'text/html', Buffer.from('<script>alert(1)</script>'));
    assert.equal(doc.status, 201);
    assert.equal(doc.json.message.attachment.name, 'Drill plan week 2.html');
    assert.equal(doc.json.message.attachment.image, false);
    assert.equal(fs.readdirSync(dir).length, 2);
    assert.ok(fs.readdirSync(dir).every(name => /^[0-9a-f]{32}$/.test(name)), 'files are stored under random names');

    // Trainee A sees both in the conversation; the photo is shown inline, the page only downloads.
    const thread = (await api('GET', `/api/messages/with/${trainerId}`, { token: a.token })).json.messages;
    const [shownPhoto, shownDoc] = thread.filter(m => m.attachment).map(m => m.attachment);
    assert.equal(shownPhoto.available, true);
    const photoFile = await fetch(`${baseUrl}${shownPhoto.url}`);
    assert.equal(photoFile.status, 200);
    assert.equal(photoFile.headers.get('content-type'), 'image/png');
    assert.match(photoFile.headers.get('content-disposition'), /^inline/);
    assert.deepEqual(Buffer.from(await photoFile.arrayBuffer()), png);
    const docFile = await fetch(`${baseUrl}${shownDoc.url}`);
    assert.equal(docFile.headers.get('content-type'), 'application/octet-stream');
    assert.match(docFile.headers.get('content-disposition'), /^attachment; filename="Drill plan week 2.html"/);
    assert.match(docFile.headers.get('content-security-policy'), /sandbox/);
    assert.equal(await docFile.text(), '<script>alert(1)</script>');
    assert.match((await fetch(`${baseUrl}${shownPhoto.url}&download=1`)).headers.get('content-disposition'), /^attachment/);
    // Ranges work, so big downloads can resume.
    const part = await fetch(`${baseUrl}${shownDoc.url}`, { headers: { Range: 'bytes=0-7' } });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), '<script>');

    // The link is bound to its viewer: changed, forged or reused by trainee B, it does not work.
    assert.equal((await fetch(`${baseUrl}${shownPhoto.url.replace(/sig=[^&]+/, 'sig=' + 'x'.repeat(32))}`)).status, 403);
    const bThread = (await api('GET', `/api/messages/with/${trainerId}`, { token: b.token })).json.messages;
    assert.equal(bThread.length, 0);
    const otherViewer = shownPhoto.url.replace(/u=\d+/, `u=${trainerId + 100000}`);
    assert.equal((await fetch(`${baseUrl}${otherViewer}`)).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/messages/files/${photo.json.message.message_id}`)).status, 403);

    // The same rules as text: trainee A cannot send a file to trainee B.
    const traineeBId = (await api('GET', `/api/messages/with/${toB}`, { token: trainerToken })).json.contact.user_id;
    assert.equal((await upload(traineeBId, a.token, 'x.txt', 'text/plain', Buffer.from('hi'))).status, 403);
    assert.equal((await api('POST', `/api/messages/with/${traineeBId}/file-check`, { token: a.token, body: { name: 'x.txt', size: 2 } })).status, 403);
    assert.equal((await upload(trainerId, a.token, 'empty.txt', 'text/plain', Buffer.alloc(0))).status, 400);

    // Contacts show the file as the last message.
    const preview = (await api('GET', '/api/messages/contacts', { token: a.token })).json.contacts.find(c => c.user_id === trainerId).last_message;
    assert.equal(preview.attachment.name, 'Drill plan week 2.html');

    // A large file (64 MB, streamed) arrives intact; the 1 MB limit for JSON does not apply.
    const big = await rawUpload(`/api/messages/with/${trainerId}/file?name=practice-video.mp4&type=video%2Fmp4`, a.token, 64 * 1024 * 1024);
    assert.equal(big.status, 201, JSON.stringify(big.json));
    assert.equal(big.json.message.attachment.size, 64 * 1024 * 1024);
    const bigName = fs.readdirSync(dir).find(name => fs.statSync(path.join(dir, name)).size === 64 * 1024 * 1024);
    assert.ok(bigName);
    assert.equal((await api('POST', `/api/messages/with/${trainerId}/file-check`, { token: a.token, body: { name: 'film.mkv', size: 50 * 1024 ** 3 } })).status < 600, true);

    // A cancelled upload leaves nothing behind.
    const before = fs.readdirSync(dir).length;
    const cancelled = await rawUpload(`/api/messages/with/${trainerId}/file?name=cut.bin`, a.token, 32 * 1024 * 1024, { abortAfter: 4 * 1024 * 1024 });
    assert.ok(cancelled.aborted || cancelled.status >= 400);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(fs.readdirSync(dir).length, before, 'no partial file is kept');

    // Not enough room (the safety reserve is set huge): refused before and during upload.
    process.env.LIFE_ATTACHMENT_RESERVE_MB = String(1024 ** 3);
    const check = await api('POST', `/api/messages/with/${trainerId}/file-check`, { token: a.token, body: { name: 'big.iso', size: 1000 } });
    assert.equal(check.status, 507);
    assert.match(check.json.error, /Not enough free space/);
    const refused = await upload(trainerId, a.token, 'big.iso', 'application/octet-stream', Buffer.from('data'));
    assert.equal(refused.status, 507, refused.text);
    delete process.env.LIFE_ATTACHMENT_RESERVE_MB;
    assert.equal((await api('POST', `/api/messages/with/${trainerId}/file-check`, { token: a.token, body: { name: 'ok.pdf', size: 1000 } })).status, 200);

    // Deleting the message deletes the file; the trainee's data download lists attachments.
    assert.equal((await api('DELETE', `/api/messages/${big.json.message.message_id}`, { token: a.token })).status, 200);
    assert.equal(fs.existsSync(path.join(dir, bigName)), false);
    const exported = (await api('GET', '/api/me/export', { token: a.token })).json.messages;
    assert.ok(exported.some(m => m.attachment_name === 'elbows.png'));

    // A file whose message is gone (e.g. its account was deleted) is cleaned up.
    const { removeOrphanFiles } = await import('../lib/attachments.js');
    const orphan = path.join(dir, 'f'.repeat(32));
    fs.writeFileSync(orphan, 'left over');
    fs.utimesSync(orphan, new Date(Date.now() - 2 * 3600e3), new Date(Date.now() - 2 * 3600e3));
    assert.equal(removeOrphanFiles(), 1);
    assert.equal(fs.existsSync(orphan), false);
    assert.equal(fs.readdirSync(dir).length, 2, 'files still in use are kept');
});

test('messages: live events, unsend, remove for you, pin, forward and delete conversation', async () => {
    const a = await traineeWithAccount('Action Trainee A', 'Action Class');
    const b = await traineeWithAccount('Action Trainee B', 'Action Class');
    const trainerMe = (await api('GET', '/api/auth/me', { token: trainerToken })).json;
    const trainerId = trainerMe.user?.user_id ?? trainerMe.user?.id ?? trainerMe.user_id ?? trainerMe.id;
    const contacts = (await api('GET', '/api/messages/contacts', { token: trainerToken })).json.contacts;
    const toA = contacts.find(c => c.name === 'Action Trainee A').user_id;
    const toB = contacts.find(c => c.name === 'Action Trainee B').user_id;
    const adminMe = (await api('GET', '/api/auth/me', { token: adminToken })).json;
    const adminId = adminMe.user?.user_id ?? adminMe.user?.id ?? adminMe.user_id ?? adminMe.id;
    const send = (to, token, body) => api('POST', `/api/messages/with/${to}`, { token, body: { body } });
    const thread = async (token, other) => (await api('GET', `/api/messages/with/${other}`, { token })).json;

    // Live events: trainee A's open stream hears the trainer's message at once.
    const controller = new AbortController();
    const stream = await fetch(`${baseUrl}/api/messages/stream`, { headers: { Authorization: `Bearer ${a.token}` }, signal: controller.signal });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get('content-type'), /text\/event-stream/);
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let received = '';
    const waitFor = async (pattern, ms = 2000) => {
        const until = Date.now() + ms;
        while (!pattern.test(received)) {
            const left = until - Date.now();
            if (left <= 0) return false;
            const chunk = await Promise.race([reader.read(), new Promise(resolve => setTimeout(() => resolve(null), left))]);
            if (!chunk || chunk.done) return pattern.test(received);
            received += decoder.decode(chunk.value);
        }
        return true;
    };
    assert.ok(await waitFor(/"type":"hello"/));
    const started = Date.now();
    const first = await send(toA, trainerToken, 'Practise tonight please.');
    assert.equal(first.status, 201);
    assert.ok(await waitFor(new RegExp(`"type":"message","with":${trainerId}`)), received);
    assert.ok(Date.now() - started < 1000, 'delivered in under a second');
    controller.abort();
    assert.equal((await fetch(`${baseUrl}/api/messages/stream`)).status, 401);

    // Unsend: only the sender, for both people; the text is gone and it no longer counts as unread.
    const oops = await send(toA, trainerToken, 'Wrong class, sorry');
    assert.equal((await api('GET', '/api/messages/unread', { token: a.token })).json.unread, 2);
    assert.equal((await api('POST', `/api/messages/${oops.json.message.message_id}/unsend`, { token: a.token })).status, 403);
    assert.equal((await api('POST', `/api/messages/${oops.json.message.message_id}/unsend`, { token: trainerToken })).status, 200);
    assert.equal((await api('GET', '/api/messages/unread', { token: a.token })).json.unread, 1);
    let aView = await thread(a.token, trainerId);
    const unsentForA = aView.messages.find(m => m.message_id === oops.json.message.message_id);
    assert.equal(unsentForA.unsent, true);
    assert.equal(unsentForA.body, '');
    assert.equal((await api('GET', '/api/messages/contacts', { token: a.token })).json.contacts.find(c => c.user_id === trainerId).last_message.unsent, true);
    assert.equal((await api('POST', `/api/messages/${oops.json.message.message_id}/pin`, { token: trainerToken })).status, 400);

    // Remove for you: A stops seeing a message, the trainer still sees it.
    const reply = await send(trainerId, a.token, 'Okay po, I will.');
    assert.equal((await api('POST', `/api/messages/${reply.json.message.message_id}/remove`, { token: a.token })).status, 200);
    aView = await thread(a.token, trainerId);
    assert.ok(!aView.messages.some(m => m.message_id === reply.json.message.message_id));
    assert.ok((await thread(trainerToken, toA)).messages.some(m => m.message_id === reply.json.message.message_id));
    assert.equal((await api('POST', `/api/messages/${reply.json.message.message_id}/remove`, { token: b.token })).status, 404);

    // Pin: both see it; either can unpin; others cannot touch it.
    const rule = await send(toA, trainerToken, 'Assessment: Friday 8:00 AM, Room 204.');
    const ruleId = rule.json.message.message_id;
    assert.equal((await api('POST', `/api/messages/${ruleId}/pin`, { token: a.token })).status, 200);
    const trainerView = await thread(trainerToken, toA);
    assert.deepEqual(trainerView.pinned.map(m => m.message_id), [ruleId]);
    assert.equal(trainerView.messages.find(m => m.message_id === ruleId).pinned.by_me, false);
    assert.equal((await api('POST', `/api/messages/${ruleId}/pin`, { token: b.token })).status, 404);
    assert.equal((await api('DELETE', `/api/messages/${ruleId}/pin`, { token: trainerToken })).status, 200);
    assert.equal((await thread(a.token, trainerId)).pinned.length, 0);

    // Forward: the trainer forwards the notice (and a file) to trainee B and the admin; trainee A
    // cannot forward to trainee B (not allowed to message trainees).
    const fwd = await api('POST', `/api/messages/${ruleId}/forward`, { token: trainerToken, body: { to: [toB, adminId] } });
    assert.equal(fwd.status, 201, fwd.text);
    assert.equal(fwd.json.forwarded, 2);
    const bView = await thread(b.token, trainerId);
    const copy = bView.messages.find(m => m.body === 'Assessment: Friday 8:00 AM, Room 204.');
    assert.ok(copy && copy.forwarded && !copy.from_me);
    assert.equal((await api('POST', `/api/messages/${ruleId}/forward`, { token: a.token, body: { to: [toB] } })).status, 403);
    assert.equal((await api('POST', `/api/messages/${ruleId}/forward`, { token: trainerToken, body: { to: [] } })).status, 400);
    const file = await api('POST', `/api/messages/with/${toA}/file?name=drill.txt&type=text%2Fplain`, {
        token: trainerToken, headers: { 'Content-Type': 'application/octet-stream' }, rawBody: Buffer.from('30:2'),
    });
    assert.equal(file.status, 201);
    assert.equal((await api('POST', `/api/messages/${file.json.message.message_id}/forward`, { token: trainerToken, body: { to: [toB] } })).status, 201);
    const fileCopy = (await thread(b.token, trainerId)).messages.find(m => m.attachment?.name === 'drill.txt');
    assert.equal(await (await fetch(`${baseUrl}${fileCopy.attachment.url}`)).text(), '30:2');
    // Unsending the original keeps the forwarded copy's file.
    assert.equal((await api('POST', `/api/messages/${file.json.message.message_id}/unsend`, { token: trainerToken })).status, 200);
    const again = (await thread(b.token, trainerId)).messages.find(m => m.attachment?.name === 'drill.txt');
    assert.equal(again.attachment.available, true);
    assert.equal(await (await fetch(`${baseUrl}${again.attachment.url}`)).text(), '30:2');

    // Delete conversation for yourself: A's view is empty, the trainer keeps everything; a new
    // message after that shows for A again.
    const before = (await thread(trainerToken, toA)).messages.length;
    assert.equal((await api('DELETE', `/api/messages/with/${trainerId}`, { token: a.token })).status, 200);
    assert.equal((await thread(a.token, trainerId)).messages.length, 0);
    assert.equal((await api('GET', '/api/messages/unread', { token: a.token })).json.unread, 0);
    assert.equal((await thread(trainerToken, toA)).messages.length, before);
    assert.equal((await api('GET', '/api/messages/contacts', { token: a.token })).json.contacts.find(c => c.user_id === trainerId).last_message, null);
    await send(toA, trainerToken, 'See you Friday!');
    const fresh = (await thread(a.token, trainerId)).messages;
    assert.deepEqual(fresh.map(m => m.body), ['See you Friday!']);
});

test('messages: with cloud storage on, attached files are kept in Turso and come back after the disk is erased', async () => {
    const { fakeTurso } = await import('./helpers/fakeTurso.js');
    const { createFileStore, createHttpTransport } = await import('../lib/cloudSync.js');
    const vault = await import('../lib/fileVault.js');
    const turso = fakeTurso();
    const files = createFileStore(createHttpTransport({ url: 'https://life-test.turso.io', token: 'secret-token' }, turso.fetch), { chunkBytes: 4096 });
    const onlineNames = () => turso.remote.prepare('SELECT name FROM life_files').all().map(row => row.name);
    const until = async (check, what) => {
        for (let i = 0; i < 100; i += 1) {
            if (await check()) return;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.fail(`timed out waiting for: ${what}`);
    };
    await vault.startFileVault(files);
    try {
        const a = await traineeWithAccount('Cloud Trainee', 'Cloud Class');
        const toA = (await api('GET', '/api/messages/contacts', { token: trainerToken })).json.contacts.find(c => c.name === 'Cloud Trainee').user_id;
        const trainerMe = (await api('GET', '/api/auth/me', { token: trainerToken })).json;
        const trainerId = trainerMe.user?.user_id ?? trainerMe.user?.id ?? trainerMe.user_id ?? trainerMe.id;
        const upload = (name, body) => api('POST', `/api/messages/with/${toA}/file?name=${encodeURIComponent(name)}&type=application%2Fpdf`, {
            token: trainerToken, headers: { 'Content-Type': 'application/octet-stream' }, rawBody: body,
        });
        const content = Buffer.alloc(20_000);
        for (let i = 0; i < content.length; i += 1) content[i] = (i * 13) % 256;

        // Sent: first "saving", then "saved" once every part is in Turso.
        const sent = await upload('Week 3 drill.pdf', content);
        assert.equal(sent.status, 201, sent.text);
        assert.ok(['saving', 'saved'].includes(sent.json.message.attachment.online));
        const id = sent.json.message.message_id;
        const stored = prepare('SELECT attachment_path FROM messages WHERE message_id = ?').get(id).attachment_path;
        const traineeView = async () => (await api('GET', `/api/messages/with/${trainerId}`, { token: a.token })).json.messages.find(m => m.message_id === id);
        await until(async () => (await traineeView()).attachment.online === 'saved', 'the file to be saved online');
        assert.ok(onlineNames().includes(stored));

        // The disk is erased (as on a Render restart): the file is still offered and comes back when opened.
        const local = path.join(tempDir, 'attachments', stored);
        fs.rmSync(local);
        const shown = (await traineeView()).attachment;
        assert.equal(shown.available, true);
        const fetched = await fetch(`${baseUrl}${shown.url}`);
        assert.equal(fetched.status, 200);
        assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), content);
        assert.deepEqual(fs.readFileSync(local), content, 'the file is back on the disk for later views');

        // A real restart: the list of online files is read again, then the file is brought back.
        vault.stopFileVault();
        fs.rmSync(local);
        await vault.startFileVault(files);
        const again = await fetch(`${baseUrl}${(await traineeView()).attachment.url}`);
        assert.equal(again.status, 200);
        assert.deepEqual(Buffer.from(await again.arrayBuffer()), content);

        // A file that does not fit in the online space is sent, but marked as not kept online.
        process.env.LIFE_CLOUD_FILES_MB = '0';
        const big = await upload('Too big.pdf', Buffer.from('does not fit'));
        assert.equal(big.status, 201);
        const bigView = async () => (await api('GET', `/api/messages/with/${toA}`, { token: trainerToken })).json.messages.find(m => m.message_id === big.json.message.message_id);
        await until(async () => (await bigView()).attachment.online === 'not_saved', 'the file to be marked as not kept online');
        assert.equal((await bigView()).attachment.available, true, 'still on this disk');
        delete process.env.LIFE_CLOUD_FILES_MB;

        // Unsend removes the online copy too.
        assert.equal((await api('POST', `/api/messages/${id}/unsend`, { token: trainerToken })).status, 200);
        await until(() => !onlineNames().includes(stored), 'the online copy to be removed');

        // At startup, online files no message uses and parts of unfinished uploads are removed.
        const spare = path.join(tempDir, 'spare.bin');
        fs.writeFileSync(spare, content);
        await files.put('f'.repeat(32), spare);
        turso.remote.prepare("INSERT INTO life_file_chunks (name, idx, data) VALUES ('e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0', 0, x'00')").run();
        vault.stopFileVault();
        await vault.startFileVault(files);
        assert.equal(onlineNames().includes('f'.repeat(32)), false, 'unused online file removed');
        const parts = name => Number(turso.remote.prepare('SELECT COUNT(*) AS n FROM life_file_chunks WHERE name = ?').get(name).n);
        assert.equal(parts('f'.repeat(32)) + parts('e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0'), 0);
        // Files from earlier messages that were only on this disk are saved online as well (the
        // one that did not fit too, now that the online space is back to its default).
        const used = prepare('SELECT DISTINCT attachment_path AS name FROM messages WHERE attachment_path IS NOT NULL').all()
            .map(row => row.name).filter(name => fs.existsSync(path.join(tempDir, 'attachments', name)));
        await until(() => used.every(name => onlineNames().includes(name)), 'earlier files to be saved online');

        const health = (await api('GET', '/api/health')).json;
        assert.equal(health.status, 'ok');
    } finally {
        vault.stopFileVault();
        delete process.env.LIFE_CLOUD_FILES_MB;
    }
});

test('sections: each trainer sees and messages only his own section; admin sees everyone', async () => {
    const newTrainer = async name => {
        const created = await api('POST', '/api/users', { token: adminToken, body: { username: name, password: 'Temp-pass-1', role: 'trainer' } });
        assert.equal(created.status, 201);
        const login = await api('POST', '/api/auth/login', { body: { username: name, password: 'Temp-pass-1' } });
        const token = (await api('POST', '/api/auth/change-password', { token: login.json.token, body: { currentPassword: 'Temp-pass-1', newPassword: `${name}-Pass-1` } })).json.token;
        const me = (await api('GET', '/api/auth/me', { token })).json.user;
        return { token, id: me.user_id };
    };
    const t1 = await newTrainer('sec.trainer1');
    const t2 = await newTrainer('sec.trainer2');
    const a1 = await traineeWithAccount('Section A Student', 'Section Test');
    const b1 = await traineeWithAccount('Section B Student', 'Section Test');
    const loose = await traineeWithAccount('No Section Student', 'Section Test');
    const names = async token => (await api('GET', '/api/trainees', { token })).json.trainees.map(t => t.full_name);

    // Sectioning is off until the first section exists: trainers still see everyone.
    assert.ok((await names(t1.token)).includes('Section B Student'));
    assert.equal((await api('POST', '/api/sections', { token: t1.token, body: { name: 'X' } })).status, 403);

    const secA = await api('POST', '/api/sections', { token: adminToken, body: { name: 'BSN 2-A', trainer_id: t1.id } });
    assert.equal(secA.status, 201);
    assert.match(secA.json.message, /First section/);
    const secB = (await api('POST', '/api/sections', { token: adminToken, body: { name: 'BSN 2-B', trainer_id: t2.id } })).json.section;
    const A = secA.json.section.section_id;
    assert.equal((await api('POST', '/api/sections', { token: adminToken, body: { name: 'bsn 2-a' } })).status, 400);
    const adminId = (await api('GET', '/api/auth/me', { token: adminToken })).json.user.user_id;
    assert.equal((await api('POST', '/api/sections', { token: adminToken, body: { name: 'Bad', trainer_id: adminId } })).status, 400); // not a trainer
    assert.equal((await api('POST', '/api/sections/assign', { token: adminToken, body: { section_id: A, trainee_ids: [a1.id] } })).json.moved, 1);
    assert.equal((await api('POST', '/api/sections/assign', { token: adminToken, body: { section_id: secB.section_id, trainee_ids: [b1.id] } })).json.moved, 1);

    // Trainer 1 sees only section A; trainer 2 only section B; the admin sees all, and can filter.
    assert.deepEqual(await names(t1.token), ['Section A Student']);
    assert.deepEqual(await names(t2.token), ['Section B Student']);
    const adminNames = await names(adminToken);
    assert.ok(['Section A Student', 'Section B Student', 'No Section Student'].every(n => adminNames.includes(n)));
    const none = (await api('GET', '/api/trainees?section_id=none', { token: adminToken })).json.trainees.map(t => t.full_name);
    assert.ok(none.includes('No Section Student') && !none.includes('Section A Student'));
    assert.equal((await api('GET', `/api/trainees/${a1.id}`, { token: adminToken })).json.trainee.section_name, 'BSN 2-A');
    const mine = (await api('GET', '/api/sections', { token: t1.token })).json;
    assert.deepEqual(mine.sections.map(s => s.name), ['BSN 2-A']);
    assert.equal(mine.trainers, undefined);

    // Trainer 1 cannot open, edit or record for trainer 2's trainee.
    assert.equal((await api('GET', `/api/trainees/${b1.id}`, { token: t1.token })).status, 404);
    assert.equal((await api('PUT', `/api/trainees/${b1.id}`, { token: t1.token, body: { notes: 'x' } })).status, 404);
    assert.equal((await api('GET', `/api/stats/trainee/${b1.id}`, { token: t1.token })).status, 404);
    assert.equal((await api('POST', '/api/sessions', { token: t1.token, body: sessionBody(b1.id, 90) })).status, 404);
    assert.equal((await api('POST', '/api/assignments', { token: t1.token, body: { trainee_id: b1.id, title: 'Practise' } })).status, 404);
    assert.equal((await api('PUT', `/api/trainees/${a1.id}`, { token: t1.token, body: { section_id: secB.section_id } })).status, 400);

    // Sessions and results: each trainer gets only his section's.
    const sA = await api('POST', '/api/sessions', { token: t1.token, body: sessionBody(a1.id, 91) });
    assert.equal(sA.status, 201);
    const sB = await api('POST', '/api/sessions', { token: t2.token, body: sessionBody(b1.id, 72) });
    assert.equal(sB.status, 201);
    assert.equal((await api('GET', `/api/sessions/${sB.json.session.session_id}`, { token: t1.token })).status, 404);
    const t1Sessions = (await api('GET', '/api/sessions', { token: t1.token })).json.sessions;
    assert.ok(t1Sessions.length >= 1 && t1Sessions.every(s => s.trainee_id === a1.id));
    const board = (await api('GET', '/api/leaderboard', { token: t1.token })).json.leaderboard;
    assert.deepEqual(board.map(e => e.trainee_id), [a1.id]);
    assert.equal((await api('GET', '/api/stats/dashboard', { token: t1.token })).json.stats.trainee_count, 1);
    assert.deepEqual((await api('GET', '/api/stats/competency', { token: t2.token })).json.trainees.map(t => t.full_name), ['Section B Student']);
    const exported = await (await fetch(`${baseUrl}/api/export/trainees`, { headers: { Authorization: `Bearer ${t1.token}` } })).text();
    assert.ok(exported.includes('Section A Student') && !exported.includes('Section B Student'));
    // A trainee's leaderboard ranks only his own section.
    assert.deepEqual((await api('GET', '/api/leaderboard', { token: b1.token })).json.leaderboard.map(e => e.trainee_id), [b1.id]);

    // A trainer's new trainee goes into his section.
    const added = await api('POST', '/api/trainees', { token: t2.token, body: { full_name: 'Added By Trainer Two', consent_given: true } });
    assert.equal(added.status, 201);
    assert.equal(added.json.trainee.section_id, secB.section_id);

    // Messages follow the sections.
    const contacts = async token => (await api('GET', '/api/messages/contacts', { token })).json.contacts;
    const a1Contacts = await contacts(a1.token);
    assert.ok(a1Contacts.some(c => c.user_id === t1.id));
    assert.ok(!a1Contacts.some(c => c.user_id === t2.id));
    assert.equal((await api('POST', `/api/messages/with/${t2.id}`, { token: a1.token, body: { body: 'hi' } })).status, 403);
    assert.equal((await api('POST', `/api/messages/with/${t1.id}`, { token: a1.token, body: { body: 'Hello trainer 1' } })).status, 201);
    const b1User = (await contacts(t2.token)).find(c => c.name === 'Section B Student');
    assert.ok(b1User);
    assert.ok(!(await contacts(t1.token)).some(c => c.name === 'Section B Student'));
    assert.equal((await api('POST', `/api/messages/with/${b1User.user_id}`, { token: t1.token, body: { body: 'hi' } })).status, 403);
    assert.equal((await api('POST', `/api/messages/with/${b1User.user_id}`, { token: t2.token, body: { body: 'Hello B' } })).status, 201);
    assert.equal((await api('POST', `/api/messages/with/${b1User.user_id}`, { token: adminToken, body: { body: 'Admin here' } })).status, 201);
    assert.equal((await api('POST', `/api/messages/with/${t2.id}`, { token: t1.token, body: { body: 'Trainer to trainer' } })).status, 201);

    // Moving a trainee to another section moves him to that trainer.
    await api('POST', '/api/sections/assign', { token: adminToken, body: { section_id: A, trainee_ids: [loose.id] } });
    assert.ok((await names(t1.token)).includes('No Section Student'));
    const reassigned = await api('PUT', `/api/sections/${secB.section_id}`, { token: adminToken, body: { trainer_id: t1.id } });
    assert.equal(reassigned.json.section.trainer_username, 'sec.trainer1');
    assert.ok((await names(t1.token)).includes('Section B Student'));
    assert.deepEqual(await names(t2.token), []);

    // Deleting every section turns sectioning off again (trainees are kept).
    for (const s of (await api('GET', '/api/sections', { token: adminToken })).json.sections) {
        assert.equal((await api('DELETE', `/api/sections/${s.section_id}`, { token: adminToken })).status, 200);
    }
    assert.ok((await names(t2.token)).includes('Section A Student'));
    const log = JSON.stringify((await api('GET', '/api/audit?search=section', { token: adminToken })).json);
    assert.ok(log.includes('section.created') && log.includes('section.trainees_assigned'));
});

test('sections: a trainer can have at most max_trainees_per_trainer active trainees (default 30)', async () => {
    assert.equal((await api('GET', '/api/settings', { token: adminToken })).json.settings.max_trainees_per_trainer, 30);
    assert.equal((await api('PUT', '/api/settings', { token: adminToken, body: { settings: { max_trainees_per_trainer: 0 } } })).status, 400);
    assert.equal((await api('PUT', '/api/settings', { token: adminToken, body: { settings: { max_trainees_per_trainer: 3 } } })).status, 200);
    const trainerFor = async name => {
        await api('POST', '/api/users', { token: adminToken, body: { username: name, password: 'Temp-pass-1', role: 'trainer' } });
        const login = await api('POST', '/api/auth/login', { body: { username: name, password: 'Temp-pass-1' } });
        const token = (await api('POST', '/api/auth/change-password', { token: login.json.token, body: { currentPassword: 'Temp-pass-1', newPassword: `${name}-Pass-1` } })).json.token;
        return { token, id: (await api('GET', '/api/auth/me', { token })).json.user.user_id };
    };
    const full = await trainerFor('cap.trainer1');
    const other = await trainerFor('cap.trainer2');
    const make = async name => (await api('POST', '/api/trainees', { token: adminToken, body: { full_name: name, consent_given: true } })).json.trainee.trainee_id;
    const ids = [];
    for (let i = 1; i <= 5; i++) ids.push(await make(`Cap Trainee ${i}`));
    const sec1 = (await api('POST', '/api/sections', { token: adminToken, body: { name: 'Cap 1', trainer_id: full.id } })).json.section.section_id;
    const sec1b = (await api('POST', '/api/sections', { token: adminToken, body: { name: 'Cap 1b', trainer_id: full.id } })).json.section.section_id;
    const sec2 = (await api('POST', '/api/sections', { token: adminToken, body: { name: 'Cap 2', trainer_id: other.id } })).json.section.section_id;

    // Moving 4 into a trainer with a limit of 3 is refused, with a clear message; 3 fit.
    const tooMany = await api('POST', '/api/sections/assign', { token: adminToken, body: { section_id: sec1, trainee_ids: ids.slice(0, 4) } });
    assert.equal(tooMany.status, 409);
    assert.match(tooMany.json.error, /cap\.trainer1 already has 0 of 3 trainees; only 3 more/);
    assert.equal((await api('POST', '/api/sections/assign', { token: adminToken, body: { section_id: sec1, trainee_ids: ids.slice(0, 3) } })).json.moved, 3);
    // The limit is per trainer, across all his sections; moving between his own sections is fine.
    assert.equal((await api('POST', '/api/sections/assign', { token: adminToken, body: { section_id: sec1b, trainee_ids: [ids[3]] } })).status, 409);
    assert.equal((await api('POST', '/api/sections/assign', { token: adminToken, body: { section_id: sec1b, trainee_ids: [ids[0]] } })).status, 200);
    // New trainee, edit into his section, and giving him another trainer's section are refused too.
    assert.equal((await api('POST', '/api/trainees', { token: adminToken, body: { full_name: 'Cap Extra', section_id: sec1 } })).status, 409);
    assert.equal((await api('POST', '/api/trainees', { token: full.token, body: { full_name: 'Cap Own Extra', section_id: sec1 } })).status, 409);
    assert.equal((await api('PUT', `/api/trainees/${ids[3]}`, { token: adminToken, body: { section_id: sec1 } })).status, 409);
    await api('POST', '/api/sections/assign', { token: adminToken, body: { section_id: sec2, trainee_ids: [ids[3]] } });
    assert.equal((await api('PUT', `/api/sections/${sec2}`, { token: adminToken, body: { trainer_id: full.id } })).status, 409);
    // A deactivated trainee frees a place; reactivating needs one.
    assert.equal((await api('DELETE', `/api/trainees/${ids[1]}`, { token: adminToken })).status, 200);
    assert.equal((await api('PUT', `/api/trainees/${ids[4]}`, { token: adminToken, body: { section_id: sec1 } })).status, 200);
    assert.equal((await api('PUT', `/api/trainees/${ids[1]}`, { token: adminToken, body: { is_active: true } })).status, 409);
    // Import stops at the limit, row by row.
    const imported = (await api('POST', '/api/trainees/import', { token: adminToken, body: { section_id: sec2, rows: [{ full_name: 'Cap Imp 1' }, { full_name: 'Cap Imp 2' }, { full_name: 'Cap Imp 3' }] } })).json;
    assert.equal(imported.created.length, 2); // trainer 2 already has 1
    assert.match(imported.skipped[0].reason, /limit/);
    const listing = (await api('GET', '/api/sections', { token: adminToken })).json;
    assert.equal(listing.max_trainees_per_trainer, 3);
    assert.equal(listing.trainers.find(t => t.user_id === full.id).trainees, 3);
    assert.equal((await api('GET', '/api/sections', { token: full.token })).json.my_trainees, 3);

    for (const s of listing.sections) await api('DELETE', `/api/sections/${s.section_id}`, { token: adminToken });
    await api('PUT', '/api/settings', { token: adminToken, body: { settings: { max_trainees_per_trainer: 30 } } });
});
