#!/usr/bin/env node
/**
 * L.I.F.E. emergency server tool (run on the training laptop; normally started for you by
 * run_emergency.bat or "npm run emergency" in the LIFE folder).
 *
 *   node emergency.js link      sign in to the online site as an admin, link this laptop and
 *                               download a copy of all the data (do this once, while online)
 *   node emergency.js prepare   before starting: send any offline changes, then download a fresh
 *                               copy when the online site answers; otherwise keep the last copy
 *   node emergency.js status    what is linked, how old the copy is, and unsent changes
 *
 * prepare also makes the HTTPS certificate that phones and other computers need for the camera.
 */

import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { createRequire } from 'module';
import {
    downloadCopy, emergencyPaths, hasChanges, linkToOnline, onlineReachable, pendingChanges,
    readLink, readState, sendChanges,
} from './lib/emergencyLink.js';
import { summarizeChanges } from './lib/emergencySync.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const paths = emergencyPaths();
const say = message => console.log(`[Emergency] ${message}`);

function ask(question, { hidden = false } = {}) {
    return new Promise(resolve => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
        if (hidden) {
            // Show nothing while the password is typed.
            rl._writeToOutput = text => { if (text.includes(question)) process.stdout.write(text); };
        }
        rl.question(question, answer => {
            rl.close();
            if (hidden) process.stdout.write('\n');
            resolve(answer.trim());
        });
    });
}

/** Brings a downloaded copy to this version's database layout (same code as a normal start). */
async function migrate(file) {
    const previous = process.env.LIFE_DB_PATH;
    process.env.LIFE_DB_PATH = file;
    const db = await import('./db.js');
    try {
        db.initializeDatabase();
    } finally {
        db.closeDatabase();
        if (previous === undefined) delete process.env.LIFE_DB_PATH;
        else process.env.LIFE_DB_PATH = previous;
    }
}

const describe = s => `${s.inserted} added, ${s.updated} changed, ${s.deleted} deleted`;

function printReport(result) {
    const { report } = result;
    say(`Sent to the online site: ${describe(result.summary)}.`);
    if (report.conflicts.length) {
        say(`${report.conflicts.length} change(s) were not applied because the same records were changed on the online site:`);
        for (const c of report.conflicts.slice(0, 10)) say(`  - ${c.table} ${JSON.stringify(c.key)}: ${c.reason}`);
        if (report.conflicts.length > 10) say(`  ... the full list is in ${result.reportFile}`);
    }
}

async function link() {
    if (!process.stdin.isTTY) throw new Error('Run this in a window where you can type (run_emergency.bat).');
    console.log('');
    say('Link this laptop to the online L.I.F.E. site (needs the internet, done once).');
    const url = await ask('  Online site address (e.g. https://life-cpr.onrender.com): ');
    const username = await ask('  Admin username: ');
    const password = await ask('  Admin password: ', { hidden: true });
    say('Signing in (a sleeping online site can take up to a minute to wake up)...');
    const linked = await linkToOnline({ url, username, password });
    say(`Linked to ${linked.url}.`);
    return linked;
}

async function download(linked) {
    say('Downloading a copy of all the data...');
    const copy = await downloadCopy(linked, { migrate });
    say(`Copy saved (${Math.ceil(copy.bytes / 1024)} KB). Everyone can sign in to the emergency server with their usual username and password.`);
}

function withWorking(fn) {
    if (!fs.existsSync(paths.working)) return null;
    const db = new Database(paths.working);
    try { return fn(db); } finally { db.close(); }
}

async function sendIfNeeded(linked) {
    if (!fs.existsSync(paths.working) || !fs.existsSync(paths.base)) return true;
    const db = new Database(paths.working);
    try {
        const summary = summarizeChanges(pendingChanges(db));
        if (!hasChanges(summary)) return true;
        say(`Sending the changes made on the emergency server (${describe(summary)})...`);
        printReport(await sendChanges(db, linked));
        return true;
    } catch (err) {
        say(`Could not send the changes: ${err.message}`);
        say('They are kept on this laptop and will be sent automatically while the emergency server runs.');
        return false;
    } finally {
        db.close();
    }
}

async function ensureCertificate() {
    const tls = path.join(paths.dir, 'tls');
    const keyFile = path.join(tls, 'key.pem');
    const certFile = path.join(tls, 'cert.pem');
    if (fs.existsSync(keyFile) && fs.existsSync(certFile)) return;
    const selfsigned = require('selfsigned');
    const pems = selfsigned.generate([{ name: 'commonName', value: 'L.I.F.E. emergency server' }], {
        days: 3650,
        keySize: 2048,
        algorithm: 'sha256',
        extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }] }],
    });
    fs.mkdirSync(tls, { recursive: true });
    fs.writeFileSync(keyFile, pems.private, { mode: 0o600 });
    fs.writeFileSync(certFile, pems.cert);
}

async function prepare() {
    let linked = readLink();
    if (!linked) {
        if (!process.stdin.isTTY) throw new Error('This laptop is not linked yet. Run run_emergency.bat once while the internet works.');
        linked = await link();
    }
    await ensureCertificate();
    say(`Checking the online site (${linked.url})...`);
    if (await onlineReachable(linked, { timeoutMs: 20_000 })) {
        const sent = await sendIfNeeded(linked);
        if (sent) await download(linked);
        else say('Keeping the current copy, so the unsent changes are not lost.');
    } else if (fs.existsSync(paths.working)) {
        const state = readState();
        say(`The online site cannot be reached. Starting with the copy from ${new Date(state.downloaded_at).toLocaleString()}.`);
        say('Changes made here are sent to the online site automatically when it can be reached again.');
    } else {
        throw new Error('The online site cannot be reached and this laptop has no copy of the data yet. '
            + 'Run run_emergency.bat once while the internet works, so the copy is ready before an emergency.');
    }
}

async function status() {
    const linked = readLink();
    const state = readState();
    if (!linked) return say('This laptop is not linked to an online site yet (run: node emergency.js link).');
    say(`Online site: ${linked.url} (linked by ${linked.linked_by} on ${new Date(linked.linked_at).toLocaleString()})`);
    say(state.downloaded_at ? `Copy downloaded: ${new Date(state.downloaded_at).toLocaleString()}` : 'No copy downloaded yet.');
    if (state.last_sent_at) say(`Changes last sent: ${new Date(state.last_sent_at).toLocaleString()} (${state.last_conflicts ?? 0} not applied)`);
    const summary = withWorking(db => summarizeChanges(pendingChanges(db)));
    if (summary) say(hasChanges(summary) ? `Not sent yet: ${describe(summary)}` : 'Everything has been sent.');
    say(`Online site reachable now: ${(await onlineReachable(linked)) ? 'yes' : 'no'}`);
}

const command = process.argv[2] || 'status';
const commands = {
    link: async () => download(await link()),
    prepare,
    status,
};

if (!commands[command]) {
    console.error(`Unknown command "${command}". Use: link, prepare or status.`);
    process.exitCode = 1;
} else {
    commands[command]().catch(err => {
        console.error(`[Emergency] ${err.message}`);
        process.exitCode = 1;
    });
}
