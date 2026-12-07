/**
 * Keeps message attachments in Turso as well, when cloud storage is on (TURSO_DATABASE_URL and
 * TURSO_AUTH_TOKEN), so photos and files stay after a restart of hosting that has no persistent
 * disk (the Render free plan erases its disk on every restart, redeploy or sleep).
 *
 * - A received file is first written to the local disk as before (database/attachments/), then
 *   copied to Turso in the background, one file at a time. While that runs the chat shows
 *   "Saving online"; when it is done both people's screens update by themselves.
 * - When a file is opened and is not on the local disk (the disk was erased), it is brought back
 *   from Turso first and then served; later views use the local copy.
 * - Unsend (or the last message using a file going away) deletes the online copy too.
 * - Turso's free plan has limited room, so files are kept online only up to
 *   LIFE_CLOUD_FILES_MB in total (default 4096 MB). A file that does not fit is still sent, but
 *   only to the local disk; the chat says it is not kept online.
 * - At startup the list of online files is read, files no message uses any more are removed,
 *   unfinished uploads are cleaned up, and files on the local disk that are not online yet are
 *   queued again.
 *
 * Without cloud storage (the training laptop) none of this runs: files stay on the laptop's disk.
 */

import fs from 'fs';
import { prepare } from '../db.js';
import { assertRoomFor, attachmentsDir, storedPath } from './attachments.js';
import { notifyPair } from './messageEvents.js';

const RETRY_MS = 30_000;
const DEFAULT_CAPACITY_MB = 4096;

let store = null;
let reconciled = false;
let reconcileTimer = null;
let retryTimer = null;
let running = false;
let lastError = null;
let fullAnnounced = false;
const saved = new Map(); // stored name -> bytes, complete in Turso
const notSaved = new Set(); // did not fit in LIFE_CLOUD_FILES_MB
const queue = []; // stored names waiting to be uploaded (the first one may be uploading)
const cancelled = new Set();
const restoring = new Map(); // stored name -> Promise<boolean>

/** Most bytes of attachments kept in Turso (LIFE_CLOUD_FILES_MB, default 4096 MB). */
export function cloudCapacityBytes() {
    const mb = Number(process.env.LIFE_CLOUD_FILES_MB);
    return (Number.isFinite(mb) && mb >= 0 ? mb : DEFAULT_CAPACITY_MB) * 1024 * 1024;
}

function savedBytes() {
    let total = 0;
    for (const bytes of saved.values()) total += bytes;
    return total;
}

const localExists = name => {
    const file = storedPath(name);
    return Boolean(file && fs.existsSync(file));
};

const isReferenced = name => Boolean(prepare('SELECT 1 AS x FROM messages WHERE attachment_path = ? LIMIT 1').get(name));

/** Tells the people in every conversation that holds this file that its state changed. */
function announce(name) {
    for (const row of prepare('SELECT DISTINCT sender_id, recipient_id FROM messages WHERE attachment_path = ?').all(name)) {
        notifyPair(row.sender_id, row.recipient_id, 'changed');
    }
}

/**
 * Starts keeping attachments in `fileStore` (from createFileStore). Reading the list of online
 * files happens in the background and is retried every minute until Turso answers.
 */
export function startFileVault(fileStore) {
    stopFileVault();
    store = fileStore;
    const first = () => reconcile(true).catch(err => {
        lastError = err.message;
        console.error(`Cloud storage: could not read the list of saved files, will retry: ${err.message}`);
        reconcileTimer = setTimeout(first, 60_000);
        reconcileTimer.unref?.();
    });
    return first();
}

/** Stops and forgets everything (server shutdown, tests). */
export function stopFileVault() {
    if (reconcileTimer) clearTimeout(reconcileTimer);
    if (retryTimer) clearTimeout(retryTimer);
    for (const name of queue) cancelled.add(name);
    store = null;
    reconciled = false;
    reconcileTimer = null;
    retryTimer = null;
    lastError = null;
    fullAnnounced = false;
    saved.clear();
    notSaved.clear();
    queue.length = 0;
    restoring.clear();
}

export function fileVaultEnabled() {
    return Boolean(store);
}

/**
 * Brings the online files in line with the database. `first` (at startup, before any upload)
 * also removes parts of uploads that never finished.
 */
export async function reconcile(first = false) {
    if (!store) return;
    const current = store;
    const rows = await current.list();
    if (store !== current) return;
    if (first) {
        const removed = await current.removeIncomplete();
        if (removed) console.log(`Cloud storage: removed ${removed} part(s) of file uploads that did not finish.`);
    }
    saved.clear();
    for (const row of rows) saved.set(row.name, Number(row.bytes));
    const used = new Set(prepare('SELECT DISTINCT attachment_path AS name FROM messages WHERE attachment_path IS NOT NULL').all().map(row => row.name));
    let orphans = 0;
    for (const name of [...saved.keys()]) {
        if (used.has(name) || queue.includes(name)) continue;
        saved.delete(name);
        await current.remove(name).catch(err => console.error(`Cloud storage: could not remove an unused file: ${err.message}`));
        orphans += 1;
    }
    if (orphans) console.log(`Cloud storage: removed ${orphans} file(s) no message uses.`);
    reconciled = true;
    lastError = null;
    const waiting = [...used].filter(name => !saved.has(name) && localExists(name) && !queue.includes(name));
    for (const name of waiting) queue.push(name);
    if (first) {
        console.log(`Cloud storage: ${saved.size} attached file(s) kept online${waiting.length ? `, ${waiting.length} more being saved` : ''}.`);
    }
    void pump();
}

