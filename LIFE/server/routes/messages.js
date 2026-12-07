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
 *   GET    /api/messages/stream            live events (Server-Sent Events): { type, with }
 *   GET    /api/messages/contacts          people the caller can message, with the last message and unread count
 *   GET    /api/messages/unread            { unread } for the menu badge
 *   GET    /api/messages/with/:userId      the conversation (latest 300 messages) and its pinned messages;
 *                                           marks received ones as read
 *   POST   /api/messages/with/:userId      { body } -> send a message
 *   DELETE /api/messages/with/:userId      delete the conversation for yourself (the other person keeps it)
 *   POST   /api/messages/with/:userId/file-check   { name, size } -> may this file be sent? (no upload)
 *   POST   /api/messages/with/:userId/file?name=&type=   the file itself as the raw request body
 *                                           (Content-Type: application/octet-stream); no size limit
 *   GET    /api/messages/files/:id?u=&exp=&sig=   download an attachment (signed link, see lib/attachments.js)
 *   POST   /api/messages/:id/unsend        unsend your own message for everyone ("You unsent a message")
 *   DELETE /api/messages/:id               the same as unsend (kept for older clients)
 *   POST   /api/messages/:id/remove        remove a message for yourself only
 *   POST   /api/messages/:id/pin           pin a message in its conversation (both people see it)
 *   DELETE /api/messages/:id/pin           unpin it
 *   POST   /api/messages/:id/forward       { to: [user_id, ...] } send a copy to other people
 *
 * Messages are stored on the training laptop's database only; they are never sent anywhere else.
 * Attached files are kept in database/attachments/ next to the database, and with cloud storage on
 * also in Turso, from where a file erased by a restart is brought back when it is opened.
 */

import express from 'express';
import fs from 'fs';
import { prepare, transaction } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { practiceAccess } from '../middleware/roles.js';
import { fail, handle, optionalString } from '../lib/validate.js';
import { canSeeTrainee, sectioningOn } from '../lib/sections.js';
import {
    INLINE_IMAGE_TYPES, assertRoomFor, attachmentFor, cleanFileName, cleanFileType, receiveFile,
    removeStoredFile, storedPath, verifyFileLink,
} from '../lib/attachments.js';
import { cloudFileState, ensureLocalFile, forgetCloudFile, queueFileUpload } from '../lib/fileVault.js';
import { notifyPair, notifyUser, openStream } from '../lib/messageEvents.js';

const router = express.Router();

// Downloads come from <img> tags and download links, which cannot send the sign-in header, so they
// are checked with the signed link instead (registered before the sign-in check below).
router.get('/files/:id', handle(async (req, res) => {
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
    let present;
    try {
        present = await ensureLocalFile(message.attachment_path); // brings it back from Turso if needed
    } catch (err) {
        if (err.status) throw err; // e.g. 507: no room on the disk
        console.error('Attachments: could not bring a file back from cloud storage:', err.message);
        return res.status(503).json({ error: 'The file could not be fetched from online storage right now. Try again in a minute.' });
    }
    if (!file || !present) {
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
}));

router.use(authenticate, practiceAccess);

export const MESSAGE_MAX_LENGTH = 2000;
export const MAX_PINS_PER_CONVERSATION = 20;
export const MAX_FORWARD_TO = 20;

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

const forbidden = () => Object.assign(new Error('You cannot send messages to this account'), { status: 403 });

function contactFor(req, userId) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) fail('Invalid account');
    const row = prepare(`${contactRow} WHERE u.user_id = ?`).get(id);
    if (!row || id === req.user.userId || !row.is_active || !allowed(req.user, row)) throw forbidden();
    return toContact(row);
}

/**
 * Messages this account still sees: not removed by it ("remove for you") and not in a conversation
 * it deleted (only messages after the deletion show). Use with the message table aliased as m and
 * the named parameter @me.
 */
const VISIBLE = `
    NOT EXISTS (SELECT 1 FROM message_hidden h WHERE h.message_id = m.message_id AND h.user_id = @me)
    AND m.message_id > COALESCE((
        SELECT c.before_id FROM conversation_cleared c
        WHERE c.user_id = @me AND c.other_id = CASE WHEN m.sender_id = @me THEN m.recipient_id ELSE m.sender_id END
    ), 0)
`;

