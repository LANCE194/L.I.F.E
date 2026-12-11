/**
 * Emergency offline server: finding the changes made offline and merging them into the online
 * database without losing what was changed online during the outage.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { applyChanges, diffDatabases, reserveIdRange, summarizeChanges, ID_GAP } from '../lib/emergencySync.js';

const Database = createRequire(import.meta.url)('better-sqlite3');
const SCHEMA = fs.readFileSync(new URL('../../database/schema.sql', import.meta.url), 'utf-8');

function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'life-emergency-'));
    const basePath = path.join(dir, 'base.db');
    const base = new Database(basePath);
    base.exec(SCHEMA);
    base.pragma('foreign_keys = ON');
    base.prepare("INSERT INTO trainees (full_name, organization, consent_given) VALUES ('Ana Reyes', 'Nursing', 1)").run();
    base.prepare("INSERT INTO trainees (full_name, organization, consent_given) VALUES ('Ben Cruz', 'Nursing', 1)").run();
    base.prepare("INSERT INTO users (username, password_hash, role) VALUES ('admin', 'h', 'admin')").run();
    base.prepare("INSERT INTO announcements (title, body, audience) VALUES ('Old news', 'x', 'all')").run();
    base.prepare("INSERT INTO announcements (title, body, audience) VALUES ('Keep me', 'y', 'all')").run();
    base.close();
    const copy = name => {
        fs.copyFileSync(basePath, path.join(dir, name));
        const db = new Database(path.join(dir, name));
        db.pragma('foreign_keys = ON');
        return db;
    };
    return { dir, basePath, work: copy('work.db'), online: copy('online.db') };
}

test('offline ids start far above the online ids', () => {
    const { dir, work, online } = setup();
    const start = reserveIdRange(work);
    assert.equal(start, 2 * ID_GAP); // at least ID_GAP above the highest id, rounded
    const id = work.prepare("INSERT INTO trainees (full_name, consent_given) VALUES ('Offline', 1)").run().lastInsertRowid;
    assert.equal(Number(id), 2 * ID_GAP + 1);
    work.close(); online.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

test('offline additions, edits and deletions reach the online site; online edits are kept', () => {
    const { dir, basePath, work, online } = setup();
    reserveIdRange(work);

    // Offline on the laptop.
    const carlo = work.prepare("INSERT INTO trainees (full_name, organization, consent_given) VALUES ('Carlo Bautista', 'Red Cross', 1)").run().lastInsertRowid;
    const session = work.prepare("INSERT INTO sessions (trainee_id, duration_sec, total_compressions, avg_bpm, elbow_lock_pct, accuracy_pct) VALUES (?, 120, 200, 110, 90, 85)").run(carlo).lastInsertRowid;
    work.prepare('INSERT INTO session_details (session_id, ts, bpm, elbow_angle, elbow_locked) VALUES (?, 1, 110, 170, 1)').run(session);
    work.prepare("UPDATE trainees SET full_name = 'Ana R. Reyes' WHERE trainee_id = 1").run();          // edited offline only
    work.prepare("UPDATE trainees SET organization = 'Offline org' WHERE trainee_id = 2").run();        // edited on both sides
    work.prepare("DELETE FROM announcements WHERE title = 'Old news'").run();
    work.prepare("DELETE FROM announcements WHERE title = 'Keep me'").run();                           // changed online meanwhile
    work.prepare("UPDATE settings SET value = '115' WHERE key = 'metronome_bpm'").run();

    // Meanwhile on the online site.
    online.prepare("UPDATE trainees SET organization = 'Online org' WHERE trainee_id = 2").run();
    online.prepare("UPDATE announcements SET body = 'edited online' WHERE title = 'Keep me'").run();
    const online3 = online.prepare("INSERT INTO trainees (full_name, consent_given) VALUES ('Online newcomer', 1)").run().lastInsertRowid;

    const changes = diffDatabases(work, basePath);
    const summary = summarizeChanges(changes);
    assert.equal(summary.tables.trainees.inserted, 1);
    assert.equal(summary.tables.trainees.updated, 2);
    assert.equal(summary.tables.sessions.inserted, 1);
    assert.equal(summary.tables.announcements.deleted, 2);
    assert.equal(summary.tables.settings.updated, 1);

    // Travels as JSON, like the real upload.
    const report = applyChanges(online, JSON.parse(JSON.stringify(changes)));
    const trainees = online.prepare('SELECT trainee_id, full_name, organization FROM trainees ORDER BY trainee_id').all();
    assert.deepEqual(trainees.map(t => t.full_name), ['Ana R. Reyes', 'Ben Cruz', 'Online newcomer', 'Carlo Bautista']);
    assert.equal(trainees[1].organization, 'Online org', 'a column changed on both sides keeps the online value');
    assert.equal(Number(online3), 3, 'online ids continue normally');
    assert.equal(online.prepare('SELECT COUNT(*) AS n FROM sessions WHERE trainee_id = ?').get(carlo).n, 1);
    assert.equal(online.prepare('SELECT COUNT(*) AS n FROM session_details WHERE session_id = ?').get(session).n, 1);
    assert.deepEqual(online.prepare('SELECT title FROM announcements').all().map(a => a.title), ['Keep me']);
    assert.equal(online.prepare("SELECT value FROM settings WHERE key = 'metronome_bpm'").get().value, '115');
    assert.ok(report.conflicts.some(c => c.table === 'trainees' && /organization/.test(c.reason)));
    assert.ok(report.conflicts.some(c => c.table === 'announcements' && /kept/.test(c.reason)));
    assert.equal(online.prepare('PRAGMA foreign_key_check').all().length, 0);

    work.close(); online.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

test('sessions of a trainee deleted online are dropped and reported, not left broken', () => {
    const { dir, basePath, work, online } = setup();
    reserveIdRange(work);
    work.prepare("INSERT INTO sessions (trainee_id, duration_sec, total_compressions, avg_bpm, elbow_lock_pct, accuracy_pct) VALUES (2, 120, 200, 110, 90, 85)").run();
    online.prepare('DELETE FROM trainees WHERE trainee_id = 2').run();
    const report = applyChanges(online, diffDatabases(work, basePath));
    assert.equal(online.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
    assert.equal(report.dropped, 1);
    assert.ok(report.conflicts.some(c => /deleted on the online site/.test(c.reason)));
    work.close(); online.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

test('the same username created on both sides: the online account wins, the clash is reported', () => {
    const { dir, basePath, work, online } = setup();
    reserveIdRange(work);
    work.prepare("INSERT INTO users (username, password_hash, role) VALUES ('maria', 'offline', 'trainer')").run();
    online.prepare("INSERT INTO users (username, password_hash, role) VALUES ('maria', 'online', 'trainer')").run();
    const report = applyChanges(online, diffDatabases(work, basePath));
    assert.equal(online.prepare("SELECT password_hash FROM users WHERE username = 'maria'").get().password_hash, 'online');
    assert.ok(report.conflicts.some(c => c.table === 'users' && /not added/.test(c.reason)));
    work.close(); online.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

test('a damaged list of changes is refused and changes nothing', () => {
    const { dir, online, work } = setup();
    assert.throws(() => applyChanges(online, { tables: [{ table: 'trainees' }] }), /damaged/);
    assert.throws(() => applyChanges(online, null), /No list/);
    work.close(); online.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

test('sending the same changes twice changes nothing the second time (lost reply)', () => {
    const { dir, basePath, work, online } = setup();
    reserveIdRange(work);
    work.prepare("INSERT INTO trainees (full_name, consent_given) VALUES ('Dina Lopez', 1)").run();
    work.prepare("UPDATE trainees SET full_name = 'Ana R. Reyes' WHERE trainee_id = 1").run();
    const changes = JSON.parse(JSON.stringify(diffDatabases(work, basePath)));
    applyChanges(online, changes);
    const again = applyChanges(online, changes);
    assert.equal(again.inserted + again.updated + again.deleted, 0);
    assert.equal(again.conflicts.length, 0);
    assert.equal(online.prepare("SELECT COUNT(*) AS n FROM trainees WHERE full_name = 'Dina Lopez'").get().n, 1);
    work.close(); online.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

test('a trainee deleted offline is kept if a session was recorded for them online meanwhile', () => {
    const { dir, basePath, work, online } = setup();
    reserveIdRange(work);
    work.prepare('DELETE FROM trainees WHERE trainee_id = 1').run();
    online.prepare('INSERT INTO sessions (trainee_id, duration_sec, total_compressions) VALUES (1, 60, 100)').run();
    const report = applyChanges(online, diffDatabases(work, basePath));
    assert.equal(online.prepare('SELECT COUNT(*) AS n FROM trainees WHERE trainee_id = 1').get().n, 1);
    assert.equal(online.prepare('SELECT COUNT(*) AS n FROM sessions WHERE trainee_id = 1').get().n, 1);
    assert.ok(report.conflicts.some(c => /records were added/.test(c.reason)));
    work.close(); online.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

test('a trainee deleted offline together with their old sessions is deleted online', () => {
    const { dir, basePath, work, online } = setup();
    online.prepare('INSERT INTO sessions (trainee_id, duration_sec, total_compressions) VALUES (1, 60, 100)').run();
    online.close();
    // Both sides start from a copy that already has the session.
    const seeded = new Database(basePath);
    seeded.prepare('INSERT INTO sessions (trainee_id, duration_sec, total_compressions) VALUES (1, 60, 100)').run();
    seeded.close();
    work.close();
    fs.copyFileSync(basePath, path.join(dir, 'work.db'));
    fs.copyFileSync(basePath, path.join(dir, 'online.db'));
    const w = new Database(path.join(dir, 'work.db')); w.pragma('foreign_keys = ON');
    const o = new Database(path.join(dir, 'online.db')); o.pragma('foreign_keys = ON');
    w.prepare('DELETE FROM trainees WHERE trainee_id = 1').run(); // cascades to the session
    const report = applyChanges(o, diffDatabases(w, basePath));
    assert.equal(o.prepare('SELECT COUNT(*) AS n FROM trainees WHERE trainee_id = 1').get().n, 0);
    assert.equal(o.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
    assert.equal(report.conflicts.length, 0);
    w.close(); o.close();
    fs.rmSync(dir, { recursive: true, force: true });
});
