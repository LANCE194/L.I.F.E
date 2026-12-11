/**
 * L.I.F.E. Database Module
 * SQLite on disk via better-sqlite3 (WAL journal, foreign keys, real transactions).
 *
 * Writes go straight to database/life.db through SQLite's own journal, so a crash or
 * power cut cannot leave a half-written file, and tools such as DB Browser for SQLite
 * can read the database while the server runs.
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { compressionFraction } from './lib/ccf.js';
import { fatigueAnalysis, fatigueCounts } from './lib/fatigue.js';
import { QUIZ_QUESTIONS } from './lib/quiz.js';
import { SURVEY_SECTIONS } from './lib/survey.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATABASE_DIR = path.join(__dirname, '..', 'database');
const SCHEMA_PATH = path.join(DATABASE_DIR, 'schema.sql');

let db = null;
const statementCache = new Map();

// Columns that hold UTC "YYYY-MM-DD HH:MM:SS" text. They are returned to clients as ISO-8601
// with a trailing "Z" so browsers parse them as UTC instead of local time.
const UTC_DATETIME_COLUMNS = new Set([
    'date_time',
    'date_registered',
    'created_at',
    'due_date',
    'updated_at',
    'last_session',
    'expires_at',
    'read_at',
    'unsent_at',
    'pinned_at',
]);
const SQLITE_DATETIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

export function resolveDbPath() {
    const configured = process.env.LIFE_DB_PATH || 'life.db';
    return path.isAbsolute(configured) ? configured : path.join(DATABASE_DIR, configured);
}

function normalizeRow(row) {
    if (!row || typeof row !== 'object') return row;
    for (const key of Object.keys(row)) {
        const value = row[key];
        if (UTC_DATETIME_COLUMNS.has(key) && typeof value === 'string' && SQLITE_DATETIME.test(value)) {
            row[key] = `${value.replace(' ', 'T')}Z`;
        }
    }
    return row;
}

function addColumnIfMissing(table, column, definition) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some(existing => existing.name === column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
}

/**
 * Bring databases created by older versions up to the current schema.
 */
function runMigrations() {
    addColumnIfMissing('sessions', 'client_session_id', 'TEXT');
    addColumnIfMissing('sessions', 'procedure_steps', "TEXT DEFAULT '{}'");
    addColumnIfMissing('users', 'must_change_password', 'INTEGER DEFAULT 0');
    addColumnIfMissing('users', 'token_version', 'INTEGER DEFAULT 0');
    addColumnIfMissing('sessions', 'observation', "TEXT DEFAULT '{}'");
    addColumnIfMissing('trainees', 'weekly_goal', 'INTEGER DEFAULT 3');
    addColumnIfMissing('trainees', 'section_id', 'INTEGER REFERENCES sections(section_id) ON DELETE SET NULL');
    db.exec('CREATE INDEX IF NOT EXISTS idx_trainees_section ON trainees(section_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sections_trainer ON sections(trainer_id)');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_client_session_id ON sessions(client_session_id)');
    migrateUsersForTraineeAccounts();
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_trainee ON users(trainee_id) WHERE trainee_id IS NOT NULL');
    // Schema v4: calibrated default peak prominence 0.02 -> 0.012 (see dashboard calibration
    // tests). Only databases still on the old default are changed; custom values are kept.
    const version = Number(db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get()?.value || 0);
    if (version < 4) {
        db.prepare("UPDATE settings SET value = '0.012' WHERE key = 'peak_prominence' AND CAST(value AS REAL) = 0.02").run();
    }
    // Schema v5: chest compression fraction for sessions saved before it was recorded, worked out
    // from their stored compression times.
    if (version < 5) backfillCompressionFraction();
    // Schema v6: rescuer fatigue (start vs end of the session) for sessions saved before it was
    // recorded, from their stored compression records.
    if (version < 6) backfillFatigue();
    // Schema v7: editable quiz questions and survey statements (seeded with the defaults) and messages.
    seedQuestionBanks();
    // Schema v8: sections (trainees.section_id, sections table); nothing to convert, sectioning
    // stays off until the admin creates the first section.
    // Schema v9: files attached to messages (the files themselves are in database/attachments/).
    addColumnIfMissing('messages', 'attachment_name', 'TEXT');
    addColumnIfMissing('messages', 'attachment_type', 'TEXT');
    addColumnIfMissing('messages', 'attachment_size', 'INTEGER');
    addColumnIfMissing('messages', 'attachment_path', 'TEXT');
    // Schema v10: unsend, pin and forward messages (message_hidden and conversation_cleared are
    // created by schema.sql).
    addColumnIfMissing('messages', 'unsent_at', 'TEXT');
    addColumnIfMissing('messages', 'pinned_at', 'TEXT');
    addColumnIfMissing('messages', 'pinned_by', 'INTEGER');
    addColumnIfMissing('messages', 'forwarded', 'INTEGER DEFAULT 0');
    // Schema v11: the camera is asked for 60 frames per second (was 30). Body and hand tracking
    // now run at the same time in background workers, so the extra frames give finer compression
    // timing. Only databases still on the old default are changed; a custom rate is kept.
    if (version < 11) {
        db.prepare("UPDATE settings SET value = '60' WHERE key = 'camera_framerate' AND value = '30'").run();
    }
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_version', '11')").run();
}

