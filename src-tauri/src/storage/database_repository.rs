use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

use super::ProfileRepository;
use crate::{
    error::{AppError, AppResult},
    models::database::{DatabaseConfig, DatabaseProfile, DatabaseTarget, SavedDatabaseQuery},
};

fn storage_error<T>(_: T) -> AppError {
    AppError::new("database_storage", "数据库工作区配置无法读取或保存。")
}
fn missing() -> AppError {
    AppError::new("database_profile_missing", "数据库配置已不存在。")
}
fn conflict() -> AppError {
    AppError::new(
        "database_profile_conflict",
        "配置已在其他窗口修改，请刷新后重试。",
    )
}
fn now(connection: &Connection) -> AppResult<String> {
    connection
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |r| {
            r.get(0)
        })
        .map_err(storage_error)
}
pub(crate) fn new_id(connection: &Connection) -> AppResult<String> {
    connection
        .query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))
        .map_err(storage_error)
}

fn read_profile(connection: &Connection, id: &str) -> AppResult<Option<DatabaseProfile>> {
    let raw = connection.query_row(
        "SELECT id, revision, config_json, secret_ref IS NOT NULL, created_at, updated_at FROM database_profiles WHERE id = ?1", [id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?, r.get::<_, bool>(3)?, r.get::<_, String>(4)?, r.get::<_, String>(5)?)),
    ).optional().map_err(storage_error)?;
    raw.map(
        |(id, revision, json, has_password, created_at, updated_at)| {
            let config: DatabaseConfig = serde_json::from_str(&json).map_err(storage_error)?;
            let unavailable_reason = if config.engine.known().is_none() {
                Some("当前版本不支持此数据库引擎。".into())
            } else if let DatabaseTarget::Network {
                ssh_profile_id: Some(ssh),
                ..
            } = &config.target
            {
                let exists: bool = connection
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM ssh_profiles WHERE id = ?1)",
                        [ssh],
                        |r| r.get(0),
                    )
                    .map_err(storage_error)?;
                (!exists).then(|| "引用的 SSH 配置已不存在。".into())
            } else {
                None
            };
            Ok(DatabaseProfile {
                id,
                revision: revision.to_string(),
                config,
                has_password,
                unavailable_reason,
                created_at,
                updated_at,
            })
        },
    )
    .transpose()
}

impl ProfileRepository {
    pub fn list_database_profiles(&self) -> AppResult<Vec<DatabaseProfile>> {
        let connection = self.connection().map_err(storage_error)?;
        let mut query = connection
            .prepare("SELECT id FROM database_profiles ORDER BY created_at, id LIMIT 1001")
            .map_err(storage_error)?;
        let ids = query
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;
        if ids.len() > 1000 {
            return Err(AppError::new(
                "database_config_limit",
                "数据库配置数量超过上限。",
            ));
        }
        ids.iter()
            .map(|id| read_profile(&connection, id)?.ok_or_else(missing))
            .collect()
    }

    pub fn get_database_profile(&self, id: &str) -> AppResult<DatabaseProfile> {
        read_profile(&self.connection().map_err(storage_error)?, id)?.ok_or_else(missing)
    }

    /// Only the keyring orchestrator calls this. A secret reference is never accepted over IPC.
    pub(crate) fn save_database_config(
        &self,
        id: Option<&str>,
        expected: Option<&str>,
        config: &DatabaseConfig,
        reference: Option<&str>,
    ) -> AppResult<DatabaseProfile> {
        config.validate()?;
        let json = serde_json::to_string(config).map_err(storage_error)?;
        if json.len() > 16384 {
            return Err(AppError::new("database_config_limit", "数据库配置过大。"));
        }
        let mut connection = self.connection().map_err(storage_error)?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let timestamp = now(&tx)?;
        let id = if let Some(id) = id {
            let original = read_profile(&tx, id)?.ok_or_else(missing)?;
            if expected != Some(original.revision.as_str()) {
                return Err(conflict());
            }
            tx.execute("UPDATE database_profiles SET config_json=?2, secret_ref=?3, revision=revision+1, updated_at=?4 WHERE id=?1", params![id, json, reference, timestamp]).map_err(storage_error)?;
            id.to_owned()
        } else {
            if expected.is_some() {
                return Err(conflict());
            }
            let count: i64 = tx
                .query_row("SELECT count(*) FROM database_profiles", [], |r| r.get(0))
                .map_err(storage_error)?;
            if count >= 1000 {
                return Err(AppError::new(
                    "database_config_limit",
                    "数据库配置数量达到上限。",
                ));
            }
            let id = new_id(&tx)?;
            tx.execute(
                "INSERT INTO database_profiles VALUES (?1,1,?2,?3,?4,?4)",
                params![id, json, reference, timestamp],
            )
            .map_err(storage_error)?;
            id
        };
        if let Some(reference) = reference {
            tx.execute(
                "DELETE FROM database_secret_cleanup WHERE reference=?1",
                [reference],
            )
            .map_err(storage_error)?;
        }
        let profile = read_profile(&tx, &id)?.ok_or_else(missing)?;
        tx.commit().map_err(storage_error)?;
        Ok(profile)
    }

