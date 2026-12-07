-- L.I.F.E. Database Schema
-- SQLite database (better-sqlite3) for Localized Intelligent First-aid Evaluator
-- Tables: trainees, sessions, session_details, users, settings, live_status, survey_responses,
--         audit_log, announcements, quiz_attempts, assignments
-- All timestamps are stored in UTC ("YYYY-MM-DD HH:MM:SS"); the API returns them as ISO-8601 with "Z".
-- PRAGMAs (WAL, foreign keys) are applied by server/db.js when the connection opens.
-- Columns added after v1 are applied by the migration step in server/db.js.

-- Trainees table
CREATE TABLE IF NOT EXISTS trainees (
    trainee_id INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name TEXT NOT NULL,
    organization TEXT,
    notes TEXT,
    consent_given INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    weekly_goal INTEGER DEFAULT 3, -- practice sessions per week the trainee aims for (My Progress)
    date_registered TEXT DEFAULT (datetime('now')),
    section_id INTEGER REFERENCES sections(section_id) ON DELETE SET NULL -- the trainee's section (class)
);

-- Sections (classes): each has one trainer; a trainer can handle several. A trainer sees only the
-- trainees in his sections once at least one section exists (see server/lib/sections.js).
CREATE TABLE IF NOT EXISTS sections (
    section_id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT,
    trainer_id INTEGER REFERENCES users(user_id) ON DELETE SET NULL,
    created_at TEXT DEFAULT (datetime('now'))
);

-- Sessions table
CREATE TABLE IF NOT EXISTS sessions (
    session_id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_session_id TEXT,
    trainee_id INTEGER NOT NULL,
    date_time TEXT DEFAULT (datetime('now')),
    duration_sec INTEGER DEFAULT 0,
    total_compressions INTEGER DEFAULT 0,
    avg_bpm REAL DEFAULT 0,
    elbow_lock_pct REAL DEFAULT 0,
    accuracy_pct REAL DEFAULT 0,
    counts TEXT DEFAULT '{}', -- JSON: {correct, incorrect, total, unscorable, fps, latency_ms}
    procedure_steps TEXT DEFAULT '{}', -- JSON: trainer-confirmed rescue steps and tracked CPR start
    observation TEXT DEFAULT '{}', -- JSON: trainer observation (depth, recoil, hand position, note)
    result TEXT DEFAULT 'Needs Improvement', -- 'Pass' or 'Needs Improvement'
    FOREIGN KEY (trainee_id) REFERENCES trainees(trainee_id) ON DELETE CASCADE
);

-- Session details table (frame-by-frame or cycle-by-cycle data)
CREATE TABLE IF NOT EXISTS session_details (
    detail_id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    ts INTEGER NOT NULL, -- timestamp in milliseconds
    bpm REAL,
    elbow_angle REAL,
    elbow_locked INTEGER DEFAULT 0,
    FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
);

-- Users table (Admin/Trainer)
CREATE TABLE IF NOT EXISTS users (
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
);

-- Settings table
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Default settings
INSERT OR IGNORE INTO settings (key, value) VALUES
    ('angle_threshold', '160'),
    ('smoothing_window', '5'),
    ('min_peak_distance_ms', '400'),
    ('peak_prominence', '0.012'),
    ('bpm_min', '100'),
    ('bpm_max', '120'),
    ('session_duration_sec', '120'),
    ('pass_mark_pct', '80'),
    ('camera_width', '1280'),
    ('camera_height', '720'),
    ('camera_framerate', '30'),
    ('visibility_threshold', '0.5'),
    ('bpm_window_intervals', '4'),
    ('metronome_bpm', '110'),
    ('refresher_days', '180'),
    ('max_trainees_per_trainer', '30');

-- Live status table (single row, id=1). No longer written: the server keeps the live status in
-- memory (server/lib/liveStatus.js). Kept so older databases and tools still match.
CREATE TABLE IF NOT EXISTS live_status (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    trainee_id INTEGER,
    status TEXT DEFAULT 'Waiting', -- 'Waiting', 'In Progress', 'Completed'
    accuracy_pct REAL DEFAULT 0,
    bpm REAL DEFAULT 0,
    elbow_lock_pct REAL DEFAULT 0,
    compressions INTEGER DEFAULT 0,
    elapsed_sec INTEGER DEFAULT 0,
    updated_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (trainee_id) REFERENCES trainees(trainee_id) ON DELETE SET NULL
);

-- Insert default live_status row
INSERT OR IGNORE INTO live_status (id) VALUES (1);

-- ISO/IEC 25010 evaluation questionnaire, answered in the app (one response per account)
CREATE TABLE IF NOT EXISTS survey_responses (
    response_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER UNIQUE NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    respondent_group TEXT NOT NULL CHECK (respondent_group IN ('Trainee', 'Trainer')),
    answers TEXT NOT NULL DEFAULT '{}', -- JSON: item code (FS1..PO4) -> score 1-5
    comment TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);

-- Activity log of administrative actions (who did what, when)
CREATE TABLE IF NOT EXISTS audit_log (
    log_id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT DEFAULT (datetime('now')),
    user_id INTEGER,      -- no foreign key: entries outlive deleted accounts
    username TEXT,
    action TEXT NOT NULL, -- e.g. 'trainee.created', 'settings.updated'
    target TEXT,          -- what was changed, e.g. 'Trainee #4 (Ana Reyes)'
    details TEXT          -- short description
);

