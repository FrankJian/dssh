use crate::{
    error::{AppError, AppResult},
    models::database::{DatabaseHistoryEntry, DatabaseQueryOutcome, SavedDatabaseQuery},
    storage::ProfileRepository,
};
use rusqlite::{OptionalExtension, TransactionBehavior, params};

fn failure<T>(_: T) -> AppError {
    AppError::new("database_history_store", "查询记录无法读取或保存。")
}
#[derive(Clone)]
pub(crate) struct DatabaseHistoryPermit {
    clear_generation: String,
    consent_generation: String,
    enabled: bool,
}
impl DatabaseHistoryPermit {
    pub(crate) fn stores_sql(&self) -> bool {
        self.enabled
    }
}
fn history_permit(connection: &rusqlite::Connection) -> AppResult<DatabaseHistoryPermit> {
    let (clear_generation,consent_generation,enabled):(String,String,bool)=connection.query_row("SELECT coalesce((SELECT value FROM database_preferences WHERE key='historyClearGeneration'),'0'),coalesce((SELECT value FROM database_preferences WHERE key='historyConsentGeneration'),'0'),coalesce((SELECT value='true' FROM database_preferences WHERE key='sqlHistoryEnabled'),0)",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(failure)?;
    if clear_generation.len() > 32 || consent_generation.len() > 32 {
        return Err(failure(()));
    }
    Ok(DatabaseHistoryPermit {
        clear_generation,
        consent_generation,
        enabled,
    })
}
pub enum DatabaseAuditAction {
    Unlock,
    Confirmed,
    Sent,
    Finished,
    Relocked,
    Rollback,
}
impl DatabaseAuditAction {
    fn key(&self) -> &'static str {
        match self {
            Self::Unlock => "unlock",
            Self::Confirmed => "confirmed",
            Self::Sent => "sent",
            Self::Finished => "finished",
            Self::Relocked => "relocked",
            Self::Rollback => "rollback",
        }
    }
}
fn outcome_key(outcome: DatabaseQueryOutcome) -> &'static str {
    match outcome {
        DatabaseQueryOutcome::Done => "done",
        DatabaseQueryOutcome::Failed => "failed",
        DatabaseQueryOutcome::Cancelled => "cancelled",
        DatabaseQueryOutcome::Unknown => "unknown",
    }
}
/// Apply retention before reads too: an idle database must not expose expired SQL.
pub(super) fn prune_history(connection: &rusqlite::Connection) -> AppResult<()> {
    connection.execute("DELETE FROM database_history WHERE created_at < unixepoch()-2592000 OR id NOT IN (SELECT id FROM database_history ORDER BY id DESC LIMIT 1000)",[]).map_err(failure)?;
    connection.execute("DELETE FROM database_history WHERE id IN (SELECT id FROM (SELECT id,sum(length(CAST(coalesce(sql_text,'') AS BLOB))+length(CAST(profile_id AS BLOB))+length(CAST(outcome AS BLOB))+length(CAST(elapsed_micros AS BLOB))+64) OVER (ORDER BY id DESC) AS bytes FROM database_history) WHERE bytes>8388608)",[]).map_err(failure)?;
    Ok(())
}
impl ProfileRepository {
    pub fn database_sql_history_enabled(&self) -> AppResult<bool> {
        let conn = self.connection().map_err(failure)?;
        let value: Option<String> = conn
            .query_row(
                "SELECT value FROM database_preferences WHERE key='sqlHistoryEnabled'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(failure)?;
        Ok(value.as_deref() == Some("true"))
    }
    pub fn set_database_sql_history_enabled(&self, enabled: bool) -> AppResult<()> {
        let mut connection = self.connection().map_err(failure)?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failure)?;
        tx.execute("INSERT INTO database_preferences VALUES ('sqlHistoryEnabled',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[if enabled {"true"} else {"false"}]).map_err(failure)?;
        tx.execute("INSERT INTO database_preferences VALUES ('historyConsentGeneration',lower(hex(randomblob(16)))) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[]).map_err(failure)?;
        tx.commit().map_err(failure)?;
        Ok(())
    }
    /// The SQL is persisted only after an explicit global opt-in. Never accepts parameters/results.
    pub fn record_database_history(
        &self,
        profile_id: &str,
        outcome: DatabaseQueryOutcome,
        elapsed_micros: u64,
        sql: &str,
    ) -> AppResult<()> {
        self.insert_database_history(profile_id, outcome, elapsed_micros, sql, None)
            .map(|_| ())
    }
    #[cfg(test)]
    pub(crate) fn begin_database_history(&self, profile_id: &str, sql: &str) -> AppResult<i64> {
        let permit = self.database_history_permit()?;
        self.begin_database_history_with_permit(profile_id, sql, &permit)?
            .ok_or_else(|| failure(()))
    }
    pub(crate) fn database_history_permit(&self) -> AppResult<DatabaseHistoryPermit> {
        history_permit(&self.connection().map_err(failure)?)
    }
    pub(crate) fn begin_database_history_with_permit(
        &self,
        profile_id: &str,
        sql: &str,
        permit: &DatabaseHistoryPermit,
    ) -> AppResult<Option<i64>> {
        self.insert_database_history(
            profile_id,
            DatabaseQueryOutcome::Unknown,
            0,
            sql,
            Some(permit),
        )
    }
    fn insert_database_history(
        &self,
        profile_id: &str,
        outcome: DatabaseQueryOutcome,
        elapsed_micros: u64,
        sql: &str,
        permit: Option<&DatabaseHistoryPermit>,
    ) -> AppResult<Option<i64>> {
        if profile_id.is_empty()
            || profile_id.len() > 128
            || profile_id.chars().any(char::is_control)
            || sql.len() > 2 * 1024 * 1024
        {
            return Err(failure(()));
        }
        let mut conn = self.connection().map_err(failure)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failure)?;
        let current = history_permit(&tx)?;
        if permit.is_some_and(|permit| permit.clear_generation != current.clear_generation) {
            return Ok(None);
        }
        let enabled = current.enabled
            && permit.is_none_or(|permit| {
                permit.enabled && permit.consent_generation == current.consent_generation
            });
        tx.execute("INSERT INTO database_history (profile_id,created_at,outcome,elapsed_micros,sql_text) VALUES (?1,unixepoch(),?2,?3,?4)",params![profile_id,outcome_key(outcome),elapsed_micros.to_string(),enabled.then_some(sql)]).map_err(failure)?;
        let id = tx.last_insert_rowid();
        prune_history(&tx)?;
        tx.commit().map_err(failure)?;
        Ok(Some(id))
    }
    pub(crate) fn finish_database_history(
        &self,
        id: i64,
        outcome: DatabaseQueryOutcome,
        elapsed_micros: u64,
    ) -> AppResult<()> {
        // UPDATE only: a user clear, expiry or quota eviction must never be resurrected.
        let mut connection = self.connection().map_err(failure)?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failure)?;
        tx.execute(
            "UPDATE database_history SET outcome=?2,elapsed_micros=?3 WHERE id=?1",
            params![id, outcome_key(outcome), elapsed_micros.to_string()],
        )
        .map_err(failure)?;
        prune_history(&tx)?;
        tx.commit().map_err(failure)?;
        Ok(())
    }
    pub fn list_database_history(&self) -> AppResult<Vec<DatabaseHistoryEntry>> {
        let mut connection = self.connection().map_err(failure)?;
        let conn = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failure)?;
        prune_history(&conn)?;
        let mut q=conn.prepare("SELECT id,profile_id,strftime('%Y-%m-%dT%H:%M:%SZ',created_at,'unixepoch'),outcome,elapsed_micros,sql_text FROM database_history ORDER BY id DESC LIMIT 1000").map_err(failure)?;
        let rows = q
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                ))
            })
            .map_err(failure)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(failure)?;
        drop(q);
        let history = rows
            .into_iter()
            .map(
                |(id, profile_id, created_at, outcome, elapsed_micros, sql)| {
                    Ok(DatabaseHistoryEntry {
                        id: id.to_string(),
                        profile_id,
                        created_at,
                        outcome: serde_json::from_value(serde_json::Value::String(outcome))
                            .map_err(failure)?,
                        elapsed_micros,
                        sql,
                    })
                },
            )
            .collect::<AppResult<Vec<_>>>()?;
        conn.commit().map_err(failure)?;
        Ok(history)
    }
    pub fn clear_database_history(&self) -> AppResult<()> {
        let mut connection = self.connection().map_err(failure)?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failure)?;
        tx.execute("DELETE FROM database_history", [])
            .map_err(failure)?;
        tx.execute("INSERT INTO database_preferences VALUES ('historyClearGeneration',lower(hex(randomblob(16)))) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[]).map_err(failure)?;
        tx.commit().map_err(failure)?;
        Ok(())
    }
    pub fn list_saved_database_queries(
        &self,
        space_id: &str,
    ) -> AppResult<Vec<SavedDatabaseQuery>> {
        let mut connection = self.connection().map_err(failure)?;
        let conn = connection.transaction().map_err(failure)?;
        let (count,bytes):(i64,i64)=conn.query_row("SELECT count(*),coalesce(sum(length(CAST(sql_text AS BLOB))+length(CAST(name AS BLOB))+length(CAST(id AS BLOB))+length(CAST(space_id AS BLOB))+length(CAST(profile_id AS BLOB))+64),0) FROM database_saved_queries WHERE space_id=?1",[space_id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(failure)?;
        if count > 1000 || bytes > 16 * 1024 * 1024 {
            return Err(AppError::new(
                "database_query_limit",
                "收藏数量或容量超过上限，请先清理。",
            ));
        }
        let mut q=conn.prepare("SELECT id,space_id,profile_id,name,sql_text FROM database_saved_queries WHERE space_id=?1 ORDER BY name,id LIMIT 1000").map_err(failure)?;
        let saved = q
            .query_map([space_id], |r| {
                Ok(SavedDatabaseQuery {
                    id: r.get(0)?,
                    space_id: r.get(1)?,
                    profile_id: r.get(2)?,
                    name: r.get(3)?,
                    sql: r.get(4)?,
                })
            })
            .map_err(failure)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(failure)?;
        drop(q);
        conn.commit().map_err(failure)?;
        Ok(saved)
    }
    pub fn delete_saved_database_query(&self, id: &str) -> AppResult<()> {
        self.connection()
            .map_err(failure)?
            .execute("DELETE FROM database_saved_queries WHERE id=?1", [id])
            .map_err(failure)?;
        Ok(())
    }
    /// Structured local operation record: deliberately no SQL, parameters, results or error details.
    pub fn record_database_audit(
        &self,
        profile_id: &str,
        action: DatabaseAuditAction,
        outcome: DatabaseQueryOutcome,
        statement_count: u32,
    ) -> AppResult<()> {
        if profile_id.len() > 128 {
            return Err(failure(()));
        }
        let mut conn = self.connection().map_err(failure)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failure)?;
        tx.execute("INSERT INTO database_audit (profile_id,created_at,action,outcome,statement_count) VALUES (?1,unixepoch(),?2,?3,?4)",params![profile_id,action.key(),outcome_key(outcome),statement_count]).map_err(failure)?;
        tx.execute("DELETE FROM database_audit WHERE created_at<unixepoch()-7776000 OR id NOT IN (SELECT id FROM database_audit WHERE created_at>=unixepoch()-7776000 ORDER BY id DESC LIMIT 10000)",[]).map_err(failure)?;
        // Each bounded structured record is < 1 KiB, so 10,000 rows stays below 16 MiB of payload.
        tx.commit().map_err(failure)?;
        Ok(())
    }
}

