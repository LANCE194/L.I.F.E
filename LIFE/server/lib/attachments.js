/**
 * Files attached to messages (photos, documents, videos, anything).
 *
 * - There is no size limit. Uploads are streamed straight to disk, so a file of several GB uses no
 *   more memory than a small one. The only check is that the disk keeps a safety reserve free
 *   (LIFE_ATTACHMENT_RESERVE_MB, default 512 MB), so a huge upload can never fill the disk and
 *   damage the database; an upload that would go below it is refused or stopped.
 * - Files are kept in database/attachments/ (next to the database file) under random names; the
 *   original name and type are stored in the messages table. They are not inside the database, so
 *   the database backup and the online Turso copy of it stay small. With cloud storage on, each
 *   file is also copied to Turso on its own and brought back after a restart (lib/fileVault.js).
 * - Downloads use signed links bound to the viewer's account, because <img> and download links
 *   cannot send the sign-in header. Only the sender and the recipient can open a file.
 * - Photos (JPEG, PNG, GIF, WebP) are shown in the chat; every other file is only ever downloaded,
 *   never shown as a page, so an uploaded HTML or SVG file cannot run in the site.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { prepare, resolveDbPath } from '../db.js';
import { getJwtSecret } from './secret.js';
import { cloudFileState } from './fileVault.js';

export const INLINE_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const STORED_NAME = /^[0-9a-f]{32}$/;
const LINK_WINDOW_MS = 6 * 60 * 60 * 1000; // links stay the same for 6 hours and work for 6 to 12
const IDLE_TIMEOUT_MS = 2 * 60 * 1000; // an upload that sends nothing for 2 minutes is stopped
const SPACE_CHECK_EVERY_BYTES = 64 * 1024 * 1024;

export function attachmentsDir() {
    return path.join(path.dirname(resolveDbPath()), 'attachments');
}

export function reserveBytes() {
    const mb = Number(process.env.LIFE_ATTACHMENT_RESERVE_MB);
    return (Number.isFinite(mb) && mb >= 0 ? mb : 512) * 1024 * 1024;
}

const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });

/** A display name without folders or control characters (the file on disk never uses it). */
export function cleanFileName(value) {
    const base = String(value ?? '').split(/[\\/]/).pop()
        .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().replace(/^\.+/, '');
    if (!base) return 'file';
    if (base.length <= 200) return base;
    const ext = path.extname(base).slice(0, 20);
    return base.slice(0, 200 - ext.length) + ext;
}

export function cleanFileType(value) {
    const type = String(value ?? '').trim().toLowerCase();
    return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type) && type.length <= 100 ? type : 'application/octet-stream';
}

/** Bytes free for this process on the disk that holds the attachments (Infinity if unknown). */
export async function freeBytes() {
    try {
        fs.mkdirSync(attachmentsDir(), { recursive: true });
        const stats = await fs.promises.statfs(attachmentsDir());
        return Number(stats.bavail) * Number(stats.bsize);
    } catch {
        return Infinity;
    }
}

