/**
 * Permanent online storage (Turso): data written before a restart is back after it, nothing is
 * uploaded over the saved copy when Turso cannot be read, and only changes trigger uploads.
 * A fake Turso HTTP API (Hrana /v2/pipeline) backed by an in-memory SQLite database stands in
 * for the real service, so the real HTTP transport code is exercised.
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    cloudSyncConfig,
    createFileStore,
    createHttpTransport,
    createSnapshotStore,
    isCloudSyncConfigured,
    restoreFromCloud,
    startCloudSync,
} from '../lib/cloudSync.js';
import { fakeTurso } from './helpers/fakeTurso.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'life-cloudsync-'));
after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

const config = { url: 'https://life-test.turso.io', token: 'secret-token' };
const storeFor = (turso, options) => createSnapshotStore(createHttpTransport(config, turso.fetch), options);

function makeLocalDatabase(file) {
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.exec('CREATE TABLE trainees (id INTEGER PRIMARY KEY, name TEXT, photo BLOB)');
    return db;
}

test('configuration: both Turso settings, or neither', () => {
    assert.equal(cloudSyncConfig({}), null);
    assert.equal(isCloudSyncConfigured({}), false);
    assert.deepEqual(
        cloudSyncConfig({ TURSO_DATABASE_URL: ' libsql://life-test.turso.io/ ', TURSO_AUTH_TOKEN: ' abc ' }),
        { url: 'https://life-test.turso.io', token: 'abc' }
    );
    assert.equal(isCloudSyncConfigured({ TURSO_DATABASE_URL: 'libsql://x', TURSO_AUTH_TOKEN: 'y' }), true);
    assert.throws(() => cloudSyncConfig({ TURSO_DATABASE_URL: 'libsql://x' }), /both/);
});

test('data written before a restart is restored after it', async () => {
    const turso = fakeTurso();
    const file = path.join(tempDir, 'roundtrip.db');
    const db = makeLocalDatabase(file);
    const sync = startCloudSync(() => db, storeFor(turso), { intervalMs: 60_000 });

    db.prepare('INSERT INTO trainees (name) VALUES (?)').run('Juan Dela Cruz');
    db.prepare('INSERT INTO trainees (name, photo) VALUES (?, ?)').run('Maria Clara', Buffer.from([0, 1, 2, 255]));
    assert.equal(await sync.flush(), true);
    sync.stop();
    db.close();

    // The machine goes away: the disk is empty after the restart.
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true });

    const result = await restoreFromCloud(file, storeFor(turso));
    assert.equal(result.status, 'restored');
    const reopened = new Database(file);
    assert.deepEqual(
        reopened.prepare('SELECT name, photo FROM trainees ORDER BY id').all(),
        [{ name: 'Juan Dela Cruz', photo: null }, { name: 'Maria Clara', photo: Buffer.from([0, 1, 2, 255]) }]
    );
    assert.equal(reopened.pragma('integrity_check', { simple: true }), 'ok');
    reopened.close();
});

test('a deletion is kept too: deleted data does not come back after a restart', async () => {
    const turso = fakeTurso();
    const file = path.join(tempDir, 'delete.db');
    const db = makeLocalDatabase(file);
    const sync = startCloudSync(() => db, storeFor(turso), { intervalMs: 60_000 });
    db.prepare("INSERT INTO trainees (name) VALUES ('Keep'), ('Remove')").run();
    await sync.flush();
    db.prepare("DELETE FROM trainees WHERE name = 'Remove'").run();
    await sync.flush();
    sync.stop();
    db.close();
    fs.rmSync(file, { force: true });

    await restoreFromCloud(file, storeFor(turso));
    const reopened = new Database(file);
    assert.deepEqual(reopened.prepare('SELECT name FROM trainees').all(), [{ name: 'Keep' }]);
    reopened.close();
    // Only the newest copy is kept in Turso.
    assert.equal(Number(turso.remote.prepare('SELECT COUNT(DISTINCT generation) AS n FROM life_snapshot_chunks').get().n), 1);
});

test('nothing is uploaded when nothing changed', async () => {
    const turso = fakeTurso();
    const db = makeLocalDatabase(path.join(tempDir, 'unchanged.db'));
    const sync = startCloudSync(() => db, storeFor(turso), { intervalMs: 60_000 });
    assert.equal(await sync.flush(), true); // first copy
    const callsAfterFirst = turso.calls;
    assert.equal(await sync.flush(), false);
    assert.equal(turso.calls, callsAfterFirst);
    db.prepare("INSERT INTO trainees (name) VALUES ('New')").run();
    assert.equal(await sync.flush(), true);
    sync.stop();
    db.close();
});

test('changes are uploaded automatically in the background', async () => {
    const turso = fakeTurso();
    const db = makeLocalDatabase(path.join(tempDir, 'background.db'));
    const sync = startCloudSync(() => db, storeFor(turso), { intervalMs: 20 });
    db.prepare("INSERT INTO trainees (name) VALUES ('Auto')").run();
    for (let i = 0; i < 100 && sync.status().pending; i += 1) await new Promise(r => setTimeout(r, 20));
    assert.equal(sync.status().pending, false);
    assert.ok(sync.status().lastSavedAt);
    sync.stop();
    db.close();
});

test('large databases are split into parts and restored intact', async () => {
    const turso = fakeTurso();
    const file = path.join(tempDir, 'large.db');
    const db = makeLocalDatabase(file);
    const insert = db.prepare('INSERT INTO trainees (name, photo) VALUES (?, ?)');
    for (let i = 0; i < 50; i += 1) insert.run(`T${i}`, crypto.getRandomValues(Buffer.alloc(2000)));
    const sync = startCloudSync(() => db, storeFor(turso, { chunkBytes: 4096 }), { intervalMs: 60_000 });
    await sync.flush();
    sync.stop();
    const expected = db.prepare('SELECT name, photo FROM trainees ORDER BY id').all();
    db.close();
    assert.ok(Number(turso.remote.prepare('SELECT COUNT(*) AS n FROM life_snapshot_chunks').get().n) > 10);

    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true });
    await restoreFromCloud(file, storeFor(turso));
    const reopened = new Database(file);
    assert.deepEqual(reopened.prepare('SELECT name, photo FROM trainees ORDER BY id').all(), expected);
    reopened.close();
});

test('an empty Turso database starts a new local database', async () => {
    const turso = fakeTurso();
    const file = path.join(tempDir, 'fresh.db');
    assert.deepEqual(await restoreFromCloud(file, storeFor(turso)), { status: 'empty' });
    assert.equal(fs.existsSync(file), false);
});

test('an existing local database is used as is (it is never older than the cloud copy)', async () => {
    const turso = fakeTurso();
    const file = path.join(tempDir, 'existing.db');
    makeLocalDatabase(file).close();
    assert.deepEqual(await restoreFromCloud(file, storeFor(turso)), { status: 'local' });
    assert.equal(turso.calls, 0);
});

test('if Turso cannot be read, startup fails instead of starting empty', async () => {
    const turso = fakeTurso();
    turso.failing = true;
    const file = path.join(tempDir, 'unreachable.db');
    await assert.rejects(restoreFromCloud(file, storeFor(turso), { attempts: 2, retryDelayMs: 1 }), /not reachable/);
    assert.equal(fs.existsSync(file), false);
});

test('a wrong token is reported clearly', async () => {
    const turso = fakeTurso({ token: 'other' });
    await assert.rejects(
        restoreFromCloud(path.join(tempDir, 'badtoken.db'), storeFor(turso), { attempts: 1 }),
        /HTTP 401 \(check TURSO_AUTH_TOKEN\)/
    );
});

test('a damaged cloud copy is refused, not loaded', async () => {
    const turso = fakeTurso();
    const db = makeLocalDatabase(path.join(tempDir, 'damaged-src.db'));
    const sync = startCloudSync(() => db, storeFor(turso), { intervalMs: 60_000 });
    await sync.flush();
    sync.stop();
    db.close();
    turso.remote.prepare('UPDATE life_snapshot_chunks SET data = ?').run(Buffer.from('garbage'));
    const file = path.join(tempDir, 'damaged.db');
    await assert.rejects(restoreFromCloud(file, storeFor(turso), { attempts: 1 }), /checksum/);
    assert.equal(fs.existsSync(file), false);
});

test('a failed upload is retried and does not replace the saved copy', async () => {
    const turso = fakeTurso();
    const file = path.join(tempDir, 'retry.db');
    const db = makeLocalDatabase(file);
    const sync = startCloudSync(() => db, storeFor(turso), { intervalMs: 60_000 });
    db.prepare("INSERT INTO trainees (name) VALUES ('First')").run();
    await sync.flush();

    turso.failing = true;
    db.prepare("INSERT INTO trainees (name) VALUES ('Second')").run();
    await assert.rejects(sync.flush());
    assert.equal(sync.status().pending, true);
    assert.match(sync.status().lastError, /not reachable/);

    turso.failing = false;
    assert.equal(await sync.flush(), true);
    assert.equal(sync.status().lastError, null);
    sync.stop();
    db.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true });
    await restoreFromCloud(file, storeFor(turso));
    const reopened = new Database(file);
    assert.deepEqual(reopened.prepare('SELECT name FROM trainees ORDER BY id').all(), [{ name: 'First' }, { name: 'Second' }]);
    reopened.close();
});

test('online with Turso, storage counts as permanent (admin password is no longer reset at each start)', async () => {
    const { isEphemeralCloud } = await import('../seed_admin.js');
    const saved = { ...process.env };
    try {
        process.env.RENDER = 'true';
        delete process.env.LIFE_DB_PATH;
        delete process.env.LIFE_STORAGE;
        delete process.env.TURSO_DATABASE_URL;
        delete process.env.TURSO_AUTH_TOKEN;
        assert.equal(isEphemeralCloud(), true);
        process.env.TURSO_DATABASE_URL = 'libsql://life-test.turso.io';
        process.env.TURSO_AUTH_TOKEN = 'abc';
        assert.equal(isEphemeralCloud(), false);
    } finally {
        for (const key of ['RENDER', 'LIFE_DB_PATH', 'LIFE_STORAGE', 'TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN']) {
            if (saved[key] === undefined) delete process.env[key];
            else process.env[key] = saved[key];
        }
    }
});

test('file store: a file is saved in parts, comes back byte for byte, and can be removed', async () => {
    const turso = fakeTurso();
    const files = createFileStore(createHttpTransport(config, turso.fetch), { chunkBytes: 1000, parallel: 3 });
    const source = path.join(tempDir, 'video.bin');
    const content = Buffer.alloc(10_500);
    for (let i = 0; i < content.length; i += 1) content[i] = (i * 37) % 251;
    fs.writeFileSync(source, content);

    const info = await files.put('a'.repeat(32), source);
    assert.deepEqual(info, { bytes: 10_500, chunks: 11 });
    assert.deepEqual((await files.list()).map(row => ({ ...row, bytes: Number(row.bytes) })), [{ name: 'a'.repeat(32), bytes: 10_500 }]);

    const back = path.join(tempDir, 'back.bin');
    assert.equal(await files.get('a'.repeat(32), back), 10_500);
    assert.deepEqual(fs.readFileSync(back), content);
    assert.equal(fs.existsSync(`${back}.restore`), false);
    assert.equal(await files.get('b'.repeat(32), path.join(tempDir, 'none.bin')), null, 'a file never saved');

    // A damaged part is caught by the checksum and leaves nothing behind.
    turso.remote.prepare("UPDATE life_file_chunks SET data = zeroblob(1000) WHERE idx = 4").run();
    const damaged = path.join(tempDir, 'damaged.bin');
    await assert.rejects(files.get('a'.repeat(32), damaged), /checksum/);
    assert.equal(fs.existsSync(damaged) || fs.existsSync(`${damaged}.restore`), false);

    // A cancelled upload leaves only parts without a head row; removeIncomplete() cleans them.
    let partsSent = 0;
    await assert.rejects(files.put('c'.repeat(32), source, { isCancelled: () => (partsSent += 1) > 4 }), /cancelled/);
    assert.equal((await files.list()).some(row => row.name === 'c'.repeat(32)), false);
    assert.ok(await files.removeIncomplete() > 0);
    assert.equal(Number(turso.remote.prepare("SELECT COUNT(*) AS n FROM life_file_chunks WHERE name = ?").get('c'.repeat(32)).n), 0);

    await files.remove('a'.repeat(32));
    assert.equal((await files.list()).length, 0);
    assert.equal(Number(turso.remote.prepare('SELECT COUNT(*) AS n FROM life_file_chunks').get().n), 0);
});