-- Announcements from admins, shown on trainees' My Progress and the staff Dashboard
CREATE TABLE IF NOT EXISTS announcements (
    announcement_id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT,
    audience TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'trainees', 'staff')),
    pinned INTEGER DEFAULT 0,
    expires_at TEXT,      -- UTC; NULL = until deleted
    created_by TEXT,
    created_at TEXT DEFAULT (datetime('now'))
);

-- CPR knowledge quiz attempts (any account; trainee_id set for trainee accounts)
CREATE TABLE IF NOT EXISTS quiz_attempts (
    attempt_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    trainee_id INTEGER REFERENCES trainees(trainee_id) ON DELETE CASCADE,
    score_pct REAL NOT NULL,
    correct INTEGER NOT NULL,
    total INTEGER NOT NULL,
    answers TEXT NOT NULL DEFAULT '{}', -- JSON: question id (Q1..) -> chosen option index
    created_at TEXT DEFAULT (datetime('now'))
);

-- Practice assigned by a trainer to a trainee; progress is worked out from the sessions saved
-- after the assignment was made
CREATE TABLE IF NOT EXISTS assignments (
    assignment_id INTEGER PRIMARY KEY AUTOINCREMENT,
    trainee_id INTEGER NOT NULL REFERENCES trainees(trainee_id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    focus TEXT NOT NULL DEFAULT 'general' CHECK (focus IN ('general', 'rate', 'elbows', 'ccf', 'procedure', 'test')),
    target_sessions INTEGER NOT NULL DEFAULT 3,
    target_accuracy REAL,  -- only sessions at or above this accuracy count; NULL = any session
    due_date TEXT,         -- UTC end of the due day; NULL = no deadline
    note TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cancelled')),
    created_by TEXT,
    created_at TEXT DEFAULT (datetime('now'))
);

-- CPR Quiz question bank, editable by trainers and admins (seeded with the default questions).
-- Removed questions are kept (is_active = 0) so earlier attempts still make sense; ids are never reused.
CREATE TABLE IF NOT EXISTS quiz_questions (
    question_id TEXT PRIMARY KEY,         -- 'Q1', 'Q2', ...
    topic TEXT NOT NULL,
    text TEXT NOT NULL,
    choices TEXT NOT NULL,                -- JSON array of 2-6 choices
    answer INTEGER NOT NULL,              -- index of the correct choice
    explanation TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    updated_by TEXT,
    updated_at TEXT DEFAULT (datetime('now'))
);

-- Evaluation survey statements, editable by trainers and admins (seeded with the 24 ISO/IEC 25010
-- items). The section is the quality characteristic the statement is scored under.
CREATE TABLE IF NOT EXISTS survey_items (
    code TEXT PRIMARY KEY,                -- 'FS1' ... 'PO4', new ones continue the numbering
    section TEXT NOT NULL CHECK (section IN ('FS', 'PE', 'US', 'RE', 'SE', 'PO')),
    text TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    updated_by TEXT,
    updated_at TEXT DEFAULT (datetime('now'))
);

-- Private messages: administrator <-> trainer <-> trainee (trainees cannot message each other)
CREATE TABLE IF NOT EXISTS messages (
    message_id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    body TEXT NOT NULL,                   -- '' for a message that is only a file
    created_at TEXT DEFAULT (datetime('now')),
    read_at TEXT,                         -- NULL until the recipient opens the conversation
    attachment_name TEXT,                 -- original file name (shown to the users)
    attachment_type TEXT,                 -- MIME type, e.g. image/jpeg
    attachment_size INTEGER,              -- bytes
    attachment_path TEXT,                 -- random name of the file in database/attachments/
    unsent_at TEXT,                       -- set when the sender unsent it for everyone
    pinned_at TEXT,                       -- pinned in the conversation (both people see it)
    pinned_by INTEGER,
    forwarded INTEGER DEFAULT 0           -- 1 for a copy forwarded from another conversation
);

-- "Remove for you": messages one account no longer sees
CREATE TABLE IF NOT EXISTS message_hidden (
    message_id INTEGER NOT NULL REFERENCES messages(message_id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    PRIMARY KEY (message_id, user_id)
);

-- "Delete conversation" for one account: it sees only messages after before_id
CREATE TABLE IF NOT EXISTS conversation_cleared (
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    other_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    before_id INTEGER NOT NULL,
    PRIMARY KEY (user_id, other_id)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_sessions_trainee ON sessions(trainee_id);
CREATE INDEX IF NOT EXISTS idx_sessions_date ON sessions(date_time);
CREATE INDEX IF NOT EXISTS idx_session_details_session ON session_details(session_id);
CREATE INDEX IF NOT EXISTS idx_trainees_active ON trainees(is_active);
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_user ON quiz_attempts(user_id);
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_trainee ON quiz_attempts(trainee_id);
CREATE INDEX IF NOT EXISTS idx_assignments_trainee ON assignments(trainee_id);
CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(sender_id, recipient_id, message_id);
CREATE INDEX IF NOT EXISTS idx_messages_unread ON messages(recipient_id, read_at);
