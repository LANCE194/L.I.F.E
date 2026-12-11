/**
 * L.I.F.E. Emergency offline server: finding and merging the changes made offline.
 *
 * During an outage the training laptop runs the whole system on a WORKING copy of the online
 * database, and keeps the copy it started from as the BASE. When the internet is back:
 *
 *   1. diffDatabases(base, working) lists every row added, changed or deleted offline, table by
 *      table (all tables, generically, by primary key).
 *   2. The online server applies that list with applyChanges(): a three-way merge against its
 *      own current data, so changes made online during the outage are never overwritten:
 *        - added rows are inserted with their own ids (offline ids start far above the online
 *          ones, see reserveIdRange, so they cannot collide);
 *        - a changed row takes the offline value only for the columns changed offline, and only
 *          where the online value is still the one the laptop started from; a column changed
 *          on both sides keeps the online value and is reported as a conflict;
 *        - a deleted row is deleted only if nobody changed it online;
 *        - rows whose parent was deleted online (e.g. a session of a removed trainee) are
 *          dropped and reported.
 *      Everything runs in one transaction: the merge is applied completely or not at all.
 */

/** Never copied between the laptop and the online site. */
export const EXCLUDED_TABLES = new Set(['live_status', 'emergency_keys', 'sqlite_sequence']);
/** Settings that belong to each installation, not to the shared data. */
const EXCLUDED_SETTINGS = new Set(['schema_version']);
/** Offline ids start at least this far above the highest online id. */
export const ID_GAP = 10_000_000;

const quote = name => `"${String(name).replace(/"/g, '""')}"`;

export function dataTables(db, schema = 'main') {
    return db.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
        .all().map(row => row.name).filter(name => !EXCLUDED_TABLES.has(name));
}

export function tableColumns(db, table, schema = 'main') {
    return db.prepare(`PRAGMA ${schema}.table_info(${quote(table)})`).all();
}

function primaryKey(columns) {
    return columns.filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk).map(column => column.name);
}

/** JSON-safe value (binary data as base64). */
export function encodeValue(value) {
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { $b64: Buffer.from(value).toString('base64') };
    if (typeof value === 'bigint') return Number(value);
    return value;
}

export function decodeValue(value) {
    if (value && typeof value === 'object' && typeof value.$b64 === 'string') return Buffer.from(value.$b64, 'base64');
    return value;
}

const encodeRow = row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, encodeValue(value)]));

function sameValue(a, b) {
    const x = encodeValue(a ?? null);
    const y = encodeValue(b ?? null);
    if (x && typeof x === 'object') return Boolean(y && typeof y === 'object' && x.$b64 === y.$b64);
    // SQLite may hand back 1 vs 1.0 or '5' vs 5 after a round trip through JSON.
    if (typeof x === 'number' || typeof y === 'number') return x !== null && y !== null && Number(x) === Number(y);
    return x === y;
}

/**
 * Rows added, changed and deleted in `workDb` compared with the base database file at `basePath`.
 * workDb: an open better-sqlite3 database (the base is attached read-only for the comparison).
 */
