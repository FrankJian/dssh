//! Short-lived assistant reads never borrow an interactive transaction or write grant.
use super::*;
use crate::{
    database::{
        catalog::{CatalogPlan, read},
        limited_read::read_rows,
        query_output::OutputLimits,
        safety::classify,
    },
    models::database_catalog::{DatabaseCatalogCell, DatabaseCatalogQuery, DatabaseCatalogStatus},
};
use serde_json::json;

static READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
const RESULT_LIMIT: usize = 12_000;

pub(crate) enum AssistantRead {
    Catalog(DatabaseCatalogQuery),
    Query(String),
}

impl AssistantRead {
    pub(crate) fn validate(&self, engine: KnownDatabaseEngine) -> AppResult<()> {
        match self {
            Self::Catalog(query) => query.validate(),
            Self::Query(sql) => {
                if sql.len() <= 8192 && !sql.contains('\0') {
                    let safety = classify(engine, sql)?;
                    if safety.statement_count == 1 && safety.reads_only && safety.risks.is_empty() {
                        return Ok(());
                    }
                }
                Err(AppError::new(
                    "assistant_database_sql",
                    "仅允许单条明确只读的查询，最长 8192 字节。",
                ))
            }
        }
    }
}

impl DatabaseManager {
    async fn check_assistant_profile(&self, selected: &DatabaseProfile) -> AppResult<()> {
        let repo = self.repository.clone();
        let id = selected.id.clone();
        let profile = background(move || repo.get_database_profile(&id)).await?;
        if profile.revision != selected.revision
            || profile.config != selected.config
            || profile.unavailable_reason.is_some()
        {
            return Err(changed());
        }
        Ok(())
    }

    pub(crate) async fn assistant_read(
        &self,
        selected: &DatabaseProfile,
        request: AssistantRead,
    ) -> AppResult<String> {
        let _permit = READS
            .try_acquire()
            .map_err(|_| AppError::new("database_busy", "数据库读取繁忙，请稍后重试。"))?;
        let mut config = selected.config.clone();
        let engine = config.engine.known().ok_or_else(changed)?;
        request.validate(engine)?;
        self.check_assistant_profile(selected).await?;
        let profiles = self.profiles.clone();
        let id = selected.id.clone();
        let password = background(move || profiles.read_password(&id)).await?;
        config.read_only = true;
        let ssh = self.ssh_for(&config).await?;
        self.check_assistant_profile(selected).await?;
        let connection = DatabaseConnection::connect(
            config,
            password,
            ssh,
            self.pool.clone(),
            self.repository.database_file_path().to_path_buf(),
        )
        .await?;
        self.check_assistant_profile(selected).await?;
        let (columns, rows, status, next) = match request {
            AssistantRead::Catalog(query) => {
                let plan = CatalogPlan::build(engine, &query)?;
                let page = read::read(&connection, plan, &self.budget, String::new()).await?;
                (page.columns, page.rows, page.status, page.next)
            }
            AssistantRead::Query(sql) => {
                let data = read_rows(
                    &connection,
                    sql,
                    &self.budget,
                    50,
                    OutputLimits {
                        rows: 51,
                        bytes: 1024 * 1024,
                    },
                )
                .await?;
                (
                    data.columns,
                    data.rows,
                    if data.truncated {
                        DatabaseCatalogStatus::Truncated
                    } else {
                        DatabaseCatalogStatus::Complete
                    },
                    None,
                )
            }
        };
        self.check_assistant_profile(selected).await?;
        bounded_result(columns, rows, status, next)
    }
}

fn bounded_result(
    columns: Vec<String>,
    rows: Vec<Vec<DatabaseCatalogCell>>,
    status: DatabaseCatalogStatus,
    next: Option<String>,
) -> AppResult<String> {
    let mut result = json!({"columns":columns,"status":status,"next":next,"rows":[]});
    let mut bytes = result.to_string().len();
    for row in rows {
        let values: Vec<_> = row.into_iter().map(|cell| cell.text).collect();
        let row = json!(values);
        bytes += row.to_string().len() + 1;
        if bytes > RESULT_LIMIT {
            result["status"] = json!("truncated");
            result["next"] = serde_json::Value::Null;
            break;
        }
        result["rows"].as_array_mut().expect("rows array").push(row);
    }
    let text = result.to_string();
    if text.len() > RESULT_LIMIT {
        return Err(AppError::new(
            "database_result_limit",
            "结果过大，请减少列数。",
        ));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::super::{execution_tests::execute, sqlite_tests::open};
    use super::*;
    use crate::models::database_catalog::DatabaseCatalogSection;
    #[tokio::test]
    async fn assistant_does_not_read_or_commit_a_workbench_transaction() {
        let (_dir, _repo, profile, manager) = super::super::sqlite_tests::setup();
        let session = open(&manager, &profile, "main").await;
        execute(
            &manager,
            &session,
            "BEGIN;UPDATE sample SET value='pending'",
            None,
        )
        .await
        .unwrap();
        let result = manager
            .assistant_read(
                &profile,
                AssistantRead::Query("SELECT value FROM sample".into()),
            )
            .await
            .unwrap();
        assert!(result.contains("original"));
        assert!(!result.contains("pending"));
        assert_eq!(manager.list("main").unwrap().len(), 1);
        execute(&manager, &session, "ROLLBACK", None).await.unwrap();
    }
    #[tokio::test]
    async fn sqlite_reads_are_limited_and_revision_bound() {
        let (_dir, repo, profile, manager) = super::super::sqlite_tests::setup();
        let query = |sql: &str| AssistantRead::Query(sql.into());
        let rows = manager
            .assistant_read(&profile, query("SELECT value, NULL FROM sample"))
            .await
            .unwrap();
        assert!(rows.contains("[\"original\",null]"));
        let catalog = manager
            .assistant_read(
                &profile,
                AssistantRead::Catalog(DatabaseCatalogQuery {
                    section: DatabaseCatalogSection::Objects,
                    schema: Some("main".into()),
                    object: None,
                    search: String::new(),
                    after: None,
                    limit: 50,
                }),
            )
            .await
            .unwrap();
        assert!(catalog.contains("sample"));
        let sql = "WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<100) SELECT n FROM nums";
        let many = manager.assistant_read(&profile, query(sql)).await.unwrap();
        let data: serde_json::Value = serde_json::from_str(&many).unwrap();
        assert_eq!(data["rows"].as_array().unwrap().len(), 50);
        assert_eq!(data["status"], "truncated");
        for sql in [
            "UPDATE sample SET value='changed'",
            "SELECT 1; DELETE FROM sample",
            "BEGIN",
            "PRAGMA writable_schema=ON",
        ] {
            assert!(manager.assistant_read(&profile, query(sql)).await.is_err());
        }
        let mut stale = profile.clone();
        stale.revision.push('x');
        assert!(
            manager
                .assistant_read(&stale, query("SELECT 1"))
                .await
                .is_err()
        );
        assert_eq!(
            repo.get_database_profile(&profile.id).unwrap().revision,
            profile.revision
        );
        assert!(manager.list("main").unwrap().is_empty());
    }
}