/** Queues a newly received file for upload. */
export function queueFileUpload(name) {
    if (!store || !storedPath(name)) return;
    cancelled.delete(name);
    notSaved.delete(name);
    if (saved.has(name) || queue.includes(name)) return;
    queue.push(name);
    void pump();
}

/** The last message using this file is gone: delete the online copy too (or stop its upload). */
export function forgetCloudFile(name) {
    if (!store) return;
    notSaved.delete(name);
    const position = queue.indexOf(name);
    if (position === 0 && running) cancelled.add(name);
    else if (position > 0) queue.splice(position, 1);
    if (saved.delete(name)) {
        store.remove(name).catch(err => console.error(`Cloud storage: could not remove a file (removed at the next start): ${err.message}`));
    }
}

async function pump() {
    if (running || !store || !reconciled) return;
    running = true;
    try {
        while (queue.length && store) {
            const done = await uploadFirst();
            if (!done) {
                retryTimer = setTimeout(() => { retryTimer = null; void pump(); }, RETRY_MS);
                retryTimer.unref?.();
                return;
            }
            queue.shift();
        }
    } finally {
        running = false;
    }
}

/** Uploads queue[0]. Returns false to try again later (Turso not reachable). */
async function uploadFirst() {
    const name = queue[0];
    const current = store;
    const file = storedPath(name);
    if (cancelled.has(name) || !file || !fs.existsSync(file) || !isReferenced(name)) {
        cancelled.delete(name);
        return true;
    }
    const size = fs.statSync(file).size;
    if (savedBytes() + size > cloudCapacityBytes()) {
        notSaved.add(name);
        if (!fullAnnounced) {
            console.log(`Cloud storage: a ${Math.ceil(size / 1048576)} MB file does not fit in the online space for files (LIFE_CLOUD_FILES_MB); it stays only until the next restart.`);
            fullAnnounced = true;
        }
        announce(name);
        return true;
    }
    try {
        await current.put(name, file, { isCancelled: () => cancelled.has(name) || store !== current });
    } catch (err) {
        if (store !== current) return true;
        if (err.code === 'CANCELLED' || cancelled.has(name)) {
            cancelled.delete(name);
            await current.remove(name).catch(() => {});
            return true;
        }
        if (!fs.existsSync(file)) return true;
        if (lastError !== err.message) console.error(`Cloud storage: saving a file failed, will retry: ${err.message}`);
        lastError = err.message;
        return false;
    }
    if (store !== current) return true;
    if (cancelled.has(name) || !isReferenced(name)) {
        cancelled.delete(name);
        await current.remove(name).catch(() => {});
        return true;
    }
    saved.set(name, size);
    lastError = null;
    announce(name);
    return true;
}

/**
 * Where a file stands online, for the chat: 'saved', 'saving', 'not_saved' (did not fit),
 * 'checking' (the list of online files is still being read), or null (cloud storage is off, or
 * the file is not online and not on its way).
 */
export function cloudFileState(name) {
    if (!store || !name) return null;
    if (saved.has(name)) return 'saved';
    if (notSaved.has(name)) return 'not_saved';
    if (queue.includes(name)) return 'saving';
    if (!reconciled) return 'checking';
    return null;
}

/**
 * Makes sure the file is on the local disk, bringing it back from Turso if the disk was erased.
 * Resolves true when the file is there, false when it is gone for good; throws when Turso cannot
 * be reached (try again later) or the disk has no room (status 507).
 */
export function ensureLocalFile(name) {
    const file = storedPath(name);
    if (!file) return Promise.resolve(false);
    if (fs.existsSync(file)) return Promise.resolve(true);
    if (!store) return Promise.resolve(false);
    if (reconciled && !saved.has(name)) return Promise.resolve(false);
    const waiting = restoring.get(name);
    if (waiting) return waiting;
    const current = store;
    const work = (async () => {
        if (saved.has(name)) await assertRoomFor(saved.get(name));
        fs.mkdirSync(attachmentsDir(), { recursive: true });
        const bytes = await current.get(name, file);
        if (bytes === null) return false;
        if (store === current && !saved.has(name)) saved.set(name, bytes);
        return true;
    })().finally(() => restoring.delete(name));
    restoring.set(name, work);
    return work;
}

/** Summary for /api/health, or null when cloud storage is off. */
export function fileVaultStatus() {
    if (!store) return null;
    return {
        files_saved: saved.size,
        bytes_saved: savedBytes(),
        capacity_bytes: cloudCapacityBytes(),
        waiting: queue.length,
        not_kept_online: notSaved.size,
        ready: reconciled,
        error: lastError,
    };
}
