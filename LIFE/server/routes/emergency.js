/**
 * L.I.F.E. Emergency server link (on the online site).
 *
 * A training laptop can run the whole system during an outage on a copy of the online data
 * (start_life.js --emergency). These endpoints let it:
 *   POST /api/emergency/key        (admin sign-in) create the laptop's link key (shown once);
 *   GET  /api/emergency/snapshot   (link key) download a consistent copy of the database;
 *   POST /api/emergency/files/:n   (link key) upload a file attached to a message offline;
 *   POST /api/emergency/merge      (link key) merge the changes made offline (gzip JSON).
 * Creating a new key replaces the old one, so a lost laptop is cut off by creating another.
 */

import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { promisify } from 'util';
import { pipeline } from 'stream/promises';
import { backupDatabase, getDatabase, prepare } from '../db.js';
import { audit } from '../lib/audit.js';
import { attachmentsDir } from '../lib/attachments.js';
import { applyChanges, summarizeChanges } from '../lib/emergencySync.js';
import { queueFileUpload } from '../lib/fileVault.js';
import { authenticate } from '../middleware/auth.js';
import { adminOnly } from '../middleware/roles.js';
import { handle } from '../lib/validate.js';

const gunzip = promisify(zlib.gunzip);
const router = express.Router();
const STORED_NAME = /^[0-9a-f]{32}$/;
export const KEY_HEADER = 'x-life-emergency-key';

function ensureTable() {
    getDatabase().exec(`CREATE TABLE IF NOT EXISTS emergency_keys (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        key_hash TEXT NOT NULL,
        created_by TEXT,
        created_at TEXT DEFAULT (datetime('now'))
    )`);
}

const hashKey = key => crypto.createHash('sha256').update(String(key)).digest('hex');

/** Requests from the linked laptop: the key must match the one created last. */
function linkKey(req, res, next) {
    ensureTable();
    const sent = String(req.get(KEY_HEADER) || '');
    const row = prepare('SELECT key_hash FROM emergency_keys WHERE id = 1').get();
    const a = Buffer.from(hashKey(sent), 'hex');
    const ok = sent.length >= 32 && row && crypto.timingSafeEqual(a, Buffer.from(row.key_hash, 'hex'));
    if (!ok) return res.status(401).json({ error: 'The emergency link key is not valid. Link the laptop again (npm run emergency -- link).' });
    next();
}

router.post('/key', authenticate, adminOnly, (req, res) => {
    ensureTable();
    const key = crypto.randomBytes(32).toString('hex');
    prepare('INSERT OR REPLACE INTO emergency_keys (id, key_hash, created_by) VALUES (1, ?, ?)').run(hashKey(key), req.user.username);
    audit(req.user, 'emergency.linked', 'Emergency server', 'A laptop was linked as the emergency server (any earlier link stops working).');
    res.json({ key });
});

router.get('/snapshot', linkKey, handle(async (req, res) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'life-emergency-'));
    const tempFile = path.join(tempDir, 'life.db');
    try {
        await backupDatabase(tempFile);
        audit(null, 'emergency.copy_downloaded', 'Emergency server', 'The emergency laptop downloaded a copy of the data.');
        res.setHeader('Content-Type', 'application/vnd.sqlite3');
        res.setHeader('Cache-Control', 'no-store');
        await new Promise((resolve, reject) => res.sendFile(tempFile, err => (err ? reject(err) : resolve())));
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
}));

router.post('/files/:name', linkKey, handle(async (req, res) => {
    const name = req.params.name;
    if (!STORED_NAME.test(name)) return res.status(400).json({ error: 'Invalid file name' });
    const dir = attachmentsDir();
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, name);
    if (fs.existsSync(target)) {
        req.resume();
        return res.json({ stored: true, existed: true });
    }
    const part = `${target}.part`;
    try {
        await pipeline(req, fs.createWriteStream(part));
        fs.renameSync(part, target);
    } catch (err) {
        fs.rmSync(part, { force: true });
        throw err;
    }
    queueFileUpload(name);
    res.json({ stored: true });
}));

router.post('/merge', linkKey, express.raw({ type: 'application/octet-stream', limit: '500mb' }), handle(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'No changes were sent.' });
    let changes;
    try {
        changes = JSON.parse((await gunzip(req.body)).toString('utf-8'));
    } catch {
        return res.status(400).json({ error: 'The list of changes is damaged.' });
    }
    const summary = summarizeChanges(changes);
    const report = applyChanges(getDatabase(), changes);
    audit(null, 'emergency.merged', 'Emergency server',
        `Offline changes merged: ${report.inserted} added, ${report.updated} changed, ${report.deleted} deleted, ${report.conflicts.length} not applied.`);
    res.json({ summary, report });
}));

export default router;
