/**
 * L.I.F.E. Emergency server (on the training laptop).
 *
 * Files in database/emergency/ (or LIFE_EMERGENCY_DIR):
 *   link.json     online site address and the link key (created by "link");
 *   base.db       the copy of the online data that the laptop last downloaded or sent;
 *   working.db    the database the emergency server runs on (everyone signs in here);
 *   attachments/  files attached to messages on the emergency server;
 *   reports/      what each upload did, including changes that could not be applied.
 *
 * Rows created on the laptop get ids far above the online ones (reserveIdRange), and every
 * upload is a three-way merge on the online site (see emergencySync.js), so the online site
 * and the laptop can both be used during an outage without overwriting each other.
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { promisify } from 'util';
import { createRequire } from 'module';
import { DATABASE_DIR } from '../db.js';
import { diffDatabases, ID_GAP, reserveIdRange, summarizeChanges } from './emergencySync.js';

const gzip = promisify(zlib.gzip);
const Database = createRequire(import.meta.url)('better-sqlite3');
const KEY_HEADER = 'X-Life-Emergency-Key';
const STORED_NAME = /^[0-9a-f]{32}$/;

export function emergencyDir() {
    return path.resolve(process.env.LIFE_EMERGENCY_DIR || path.join(DATABASE_DIR, 'emergency'));
}

export function emergencyPaths(dir = emergencyDir()) {
    return {
        dir,
        link: path.join(dir, 'link.json'),
        state: path.join(dir, 'state.json'),
        base: path.join(dir, 'base.db'),
        working: path.join(dir, 'working.db'),
        attachments: path.join(dir, 'attachments'),
        reports: path.join(dir, 'reports'),
    };
}

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return null; }
}

function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
    fs.renameSync(`${file}.tmp`, file);
}

export const readLink = (dir = emergencyDir()) => readJson(emergencyPaths(dir).link);
export const readState = (dir = emergencyDir()) => readJson(emergencyPaths(dir).state) || {};
const updateState = (dir, patch) => writeJson(emergencyPaths(dir).state, { ...readState(dir), ...patch });

/** "life.example.com" or "https://life.example.com/" -> "https://life.example.com" */
export function normalizeUrl(value) {
    let url = String(value || '').trim().replace(/\/+$/, '');
    if (!url) throw new Error('The online site address is required.');
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    return new URL(url).origin;
}

