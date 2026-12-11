/**
 * Emergency server, end to end: an online server (throwaway database) and a laptop folder that
 * links, downloads a copy, works offline and sends its changes back.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'life-emergency-link-'));
process.env.LIFE_DB_PATH = path.join(tempDir, 'online', 'life.db');
process.env.LIFE_SECRET_PATH = path.join(tempDir, 'secret');
process.env.NODE_ENV = 'test';
const laptopDir = path.join(tempDir, 'laptop');

const Database = createRequire(import.meta.url)('better-sqlite3');
const { createApp } = await import('../index.js');
const { initializeDatabase, closeDatabase, prepare } = await import('../db.js');
const { seedAdmin, INITIAL_ADMIN } = await import('../seed_admin.js');
const { hashPassword } = await import('../lib/passwords.js');
const { attachmentsDir } = await import('../lib/attachments.js');
const link = await import('../lib/emergencyLink.js');

let server;
let url;

before(async () => {
    fs.mkdirSync(path.dirname(process.env.LIFE_DB_PATH), { recursive: true });
    initializeDatabase();
    seedAdmin();
    prepare('UPDATE users SET must_change_password = 0').run();
    prepare("INSERT INTO trainees (full_name, organization, consent_given) VALUES ('Ana Reyes', 'Nursing', 1)").run();
    server = createApp().listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    url = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
    server?.close();
    closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
});

test('only an admin with the right password can link a laptop', async () => {
    await assert.rejects(link.linkToOnline({ url, username: INITIAL_ADMIN.username, password: 'wrong', dir: laptopDir }), /Sign-in failed/);
    const snapshot = await fetch(`${url}/api/emergency/snapshot`);
    assert.equal(snapshot.status, 401);
    const bad = await fetch(`${url}/api/emergency/snapshot`, { headers: { 'X-Life-Emergency-Key': 'x'.repeat(64) } });
    assert.equal(bad.status, 401);
});

test('link, download, work offline, send: the online site gets every change', async () => {
    const linked = await link.linkToOnline({ url, username: INITIAL_ADMIN.username, password: INITIAL_ADMIN.password, dir: laptopDir });
    assert.equal(linked.url, url);
    assert.match(linked.key, /^[0-9a-f]{64}$/);
    const copy = await link.downloadCopy(linked, { dir: laptopDir });
    assert.ok(copy.firstId >= 10_000_000);

    const paths = link.emergencyPaths(laptopDir);
    const work = new Database(paths.working);
    work.pragma('foreign_keys = ON');
    // Everyone signs in with the online accounts.
    assert.ok(work.prepare("SELECT 1 FROM users WHERE username = 'admin'").get());

    // Offline: a new trainee with an account, a session, and a message with a photo.
    const traineeId = Number(work.prepare("INSERT INTO trainees (full_name, organization, consent_given) VALUES ('Offline Trainee', 'Red Cross', 1)").run().lastInsertRowid);
    const hash = await hashPassword('Secret-pass-123');
    const userId = Number(work.prepare("INSERT INTO users (username, password_hash, role, trainee_id) VALUES ('offline.trainee', ?, 'trainee', ?)").run(hash, traineeId).lastInsertRowid);
    work.prepare('INSERT INTO sessions (trainee_id, duration_sec, total_compressions, avg_bpm) VALUES (?, 120, 230, 112)').run(traineeId);
    const fileName = 'ab'.repeat(16);
    fs.mkdirSync(paths.attachments, { recursive: true });
    fs.writeFileSync(path.join(paths.attachments, fileName), 'photo bytes');
    work.prepare("INSERT INTO messages (sender_id, recipient_id, body, attachment_name, attachment_type, attachment_size, attachment_path) VALUES (?, 1, 'Here', 'p.jpg', 'image/jpeg', 11, ?)").run(userId, fileName);
    work.prepare("UPDATE trainees SET organization = 'Nursing 2' WHERE full_name = 'Ana Reyes'").run();

    // A fresh download now would lose these changes.
    work.close();
    await assert.rejects(link.downloadCopy(linked, { dir: laptopDir }), /not sent/);
    const db = new Database(paths.working);
    db.pragma('foreign_keys = ON');

    const result = await link.sendChanges(db, linked, { dir: laptopDir });
    assert.equal(result.status, 'sent');
    assert.equal(result.report.conflicts.length, 0, JSON.stringify(result.report.conflicts));
    assert.ok(prepare("SELECT 1 FROM trainees WHERE full_name = 'Offline Trainee'").get());
    assert.equal(prepare('SELECT trainee_id FROM users WHERE username = ?').get('offline.trainee').trainee_id, traineeId);
    assert.equal(prepare('SELECT COUNT(*) AS n FROM sessions WHERE trainee_id = ?').get(traineeId).n, 1);
    assert.equal(prepare("SELECT organization FROM trainees WHERE full_name = 'Ana Reyes'").get().organization, 'Nursing 2');
    assert.equal(fs.readFileSync(path.join(attachmentsDir(), fileName), 'utf-8'), 'photo bytes');
    assert.ok(fs.existsSync(result.reportFile));

    // The account made offline can sign in to the online site.
    const login = await fetch(`${url}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'offline.trainee', password: 'Secret-pass-123' }),
    });
    assert.equal(login.status, 200);

    // Nothing new: nothing is sent. New offline rows stay clear of the online ids.
    assert.equal((await link.sendChanges(db, linked, { dir: laptopDir })).status, 'nothing');
    const onlineNext = Number(prepare("INSERT INTO trainees (full_name, consent_given) VALUES ('Online after', 1)").run().lastInsertRowid);
    const laptopNext = Number(db.prepare("INSERT INTO trainees (full_name, consent_given) VALUES ('Laptop after', 1)").run().lastInsertRowid);
    assert.ok(laptopNext > onlineNext + 100_000, `${laptopNext} vs ${onlineNext}`);
    const second = await link.sendChanges(db, linked, { dir: laptopDir });
    assert.equal(second.summary.inserted, 1);
    assert.equal(second.report.conflicts.length, 0);
    db.close();
});

test('linking again cuts off the old key', async () => {
    const first = link.readLink(laptopDir);
    await link.linkToOnline({ url, username: INITIAL_ADMIN.username, password: INITIAL_ADMIN.password, dir: path.join(tempDir, 'other') });
    const old = await fetch(`${url}/api/emergency/snapshot`, { headers: { 'X-Life-Emergency-Key': first.key } });
    assert.equal(old.status, 401);
});

test('a trainee account cannot create a link key', async () => {
    const login = await fetch(`${url}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'offline.trainee', password: 'Secret-pass-123' }),
    });
    assert.equal(login.status, 200);
    const { token } = await login.json();
    const created = await fetch(`${url}/api/emergency/key`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    assert.equal(created.status, 403);
});
