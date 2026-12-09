-- Epochs revoke queued history writes without clearing unrelated preferences.
INSERT OR IGNORE INTO database_preferences (key,value)
VALUES ('historyClearGeneration',lower(hex(randomblob(16))));
INSERT OR IGNORE INTO database_preferences (key,value)
VALUES ('historyConsentGeneration',lower(hex(randomblob(16))));
CREATE INDEX IF NOT EXISTS database_history_profile_page ON database_history(profile_id,id DESC);
CREATE INDEX IF NOT EXISTS database_saved_queries_profile_page ON database_saved_queries(profile_id,id);
