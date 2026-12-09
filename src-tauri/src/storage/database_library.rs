//! Bounded local indexes; fetching a body is a separate, explicit operation.
use super::database_history::prune_history;
use crate::{
    error::{AppError, AppResult},
    models::database::*,
    storage::ProfileRepository,
};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
fn error<T>(_: T) -> AppError {
    AppError::new(
        "database_library_store",
        "查询收藏或历史无法读取，请刷新重试。",
    )
}
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && !id.chars().any(char::is_control)
}
fn validate(request: &DatabaseLibraryRequest) -> AppResult<()> {
    if !(1..=100).contains(&request.limit)
        || request.search.len() > 256
        || [&request.profile_id, &request.space_id, &request.cursor]
            .iter()
            .any(|v| v.as_ref().is_some_and(|id| !valid_id(id)))
    {
        return Err(AppError::new(
            "database_library_request",
            "查询库的筛选或分页范围无效。",
        ));
    }
    Ok(())
}
fn page<T>(mut items: Vec<T>, limit: usize, id: impl Fn(&T) -> String) -> DatabaseLibraryPage<T> {
    let more = items.len() > limit;
    items.truncate(limit);
    let next_cursor = if more { items.last().map(id) } else { None };
    DatabaseLibraryPage { items, next_cursor }
}
impl ProfileRepository {
    pub fn database_saved_query_page(
        &self,
        request: &DatabaseLibraryRequest,
    ) -> AppResult<DatabaseLibraryPage<SavedDatabaseQuerySummary>> {
        validate(request)?;
        let conn = self.connection().map_err(error)?;
        let mut q=conn.prepare("SELECT id,space_id,profile_id,name FROM database_saved_queries WHERE (?1 IS NULL OR profile_id=?1) AND (?2 IS NULL OR space_id=?2) AND instr(lower(name),lower(?3))>0 AND (?4 IS NULL OR id>?4) ORDER BY id LIMIT ?5").map_err(error)?;
        let items = q
            .query_map(
                params![
                    request.profile_id,
                    request.space_id,
                    request.search,
                    request.cursor,
                    u32::from(request.limit) + 1
                ],
                |r| {
                    Ok(SavedDatabaseQuerySummary {
                        id: r.get(0)?,
                        space_id: r.get(1)?,
                        profile_id: r.get(2)?,
                        name: r.get(3)?,
                    })
                },
            )
            .map_err(error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(error)?;
        Ok(page(items, usize::from(request.limit), |item| {
            item.id.clone()
        }))
    }
    pub fn get_saved_database_query(&self, id: &str) -> AppResult<SavedDatabaseQuery> {
        if !valid_id(id) {
            return Err(error(()));
        }
        self.connection().map_err(error)?.query_row("SELECT id,space_id,profile_id,name,sql_text FROM database_saved_queries WHERE id=?1",[id],|r|Ok(SavedDatabaseQuery{id:r.get(0)?,space_id:r.get(1)?,profile_id:r.get(2)?,name:r.get(3)?,sql:r.get(4)?})).optional().map_err(error)?.ok_or_else(||AppError::new("database_library_missing","收藏已不存在，请刷新列表。"))
    }
    pub fn database_history_page(
        &self,
        request: &DatabaseLibraryRequest,
    ) -> AppResult<DatabaseLibraryPage<DatabaseHistorySummary>> {
        validate(request)?;
        let cursor = request
            .cursor
            .as_ref()
            .map(|id| {
                id.parse::<i64>()
                    .ok()
                    .filter(|id| *id > 0)
                    .ok_or_else(|| error(()))
            })
            .transpose()?;
        let mut connection = self.connection().map_err(error)?;
        let conn = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(error)?;
        prune_history(&conn)?;
        let mut q=conn.prepare("SELECT h.id,h.profile_id,strftime('%Y-%m-%dT%H:%M:%SZ',h.created_at,'unixepoch'),h.outcome,h.elapsed_micros,h.sql_text IS NOT NULL FROM database_history h LEFT JOIN database_profiles p ON p.id=h.profile_id WHERE (?1 IS NULL OR h.profile_id=?1) AND (?2 IS NULL OR EXISTS (SELECT 1 FROM database_space_profiles sp WHERE sp.profile_id=h.profile_id AND sp.space_id=?2)) AND instr(lower(coalesce(json_extract(p.config_json,'$.name'),h.profile_id)||' '||h.outcome),lower(?3))>0 AND (?4 IS NULL OR h.id<?4) ORDER BY h.id DESC LIMIT ?5").map_err(error)?;
        let raw = q
            .query_map(
                params![
                    request.profile_id,
                    request.space_id,
                    request.search,
                    cursor,
                    u32::from(request.limit) + 1
                ],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, bool>(5)?,
                    ))
                },
            )
            .map_err(error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(error)?;
        drop(q);
        let items = raw
            .into_iter()
            .map(
                |(id, profile_id, created_at, outcome, elapsed_micros, has_sql)| {
                    Ok(DatabaseHistorySummary {
                        id: id.to_string(),
                        profile_id,
                        created_at,
                        outcome: serde_json::from_value(serde_json::Value::String(outcome))
                            .map_err(error)?,
                        elapsed_micros,
                        has_sql,
                    })
                },
            )
            .collect::<AppResult<Vec<_>>>()?;
        conn.commit().map_err(error)?;
        Ok(page(items, usize::from(request.limit), |item| {
            item.id.clone()
        }))
    }
    pub fn get_database_history_entry(&self, id: &str) -> AppResult<DatabaseHistoryEntry> {
        if !valid_id(id) {
            return Err(error(()));
        }
        let id = id
            .parse::<i64>()
            .ok()
            .filter(|id| *id > 0)
            .ok_or_else(|| error(()))?;
        let mut connection = self.connection().map_err(error)?;
        let conn = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(error)?;
        prune_history(&conn)?;
        let raw=conn.query_row("SELECT profile_id,strftime('%Y-%m-%dT%H:%M:%SZ',created_at,'unixepoch'),outcome,elapsed_micros,sql_text FROM database_history WHERE id=?1",[id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,Option<String>>(4)?))).optional().map_err(error)?;
        conn.commit().map_err(error)?;
        let (profile_id, created_at, outcome, elapsed_micros, sql) = raw.ok_or_else(|| {
            AppError::new("database_library_missing", "历史已清除或过期，请刷新列表。")
        })?;
        Ok(DatabaseHistoryEntry {
            id: id.to_string(),
            profile_id,
            created_at,
            outcome: serde_json::from_value(serde_json::Value::String(outcome)).map_err(error)?,
            elapsed_micros,
            sql,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (tempfile::TempDir, ProfileRepository, String) {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let value: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/database-contract.json"
        ))
        .unwrap();
        let profile: DatabaseProfile = serde_json::from_value(value["profile"].clone()).unwrap();
        let profile = repo
            .save_database_config(None, None, &profile.config, None)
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
        (dir, repo, profile.id)
    }
    fn request(profile: &str) -> DatabaseLibraryRequest {
        DatabaseLibraryRequest {
            profile_id: Some(profile.into()),
            space_id: None,
            search: String::new(),
            cursor: None,
            limit: 50,
        }
    }
    #[test]
    fn library_indexes_are_paged_and_never_search_or_return_sql_literals() {
        let (_dir, repo, profile) = fixture();
        for i in 0..105 {
            repo.save_database_query(&SavedDatabaseQuery {
                id: format!("q-{i:03}"),
                space_id: "space".into(),
                profile_id: profile.clone(),
                name: format!("Synthetic {i}"),
                sql: "SELECT 'synthetic-private-literal'".into(),
            })
            .unwrap();
        }
        let mut req = request(&profile);
        let mut ids = Vec::new();
        loop {
            let page = repo.database_saved_query_page(&req).unwrap();
            assert!(page.items.len() <= 50);
            let json = serde_json::to_string(&page).unwrap();
            assert!(!json.contains("synthetic-private-literal"));
            assert!(!json.contains("\"sql\""));
            ids.extend(page.items.into_iter().map(|item| item.id));
            match page.next_cursor {
                Some(cursor) => req.cursor = Some(cursor),
                None => break,
            }
        }
        assert_eq!(ids.len(), 105);
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 105);
        req.cursor = None;
        req.search = "synthetic-private-literal".into();
        assert!(
            repo.database_saved_query_page(&req)
                .unwrap()
                .items
                .is_empty()
        );
        req.search = "%".into();
        assert!(
            repo.database_saved_query_page(&req)
                .unwrap()
                .items
                .is_empty()
        );
        req.search.clear();
        req.profile_id = Some("other-profile".into());
        assert!(
            repo.database_saved_query_page(&req)
                .unwrap()
                .items
                .is_empty()
        );
        assert_eq!(
            repo.get_saved_database_query("q-001").unwrap().sql,
            "SELECT 'synthetic-private-literal'"
        );
        for limit in [0, 101] {
            req.limit = limit;
            assert!(repo.database_saved_query_page(&req).is_err());
        }
    }
    #[test]
    fn history_epoch_migration_is_atomic_repeatable_and_preserves_opt_in_and_saved_content() {
        let (dir, repo, profile) = fixture();
        repo.set_database_sql_history_enabled(true).unwrap();
        repo.record_database_history(
            &profile,
            DatabaseQueryOutcome::Done,
            1,
            "SELECT synthetic_saved",
        )
        .unwrap();
        let conn = repo.connection().unwrap();
        conn.execute_batch("DROP INDEX database_history_profile_page;DROP INDEX database_saved_queries_profile_page;DELETE FROM database_preferences WHERE key IN ('historyClearGeneration','historyConsentGeneration');CREATE TRIGGER fail_history_epoch BEFORE INSERT ON database_preferences WHEN NEW.key='historyConsentGeneration' BEGIN SELECT RAISE(FAIL,'synthetic');END;").unwrap();
        assert!(ProfileRepository::initialize(dir.path(), "test.sqlite").is_err());
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM database_preferences WHERE key='historyClearGeneration'",
                [],
                |r| r.get::<_, u32>(0)
            )
            .unwrap(),
            0
        );
        conn.execute_batch("DROP TRIGGER fail_history_epoch;")
            .unwrap();
        ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let before = repo.database_history_permit().unwrap();
        ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        assert!(repo.database_sql_history_enabled().unwrap());
        assert_eq!(
            repo.list_database_history().unwrap()[0].sql.as_deref(),
            Some("SELECT synthetic_saved")
        );
        let id = repo
            .begin_database_history_with_permit(&profile, "SELECT synthetic_after_reopen", &before)
            .unwrap()
            .unwrap();
        assert!(
            repo.get_database_history_entry(&id.to_string())
                .unwrap()
                .sql
                .is_some()
        );
        assert_eq!(conn.query_row("SELECT count(*) FROM sqlite_master WHERE type='index' AND name IN ('database_history_profile_page','database_saved_queries_profile_page')",[],|r|r.get::<_,u32>(0)).unwrap(),2);
    }

    #[test]
    fn queued_history_is_revoked_by_clear_and_preference_changes_do_not_capture_old_sql() {
        let (_dir, repo, profile) = fixture();
        let before = repo.database_history_permit().unwrap();
        repo.set_database_sql_history_enabled(true).unwrap();
        let id = repo
            .begin_database_history_with_permit(
                &profile,
                "SELECT 'synthetic-queued-before-opt-in'",
                &before,
            )
            .unwrap()
            .unwrap();
        assert!(
            repo.get_database_history_entry(&id.to_string())
                .unwrap()
                .sql
                .is_none()
        );
        let opted = repo.database_history_permit().unwrap();
        repo.set_database_sql_history_enabled(false).unwrap();
        repo.set_database_sql_history_enabled(true).unwrap();
        let id = repo
            .begin_database_history_with_permit(
                &profile,
                "SELECT 'synthetic-revoked-consent'",
                &opted,
            )
            .unwrap()
            .unwrap();
        assert!(
            repo.get_database_history_entry(&id.to_string())
                .unwrap()
                .sql
                .is_none()
        );
        let queued = repo.database_history_permit().unwrap();
        repo.clear_database_history().unwrap();
        assert!(
            repo.begin_database_history_with_permit(
                &profile,
                "SELECT 'synthetic-cleared-queue'",
                &queued
            )
            .unwrap()
            .is_none()
        );
        assert!(
            repo.database_history_page(&request(&profile))
                .unwrap()
                .items
                .is_empty()
        );
    }

    #[test]
    fn history_consent_is_captured_at_start_and_clear_cannot_be_undone_by_completion() {
        let (_dir, repo, profile) = fixture();
        let before = repo
            .begin_database_history(&profile, "SELECT 'synthetic-before-opt-in'")
            .unwrap();
        repo.set_database_sql_history_enabled(true).unwrap();
        repo.finish_database_history(before, DatabaseQueryOutcome::Done, 42)
            .unwrap();
        assert!(
            repo.get_database_history_entry(&before.to_string())
                .unwrap()
                .sql
                .is_none()
        );
        let current = repo
            .begin_database_history(&profile, "SELECT 'synthetic-after-opt-in'")
            .unwrap();
        let mut req = request(&profile);
        req.limit = 1;
        let page = repo.database_history_page(&req).unwrap();
        assert_eq!(page.items.len(), 1);
        assert!(page.items[0].has_sql);
        assert!(page.next_cursor.is_some());
        let serialized = serde_json::to_string(&page).unwrap();
        assert!(!serialized.contains("synthetic-after-opt-in"));
        assert!(!serialized.contains("\"sql\""));
        req.search = "synthetic-after-opt-in".into();
        assert!(repo.database_history_page(&req).unwrap().items.is_empty());
        repo.clear_database_history().unwrap();
        repo.finish_database_history(current, DatabaseQueryOutcome::Done, 99)
            .unwrap();
        req.search.clear();
        assert!(repo.database_history_page(&req).unwrap().items.is_empty());
        assert!(
            repo.get_database_history_entry(&current.to_string())
                .is_err()
        );
        let next = repo.begin_database_history(&profile, "SELECT 1").unwrap();
        assert!(next > current);
        repo.finish_database_history(current, DatabaseQueryOutcome::Failed, 1)
            .unwrap();
        assert!(matches!(
            repo.get_database_history_entry(&next.to_string())
                .unwrap()
                .outcome,
            DatabaseQueryOutcome::Unknown
        ));
        req.cursor = Some("invalid".into());
        assert!(repo.database_history_page(&req).is_err());
    }
}

#[cfg(test)]
mod contract_tests {
    use super::*;
    #[test]
    fn local_library_golden_rejects_sql_fields_and_preserves_exact_identifiers() {
        let value: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/database-library.json"
        ))
        .unwrap();
        let request: DatabaseLibraryRequest =
            serde_json::from_value(value["request"].clone()).unwrap();
        let saved: DatabaseLibraryPage<SavedDatabaseQuerySummary> =
            serde_json::from_value(value["saved"].clone()).unwrap();
        let history: DatabaseLibraryPage<DatabaseHistorySummary> =
            serde_json::from_value(value["history"].clone()).unwrap();
        assert_eq!(serde_json::to_value(request).unwrap(), value["request"]);
        assert_eq!(serde_json::to_value(saved).unwrap(), value["saved"]);
        assert_eq!(serde_json::to_value(&history).unwrap(), value["history"]);
        assert_eq!(history.items[0].id, "9007199254740993");
        let mut unexpected = value["history"]["items"][0].clone();
        unexpected["sql"] = serde_json::json!("SELECT synthetic");
        assert!(serde_json::from_value::<DatabaseHistorySummary>(unexpected).is_err());
    }
}
