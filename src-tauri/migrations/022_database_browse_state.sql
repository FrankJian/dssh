CREATE TABLE IF NOT EXISTS database_browse_state (
    profile_id TEXT PRIMARY KEY REFERENCES database_profiles(id) ON DELETE CASCADE,
    schema_name TEXT,
    table_name TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