export function diffDatabases(workDb, basePath) {
    workDb.prepare('ATTACH DATABASE ? AS base').run(basePath);
    try {
        const tables = [];
        const baseTables = new Set(dataTables(workDb, 'base'));
        for (const table of dataTables(workDb)) {
            if (!baseTables.has(table)) continue; // created by a newer version on this side only
            const workColumns = tableColumns(workDb, table).map(column => column.name);
            const baseColumnNames = new Set(tableColumns(workDb, table, 'base').map(column => column.name));
            const columns = workColumns.filter(name => baseColumnNames.has(name));
            const pk = primaryKey(tableColumns(workDb, table));
            if (pk.length === 0) continue;
            const t = quote(table);
            const pkJoin = pk.map(c => `m.${quote(c)} IS b.${quote(c)}`).join(' AND ');
            const order = pk.map(c => quote(c)).join(', ');
            const skipSetting = table === 'settings' ? `AND x.key NOT IN (${[...EXCLUDED_SETTINGS].map(() => '?').join(', ')})` : '';
            const settingArgs = table === 'settings' ? [...EXCLUDED_SETTINGS] : [];

            const inserted = workDb.prepare(
                `SELECT ${columns.map(c => `x.${quote(c)}`).join(', ')} FROM main.${t} x
                 WHERE NOT EXISTS (SELECT 1 FROM base.${t} b WHERE ${pk.map(c => `x.${quote(c)} IS b.${quote(c)}`).join(' AND ')}) ${skipSetting}
                 ORDER BY ${order}`).all(...settingArgs).map(encodeRow);
            const deleted = workDb.prepare(
                `SELECT ${columns.map(c => `x.${quote(c)}`).join(', ')} FROM base.${t} x
                 WHERE NOT EXISTS (SELECT 1 FROM main.${t} m WHERE ${pk.map(c => `x.${quote(c)} IS m.${quote(c)}`).join(' AND ')}) ${skipSetting}
                 ORDER BY ${order}`).all(...settingArgs).map(encodeRow);
            const differs = columns.map(c => `m.${quote(c)} IS NOT b.${quote(c)}`).join(' OR ');
            const changedFilter = table === 'settings' ? `AND m.key NOT IN (${[...EXCLUDED_SETTINGS].map(() => '?').join(', ')})` : '';
            const after = workDb.prepare(
                `SELECT ${columns.map(c => `m.${quote(c)}`).join(', ')} FROM main.${t} m JOIN base.${t} b ON ${pkJoin}
                 WHERE (${differs}) ${changedFilter} ORDER BY ${pk.map(c => `m.${quote(c)}`).join(', ')}`).all(...settingArgs);
            const before = workDb.prepare(
                `SELECT ${columns.map(c => `b.${quote(c)}`).join(', ')} FROM main.${t} m JOIN base.${t} b ON ${pkJoin}
                 WHERE (${differs}) ${changedFilter} ORDER BY ${pk.map(c => `m.${quote(c)}`).join(', ')}`).all(...settingArgs);
            const updated = after.map((row, index) => ({ before: encodeRow(before[index]), after: encodeRow(row) }));
            if (inserted.length || updated.length || deleted.length) {
                tables.push({ table, pk, columns, inserted, updated, deleted });
            }
        }
        return { tables };
    } finally {
        workDb.prepare('DETACH DATABASE base').run();
    }
}

/** Counts per table, for previews and reports. */
export function summarizeChanges(changes) {
    const summary = { inserted: 0, updated: 0, deleted: 0, tables: {} };
    for (const { table, inserted, updated, deleted } of changes.tables ?? []) {
        summary.inserted += inserted.length;
        summary.updated += updated.length;
        summary.deleted += deleted.length;
        summary.tables[table] = { inserted: inserted.length, updated: updated.length, deleted: deleted.length };
    }
    return summary;
}

function validateChanges(changes) {
    if (!changes || !Array.isArray(changes.tables)) throw Object.assign(new Error('No list of changes was sent.'), { status: 400 });
    for (const entry of changes.tables) {
        if (!entry || typeof entry.table !== 'string' || !Array.isArray(entry.pk) || !Array.isArray(entry.columns)
            || !Array.isArray(entry.inserted) || !Array.isArray(entry.updated) || !Array.isArray(entry.deleted)) {
            throw Object.assign(new Error('The list of changes is damaged.'), { status: 400 });
        }
    }
}

/**
 * Three-way merge of offline changes into `db` (the online database). Returns a report.
 * Tables or columns this database does not have are skipped (reported), so a small version
 * difference between the laptop and the online site does not stop the merge.
 */
