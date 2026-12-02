/**
 * Password hashing off the main thread.
 *
 * bcrypt deliberately takes ~0.1 s per check on a laptop and well over a second on a small cloud
 * instance. bcryptjs runs in JavaScript, so on the main thread every sign-in froze the whole
 * server: when a class signed in together, every other request (live updates, saving sessions)
 * waited behind them. Its "async" mode only yields every 100 ms, which barely helps.
 *
 * Here the same bcryptjs code runs in a small pool of worker threads, so the server keeps
 * answering while passwords are checked. Hashes are unchanged ($2a$ bcrypt), so existing
 * accounts keep working. If worker threads are unavailable, it falls back to bcryptjs async.
 */

import { Worker } from 'worker_threads';
import { createRequire } from 'module';
import os from 'os';
import bcrypt from 'bcryptjs';

const require = createRequire(import.meta.url);
const BCRYPT_PATH = require.resolve('bcryptjs');
const POOL_SIZE = Math.max(1, Math.min(2, (os.availableParallelism?.() ?? os.cpus().length) - 1));

const WORKER_SOURCE = `
const { parentPort } = require('worker_threads');
const bcrypt = require(${JSON.stringify(BCRYPT_PATH)});
parentPort.on('message', ({ id, op, password, hashOrRounds }) => {
    try {
        const result = op === 'compare'
            ? bcrypt.compareSync(password, hashOrRounds)
            : bcrypt.hashSync(password, hashOrRounds);
        parentPort.postMessage({ id, result });
    } catch (error) {
        parentPort.postMessage({ id, error: error.message });
    }
});`;

const pool = []; // { worker, pending: Map<id, { resolve, reject }> }
let nextId = 1;
let workersUnavailable = false;

// Workers stay unref'd, so idle workers never keep the process alive (tests, scripts and shutdown
// can exit). While a check is running, a plain timer keeps the process alive until it answers.
let running = 0;
let keepAlive = null;
function taskStarted() {
    running += 1;
    keepAlive ??= setInterval(() => {}, 60_000);
}
function taskFinished() {
    running -= 1;
    if (running === 0 && keepAlive) {
        clearInterval(keepAlive);
        keepAlive = null;
    }
}

function createSlot() {
    const slot = { worker: new Worker(WORKER_SOURCE, { eval: true }), pending: new Map() };
    slot.worker.on('message', ({ id, result, error }) => {
        const task = slot.pending.get(id);
        if (!task) return;
        slot.pending.delete(id);
        taskFinished();
        if (error) task.reject(new Error(error));
        else task.resolve(result);
    });
    const fail = (error) => {
        for (const task of slot.pending.values()) {
            taskFinished();
            task.reject(error instanceof Error ? error : new Error(String(error)));
        }
        slot.pending.clear();
        const index = pool.indexOf(slot);
        if (index !== -1) pool.splice(index, 1); // replaced on the next request
    };
    slot.worker.on('error', fail);
    slot.worker.on('exit', code => { if (slot.pending.size) fail(new Error(`Password worker stopped (code ${code})`)); else fail(); });
    // Must come after the listeners: adding a 'message' listener refs the worker again.
    slot.worker.unref();
    return slot;
}

function run(op, password, hashOrRounds) {
    if (!workersUnavailable) {
        try {
            while (pool.length < POOL_SIZE) pool.push(createSlot());
            const slot = pool.reduce((best, candidate) => (candidate.pending.size < best.pending.size ? candidate : best));
            const id = nextId++;
            return new Promise((resolve, reject) => {
                slot.pending.set(id, { resolve, reject });
                taskStarted();
                slot.worker.postMessage({ id, op, password, hashOrRounds });
            });
        } catch (error) {
            workersUnavailable = true;
            console.error('Password worker threads unavailable; checking passwords on the main thread:', error.message);
        }
    }
    return op === 'compare' ? bcrypt.compare(password, hashOrRounds) : bcrypt.hash(password, hashOrRounds);
}

/** True when the password matches the bcrypt hash. */
export function verifyPassword(password, hash) {
    return run('compare', password, hash);
}

/** bcrypt hash of the password (10 rounds, as everywhere else in L.I.F.E.). */
export function hashPassword(password, rounds = 10) {
    return run('hash', password, rounds);
}
