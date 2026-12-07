/**
 * L.I.F.E. Announcements
 *   GET    /api/announcements        current announcements for this account (every role);
 *                                    ?all=1 (admin) also lists expired ones
 *   POST   /api/announcements        create (admin)
 *   PUT    /api/announcements/:id    edit (admin)
 *   DELETE /api/announcements/:id    delete (admin)
 * Trainees see audience 'all' and 'trainees'; staff see 'all' and 'staff' (admins see every one).
 */

import express from 'express';
import { prepare } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { adminOnly, practiceAccess } from '../middleware/roles.js';
import { fail, optionalBoolean, optionalString, requiredId } from '../lib/validate.js';
import { audit } from '../lib/audit.js';

const router = express.Router();
router.use(authenticate);

const AUDIENCES = ['all', 'trainees', 'staff'];
const toPublic = row => ({ ...row, pinned: Boolean(row.pinned) });

function validate(body, current = {}) {
    const title = body.title !== undefined ? optionalString(body.title, 'Title', { maxLength: 120, required: true }) : current.title;
    if (!title) fail('Title is required');
    const text = body.body !== undefined ? optionalString(body.body, 'Message', { maxLength: 2000 }) || null : current.body ?? null;
    const audience = body.audience !== undefined ? String(body.audience) : current.audience ?? 'all';
    if (!AUDIENCES.includes(audience)) fail('Audience must be all, trainees or staff');
    const pinned = optionalBoolean(body.pinned, 'pinned') ?? Boolean(current.pinned);
    let expiresAt = current.expires_at ?? null;
    if (body.expires_at !== undefined) {
        if (body.expires_at === null || body.expires_at === '') expiresAt = null;
        else {
            const date = new Date(String(body.expires_at));
            if (Number.isNaN(date.getTime())) fail('Expiry must be a date');
            expiresAt = date.toISOString().replace('T', ' ').slice(0, 19); // stored as SQLite UTC text
        }
    }
    return { title, text, audience, pinned, expiresAt };
}

router.get('/', practiceAccess, (req, res) => {
    const showAll = req.query.all === '1' && req.user.role === 'admin';
    const audiences = req.user.role === 'trainee' ? ['all', 'trainees'] : req.user.role === 'admin' ? AUDIENCES : ['all', 'staff'];
    const rows = prepare(`
        SELECT * FROM announcements
        WHERE audience IN (${audiences.map(() => '?').join(', ')})
          ${showAll ? '' : "AND (expires_at IS NULL OR expires_at > datetime('now'))"}
        ORDER BY pinned DESC, created_at DESC, announcement_id DESC
        LIMIT 100
    `).all(...audiences);
    res.json({ announcements: rows.map(toPublic) });
});

router.post('/', adminOnly, (req, res) => {
    const { title, text, audience, pinned, expiresAt } = validate(req.body || {});
    const { lastInsertRowid } = prepare('INSERT INTO announcements (title, body, audience, pinned, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?)')
        .run(title, text, audience, pinned ? 1 : 0, expiresAt, req.user.username);
    audit(req.user, 'announcement.created', `Announcement #${lastInsertRowid} (${title})`, `For ${audience}`);
    res.status(201).json({ announcement: toPublic(prepare('SELECT * FROM announcements WHERE announcement_id = ?').get(lastInsertRowid)) });
});

router.put('/:id', adminOnly, (req, res) => {
    const id = requiredId(req.params.id, 'Announcement ID');
    const current = prepare('SELECT * FROM announcements WHERE announcement_id = ?').get(id);
    if (!current) return res.status(404).json({ error: 'Announcement not found' });
    // Stored expiry is "YYYY-MM-DD HH:MM:SS" UTC; get() returned it as ISO.
    const { title, text, audience, pinned, expiresAt } = validate(req.body || {}, {
        ...current, expires_at: current.expires_at ? current.expires_at.replace('T', ' ').replace('Z', '') : null,
    });
    prepare('UPDATE announcements SET title = ?, body = ?, audience = ?, pinned = ?, expires_at = ? WHERE announcement_id = ?')
        .run(title, text, audience, pinned ? 1 : 0, expiresAt, id);
    audit(req.user, 'announcement.updated', `Announcement #${id} (${title})`);
    res.json({ announcement: toPublic(prepare('SELECT * FROM announcements WHERE announcement_id = ?').get(id)) });
});

router.delete('/:id', adminOnly, (req, res) => {
    const id = requiredId(req.params.id, 'Announcement ID');
    const current = prepare('SELECT * FROM announcements WHERE announcement_id = ?').get(id);
    if (!current) return res.status(404).json({ error: 'Announcement not found' });
    prepare('DELETE FROM announcements WHERE announcement_id = ?').run(id);
    audit(req.user, 'announcement.deleted', `Announcement #${id} (${current.title})`);
    res.json({ message: 'Announcement deleted' });
});

export default router;
