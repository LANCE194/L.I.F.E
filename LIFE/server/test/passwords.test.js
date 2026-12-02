/**
 * Password checks on worker threads: same bcrypt hashes as before, and the main thread keeps
 * running (answering other requests) while passwords are checked.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { hashPassword, verifyPassword } from '../lib/passwords.js';

test('hashes are ordinary bcrypt: old hashes verify, new hashes verify with bcryptjs', async () => {
    const oldHash = bcrypt.hashSync('Existing-pass-1', 10);
    assert.equal(await verifyPassword('Existing-pass-1', oldHash), true);
    assert.equal(await verifyPassword('wrong', oldHash), false);

    const newHash = await hashPassword('New-pass-2026');
    assert.match(newHash, /^\$2[aby]\$10\$/);
    assert.equal(bcrypt.compareSync('New-pass-2026', newHash), true);
});

test('the main thread keeps running while passwords are checked', async () => {
    const hash = bcrypt.hashSync('Class-pass-1', 10);
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 5);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => verifyPassword(i === 0 ? 'Class-pass-1' : 'wrong', hash)));
    clearInterval(timer);
    assert.deepEqual(results, [true, false, false, false, false, false]);
    // On the main thread the timer could not fire until every check had finished.
    assert.ok(ticks >= 3, `main thread was blocked (timer ran ${ticks} times)`);
});
