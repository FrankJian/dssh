CREATE TABLE IF NOT EXISTS database_profiles (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL CHECK (revision > 0),
    config_json TEXT NOT NULL CHECK (json_valid(config_json) AND length(config_json) <= 16384),
    secret_ref TEXT UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS database_spaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    icon TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS database_space_profiles (
    space_id TEXT NOT NULL REFERENCES database_spaces(id) ON DELETE CASCADE,
    profile_id TEXT NOT NULL REFERENCES database_profiles(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (space_id, profile_id)
);
CREATE TABLE IF NOT EXISTS database_saved_queries (
    id TEXT PRIMARY KEY,
    space_id TEXT NOT NULL REFERENCES database_spaces(id) ON DELETE CASCADE,
    profile_id TEXT NOT NULL REFERENCES database_profiles(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sql_text TEXT NOT NULL CHECK (length(CAST(sql_text AS BLOB)) <= 2097152)
);
CREATE TABLE IF NOT EXISTS database_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    elapsed_micros TEXT NOT NULL,
    sql_text TEXT
);
CREATE TABLE IF NOT EXISTS database_preferences (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS database_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    action TEXT NOT NULL,
    outcome TEXT NOT NULL,
    statement_count INTEGER NOT NULL CHECK (statement_count >= 0)
);
-- References only, never the secret value. The active-reference check precedes removal.
CREATE TABLE IF NOT EXISTS database_secret_cleanup (
    reference TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
);
