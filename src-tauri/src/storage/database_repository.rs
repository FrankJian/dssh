use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

use super::ProfileRepository;
use crate::{
    error::{AppError, AppResult},
    models::database::{
        DatabaseConfig, DatabaseProfile, DatabaseSpace, DatabaseTarget, SavedDatabaseQuery,
    },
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

    pub fn list_database_spaces(&self) -> AppResult<Vec<DatabaseSpace>> {
        let connection = self.connection().map_err(storage_error)?;
        let mut q = connection
            .prepare(
                "SELECT id,name,color,icon FROM database_spaces ORDER BY position,id LIMIT 101",
            )
            .map_err(storage_error)?;
        let mut spaces = q
            .query_map([], |r| {
                Ok(DatabaseSpace {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    icon: r.get(3)?,
                    profile_ids: Vec::new(),
                })
            })
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;
        if spaces.len() > 100 {
            return Err(AppError::new(
                "database_space_limit",
                "数据库空间数量超过上限。",
            ));
        }
        for space in &mut spaces {
            let mut q = connection.prepare("SELECT profile_id FROM database_space_profiles WHERE space_id=?1 ORDER BY position,profile_id").map_err(storage_error)?;
            space.profile_ids = q
                .query_map([&space.id], |r| r.get(0))
                .map_err(storage_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(storage_error)?;
        }
        Ok(spaces)
    }

    pub fn save_database_space(&self, space: &DatabaseSpace, position: u32) -> AppResult<()> {
        if space.id.is_empty()
            || space.id.len() > 128
            || space.id.chars().any(char::is_control)
            || space.name.chars().any(char::is_control)
            || space
                .profile_ids
                .iter()
                .any(|id| id.is_empty() || id.len() > 128 || id.chars().any(char::is_control))
            || space
                .profile_ids
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != space.profile_ids.len()
            || space.icon.is_empty()
            || space.name.trim().is_empty()
            || space.name.len() > 256
            || space.profile_ids.len() > 1000
            || space.icon.len() > 64
            || space
                .icon
                .chars()
                .any(|c| !c.is_ascii_alphanumeric() && c != '-')
            || space.color.len() != 7
            || !space.color.starts_with('#')
            || !space.color[1..].bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(AppError::new(
                "database_invalid_space",
                "空间名称、颜色或图标无效。",
            ));
        }
        let mut connection = self.connection().map_err(storage_error)?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let count: i64 = tx
            .query_row(
                "SELECT count(*) FROM database_spaces WHERE id<>?1",
                [&space.id],
                |r| r.get(0),
            )
            .map_err(storage_error)?;
        if count >= 100 {
            return Err(AppError::new(
                "database_space_limit",
                "数据库空间数量达到上限。",
            ));
        }
        let mut order = {
            let mut query = tx
                .prepare(
                    "SELECT id FROM database_spaces WHERE id<>?1 ORDER BY position,id LIMIT 100",
                )
                .map_err(storage_error)?;
            query
                .query_map([&space.id], |row| row.get::<_, String>(0))
                .map_err(storage_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(storage_error)?
        };
        order.insert((position as usize).min(order.len()), space.id.clone());
        tx.execute("INSERT INTO database_spaces VALUES (?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color,icon=excluded.icon,position=excluded.position", params![space.id,space.name,space.color,space.icon,position]).map_err(storage_error)?;
        tx.execute(
            "DELETE FROM database_space_profiles WHERE space_id=?1",
            [&space.id],
        )
        .map_err(storage_error)?;
        for (position, id) in space.profile_ids.iter().enumerate() {
            tx.execute(
                "INSERT INTO database_space_profiles VALUES (?1,?2,?3)",
                params![space.id, id, position as i64],
            )
            .map_err(storage_error)?;
        }
        for (position, id) in order.iter().enumerate() {
            tx.execute(
                "UPDATE database_spaces SET position=?2 WHERE id=?1",
                params![id, position as u32],
            )
            .map_err(storage_error)?;
        }
        tx.commit().map_err(storage_error)?;
        Ok(())
    }

    pub fn delete_database_space(&self, id: &str) -> AppResult<()> {
        self.connection()
            .map_err(storage_error)?
            .execute("DELETE FROM database_spaces WHERE id=?1", [id])
            .map_err(storage_error)?;
        Ok(())
    }

    pub fn save_database_query(&self, query: &SavedDatabaseQuery) -> AppResult<()> {
        if [&query.id, &query.space_id, &query.profile_id]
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
        let (count, bytes):(i64,i64)=tx.query_row("SELECT count(*),coalesce(sum(length(CAST(sql_text AS BLOB))+length(CAST(name AS BLOB))+length(CAST(id AS BLOB))+length(CAST(space_id AS BLOB))+length(CAST(profile_id AS BLOB))+64),0) FROM database_saved_queries WHERE id<>?1", [&query.id], |r|Ok((r.get(0)?,r.get(1)?))).map_err(storage_error)?;
        let payload = query.sql.len()
            + query.name.len()
            + query.id.len()
            + query.space_id.len()
            + query.profile_id.len()
            + 64;
        if count >= 1000 || bytes.saturating_add(payload as i64) > 16 * 1024 * 1024 {
            return Err(AppError::new("database_query_limit", "收藏容量达到上限。"));
        }
        tx.execute("INSERT INTO database_saved_queries VALUES (?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET space_id=excluded.space_id,profile_id=excluded.profile_id,name=excluded.name,sql_text=excluded.sql_text", params![query.id,query.space_id,query.profile_id,query.name,query.sql]).map_err(storage_error)?;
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
    fn references_are_isolated_unknown_engines_are_retained_and_spaces_do_not_own_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let p = repo
            .save_database_config(None, None, &fixture(), Some("synthetic-ref"))
            .unwrap();
        assert!(p.unavailable_reason.is_some());
        assert!(!serde_json::to_string(&p).unwrap().contains("synthetic-ref"));
        let space = DatabaseSpace {
            id: "space-1".into(),
            name: "Synthetic".into(),
            color: "#00aabb".into(),
            icon: "database".into(),
            profile_ids: vec![p.id.clone()],
        };
        repo.save_database_space(&space, 0).unwrap();
        assert_eq!(repo.list_database_spaces().unwrap(), vec![space]);
        repo.delete_database_space("space-1").unwrap();
        assert!(repo.get_database_profile(&p.id).is_ok());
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
        repo.save_database_space(
            &DatabaseSpace {
                id: "space".into(),
                name: "Synthetic".into(),
                color: "#84c6ae".into(),
                icon: "folder".into(),
                profile_ids: vec![profile.id.clone()],
            },
            0,
        )
        .unwrap();
        let mut saved = SavedDatabaseQuery {
            id: "saved".into(),
            space_id: "space".into(),
            profile_id: profile.id.clone(),
            name: "Synthetic query".into(),
            sql: "SELECT 1".into(),
        };
        repo.save_database_query(&saved).unwrap();
        let conn = repo.connection().unwrap();
        conn.execute("WITH RECURSIVE n(v) AS (VALUES(1) UNION ALL SELECT v+1 FROM n WHERE v<999) INSERT INTO database_saved_queries SELECT 'empty-'||v,'space',?1,'Synthetic','' FROM n",[&profile.id]).unwrap();
        let mut next = saved.clone();
        next.id = "one-too-many".into();
        assert_eq!(
            repo.save_database_query(&next).unwrap_err().code,
            "database_query_limit"
        );
        saved.sql = "SELECT 2".into();
        repo.save_database_query(&saved).unwrap();
        assert_eq!(
            repo.list_saved_database_queries("space").unwrap().len(),
            1000
        );
        conn.execute("DELETE FROM database_saved_queries WHERE id<> 'saved'", [])
            .unwrap();
        let large = "界".repeat(699_050);
        for i in 0..8 {
            conn.execute(
                "INSERT INTO database_saved_queries VALUES (?1,'space',?2,'Synthetic',?3)",
                params![format!("large-{i}"), profile.id, large],
            )
            .unwrap();
        }
        assert_eq!(
            repo.list_saved_database_queries("space")
                .err()
                .unwrap()
                .code,
            "database_query_limit"
        );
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
        // Deleting an organizing space removes only explicit favorites and references.
        repo.delete_database_space("space").unwrap();
        assert!(
            repo.list_saved_database_queries("space")
                .unwrap()
                .is_empty()
        );
        assert!(repo.get_database_profile(&profile.id).is_ok());
    }
    #[test]
    fn space_positions_are_atomic_persistent_and_do_not_duplicate_positions() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let mut spaces = Vec::new();
        for id in ["a", "b", "c"] {
            let space = DatabaseSpace {
                id: id.into(),
                name: id.into(),
                color: "#84c6ae".into(),
                icon: "folder".into(),
                profile_ids: Vec::new(),
            };
            repo.save_database_space(&space, u32::MAX).unwrap();
            spaces.push(space);
        }
        assert_eq!(
            repo.list_database_spaces()
                .unwrap()
                .iter()
                .map(|space| space.id.as_str())
                .collect::<Vec<_>>(),
            vec!["a", "b", "c"]
        );
        repo.save_database_space(&spaces[2], 0).unwrap();
        let reopened = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        assert_eq!(
            reopened
                .list_database_spaces()
                .unwrap()
                .iter()
                .map(|space| space.id.as_str())
                .collect::<Vec<_>>(),
            vec!["c", "a", "b"]
        );
        let conn = repo.connection().unwrap();
        conn.execute_batch("CREATE TRIGGER fail_space_reorder BEFORE UPDATE OF position ON database_spaces WHEN NEW.id='b' AND NEW.position=1 BEGIN SELECT RAISE(FAIL,'synthetic'); END;").unwrap();
        let mut changed = spaces[2].clone();
        changed.name = "unsaved-c".into();
        assert!(repo.save_database_space(&changed, 2).is_err());
        assert_eq!(
            repo.list_database_spaces()
                .unwrap()
                .iter()
                .map(|space| space.name.as_str())
                .collect::<Vec<_>>(),
            vec!["c", "a", "b"]
        );
        conn.execute_batch("DROP TRIGGER fail_space_reorder;")
            .unwrap();
        changed.profile_ids = vec!["missing-profile".into()];
        assert!(repo.save_database_space(&changed, 2).is_err());
        assert_eq!(
            repo.list_database_spaces()
                .unwrap()
                .iter()
                .map(|space| space.id.as_str())
                .collect::<Vec<_>>(),
            vec!["c", "a", "b"]
        );
        changed.profile_ids.clear();
        changed.id = String::new();
        assert!(repo.save_database_space(&changed, 0).is_err());
        let positions: u32 = conn
            .query_row(
                "SELECT count(DISTINCT position) FROM database_spaces",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(positions, 3);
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
        repo.connection().unwrap().execute_batch("DROP TABLE database_space_profiles; DROP TABLE database_saved_queries; DROP TABLE database_profiles; DROP TABLE database_spaces; DROP TABLE database_history; DROP TABLE database_preferences; DROP TABLE database_audit; DROP TABLE database_secret_cleanup; DROP TABLE database_browse_state;").unwrap();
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
        assert_eq!(tables, 9);
        let invalid: i64 = connection
            .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(invalid, 0);
        assert!(
            connection
                .execute(
                    "INSERT INTO database_space_profiles VALUES ('missing','missing',0)",
                    []
                )
                .is_err()
        );
        assert!(repo.export_ssh_profiles().unwrap().0.is_empty());
    }
}