const MESSAGE_COLUMNS = `m.message_id, m.sender_id, m.recipient_id, m.body, m.created_at, m.read_at, m.unsent_at,
    m.pinned_at, m.pinned_by, m.forwarded, m.attachment_name, m.attachment_type, m.attachment_size, m.attachment_path`;

/** A message as the client sees it: the stored file name stays on the server. */
function toClient(row, me) {
    const unsent = Boolean(row.unsent_at);
    return {
        message_id: row.message_id,
        sender_id: row.sender_id,
        recipient_id: row.recipient_id,
        body: unsent ? '' : row.body,
        created_at: row.created_at,
        read_at: row.read_at,
        from_me: row.sender_id === me,
        unsent,
        forwarded: Boolean(row.forwarded),
        pinned: row.pinned_at && !unsent ? { at: row.pinned_at, by_me: row.pinned_by === me } : null,
        attachment: unsent ? null : attachmentFor(row, me),
    };
}

/** A message in one of this account's conversations that it still sees, or 404. */
function visibleMessage(req, id) {
    const messageId = Number(id);
    const row = Number.isInteger(messageId) ? prepare(`
        SELECT ${MESSAGE_COLUMNS} FROM messages m
        WHERE m.message_id = @id AND (m.sender_id = @me OR m.recipient_id = @me) AND ${VISIBLE}
    `).get({ id: messageId, me: req.user.userId }) : null;
    if (!row) throw Object.assign(new Error('Message not found'), { status: 404 });
    return row;
}

const otherOf = (row, me) => (row.sender_id === me ? row.recipient_id : row.sender_id);

/** Deletes a stored file once no message (original or forwarded copy) uses it any more. */
function releaseFile(storedName) {
    if (!storedName) return;
    if (!prepare('SELECT 1 AS x FROM messages WHERE attachment_path = ? LIMIT 1').get(storedName)) {
        removeStoredFile(storedName);
        forgetCloudFile(storedName);
    }
}

router.get('/stream', (req, res) => {
    openStream(req.user.userId, req, res);
});