export function applyChanges(db, changes) {
    validateChanges(changes);
    const report = { inserted: 0, updated: 0, deleted: 0, unchanged: 0, dropped: 0, conflicts: [], skippedTables: [] };
    const conflict = (table, key, reason) => {
        if (report.conflicts.length < 500) report.conflicts.push({ table, key, reason });
    };
    const known = new Set(dataTables(db));

    // Broken links that were already in the online database are not this merge's business.
    const alreadyBroken = new Set(db.prepare('PRAGMA foreign_key_check').all().map(row => `${row.table}:${row.rowid}`));

    const run = db.transaction(() => {
        db.pragma('defer_foreign_keys = ON');
        const plans = [];
        for (const entry of changes.tables) {
            if (EXCLUDED_TABLES.has(entry.table) || !known.has(entry.table)) {
                report.skippedTables.push(entry.table);
                continue;
            }
            const onlineColumns = tableColumns(db, entry.table);
            const onlinePk = primaryKey(onlineColumns);
            if (onlinePk.join(',') !== entry.pk.join(',')) {
                report.skippedTables.push(entry.table);
                continue;
            }
            const names = new Set(onlineColumns.map(column => column.name));
            plans.push({ ...entry, columns: entry.columns.filter(name => names.has(name)) });
        }

        const keyOf = (pk, row) => Object.fromEntries(pk.map(c => [c, decodeValue(row[c])]));
        const where = pk => pk.map(c => `${quote(c)} IS ?`).join(' AND ');
        const keyArgs = (pk, row) => pk.map(c => decodeValue(row[c]));

        // Inserts, then updates.
        for (const { table, pk, columns, inserted, updated } of plans) {
            if (table === 'settings') {
                // Settings are keyed by name: an offline setting is taken unless it changed online too.
                for (const row of inserted) updated.push({ before: { key: row.key, value: undefined }, after: row });
                inserted.length = 0;
            }
            const t = quote(table);
            const insert = db.prepare(`INSERT INTO ${t} (${columns.map(quote).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
            const existing = db.prepare(`SELECT * FROM ${t} WHERE ${where(pk)}`);
            for (const row of inserted) {
                const current = existing.get(...keyArgs(pk, row));
                if (current) {
                    // Sent before (e.g. the reply to an earlier upload was lost): nothing to do.
                    if (columns.every(c => sameValue(current[c], decodeValue(row[c] ?? null)))) report.unchanged += 1;
                    else conflict(table, keyOf(pk, row), 'not added: this id is already used on the online site');
                    continue;
                }
                try {
                    db.exec('SAVEPOINT row');
                    insert.run(...columns.map(c => decodeValue(row[c] ?? null)));
                    db.exec('RELEASE row');
                    report.inserted += 1;
                } catch (error) {
                    db.exec('ROLLBACK TO row');
                    db.exec('RELEASE row');
                    conflict(table, keyOf(pk, row), `not added: ${error.message}`);
                }
            }
            const select = db.prepare(`SELECT * FROM ${t} WHERE ${where(pk)}`);
            for (const { before, after } of updated) {
                const current = select.get(...keyArgs(pk, after));
                if (!current) {
                    if (table === 'settings') {
                        try {
                            insert.run(...columns.map(c => decodeValue(after[c] ?? null)));
                            report.inserted += 1;
                        } catch (error) {
                            conflict(table, keyOf(pk, after), `not added: ${error.message}`);
                        }
                    } else {
                        conflict(table, keyOf(pk, after), 'deleted on the online site during the outage; the offline change was not applied');
                    }
                    continue;
                }
                const set = [];
                const clashes = [];
                for (const column of columns) {
                    if (pk.includes(column)) continue;
                    const was = before[column] === undefined ? undefined : decodeValue(before[column]);
                    const now = decodeValue(after[column] ?? null);
                    if (was !== undefined && sameValue(was, now)) continue; // not changed offline
                    if (sameValue(current[column], now)) continue; // already the same online
                    if (was === undefined || sameValue(current[column], was)) set.push([column, now]);
                    else clashes.push(column);
                }
                if (clashes.length) conflict(table, keyOf(pk, after), `changed on both sides; kept the online value of ${clashes.join(', ')}`);
                if (set.length === 0) {
                    if (!clashes.length) report.unchanged += 1;
                    continue;
                }
                try {
                    db.exec('SAVEPOINT row');
                    db.prepare(`UPDATE ${t} SET ${set.map(([c]) => `${quote(c)} = ?`).join(', ')} WHERE ${where(pk)}`)
                        .run(...set.map(([, value]) => value), ...keyArgs(pk, after));
                    db.exec('RELEASE row');
                    report.updated += 1;
                } catch (error) {
                    db.exec('ROLLBACK TO row');
                    db.exec('RELEASE row');
                    conflict(table, keyOf(pk, after), `not changed: ${error.message}`);
                }
            }
        }

        // Deletes last. A row is not deleted if it was changed online, or if records that the
        // offline side never saw point to it (e.g. a session recorded online for a trainee who was
        // deleted offline): deleting it would take those records with it.
        const deletedKeys = new Map(plans.map(plan => [plan.table, new Set(plan.deleted.map(row => JSON.stringify(plan.pk.map(c => encodeValue(decodeValue(row[c])))))) ]));
        const children = table => [...known].flatMap(child =>
            db.prepare(`PRAGMA foreign_key_list(${quote(child)})`).all()
                .filter(fk => fk.table === table)
                .map(fk => ({ child, from: fk.from, to: fk.to })));
        const childPk = new Map();
        const hasNewChildren = (table, row) => children(table).some(({ child, from, to }) => {
            if (!childPk.has(child)) childPk.set(child, primaryKey(tableColumns(db, child)));
            const cpk = childPk.get(child);
            const value = to ? decodeValue(row[to]) : decodeValue(row[primaryKey(tableColumns(db, table))[0]]);
            if (value === null || value === undefined || cpk.length === 0) return false;
            const rows = db.prepare(`SELECT ${cpk.map(quote).join(', ')} FROM ${quote(child)} WHERE ${quote(from)} IS ?`).all(value);
            const gone = deletedKeys.get(child) ?? new Set();
            return rows.some(r => !gone.has(JSON.stringify(cpk.map(c => encodeValue(r[c])))));
        });
        for (const { table, pk, columns, deleted } of plans) {
            const t = quote(table);
            const select = db.prepare(`SELECT * FROM ${t} WHERE ${where(pk)}`);
            const remove = db.prepare(`DELETE FROM ${t} WHERE ${where(pk)}`);
            for (const row of deleted) {
                const current = select.get(...keyArgs(pk, row));
                if (!current) continue; // already gone (also deleted online, or by a cascade)
                const untouched = columns.every(column => sameValue(current[column], decodeValue(row[column] ?? null)));
                if (!untouched) {
                    conflict(table, keyOf(pk, row), 'deleted offline but changed on the online site; kept');
                    continue;
                }
                if (hasNewChildren(table, row)) {
                    conflict(table, keyOf(pk, row), 'deleted offline but records were added to it on the online site; kept');
                    continue;
                }
                remove.run(...keyArgs(pk, row));
                report.deleted += 1;
            }
        }

        // Rows that point to something deleted online (e.g. a session of a trainee removed during
        // the outage) cannot be kept: drop them, report them, and repeat until nothing is left.
        for (let round = 0; round < 10; round += 1) {
            const broken = db.prepare('PRAGMA foreign_key_check').all().filter(row => !alreadyBroken.has(`${row.table}:${row.rowid}`));
            if (broken.length === 0) break;
            for (const { table, rowid, parent } of broken) {
                if (rowid === null || rowid === undefined) continue;
                db.prepare(`DELETE FROM ${quote(table)} WHERE rowid = ?`).run(rowid);
                report.dropped += 1;
                conflict(table, { rowid }, `dropped: its ${parent} was deleted on the online site`);
            }
        }
    });
    run();
    return report;
}

/**
 * Working copy for the laptop: offline ids start well above every id in the copy (rounded to
 * a round number), so rows created offline never collide with rows created online meanwhile.
 */
export function reserveIdRange(db, gap = ID_GAP) {
    const hasSequence = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'").get();
    if (!hasSequence) return 0;
    const autoTables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%AUTOINCREMENT%'").all().map(row => row.name);
    let highest = 0;
    for (const table of autoTables) {
        const seq = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(table)?.seq ?? 0;
        const pk = primaryKey(tableColumns(db, table))[0];
        const max = pk ? db.prepare(`SELECT MAX(${quote(pk)}) AS m FROM ${quote(table)}`).get().m ?? 0 : 0;
        highest = Math.max(highest, Number(seq), Number(max));
    }
    const start = Math.ceil((highest + gap) / gap) * gap;
    const update = db.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?');
    const insert = db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)');
    db.transaction(() => {
        for (const table of autoTables) {
            if (update.run(start, table).changes === 0) insert.run(table, start);
        }
    })();
    return start;
}