fn scope_key(scope: Option<crate::models::database::DatabaseUnlockScope>) -> String {
    use crate::models::database::DatabaseUnlockScope;
    match scope {
        None => "none".into(),
        Some(DatabaseUnlockScope::Once {}) => "once".into(),
        Some(DatabaseUnlockScope::Current {}) => "current".into(),
        Some(DatabaseUnlockScope::Timed { seconds }) => format!("timed:{seconds}"),
    }
}
impl ProfileRepository {
    pub fn record_database_authorization(
        &self,
        profile: &str,
        scope: crate::models::database::DatabaseUnlockScope,
        count: u32,
        operation: &str,
        unlock: bool,
    ) -> AppResult<()> {
        if profile.len() > 128 || operation.len() > 128 {
            return Err(failure(()));
        }
        let mut conn = self.connection().map_err(failure)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failure)?;
        let scope = scope_key(Some(scope));
        if unlock {
            tx.execute("INSERT OR IGNORE INTO database_audit (profile_id,created_at,action,outcome,statement_count,scope,operation_ref) VALUES (?1,unixepoch(),'unlock','unknown',?2,?3,?4)",params![profile,count,scope,operation]).map_err(failure)?;
        }
        tx.execute("INSERT OR IGNORE INTO database_audit (profile_id,created_at,action,outcome,statement_count,scope,operation_ref) VALUES (?1,unixepoch(),'confirmed','unknown',?2,?3,?4)",params![profile,count,scope,operation]).map_err(failure)?;
        tx.execute("DELETE FROM database_audit WHERE created_at<unixepoch()-7776000 OR id NOT IN (SELECT id FROM database_audit WHERE created_at>=unixepoch()-7776000 ORDER BY id DESC LIMIT 10000)",[]).map_err(failure)?;
        tx.commit().map_err(failure)?;
        Ok(())
    }
    pub fn record_database_operation(
        &self,
        profile: &str,
        action: DatabaseAuditAction,
        outcome: DatabaseQueryOutcome,
        count: u32,
        scope: Option<crate::models::database::DatabaseUnlockScope>,
        operation: Option<&str>,
    ) -> AppResult<()> {
        if profile.len() > 128 || operation.is_some_and(|value| value.len() > 128) {
            return Err(failure(()));
        }
        let mut conn = self.connection().map_err(failure)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failure)?;
        tx.execute("INSERT OR IGNORE INTO database_audit (profile_id,created_at,action,outcome,statement_count,scope,operation_ref) VALUES (?1,unixepoch(),?2,?3,?4,?5,?6)",params![profile,action.key(),outcome_key(outcome),count,scope_key(scope),operation]).map_err(failure)?;
        tx.execute("DELETE FROM database_audit WHERE created_at<unixepoch()-7776000 OR id NOT IN (SELECT id FROM database_audit WHERE created_at>=unixepoch()-7776000 ORDER BY id DESC LIMIT 10000)",[]).map_err(failure)?;
        tx.commit().map_err(failure)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn history_is_metadata_only_by_default_and_enforces_retention() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        assert!(!repo.database_sql_history_enabled().unwrap());
        repo.record_database_history(
            "synthetic",
            DatabaseQueryOutcome::Done,
            u64::MAX,
            "SELECT 'synthetic-sensitive-literal'",
        )
        .unwrap();
        let history = repo.list_database_history().unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].sql, None);
        assert_eq!(history[0].elapsed_micros, u64::MAX.to_string());
        repo.set_database_sql_history_enabled(true).unwrap();
        repo.record_database_history("synthetic", DatabaseQueryOutcome::Done, 1, "SELECT 1")
            .unwrap();
        assert_eq!(
            repo.list_database_history().unwrap()[0].sql.as_deref(),
            Some("SELECT 1")
        );
        let conn = repo.connection().unwrap();
        conn.execute_batch("WITH RECURSIVE n(v) AS (VALUES(1) UNION ALL SELECT v+1 FROM n WHERE v<1100) INSERT INTO database_history (profile_id,created_at,outcome,elapsed_micros) SELECT 'synthetic',unixepoch(),'done','0' FROM n;").unwrap();
        repo.record_database_history("synthetic", DatabaseQueryOutcome::Done, 1, "SELECT 2")
            .unwrap();
        assert_eq!(repo.list_database_history().unwrap().len(), 1000);
        repo.clear_database_history().unwrap();
        assert!(repo.list_database_history().unwrap().is_empty());
        let bytes = std::fs::read(dir.path().join("test.sqlite")).unwrap();
        assert!(
            !bytes
                .windows("synthetic-sensitive-literal".len())
                .any(|w| w == b"synthetic-sensitive-literal")
        );
    }
    #[test]
    fn idle_history_reads_remove_expired_sql_and_commit_cleanup() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let conn = repo.connection().unwrap();
        conn.execute("INSERT INTO database_history (profile_id,created_at,outcome,elapsed_micros,sql_text) VALUES ('expired',unixepoch()-2592001,'done','1','SELECT synthetic_expired'),('current',unixepoch(),'done','2',NULL)",[]).unwrap();
        let history = repo.list_database_history().unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].profile_id, "current");
        assert!(history[0].sql.is_none());
        let reopened = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        assert_eq!(reopened.list_database_history().unwrap().len(), 1);
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM database_history WHERE profile_id='expired'",
                [],
                |r| r.get::<_, u32>(0)
            )
            .unwrap(),
            0
        );
    }
    #[test]
    fn history_read_budget_uses_utf8_bytes_and_disabling_needs_explicit_clear() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        repo.set_database_sql_history_enabled(true).unwrap();
        let sql = "界".repeat(699_000); // Leave room for row metadata; measure UTF-8 bytes.
        let conn = repo.connection().unwrap();
        for _ in 0..5 {
            conn.execute("INSERT INTO database_history (profile_id,created_at,outcome,elapsed_micros,sql_text) VALUES ('synthetic',unixepoch(),'done','1',?1)",[&sql]).unwrap();
        }
        let history = repo.list_database_history().unwrap();
        assert_eq!(history.len(), 4);
        assert!(
            history
                .iter()
                .map(|h| h.sql.as_ref().unwrap().len())
                .sum::<usize>()
                <= 8 * 1024 * 1024
        );
        repo.set_database_sql_history_enabled(false).unwrap();
        assert_eq!(repo.list_database_history().unwrap().len(), 4); // disabling is not implicit deletion
        repo.clear_database_history().unwrap();
        assert!(repo.list_database_history().unwrap().is_empty());
        assert!(!repo.database_sql_history_enabled().unwrap());
    }
    #[test]
    fn authorization_is_atomic_scoped_bounded_and_never_stores_sql_or_nonces() {
        use crate::models::database::DatabaseUnlockScope;
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let conn = repo.connection().unwrap();
        conn.execute_batch("CREATE TRIGGER fail_confirmation BEFORE INSERT ON database_audit WHEN NEW.action='confirmed' BEGIN SELECT RAISE(FAIL,'synthetic'); END;").unwrap();
        assert!(
            repo.record_database_authorization(
                "synthetic-profile",
                DatabaseUnlockScope::Timed { seconds: 900 },
                3,
                "operation-1",
                true
            )
            .is_err()
        );
        assert_eq!(
            conn.query_row("SELECT count(*) FROM database_audit", [], |r| r
                .get::<_, u32>(0))
                .unwrap(),
            0
        );
        conn.execute_batch("DROP TRIGGER fail_confirmation;")
            .unwrap();
        repo.record_database_authorization(
            "synthetic-profile",
            DatabaseUnlockScope::Timed { seconds: 900 },
            3,
            "operation-1",
            true,
        )
        .unwrap();
        repo.record_database_operation(
            "synthetic-profile",
            DatabaseAuditAction::Finished,
            DatabaseQueryOutcome::Done,
            3,
            Some(DatabaseUnlockScope::Timed { seconds: 900 }),
            Some("operation-1"),
        )
        .unwrap();
        repo.record_database_operation(
            "synthetic-profile",
            DatabaseAuditAction::Finished,
            DatabaseQueryOutcome::Unknown,
            3,
            Some(DatabaseUnlockScope::Timed { seconds: 900 }),
            Some("operation-1"),
        )
        .unwrap();
        let outcome:String=conn.query_row("SELECT outcome FROM database_audit WHERE operation_ref='operation-1' AND action='finished'",[],|r|r.get(0)).unwrap();
        assert_eq!(outcome, "done");
        let scope: String = conn
            .query_row(
                "SELECT scope FROM database_audit WHERE operation_ref='operation-1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(scope, "timed:900");
        conn.execute_batch("WITH RECURSIVE n(v) AS (VALUES(1) UNION ALL SELECT v+1 FROM n WHERE v<10100) INSERT INTO database_audit (profile_id,created_at,action,outcome,statement_count) SELECT 'synthetic-profile',unixepoch(),'sent','unknown',1 FROM n; INSERT INTO database_audit (profile_id,created_at,action,outcome,statement_count) VALUES ('expired',unixepoch()-8000000,'sent','unknown',1);").unwrap();
        repo.record_database_audit(
            "synthetic-profile",
            DatabaseAuditAction::Relocked,
            DatabaseQueryOutcome::Done,
            0,
        )
        .unwrap();
        assert_eq!(
            conn.query_row("SELECT count(*) FROM database_audit", [], |r| r
                .get::<_, u32>(0))
                .unwrap(),
            10000
        );
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM database_audit WHERE profile_id='expired'",
                [],
                |r| r.get::<_, u32>(0)
            )
            .unwrap(),
            0
        );
        let bytes:u32=conn.query_row("SELECT sum(length(profile_id)+length(action)+length(outcome)+length(scope)+coalesce(length(operation_ref),0)+32) FROM database_audit",[],|r|r.get(0)).unwrap();
        assert!(bytes < 16 * 1024 * 1024);
    }
    #[test]
    fn audit_scope_migration_preserves_legacy_rows_and_is_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let conn = repo.connection().unwrap();
        conn.execute_batch("DROP INDEX database_audit_operation_action; ALTER TABLE database_audit DROP COLUMN operation_ref; ALTER TABLE database_audit DROP COLUMN scope; INSERT INTO database_audit (profile_id,created_at,action,outcome,statement_count) VALUES ('legacy',unixepoch(),'sent','unknown',1);").unwrap();
        ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let scope: String = conn
            .query_row(
                "SELECT scope FROM database_audit WHERE profile_id='legacy'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(scope, "none");
        assert_eq!(conn.query_row("SELECT count(*) FROM pragma_table_info('database_audit') WHERE name IN ('scope','operation_ref')",[],|r|r.get::<_,u32>(0)).unwrap(),2);
    }
}
