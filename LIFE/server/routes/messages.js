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
 *   POST   /api/messages/with/:userId/file-check   { name, size } -> may this file be sent? (no upload)
 *   POST   /api/messages/with/:userId/file?name=&type=   the file itself as the raw request body
 *                                           (Content-Type: application/octet-stream); no size limit
 *   GET    /api/messages/files/:id?u=&exp=&sig=   download an attachment (signed link, see lib/attachments.js)
 *   DELETE /api/messages/:id               delete a message you sent (and its file)
 *
 * Messages are stored on the training laptop's database only; they are never sent anywhere else.
 * Attached files are kept in database/attachments/ next to the database.
 */

import express from 'express';
import fs from 'fs';
import { prepare } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { practiceAccess } from '../middleware/roles.js';
import { fail, handle, optionalString } from '../lib/validate.js';
import { canSeeTrainee, sectioningOn } from '../lib/sections.js';
import {
    INLINE_IMAGE_TYPES, assertRoomFor, attachmentFor, cleanFileName, cleanFileType, receiveFile,
    removeStoredFile, storedPath, verifyFileLink,
} from '../lib/attachments.js';

const router = express.Router();

// Downloads come from <img> tags and download links, which cannot send the sign-in header, so they
// are checked with the signed link instead (registered before the sign-in check below).
router.get('/files/:id', (req, res) => {
    const id = Number(req.params.id);
    const viewer = Number(req.query.u);
    if (!Number.isInteger(id) || !Number.isInteger(viewer) || !verifyFileLink(id, viewer, req.query.exp, req.query.sig)) {
        return res.status(403).json({ error: 'This file link is not valid or has expired. Open the conversation again.' });
    }
    const message = prepare(`
        SELECT m.sender_id, m.recipient_id, m.attachment_name, m.attachment_type, m.attachment_size, m.attachment_path, u.is_active
        FROM messages m JOIN users u ON u.user_id = ? WHERE m.message_id = ?
    `).get(viewer, id);
    if (!message || !message.attachment_path || !message.is_active || (message.sender_id !== viewer && message.recipient_id !== viewer)) {
        return res.status(404).json({ error: 'File not found' });
    }
    const file = storedPath(message.attachment_path);
    if (!file || !fs.existsSync(file)) {
        return res.status(410).json({ error: 'This file is no longer on the server.' });
    }
    const inline = INLINE_IMAGE_TYPES.has(message.attachment_type) && req.query.download !== '1';
    const name = message.attachment_name || 'file';
    const asciiName = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.setHeader('Content-Type', inline ? message.attachment_type : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    // Never run an uploaded file as a page, even if a browser is asked to show it.
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(file, { dotfiles: 'allow', lastModified: false }, err => {
        if (err && !res.headersSent) res.status(err.statusCode || 500).json({ error: 'The file could not be sent' });
    });
});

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
        SELECT message_id, sender_id, recipient_id, body, attachment_name, attachment_type, created_at FROM messages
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
            last_message: message ? {
                body: message.body.slice(0, 140),
                attachment: message.attachment_name
                    ? { name: message.attachment_name, image: INLINE_IMAGE_TYPES.has(message.attachment_type) }
                    : null,
                created_at: message.created_at,
                from_me: message.sender_id === me,
            } : null,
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

const MESSAGE_COLUMNS = 'message_id, sender_id, recipient_id, body, created_at, read_at, attachment_name, attachment_type, attachment_size, attachment_path';

/** A message as the client sees it: the stored file name stays on the server. */
function toClient(row, me) {
    const { attachment_name: _n, attachment_type: _t, attachment_size: _s, attachment_path: _p, ...message } = row;
    return { ...message, from_me: row.sender_id === me, attachment: attachmentFor(row, me) };
}

const conversation = (me, other) => prepare(`
    SELECT * FROM (
        SELECT ${MESSAGE_COLUMNS} FROM messages
        WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)
        ORDER BY message_id DESC LIMIT 300
    ) ORDER BY message_id
`).all(me, other, other, me).map(m => toClient(m, me));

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
    const message = prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE message_id = ?`).get(lastInsertRowid);
    res.status(201).json({ message: toClient(message, req.user.userId) });
}));

const sizeOf = value => {
    const size = Number(value);
    return Number.isSafeInteger(size) && size >= 0 ? size : NaN;
};

// Asked before an upload starts, so a refused file is reported at once instead of after sending it.
router.post('/with/:userId/file-check', handle(async (req, res) => {
    contactFor(req, req.params.userId);
    const size = sizeOf(req.body?.size);
    if (Number.isNaN(size)) fail('File size is missing');
    if (size === 0) fail('This file is empty');
    await assertRoomFor(size);
    res.json({ ok: true, name: cleanFileName(req.body?.name) });
}));

router.post('/with/:userId/file', handle(async (req, res) => {
    const contact = contactFor(req, req.params.userId);
    if (req._body || req.is('application/json')) fail('Send the file as application/octet-stream');
    const declared = req.headers['content-length'] !== undefined ? sizeOf(req.headers['content-length']) : NaN;
    if (declared === 0) fail('This file is empty');
    await assertRoomFor(declared);
    const name = cleanFileName(req.query.name);
    const type = cleanFileType(req.query.type);
    const { storedName, size } = await receiveFile(req, declared);
    if (size === 0) {
        removeStoredFile(storedName);
        fail('This file is empty');
    }
    let insert;
    try {
        insert = prepare(`INSERT INTO messages (sender_id, recipient_id, body, attachment_name, attachment_type, attachment_size, attachment_path)
            VALUES (?, ?, '', ?, ?, ?, ?)`).run(req.user.userId, contact.user_id, name, type, size, storedName);
    } catch (err) {
        removeStoredFile(storedName);
        throw err;
    }
    const message = prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE message_id = ?`).get(insert.lastInsertRowid);
    res.status(201).json({ message: toClient(message, req.user.userId) });
}));

router.delete('/:id', handle(async (req, res) => {
    const id = Number(req.params.id);
    const message = Number.isInteger(id) ? prepare('SELECT sender_id, attachment_path FROM messages WHERE message_id = ?').get(id) : null;
    if (!message) return res.status(404).json({ error: 'Message not found' });
    if (message.sender_id !== req.user.userId) return res.status(403).json({ error: 'You can delete only your own messages' });
    prepare('DELETE FROM messages WHERE message_id = ?').run(id);
    if (message.attachment_path) removeStoredFile(message.attachment_path);
    res.json({ deleted: true });
}));

export default router;