/** Fill the quiz and survey banks with the default questions the first time (never overwrites edits). */
export function seedQuestionBanks({ quizOnly = false, surveyOnly = false, overwrite = false } = {}, updatedBy = null) {
    const insertQuestion = db.prepare(`
        INSERT INTO quiz_questions (question_id, topic, text, choices, answer, explanation, position, is_active, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(question_id) DO ${overwrite ? `UPDATE SET topic = excluded.topic, text = excluded.text, choices = excluded.choices,
            answer = excluded.answer, explanation = excluded.explanation, is_active = 1, updated_by = excluded.updated_by, updated_at = datetime('now')` : 'NOTHING'}
    `);
    const insertItem = db.prepare(`
        INSERT INTO survey_items (code, section, text, position, is_active, updated_by) VALUES (?, ?, ?, ?, 1, ?)
        ON CONFLICT(code) DO ${overwrite ? "UPDATE SET section = excluded.section, text = excluded.text, is_active = 1, updated_by = excluded.updated_by, updated_at = datetime('now')" : 'NOTHING'}
    `);
    db.transaction(() => {
        if (!surveyOnly && (overwrite || !db.prepare('SELECT 1 FROM quiz_questions LIMIT 1').get())) {
            QUIZ_QUESTIONS.forEach((q, i) => insertQuestion.run(q.id, q.topic, q.text, JSON.stringify(q.choices), q.answer, q.explanation, (i + 1) * 10, updatedBy));
        }
        if (!quizOnly && (overwrite || !db.prepare('SELECT 1 FROM survey_items LIMIT 1').get())) {
            let position = 0;
            for (const section of SURVEY_SECTIONS) {
                section.items.forEach((text, i) => { position += 10; insertItem.run(`${section.code}${i + 1}`, section.code, text, position, updatedBy); });
            }
        }
    })();
}

function backfillFatigue() {
    const sessions = db.prepare(`
        SELECT session_id FROM sessions WHERE json_extract(counts, '$.fatigued') IS NULL
    `).all();
    if (!sessions.length) return;
    const setting = (key, fallback) => Number(db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? fallback);
    const range = { bpmMin: setting('bpm_min', 100), bpmMax: setting('bpm_max', 120) };
    const details = db.prepare('SELECT ts, bpm, elbow_angle, elbow_locked FROM session_details WHERE session_id = ? ORDER BY ts');
    const update = db.prepare('UPDATE sessions SET counts = json_patch(counts, ?) WHERE session_id = ?');
    db.transaction(() => {
        for (const session of sessions) {
            const values = fatigueCounts(fatigueAnalysis(details.all(session.session_id), range));
            if (Object.keys(values).length) update.run(JSON.stringify(values), session.session_id);
        }
    })();
}