async function call(url, { method = 'GET', headers = {}, body, timeoutMs = 30_000, fetchImpl = globalThis.fetch } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetchImpl(url, { method, headers, body, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function errorText(response) {
    try {
        const json = await response.json();
        return json.error || `HTTP ${response.status}`;
    } catch {
        return `HTTP ${response.status}`;
    }
}

/** True when the online site answers (a sleeping free Render service can take ~1 minute). */
export async function onlineReachable(link, { timeoutMs = 8_000, fetchImpl } = {}) {
    try {
        const response = await call(`${link.url}/api/health`, { timeoutMs, fetchImpl });
        return response.ok;
    } catch {
        return false;
    }
}

/** Signs in to the online site as an admin and saves a new link key on this laptop. */
export async function linkToOnline({ url, username, password, dir = emergencyDir(), fetchImpl } = {}) {
    const origin = normalizeUrl(url);
    const login = await call(`${origin}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
        timeoutMs: 90_000,
        fetchImpl,
    }).catch(err => { throw new Error(`Could not reach ${origin}: ${err.message}`); });
    if (!login.ok) throw new Error(`Sign-in failed: ${await errorText(login)}`);
    const { token, user } = await login.json();
    if (user?.role !== 'admin') throw new Error('Only an admin account can link the emergency server.');
    if (user?.must_change_password) throw new Error('This admin must choose a new password on the online site first.');
    const created = await call(`${origin}/api/emergency/key`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, fetchImpl });
    if (!created.ok) throw new Error(`Could not create the link key: ${await errorText(created)}`);
    const { key } = await created.json();
    const link = { url: origin, key, linked_by: username, linked_at: new Date().toISOString() };
    writeJson(emergencyPaths(dir).link, link);
    return link;
}

/**
 * Rows added, changed or deleted on the laptop since base.db, or null if there is no copy yet.
 * `db` is the open working database (the running server's, or one opened by the launcher).
 */
export function pendingChanges(db, dir = emergencyDir()) {
    const paths = emergencyPaths(dir);
    if (!fs.existsSync(paths.base)) return null;
    return diffDatabases(db, paths.base);
}

export function hasChanges(summary) {
    return Boolean(summary && summary.inserted + summary.updated + summary.deleted > 0);
}

/**
 * Downloads a fresh copy of the online data into base.db and working.db.
 * Refuses when working.db still has changes that were not sent (they would be lost).
 * migrate(file): optional, brings the copy to this version's database layout before it is used,
 * so the upgrade itself is never mistaken for an offline change.
 */
export async function downloadCopy(link, { dir = emergencyDir(), migrate, fetchImpl } = {}) {
    const paths = emergencyPaths(dir);
    if (fs.existsSync(paths.working) && fs.existsSync(paths.base)) {
        const db = new Database(paths.working);
        try {
            if (hasChanges(summarizeChanges(pendingChanges(db, dir)))) {
                throw new Error('The emergency server has changes that were not sent to the online site yet; send them first.');
            }
        } finally {
            db.close();
        }
    }
    const response = await call(`${link.url}/api/emergency/snapshot`, { headers: { [KEY_HEADER]: link.key }, timeoutMs: 180_000, fetchImpl });
    if (!response.ok) throw new Error(`Download failed: ${await errorText(response)}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    fs.mkdirSync(dir, { recursive: true });
    const temp = path.join(dir, 'download.tmp.db');
    fs.writeFileSync(temp, bytes);
    try {
        const check = new Database(temp, { readonly: true });
        try {
            if (check.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('The downloaded copy is damaged; try again.');
        } finally {
            check.close();
        }
        if (migrate) await migrate(temp);
        // Fold the write-ahead log in, so a plain file copy is complete.
        const tidy = new Database(temp);
        tidy.pragma('journal_mode = DELETE');
        tidy.close();
        for (const file of [paths.base, paths.working]) {
            for (const extra of ['', '-wal', '-shm']) fs.rmSync(file + extra, { force: true });
        }
        fs.copyFileSync(temp, paths.base);
        fs.copyFileSync(temp, paths.working);
    } finally {
        fs.rmSync(temp, { force: true });
    }
    const working = new Database(paths.working);
    let firstId;
    try {
        firstId = reserveIdRange(working);
    } finally {
        working.close();
    }
    const downloadedAt = new Date().toISOString();
    updateState(dir, { downloaded_at: downloadedAt, online_url: link.url, first_offline_id: firstId, bytes: bytes.length });
    return { downloadedAt, bytes: bytes.length, firstId };
}

/**
 * Sends the laptop's changes to the online site. Returns { status: 'nothing' | 'sent', summary, report }.
 * Safe to repeat: changes that already arrived are recognized and skipped.
 */
export async function sendChanges(db, link, { dir = emergencyDir(), fetchImpl } = {}) {
    const paths = emergencyPaths(dir);
    if (!fs.existsSync(paths.base)) throw new Error('No downloaded copy: nothing to compare with.');
    // The comparison and this image see the same moment (both run without awaiting).
    const image = db.serialize();
    const changes = diffDatabases(db, paths.base);
    const summary = summarizeChanges(changes);
    if (!hasChanges(summary)) return { status: 'nothing', summary };

    // Files attached to messages offline go first, so no message ever points to a missing file.
    const messages = changes.tables.find(entry => entry.table === 'messages');
    const files = new Set([...(messages?.inserted ?? []), ...(messages?.updated ?? []).map(u => u.after)]
        .map(row => row.attachment_path).filter(name => typeof name === 'string' && STORED_NAME.test(name)));
    for (const name of files) {
        const file = path.join(paths.attachments, name);
        if (!fs.existsSync(file)) continue;
        const response = await call(`${link.url}/api/emergency/files/${name}`, {
            method: 'POST',
            headers: { [KEY_HEADER]: link.key, 'Content-Type': 'application/octet-stream' },
            body: fs.readFileSync(file),
            timeoutMs: 300_000,
            fetchImpl,
        });
        if (!response.ok) throw new Error(`File upload failed: ${await errorText(response)}`);
    }

    const response = await call(`${link.url}/api/emergency/merge`, {
        method: 'POST',
        headers: { [KEY_HEADER]: link.key, 'Content-Type': 'application/octet-stream' },
        body: await gzip(Buffer.from(JSON.stringify(changes))),
        timeoutMs: 300_000,
        fetchImpl,
    });
    if (!response.ok) throw new Error(`Sending the changes failed: ${await errorText(response)}`);
    const { report } = await response.json();

    // The online site now has these changes: compare with this moment from now on.
    const temp = `${paths.base}.tmp`;
    fs.writeFileSync(temp, image);
    const tidy = new Database(temp);
    tidy.pragma('journal_mode = DELETE');
    tidy.close();
    fs.renameSync(temp, paths.base);
    // The online site continues its ids after the rows just added: keep the laptop's new ids
    // well above that, so both sides can go on creating rows without using the same id.
    if (report.inserted > 0) reserveIdRange(db, ID_GAP / 10);

    const sentAt = new Date().toISOString();
    const reportFile = path.join(paths.reports, `sent-${sentAt.replace(/[:.]/g, '-')}.json`);
    writeJson(reportFile, { sent_at: sentAt, online_url: link.url, summary, report });
    updateState(dir, { last_sent_at: sentAt, last_report: reportFile, last_conflicts: report.conflicts.length });
    return { status: 'sent', summary, report, reportFile };
}

// --- Automatic sending while the emergency server runs ---------------------------------------

let loop = null;

/**
 * Runs inside the emergency server: every minute, if there are new changes and the online site
 * answers, sends them. Status for /api/health and the dashboard banner via emergencyStatus().
 */
export function startEmergencySync(getDatabase, { dir = emergencyDir(), intervalMs = 60_000, fetchImpl } = {}) {
    const status = {
        online_url: readLink(dir)?.url ?? null,
        copy_from: readState(dir).downloaded_at ?? null,
        online_reachable: null,
        last_checked_at: null,
        last_sent_at: readState(dir).last_sent_at ?? null,
        last_conflicts: readState(dir).last_conflicts ?? 0,
        unsent_changes: null,
        error: null,
    };
    const changeCounter = () => getDatabase().prepare('SELECT total_changes() AS n').get().n;
    let sentAtCounter = null;
    let running = false;

    try {
        status.unsent_changes = hasChanges(summarizeChanges(pendingChanges(getDatabase(), dir)));
        if (!status.unsent_changes) sentAtCounter = changeCounter();
    } catch (err) {
        status.error = err.message;
    }

    const tick = async () => {
        if (running) return;
        running = true;
        try {
            const link = readLink(dir);
            if (!link) return;
            const counter = changeCounter();
            if (sentAtCounter !== null && counter !== sentAtCounter) status.unsent_changes = true;
            status.online_reachable = await onlineReachable(link, { fetchImpl });
            status.last_checked_at = new Date().toISOString();
            if (!status.online_reachable || (sentAtCounter !== null && counter === sentAtCounter)) return;
            const result = await sendChanges(getDatabase(), link, { dir, fetchImpl });
            sentAtCounter = changeCounter();
            status.unsent_changes = false;
            status.error = null;
            if (result.status === 'sent') {
                status.last_sent_at = new Date().toISOString();
                status.last_conflicts = result.report.conflicts.length;
                const s = result.summary;
                console.log(`Emergency server: changes sent to ${link.url} (${s.inserted} added, ${s.updated} changed, ${s.deleted} deleted; ${result.report.conflicts.length} not applied, see ${result.reportFile}).`);
            }
        } catch (err) {
            if (status.error !== err.message) console.error(`Emergency server: sending changes failed, will retry: ${err.message}`);
            status.error = err.message;
        } finally {
            running = false;
        }
    };

    const timer = setInterval(() => void tick(), intervalMs);
    timer.unref();
    const first = setTimeout(() => void tick(), 5_000);
    first.unref();
    loop = {
        tick,
        stop: () => { clearInterval(timer); clearTimeout(first); loop = null; },
        status: () => {
            if (sentAtCounter !== null && changeCounter() !== sentAtCounter) status.unsent_changes = true;
            return { ...status };
        },
    };
    return loop;
}

/** Status for /api/health, or null when this server is not an emergency server. */
export function emergencyStatus() {
    return loop ? loop.status() : null;
}
