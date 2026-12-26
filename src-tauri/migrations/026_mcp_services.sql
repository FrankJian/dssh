CREATE TABLE IF NOT EXISTS ai_mcp_services (
    id TEXT PRIMARY KEY,
    config_json TEXT NOT NULL,
    encrypted_headers BLOB
);
CREATE TABLE IF NOT EXISTS ai_mcp_vault (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    key_id TEXT NOT NULL
);