function backfillCompressionFraction() {
    const sessions = db.prepare(`
        SELECT session_id, duration_sec, counts FROM sessions
        WHERE json_extract(counts, '$.ccf_pct') IS NULL AND duration_sec > 0
    `).all();
    if (!sessions.length) return;
    const times = db.prepare('SELECT ts FROM session_details WHERE session_id = ? ORDER BY ts');
    const update = db.prepare("UPDATE sessions SET counts = json_set(counts, '$.ccf_pct', ?) WHERE session_id = ?");
    db.transaction(() => {
        for (const session of sessions) {
            const ccf = compressionFraction(times.all(session.session_id).map(row => row.ts), session.duration_sec);
            if (ccf !== null) update.run(ccf, session.session_id);
        }
    })();
}

/**
 * Schema v3: trainee sign-in accounts. SQLite cannot change a CHECK constraint in place, so an
 * older users table is rebuilt with the 'trainee' role and a trainee_id link. A consistent copy
 * of the database is written to backups/ first.
 */
function migrateUsersForTraineeAccounts() {
    const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
    if (!table || table.sql.includes("'trainee'")) return;

    const backupDir = path.join(path.dirname(db.name), 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupPath = path.join(backupDir, `pre_trainee_accounts_${stamp}.db`);
    db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);

    db.pragma('foreign_keys = OFF');
    try {
        db.transaction(() => {
            db.exec(`CREATE TABLE users_v3 (
    user_id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'trainer', 'trainee')),
    trainee_id INTEGER REFERENCES trainees(trainee_id) ON DELETE CASCADE, -- set only for trainee accounts
    is_active INTEGER DEFAULT 1,
    must_change_password INTEGER DEFAULT 0, -- 1 = user must set a new password at next login
    token_version INTEGER DEFAULT 0,        -- bumped to revoke all issued tokens
    created_at TEXT DEFAULT (datetime('now')),
    CHECK ((role = 'trainee') = (trainee_id IS NOT NULL))
);`);
            db.exec(`
                INSERT INTO users_v3 (user_id, username, password_hash, role, is_active, must_change_password, token_version, created_at)
                SELECT user_id, username, password_hash, role, is_active, must_change_password, token_version, created_at FROM users
            `);
            db.exec('DROP TABLE users');
            db.exec('ALTER TABLE users_v3 RENAME TO users');
            db.exec('CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)');
        })();
    } finally {
        db.pragma('foreign_keys = ON');
    }
    console.log(`Database upgraded for trainee accounts (backup: ${backupPath})`);
}

/**
 * Open the database and apply the schema. Safe to call more than once.
 */
/** True when initializeDatabase() created a brand-new database file (no earlier data). */
export let databaseIsNew = false;

export function initializeDatabase() {
    if (db) return db;

    const dbPath = resolveDbPath();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    databaseIsNew = !fs.existsSync(dbPath);

    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    db.pragma('synchronous = NORMAL');

    db.exec(fs.readFileSync(SCHEMA_PATH, 'utf-8'));
    runMigrations();

    console.log(`Database ready (better-sqlite3, WAL): ${dbPath}`);
    return db;
}

export function getDatabase() {
    if (!db) {
        throw new Error('Database not initialized. Call initializeDatabase() first.');
    }
    return db;
}

/**
 * Prepared statement with run/get/all. get() returns null when there is no row,
 * and date columns are normalized to ISO-8601 UTC.
 */
export function prepare(sql) {
    const database = getDatabase();
    let statement = statementCache.get(sql);
    if (!statement) {
        statement = database.prepare(sql);
        statementCache.set(sql, statement);
    }

    return {
        run: (...params) => {
            const info = statement.run(...params);
            return { changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) };
        },
        get: (...params) => normalizeRow(statement.get(...params)) ?? null,
        all: (...params) => statement.all(...params).map(normalizeRow),
    };
}

/**
 * Run fn inside a transaction; rolls back if fn throws.
 */
export function transaction(fn) {
    return getDatabase().transaction(fn)();
}

/**
 * Consistent online backup (safe while the server is handling requests).
 */
export async function backupDatabase(backupPath) {
    fs.mkdirSync(path.dirname(backupPath), { recursive: true });
    await getDatabase().backup(backupPath);
    return backupPath;
}

export function closeDatabase() {
    if (db) {
        statementCache.clear();
        db.close();
        db = null;
    }
}