    pub(crate) fn database_secret_reference(&self, id: &str) -> AppResult<Option<String>> {
        self.connection()
            .map_err(storage_error)?
            .query_row(
                "SELECT secret_ref FROM database_profiles WHERE id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage_error)?
            .ok_or_else(missing)
    }

    pub(crate) fn schedule_database_secret_cleanup(&self, reference: &str) -> AppResult<()> {
        let connection = self.connection().map_err(storage_error)?;
        connection
            .execute(
                "INSERT OR IGNORE INTO database_secret_cleanup VALUES (?1,?2)",
                params![reference, now(&connection)?],
            )
            .map_err(storage_error)?;
        Ok(())
    }

    pub(crate) fn database_secret_cleanup_candidates(&self) -> AppResult<Vec<String>> {
        let connection = self.connection().map_err(storage_error)?;
        let mut q = connection.prepare("SELECT reference FROM database_secret_cleanup c WHERE NOT EXISTS(SELECT 1 FROM database_profiles p WHERE p.secret_ref=c.reference) ORDER BY created_at LIMIT 100").map_err(storage_error)?;
        q.query_map([], |r| r.get(0))
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)
    }

    pub(crate) fn finish_database_secret_cleanup(&self, reference: &str) -> AppResult<()> {
        self.connection()
            .map_err(storage_error)?
            .execute(
                "DELETE FROM database_secret_cleanup WHERE reference=?1",
                [reference],
            )
            .map_err(storage_error)?;
        Ok(())
    }

    pub(crate) fn delete_database_config(&self, id: &str, expected: &str) -> AppResult<()> {
        let mut connection = self.connection().map_err(storage_error)?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let old = read_profile(&tx, id)?.ok_or_else(missing)?;
        if old.revision != expected {
            return Err(conflict());
        }
        tx.execute("INSERT OR IGNORE INTO database_secret_cleanup SELECT secret_ref, ?2 FROM database_profiles WHERE id=?1 AND secret_ref IS NOT NULL", params![id, now(&tx)?]).map_err(storage_error)?;
        tx.execute("DELETE FROM database_profiles WHERE id=?1", [id])
            .map_err(storage_error)?;
        tx.commit().map_err(storage_error)?;
        Ok(())
    }

