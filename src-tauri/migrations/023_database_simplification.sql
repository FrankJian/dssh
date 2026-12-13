-- Preserve every saved query while removing organizational spaces.
CREATE TABLE database_saved_queries_v2 (
 id TEXT PRIMARY KEY,
 profile_id TEXT NOT NULL REFERENCES database_profiles(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 sql_text TEXT NOT NULL CHECK(length(CAST(sql_text AS BLOB)) <= 2097152)
);
INSERT INTO database_saved_queries_v2 SELECT id,profile_id,name,sql_text FROM database_saved_queries;
DROP TABLE database_saved_queries;
ALTER TABLE database_saved_queries_v2 RENAME TO database_saved_queries;
CREATE INDEX database_saved_queries_profile_page ON database_saved_queries(profile_id,id);
DROP TABLE database_space_profiles;
DROP TABLE database_spaces;
UPDATE database_profiles SET config_json=json_remove(config_json,'$.environment');
