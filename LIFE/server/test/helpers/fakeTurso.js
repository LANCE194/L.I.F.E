/**
 * A fake Turso HTTP API (Hrana /v2/pipeline) backed by an in-memory SQLite database, so tests
 * exercise the real HTTP transport code. Used by cloudSync.test.js and api.test.js.
 */

import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

function decode(value) {
    switch (value.type) {
        case 'null': return null;
        case 'integer': return BigInt(value.value);
        case 'float': return value.value;
        case 'text': return value.value;
        case 'blob': return Buffer.from(value.base64, 'base64');
        default: throw new Error(`unknown value type ${value.type}`);
    }
}

function encode(value) {
    if (value === null) return { type: 'null' };
    if (Buffer.isBuffer(value)) return { type: 'blob', base64: value.toString('base64').replace(/=+$/, '') };
    if (typeof value === 'bigint' || Number.isInteger(value)) return { type: 'integer', value: String(value) };
    if (typeof value === 'number') return { type: 'float', value };
    return { type: 'text', value };
}

/** A fake Turso: returns { fetch, calls, remote, failing } where remote is the cloud database. */
export function fakeTurso({ token = 'secret-token' } = {}) {
    const remote = new Database(':memory:');
    remote.defaultSafeIntegers(true);
    const state = { calls: 0, failing: false, remote };
    state.fetch = async (url, options) => {
        state.calls += 1;
        if (state.failing) throw new Error('getaddrinfo ENOTFOUND');
        assert.match(url, /^https:\/\/life-test\.turso\.io\/v2\/pipeline$/);
        if (options.headers.Authorization !== `Bearer ${token}`) {
            return new Response('{"error":"Unauthorized"}', { status: 401 });
        }
        const { requests } = JSON.parse(options.body);
        const results = requests.map(request => {
            if (request.type === 'close') return { type: 'ok', response: { type: 'close' } };
            try {
                const statement = remote.prepare(request.stmt.sql);
                const args = request.stmt.args.map(decode);
                if (statement.reader) {
                    const cols = statement.columns().map(col => ({ name: col.name, decltype: col.type }));
                    const rows = statement.raw(true).all(...args).map(row => row.map(encode));
                    return { type: 'ok', response: { type: 'execute', result: { cols, rows, affected_row_count: 0 } } };
                }
                const info = statement.run(...args);
                return { type: 'ok', response: { type: 'execute', result: { cols: [], rows: [], affected_row_count: Number(info.changes) } } };
            } catch (err) {
                return { type: 'error', error: { message: err.message } };
            }
        });
        return new Response(JSON.stringify({ baton: null, base_url: null, results }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
        });
    };
    return state;
}