    pub fn save_database_query(&self, query: &SavedDatabaseQuery) -> AppResult<()> {
        if [&query.id, &query.profile_id]
            .iter()
            .any(|id| id.is_empty() || id.len() > 128 || id.chars().any(char::is_control))
            || query.name.trim().is_empty()
            || query.name.len() > 256
            || query.name.chars().any(char::is_control)
            || query.sql.len() > 2 * 1024 * 1024
        {
            return Err(AppError::new(
                "database_query_limit",
                "收藏名称无效或 SQL 过大。",
            ));
        }
        let mut connection = self.connection().map_err(storage_error)?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        // Empty SQL still consumes a row and metadata; account for both so the
        // collection cannot grow without a bound by saving many empty queries.
        let (count, bytes):(i64,i64)=tx.query_row("SELECT count(*),coalesce(sum(length(CAST(sql_text AS BLOB))+length(CAST(name AS BLOB))+length(CAST(id AS BLOB))+length(CAST(profile_id AS BLOB))+64),0) FROM database_saved_queries WHERE id<>?1", [&query.id], |r|Ok((r.get(0)?,r.get(1)?))).map_err(storage_error)?;
        let payload =
            query.sql.len() + query.name.len() + query.id.len() + query.profile_id.len() + 64;
        if count >= 1000 || bytes.saturating_add(payload as i64) > 16 * 1024 * 1024 {
            return Err(AppError::new("database_query_limit", "收藏容量达到上限。"));
        }
        tx.execute("INSERT INTO database_saved_queries VALUES (?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET profile_id=excluded.profile_id,name=excluded.name,sql_text=excluded.sql_text", params![query.id,query.profile_id,query.name,query.sql]).map_err(storage_error)?;
        tx.commit().map_err(storage_error)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> DatabaseConfig {
        serde_json::from_value::<DatabaseProfile>(
            serde_json::from_str::<serde_json::Value>(include_str!(
                "../../../tests/fixtures/database-contract.json"
            ))
            .unwrap()["profile"]
                .clone(),
        )
        .unwrap()
        .config
    }
    #[test]
    fn migration_is_repeatable_preserves_old_data_and_rolls_back_failure() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        repo.set_secret("old-synthetic-key", "synthetic-value")
            .unwrap();
        let before = repo.list_profiles().unwrap().len();
        ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        assert_eq!(
            repo.get_secret("old-synthetic-key").unwrap().as_deref(),
            Some("synthetic-value")
        );
        assert_eq!(repo.list_profiles().unwrap().len(), before);
        let mut config = fixture();
        if let DatabaseTarget::Network { ssh_profile_id, .. } = &mut config.target {
            *ssh_profile_id = None;
        }
        let p = repo
            .save_database_config(None, None, &config, None)
            .unwrap();
        assert!(!p.has_password);
        assert!(
            repo.save_database_config(Some(&p.id), Some("stale"), &config, None)
                .is_err()
        );
        assert_eq!(repo.get_database_profile(&p.id).unwrap().revision, "1");
        let mut conn = repo.connection().unwrap();
        let tx = conn.transaction().unwrap();
        tx.execute("DELETE FROM database_profiles", []).unwrap();
        drop(tx);
        assert!(repo.get_database_profile(&p.id).is_ok());
    }
    #[test]
    fn references_are_isolated_and_unknown_engines_are_retained() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let p = repo
            .save_database_config(None, None, &fixture(), Some("synthetic-ref"))
            .unwrap();
        assert!(p.unavailable_reason.is_some());
        assert!(!serde_json::to_string(&p).unwrap().contains("synthetic-ref"));
        let mut config = p.config.clone();
        config.engine.0 = "future-engine".into();
        repo.connection()
            .unwrap()
            .execute(
                "UPDATE database_profiles SET config_json=?2 WHERE id=?1",
                params![p.id, serde_json::to_string(&config).unwrap()],
            )
            .unwrap();
        assert_eq!(
            repo.get_database_profile(&p.id).unwrap().config.engine.0,
            "future-engine"
        );
        repo.delete_database_config(&p.id, &p.revision).unwrap();
        assert_eq!(
            repo.database_secret_cleanup_candidates().unwrap(),
            vec!["synthetic-ref"]
        );
    }
    #[test]
    fn favorites_bound_empty_rows_and_payload_rejections_keep_the_saved_sql() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let profile = repo
            .save_database_config(None, None, &fixture(), None)
            .unwrap();
        let mut saved = SavedDatabaseQuery {
            id: "saved".into(),

            profile_id: profile.id.clone(),
            name: "Synthetic query".into(),
            sql: "SELECT 1".into(),
        };
        repo.save_database_query(&saved).unwrap();
        let conn = repo.connection().unwrap();
        conn.execute("WITH RECURSIVE n(v) AS (VALUES(1) UNION ALL SELECT v+1 FROM n WHERE v<999) INSERT INTO database_saved_queries SELECT 'empty-'||v,?1,'Synthetic','' FROM n",[&profile.id]).unwrap();
        let mut next = saved.clone();
        next.id = "one-too-many".into();
        assert_eq!(
            repo.save_database_query(&next).unwrap_err().code,
            "database_query_limit"
        );
        saved.sql = "SELECT 2".into();
        repo.save_database_query(&saved).unwrap();
        assert_eq!(
            conn.query_row("SELECT count(*) FROM database_saved_queries", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            1000
        );
        conn.execute("DELETE FROM database_saved_queries WHERE id<> 'saved'", [])
            .unwrap();
        let large = "界".repeat(699_050);
        for i in 0..8 {
            conn.execute(
                "INSERT INTO database_saved_queries VALUES (?1,?2,'Synthetic',?3)",
                params![format!("large-{i}"), profile.id, large],
            )
            .unwrap();
        }
        saved.sql = "SELECT synthetic_new_body".into();
        assert_eq!(
            repo.save_database_query(&saved).unwrap_err().code,
            "database_query_limit"
        );
        assert_eq!(
            conn.query_row(
                "SELECT sql_text FROM database_saved_queries WHERE id='saved'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "SELECT 2"
        );
        conn.execute("DELETE FROM database_saved_queries WHERE id<> 'saved'", [])
            .unwrap();
        let mut invalid = saved.clone();
        invalid.id = "bad\0id".into();
        assert!(repo.save_database_query(&invalid).is_err());
        assert!(!repo.database_sql_history_enabled().unwrap());
        assert!(repo.get_database_profile(&profile.id).is_ok());
    }
}

