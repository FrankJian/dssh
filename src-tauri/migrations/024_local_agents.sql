CREATE TABLE IF NOT EXISTS ai_local_agents (
    engine TEXT PRIMARY KEY NOT NULL,
    config_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_local_agent_sessions (
    conversation_id TEXT PRIMARY KEY NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
    selection_json TEXT NOT NULL,
    native_id TEXT,
    version TEXT,
    initial_context TEXT
);