export function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return 'unknown';
    const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
    return unit === 0 ? `${value} bytes` : `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

/** Refuses (507) a file that would leave less than the reserve free on the disk. */
export async function assertRoomFor(size) {
    if (!Number.isFinite(size) || size < 0) return;
    const free = await freeBytes();
    if (size + reserveBytes() > free) {
        throw httpError(507, `Not enough free space on the server for this file (${formatBytes(size)}; ${formatBytes(Math.max(0, free - reserveBytes()))} can be used). Free some disk space and try again.`, 'NO_SPACE');
    }
}

/**
 * Streams the request body to a new file. Resolves { storedName, size } once the whole file is
 * on disk; on any failure (cancelled, stalled, disk full) the partial file is removed.
 */
export async function receiveFile(req, expectedSize) {
    const dir = attachmentsDir();
    fs.mkdirSync(dir, { recursive: true });
    const storedName = crypto.randomBytes(16).toString('hex');
    const partPath = path.join(dir, `${storedName}.part`);
    let size = 0;
    let sinceCheck = 0;
    let idle = null;
    const resetIdle = () => {
        clearTimeout(idle);
        idle = setTimeout(() => req.destroy(httpError(408, 'The upload stopped sending data; please try again.')), IDLE_TIMEOUT_MS);
    };
    const counter = new Transform({
        transform(chunk, _encoding, callback) {
            size += chunk.length;
            sinceCheck += chunk.length;
            resetIdle();
            if (sinceCheck < SPACE_CHECK_EVERY_BYTES) return callback(null, chunk);
            sinceCheck = 0;
            freeBytes().then(free => {
                if (free < reserveBytes()) callback(httpError(507, 'The server disk is almost full, so the upload was stopped. Free some disk space and try again.', 'NO_SPACE'));
                else callback(null, chunk);
            }, () => callback(null, chunk));
        },
    });
    resetIdle();
    try {
        await pipeline(req, counter, fs.createWriteStream(partPath, { flags: 'wx' }));
        if (Number.isFinite(expectedSize) && size !== expectedSize) {
            throw httpError(400, 'The file did not arrive completely; please try again.');
        }
        fs.renameSync(partPath, path.join(dir, storedName));
        return { storedName, size };
    } catch (err) {
        fs.rmSync(partPath, { force: true });
        if (err?.code === 'ENOSPC') throw httpError(507, 'The server disk is full, so the file was not saved.', 'NO_SPACE');
        if (err?.status) throw err;
        throw httpError(400, 'The upload was cancelled or interrupted.', 'UPLOAD_INTERRUPTED');
    } finally {
        clearTimeout(idle);
    }
}

export function storedPath(storedName) {
    return STORED_NAME.test(String(storedName)) ? path.join(attachmentsDir(), storedName) : null;
}

export function removeStoredFile(storedName) {
    const file = storedPath(storedName);
    if (file) fs.rmSync(file, { force: true });
}

function signature(messageId, userId, exp) {
    return crypto.createHmac('sha256', getJwtSecret()).update(`message-file:${messageId}:${userId}:${exp}`).digest('base64url').slice(0, 32);
}

/** A link for one viewer; it stays the same for 6 hours (so pictures are not reloaded) and works for 6 to 12. */
export function fileUrl(messageId, userId, now = Date.now()) {
    const exp = (Math.floor(now / LINK_WINDOW_MS) + 2) * LINK_WINDOW_MS;
    return `/api/messages/files/${messageId}?u=${userId}&exp=${exp}&sig=${signature(messageId, userId, exp)}`;
}

export function verifyFileLink(messageId, userId, exp, sig, now = Date.now()) {
    const expected = signature(messageId, userId, exp);
    const given = String(sig ?? '');
    return Number(exp) > now && given.length === expected.length
        && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

/** The attachment as the client sees it (null for a text message). */
export function attachmentFor(message, viewerId) {
    if (!message.attachment_path) return null;
    const file = storedPath(message.attachment_path);
    const type = message.attachment_type || 'application/octet-stream';
    // With cloud storage on: 'saved' | 'saving' | 'not_saved' | 'checking' | null (see fileVault.js).
    const online = cloudFileState(message.attachment_path);
    return {
        name: message.attachment_name,
        size: message.attachment_size,
        type,
        image: INLINE_IMAGE_TYPES.has(type),
        // A file erased from this disk is still available when it can be brought back from Turso.
        available: Boolean(file && fs.existsSync(file)) || online === 'saved' || online === 'checking',
        online,
        url: fileUrl(message.message_id, viewerId),
    };
}

/**
 * Removes files no message points to any more (left when an account and its messages were deleted)
 * and unfinished uploads or restores older than a day. Returns how many files were removed.
 */
export function removeOrphanFiles(now = Date.now()) {
    const dir = attachmentsDir();
    if (!fs.existsSync(dir)) return 0;
    const used = new Set(prepare('SELECT attachment_path FROM messages WHERE attachment_path IS NOT NULL').all().map(row => row.attachment_path));
    let removed = 0;
    for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        let stats;
        try { stats = fs.statSync(full); } catch { continue; }
        if (!stats.isFile()) continue;
        const orphan = STORED_NAME.test(name) && !used.has(name) && now - stats.mtimeMs > 60 * 60 * 1000;
        const stalePart = (name.endsWith('.part') || name.endsWith('.restore')) && now - stats.mtimeMs > 24 * 60 * 60 * 1000;
        if (orphan || stalePart) {
            fs.rmSync(full, { force: true });
            removed += 1;
        }
    }
    return removed;
}