#[cfg(test)]
mod crash_tests {
    use super::*;
    #[test]
    fn migration_recovers_from_process_exit_mid_transaction() {
        const CHILD_PATH: &str = "DSSH_SYNTHETIC_MIGRATION_CRASH";
        let migration = include_str!("../../migrations/019_database_workspace.sql");
        if let Some(path) = std::env::var_os(CHILD_PATH) {
            let mut connection = Connection::open(path).unwrap();
            let tx = connection
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .unwrap();
            let prefix = migration
                .split("CREATE TABLE IF NOT EXISTS database_history")
                .next()
                .unwrap();
            tx.execute_batch(prefix).unwrap();
            tx.execute("UPDATE app_secrets SET value='uncommitted-synthetic' WHERE key='synthetic-upgrade'",[]).unwrap();
            // Exit bypasses Rust Drop, leaving SQLite's recovery journal to do the work.
            std::process::exit(17);
        }
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "upgrade.sqlite").unwrap();
        repo.set_secret("synthetic-upgrade", "preserved-synthetic")
            .unwrap();
        repo.connection().unwrap().execute_batch("DROP TABLE IF EXISTS database_space_profiles; DROP TABLE database_saved_queries; DROP TABLE database_profiles; DROP TABLE IF EXISTS database_spaces; DROP TABLE database_history; DROP TABLE database_preferences; DROP TABLE database_audit; DROP TABLE database_secret_cleanup; DROP TABLE database_browse_state;").unwrap();
        let child=std::process::Command::new(std::env::current_exe().unwrap()).args(["--exact","storage::database_repository::crash_tests::migration_recovers_from_process_exit_mid_transaction","--nocapture"]).env(CHILD_PATH,dir.path().join("upgrade.sqlite")).output().unwrap();
        assert_eq!(child.status.code(), Some(17));
        let repo = ProfileRepository::initialize(dir.path(), "upgrade.sqlite").unwrap();
        assert_eq!(
            repo.get_secret("synthetic-upgrade").unwrap().as_deref(),
            Some("preserved-synthetic")
        );
        let connection = repo.connection().unwrap();
        let tables: i64 = connection
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name LIKE 'database_%'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tables, 7);
        let invalid: i64 = connection
            .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(invalid, 0);
        assert!(
            connection
                .execute(
                    "INSERT INTO database_saved_queries VALUES ('missing','missing','Synthetic','SELECT 1')",
                    []
                )
                .is_err()
        );
        assert!(repo.export_ssh_profiles().unwrap().0.is_empty());
    }
}

#[cfg(test)]
mod simplification_tests {
    use super::*;
    #[test]
    fn legacy_spaces_and_environments_migrate_without_losing_favorites_or_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "legacy.sqlite").unwrap();
        let mut config: DatabaseConfig = serde_json::from_value::<DatabaseProfile>(
            serde_json::from_str::<serde_json::Value>(include_str!(
                "../../../tests/fixtures/database-contract.json"
            ))
            .unwrap()["profile"]
                .clone(),
        )
        .unwrap()
        .config;
        if let DatabaseTarget::Network { ssh_profile_id, .. } = &mut config.target {
            *ssh_profile_id = None;
        }
        let profile = repo
            .save_database_config(None, None, &config, Some("synthetic-reference"))
            .unwrap();
        let conn = repo.connection().unwrap();
        conn.execute_batch("DROP TABLE database_saved_queries")
            .unwrap();
        conn.execute_batch(include_str!("../../migrations/019_database_workspace.sql"))
            .unwrap();
        conn.execute(
            "INSERT INTO database_spaces VALUES ('legacy','Legacy','#000000','folder',0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO database_space_profiles VALUES ('legacy',?1,0)",
            [&profile.id],
        )
        .unwrap();
        conn.execute("INSERT INTO database_saved_queries VALUES ('saved','legacy',?1,'Saved SQL','SELECT 42')",[&profile.id]).unwrap();
        conn.execute("UPDATE database_profiles SET config_json=json_set(config_json,'$.environment','production') WHERE id=?1",[&profile.id]).unwrap();
        drop(conn);
        drop(repo);
        for _ in 0..2 {
            let repo = ProfileRepository::initialize(dir.path(), "legacy.sqlite").unwrap();
            assert_eq!(
                repo.get_saved_database_query("saved").unwrap().sql,
                "SELECT 42"
            );
            let current = repo.get_database_profile(&profile.id).unwrap();
            assert_eq!(current.revision, profile.revision);
            assert!(current.has_password);
            assert_eq!(current.config, config);
            let conn = repo.connection().unwrap();
            let (json, secret): (String, String) = conn
                .query_row(
                    "SELECT config_json,secret_ref FROM database_profiles WHERE id=?1",
                    [&profile.id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap();
            assert!(!json.contains("environment"));
            assert_eq!(secret, "synthetic-reference");
            assert_eq!(conn.query_row("SELECT count(*) FROM sqlite_master WHERE name IN ('database_spaces','database_space_profiles')",[],|row|row.get::<_,i64>(0)).unwrap(),0);
            assert_eq!(
                conn.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
                0
            );
            assert_eq!(conn.query_row("SELECT count(*) FROM sqlite_master WHERE name='database_saved_queries_profile_page'",[],|row|row.get::<_,i64>(0)).unwrap(),1);
        }
    }
}