router.get('/contacts', (req, res) => {
    const me = req.user.userId;
    const rows = prepare(`${contactRow} WHERE u.is_active = 1 AND u.user_id <> ? ORDER BY u.role, COALESCE(t.full_name, u.username)`).all(me)
        .filter(row => allowed(req.user, row));
    const last = prepare(`
        SELECT m.message_id, m.sender_id, m.recipient_id, m.body, m.attachment_name, m.attachment_type, m.unsent_at, m.created_at
        FROM messages m
        WHERE m.message_id IN (
            SELECT MAX(m.message_id) FROM messages m
            WHERE (m.sender_id = @me OR m.recipient_id = @me) AND ${VISIBLE}
            GROUP BY CASE WHEN m.sender_id = @me THEN m.recipient_id ELSE m.sender_id END
        )
    `).all({ me });
    const lastBy = new Map(last.map(m => [m.sender_id === me ? m.recipient_id : m.sender_id, m]));
    const unread = new Map(prepare(`
        SELECT m.sender_id, COUNT(*) AS n FROM messages m
        WHERE m.recipient_id = @me AND m.read_at IS NULL AND m.unsent_at IS NULL AND ${VISIBLE}
        GROUP BY m.sender_id
    `).all({ me }).map(row => [row.sender_id, row.n]));
    const contacts = rows.map(row => {
        const message = lastBy.get(row.user_id);
        const unsent = Boolean(message?.unsent_at);
        return {
            ...toContact(row),
            unread: unread.get(row.user_id) ?? 0,
            last_message: message ? {
                body: unsent ? '' : message.body.slice(0, 140),
                unsent,
                attachment: message.attachment_name && !unsent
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
    res.json({
        unread: prepare(`
            SELECT COUNT(*) AS n FROM messages m
            WHERE m.recipient_id = @me AND m.read_at IS NULL AND m.unsent_at IS NULL AND ${VISIBLE}
        `).get({ me: req.user.userId }).n,
    });
});

const conversation = (me, other) => prepare(`
    SELECT * FROM (
        SELECT ${MESSAGE_COLUMNS} FROM messages m
        WHERE ((m.sender_id = @me AND m.recipient_id = @other) OR (m.sender_id = @other AND m.recipient_id = @me)) AND ${VISIBLE}
        ORDER BY m.message_id DESC LIMIT 300
    ) ORDER BY message_id
`).all({ me, other }).map(m => toClient(m, me));

const pinnedIn = (me, other) => prepare(`
    SELECT ${MESSAGE_COLUMNS} FROM messages m
    WHERE ((m.sender_id = @me AND m.recipient_id = @other) OR (m.sender_id = @other AND m.recipient_id = @me))
      AND m.pinned_at IS NOT NULL AND m.unsent_at IS NULL AND ${VISIBLE}
    ORDER BY m.pinned_at DESC, m.message_id DESC LIMIT ${MAX_PINS_PER_CONVERSATION}
`).all({ me, other }).map(m => toClient(m, me));

router.get('/with/:userId', handle(async (req, res) => {
    const me = req.user.userId;
    const contact = contactFor(req, req.params.userId);
    const { changes } = prepare("UPDATE messages SET read_at = datetime('now') WHERE recipient_id = ? AND sender_id = ? AND read_at IS NULL")
        .run(me, contact.user_id);
    if (changes) notifyPair(me, contact.user_id, 'read');
    res.json({ contact, messages: conversation(me, contact.user_id), pinned: pinnedIn(me, contact.user_id) });
}));

router.post('/with/:userId', handle(async (req, res) => {
    const contact = contactFor(req, req.params.userId);
    const body = optionalString(req.body?.body, 'Message', { maxLength: MESSAGE_MAX_LENGTH, required: true });
    const { lastInsertRowid } = prepare('INSERT INTO messages (sender_id, recipient_id, body) VALUES (?, ?, ?)')
        .run(req.user.userId, contact.user_id, body);
    const message = prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages m WHERE m.message_id = ?`).get(lastInsertRowid);
    notifyPair(req.user.userId, contact.user_id, 'message');
    res.status(201).json({ message: toClient(message, req.user.userId) });
}));

// Delete a conversation for yourself: earlier messages are hidden for you only.
router.delete('/with/:userId', handle(async (req, res) => {
    const me = req.user.userId;
    const other = Number(req.params.userId);
    if (!Number.isInteger(other) || other <= 0 || other === me || !prepare('SELECT 1 AS x FROM users WHERE user_id = ?').get(other)) {
        return res.status(404).json({ error: 'Conversation not found' });
    }
    const last = prepare(`
        SELECT MAX(message_id) AS id FROM messages
        WHERE (sender_id = @me AND recipient_id = @other) OR (sender_id = @other AND recipient_id = @me)
    `).get({ me, other }).id;
    if (!last) return res.json({ cleared: 0 });
    transaction(() => {
        prepare(`INSERT INTO conversation_cleared (user_id, other_id, before_id) VALUES (?, ?, ?)
            ON CONFLICT(user_id, other_id) DO UPDATE SET before_id = excluded.before_id`).run(me, other, last);
        prepare("UPDATE messages SET read_at = datetime('now') WHERE recipient_id = ? AND sender_id = ? AND read_at IS NULL AND message_id <= ?")
            .run(me, other, last);
    });
    notifyUser(me, 'changed', other);
    notifyUser(other, 'read', me);
    res.json({ cleared: last });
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
    queueFileUpload(storedName); // copied to Turso in the background when cloud storage is on
    const message = prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages m WHERE m.message_id = ?`).get(insert.lastInsertRowid);
    notifyPair(req.user.userId, contact.user_id, 'message');
    res.status(201).json({ message: toClient(message, req.user.userId) });
}));

// Unsend for everyone: the text and file are deleted; both people see "... unsent a message".
function unsend(req, res) {
    const me = req.user.userId;
    const id = Number(req.params.id);
    const row = Number.isInteger(id) ? prepare('SELECT message_id, sender_id, recipient_id, unsent_at, attachment_path FROM messages WHERE message_id = ?').get(id) : null;
    if (!row || (row.sender_id !== me && row.recipient_id !== me)) return res.status(404).json({ error: 'Message not found' });
    if (row.sender_id !== me) return res.status(403).json({ error: 'You can unsend only your own messages' });
    if (!row.unsent_at) {
        prepare(`UPDATE messages SET unsent_at = datetime('now'), body = '', pinned_at = NULL, pinned_by = NULL,
            attachment_name = NULL, attachment_type = NULL, attachment_size = NULL, attachment_path = NULL WHERE message_id = ?`).run(id);
        releaseFile(row.attachment_path);
        notifyPair(me, row.recipient_id, 'changed');
    }
    res.json({ unsent: true, deleted: true });
}
router.post('/:id/unsend', handle(async (req, res) => unsend(req, res)));
router.delete('/:id', handle(async (req, res) => unsend(req, res)));

// Remove for you: only this account stops seeing the message.
router.post('/:id/remove', handle(async (req, res) => {
    const me = req.user.userId;
    const row = visibleMessage(req, req.params.id);
    prepare('INSERT OR IGNORE INTO message_hidden (message_id, user_id) VALUES (?, ?)').run(row.message_id, me);
    if (row.recipient_id === me && !row.read_at) {
        prepare("UPDATE messages SET read_at = datetime('now') WHERE message_id = ?").run(row.message_id);
        notifyUser(row.sender_id, 'read', me);
    }
    notifyUser(me, 'changed', otherOf(row, me));
    res.json({ removed: true });
}));

// Pins are shared: both people see the pinned message at the top of the conversation.
router.post('/:id/pin', handle(async (req, res) => {
    const me = req.user.userId;
    const row = visibleMessage(req, req.params.id);
    const other = otherOf(row, me);
    contactFor(req, other);
    if (row.unsent_at) fail('An unsent message cannot be pinned');
    if (!row.pinned_at) {
        const pins = prepare(`SELECT COUNT(*) AS n FROM messages WHERE pinned_at IS NOT NULL
            AND ((sender_id = @me AND recipient_id = @other) OR (sender_id = @other AND recipient_id = @me))`).get({ me, other }).n;
        if (pins >= MAX_PINS_PER_CONVERSATION) fail(`A conversation can have at most ${MAX_PINS_PER_CONVERSATION} pinned messages; unpin one first`);
        prepare("UPDATE messages SET pinned_at = datetime('now'), pinned_by = ? WHERE message_id = ?").run(me, row.message_id);
        notifyPair(me, other, 'changed');
    }
    res.json({ pinned: true });
}));

router.delete('/:id/pin', handle(async (req, res) => {
    const me = req.user.userId;
    const row = visibleMessage(req, req.params.id);
    if (row.pinned_at) {
        prepare('UPDATE messages SET pinned_at = NULL, pinned_by = NULL WHERE message_id = ?').run(row.message_id);
        notifyPair(me, otherOf(row, me), 'changed');
    }
    res.json({ pinned: false });
}));

// Forward: a copy (marked "Forwarded") to each chosen person; a file is shared, not copied on disk.
router.post('/:id/forward', handle(async (req, res) => {
    const me = req.user.userId;
    const row = visibleMessage(req, req.params.id);
    if (row.unsent_at) fail('An unsent message cannot be forwarded');
    const to = Array.isArray(req.body?.to) ? [...new Set(req.body.to.map(Number))] : [];
    if (!to.length) fail('Choose at least one person');
    if (to.length > MAX_FORWARD_TO) fail(`Forward to at most ${MAX_FORWARD_TO} people at once`);
    const contacts = to.map(id => contactFor(req, id));
    if (row.attachment_path) {
        const file = storedPath(row.attachment_path);
        const online = cloudFileState(row.attachment_path);
        if (!file || !(fs.existsSync(file) || online === 'saved' || online === 'checking')) {
            fail('This file is no longer on the server, so it cannot be forwarded');
        }
    }
    const insert = prepare(`INSERT INTO messages (sender_id, recipient_id, body, forwarded, attachment_name, attachment_type, attachment_size, attachment_path)
        VALUES (?, ?, ?, 1, ?, ?, ?, ?)`);
    transaction(() => {
        for (const contact of contacts) {
            insert.run(me, contact.user_id, row.body, row.attachment_name, row.attachment_type, row.attachment_size, row.attachment_path);
        }
    });
    for (const contact of contacts) notifyPair(me, contact.user_id, 'message');
    res.status(201).json({ forwarded: contacts.length });
}));

export default router;
