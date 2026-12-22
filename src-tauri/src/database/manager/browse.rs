use super::*;
use crate::{
    database::{
        browse::{BrowsePlan, UniqueKey},
        browse_index::{column_info, postgres_type, unique_key},
        flow::QueryFlow,
    },
    models::{
        database_browse::*,
        database_catalog::{
            DatabaseCatalogCell, DatabaseCatalogPage, DatabaseCatalogQuery, DatabaseCatalogRequest,
            DatabaseCatalogSection, DatabaseCatalogStatus,
        },
    },
};

static BROWSE_READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
static BROWSE_COUNTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

async fn wait_browse_cancel(cancel: &mut Option<tokio::sync::watch::Receiver<bool>>) {
    match cancel {
        Some(receiver) => {
            let _ = receiver.wait_for(|value| *value).await;
        }
        None => std::future::pending::<()>().await,
    }
}

fn browse_cancelled() -> AppError {
    AppError::new("database_browse_cancelled", "表浏览任务已取消。")
}

fn native_non_null_sort(
    request: &mut DatabaseBrowseRequest,
    info: &crate::database::browse_index::ColumnInfo,
) {
    for sort in &mut request.sorts {
        if info
            .get(&sort.column)
            .is_some_and(|(_, not_null)| *not_null)
        {
            sort.nulls = match sort.direction {
                DatabaseBrowseDirection::Asc => DatabaseBrowseNulls::First,
                DatabaseBrowseDirection::Desc => DatabaseBrowseNulls::Last,
            };
        }
    }
}

/// Drops a registered count token only if it still belongs to this task. This
/// prevents a late completion from clearing a newer browse on the same session.
struct BrowseRegistration {
    manager: DatabaseManager,
    owner: String,
    session: String,
    id: String,
}
impl Drop for BrowseRegistration {
    fn drop(&mut self) {
        let Ok(mut sessions) = self.manager.sessions.lock() else {
            return;
        };
        let Some(entry) = sessions.get_mut(&self.session) else {
            return;
        };
        if entry.info.owner_window == self.owner && entry.browse_id.as_deref() == Some(&self.id) {
            entry.browse = None;
            entry.browse_id = None;
        }
    }
}

fn clean_reader(connection: &DatabaseConnection) -> bool {
    !connection.is_closed()
        && connection.transaction_state() == DatabaseTransactionState::Idle
        && matches!(connection.metadata_usage(), Ok((0, 0)))
}

async fn reset_reader(connection: &DatabaseConnection, config: &DatabaseConfig) -> bool {
    let DatabaseTarget::Network {
        database,
        schema,
        ssh_profile_id: None,
        ..
    } = &config.target
    else {
        return false;
    };
    if !clean_reader(connection) {
        return false;
    }
    let reset = async {
        match connection {
            DatabaseConnection::Mysql(mysql) => mysql.reset_reader(database).await,
            DatabaseConnection::Postgres(pg) => pg.reset_reader(schema.as_deref()).await,
            DatabaseConnection::Sqlite(_) => Err(changed()),
        }
    };
    matches!(
        tokio::time::timeout(std::time::Duration::from_secs(3), reset).await,
        Ok(Ok(()))
    ) && clean_reader(connection)
}

impl DatabaseManager {
    pub async fn browse(
        &self,
        owner: &str,
        request: DatabaseBrowseRequest,
    ) -> AppResult<DatabaseBrowsePage> {
        self.browse_with_cancel(owner, request, None).await
    }

    /// Starts a browse task. When `browse_id` is supplied, a cancellation token
    /// is registered for the owning window so an explicit count can be stopped.
    pub async fn browse_with_cancel(
        &self,
        owner: &str,
        request: DatabaseBrowseRequest,
        browse_id: Option<String>,
    ) -> AppResult<DatabaseBrowsePage> {
        request.validate()?;
        let manager = self.clone();
        let owner = owner.to_owned();
        let cancel = if browse_id.is_some() {
            let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
            let entry = sessions
                .get_mut(&request.target.session_id)
                .filter(|entry| owns(&entry.info, &owner, &request.target.session_generation))
                .ok_or_else(changed)?;
            let (sender, receiver) = tokio::sync::watch::channel(false);
            let sender = std::sync::Arc::new(sender);
            entry.browse = Some(sender.clone());
            entry.browse_id = browse_id.clone();
            Some(receiver)
        } else {
            None
        };
        let cleanup = browse_id.map(|id| BrowseRegistration {
            manager: self.clone(),
            owner: owner.clone(),
            session: request.target.session_id.clone(),
            id,
        });
        let result = tauri::async_runtime::spawn(async move {
            manager.read_browse(&owner, request, cancel).await
        })
        .await
        .map_err(|_| manager_error())?;
        drop(cleanup);
        result
    }

    pub fn cancel_browse(&self, owner: &str, session_id: &str, browse_id: &str) -> AppResult<bool> {
        let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = sessions
            .get_mut(session_id)
            .filter(|entry| entry.info.owner_window == owner)
            .ok_or_else(changed)?;
        let Some(sender) = entry.browse.as_ref() else {
            return Ok(false);
        };
        // The ID is client-chosen; it never grants access beyond the owning
        // window's session, and a stale ID is harmless because the token is
        // replaced on each new browse registration.
        let current = entry.browse_id.as_deref();
        if current != Some(browse_id) {
            return Ok(false);
        }
        sender.send_replace(true);
        entry.browse = None;
        Ok(true)
    }

    async fn read_browse(
        &self,
        owner: &str,
        mut request: DatabaseBrowseRequest,
        mut cancel: Option<tokio::sync::watch::Receiver<bool>>,
    ) -> AppResult<DatabaseBrowsePage> {
        let (mut config, password, lifetime, engine) = {
            let sessions = self.sessions.lock().map_err(|_| manager_error())?;
            let entry = sessions
                .get(&request.target.session_id)
                .filter(|entry| {
                    owns(&entry.info, owner, &request.target.session_generation)
                        && entry.handoff.is_none()
                        && entry.connection.as_ref().is_some_and(|c| !c.is_closed())
                })
                .ok_or_else(changed)?;
            let binding = entry.gate.as_ref().ok_or_else(changed)?.binding();
            (
                binding.config.clone(),
                entry.catalog_password.clone(),
                entry.catalog_owner.lifetime.clone(),
                binding.config.engine.known().ok_or_else(changed)?,
            )
        };
        let slots = if request.count_only {
            &BROWSE_COUNTS
        } else {
            &BROWSE_READS
        };
        let _read_slot = slots.try_acquire().map_err(|_| {
            AppError::new(
                "database_browse_busy",
                "表浏览任务已达并发上限，请稍后刷新。",
            )
        })?;
        let mysql_sort = !request.count_only
            && matches!(
                engine,
                KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb
            );
        let typed_filters = engine == KnownDatabaseEngine::Postgres
            && request.filters.iter().any(|filter| {
                !matches!(
                    filter.op,
                    DatabaseBrowseFilterOp::Contains
                        | DatabaseBrowseFilterOp::IsNull
                        | DatabaseBrowseFilterOp::IsNotNull
                )
            });
        let mut filter_info = None;
        if mysql_sort || typed_filters {
            let columns = self
                .browse_catalog(
                    owner,
                    &request.target,
                    DatabaseCatalogSection::Columns,
                    &request,
                )
                .await?;
            if let Some(info) = column_info(engine, columns.as_ref()) {
                if mysql_sort {
                    native_non_null_sort(&mut request, &info);
                }
                if typed_filters {
                    filter_info = Some(info);
                }
            }
        }
        let unique = if request.count_only || request.sorts.is_empty() {
            None
        } else {
            self.browse_unique_key(owner, engine, &request).await?
        };
        let plan = BrowsePlan::build_with_columns(
            engine,
            &request,
            unique.as_ref(),
            filter_info.as_ref(),
        )?;
        // Always an independent, physical read-only connection: browsing never
        // touches the user's transaction, session settings or temporary tables.
        config.read_only = true;
        let ssh = self.ssh_for(&config).await?;
        let reusable = matches!(
            &config.target,
            DatabaseTarget::Network {
                ssh_profile_id: None,
                ..
            }
        );
        let checkout = async {
            if reusable {
                let idle = {
                    let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
                    let entry = sessions
                        .get_mut(&request.target.session_id)
                        .filter(|entry| {
                            !lifetime.is_cancelled()
                                && entry.handoff.is_none()
                                && owns(&entry.info, owner, &request.target.session_generation)
                        })
                        .ok_or_else(changed)?;
                    entry.catalog_owner.readers.slot(request.count_only).take()
                };
                if let Some(reader) = idle
                    && reset_reader(&reader, &config).await
                {
                    return Ok(reader);
                }
            }
            // A failed preflight may open a fresh transport. No browse statement
            // has been sent yet, and read_both below is never retried.
            DatabaseConnection::connect(
                config,
                password.map(|value| (*value).clone()),
                ssh,
                self.pool.clone(),
                self.repository.database_file_path().to_path_buf(),
            )
            .await
        };
        let connection = tokio::select! {
            biased;
            _=lifetime.cancelled()=>return Err(changed()),
            _=wait_browse_cancel(&mut cancel)=>return Err(browse_cancelled()),
            result=checkout=>result?,
        };
        let read = tokio::time::timeout(
            std::time::Duration::from_secs(15),
            read_both(
                &connection,
                &plan,
                usize::from(request.limit),
                request.count_only,
            ),
        );
        let result = tokio::select! {
            biased;
            _=lifetime.cancelled()=>Err(changed()),
            _=wait_browse_cancel(&mut cancel)=>Err(browse_cancelled()),
            result=read=>result.map_err(|_|AppError::new("database_browse_timeout", "表浏览超时，请缩小过滤或稍后重试。")).and_then(|result|result),
        };
        if result.is_err() {
            // A partially consumed response must never be reused for another page.
            let _ = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                let _ = connection.cancel().await;
                let _ = connection.fence().await;
            })
            .await;
        }
        let mut result = result?;
        {
            let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
            let entry = sessions
                .get_mut(&request.target.session_id)
                .filter(|entry| {
                    !lifetime.is_cancelled()
                        && owns(&entry.info, owner, &request.target.session_generation)
                        && entry.connection.as_ref().is_some_and(|c| !c.is_closed())
                })
                .ok_or_else(changed)?;
            if cancel
                .as_ref()
                .is_some_and(|rx| *rx.borrow() || rx.has_changed().is_err())
            {
                return Err(browse_cancelled());
            }
            if reusable
                && clean_reader(&connection)
                && entry.handoff.is_none()
                && !matches!(&connection, DatabaseConnection::Mysql(mysql) if !mysql.has_idle_capacity())
            {
                entry
                    .catalog_owner
                    .readers
                    .slot(request.count_only)
                    .put(connection);
            }
        }
        let probe = result.rows.len() > usize::from(request.limit);
        result.rows.truncate(usize::from(request.limit));
        let next =
            if probe && plan.mode == crate::models::database_browse::DatabaseBrowseMode::Keyset {
                page_cursor(&request, result.rows.last())
            } else {
                None
            };
        let count = result.count;
        let note = if count.is_some() {
            "实时分页与显式计数可能因并发变化而略有差异；不是一致快照。"
        } else {
            "实时分页，不是一致快照；刷新后从当前位置重新读取。"
        };
        let mut statements = vec![crate::models::database_browse::DatabaseBrowseStatement {
            sql: plan.sql.clone(),
            parameters: plan.params.clone(),
        }];
        if request.count_only {
            statements.clear();
        }
        if let Some(sql) = &plan.count_sql {
            statements.push(crate::models::database_browse::DatabaseBrowseStatement {
                sql: sql.clone(),
                parameters: plan.count_params.clone(),
            });
        }
        Ok(DatabaseBrowsePage {
            statements,
            mode: plan.mode,
            offset: plan.offset,
            columns: request.columns.clone(),
            rows: result.rows,
            has_more: probe,
            next,
            count,
            live: true,
            note: Some(note.into()),
        })
    }

    /// Looks up the indexes and columns of the browsed table. Metadata is read
    /// from the cached catalog when possible so repeated pages do not re-read
    /// the schema; a failure to prove uniqueness simply falls back to OFFSET.
    async fn browse_unique_key(
        &self,
        owner: &str,
        engine: KnownDatabaseEngine,
        request: &DatabaseBrowseRequest,
    ) -> AppResult<Option<UniqueKey>> {
        if request.sorts.len() > 8 || request.columns.is_empty() {
            return Ok(None);
        }
        let indexes = self
            .browse_catalog(
                owner,
                &request.target,
                DatabaseCatalogSection::Indexes,
                request,
            )
            .await?;
        let columns = self
            .browse_catalog(
                owner,
                &request.target,
                DatabaseCatalogSection::Columns,
                request,
            )
            .await?;
        let info = match column_info(engine, columns.as_ref()) {
            Some(info) => info,
            None => return Ok(None),
        };
        let Some(keys) = unique_key(engine, indexes.as_ref(), Some(&info), &request.sorts) else {
            return Ok(None);
        };
        let postgres_types = if engine == KnownDatabaseEngine::Postgres {
            let types = keys
                .iter()
                .map(|name| {
                    info.get(name)
                        .and_then(|(type_name, _)| postgres_type(type_name))
                })
                .collect::<Option<Vec<_>>>();
            let Some(types) = types else {
                return Ok(None);
            };
            types
        } else {
            keys.iter().map(|_| String::new()).collect()
        };
        Ok(Some(UniqueKey {
            columns: keys,
            postgres_types,
        }))
    }
}

impl DatabaseManager {
    /// Reuses the catalog cache and its dedicated metadata connection. A
    /// permission/truncation status is not proof of a unique key, so it simply
    /// yields `None` and the caller falls back to bounded OFFSET pages.
    async fn browse_catalog(
        &self,
        owner: &str,
        target: &DatabaseQueryTarget,
        section: DatabaseCatalogSection,
        request: &DatabaseBrowseRequest,
    ) -> AppResult<Option<DatabaseCatalogPage>> {
        let page = self
            .catalog(
                owner,
                DatabaseCatalogRequest {
                    target: target.clone(),
                    query: DatabaseCatalogQuery {
                        section,
                        schema: request.schema.clone(),
                        object: Some(request.table.clone()),
                        search: String::new(),
                        after: None,
                        limit: 200,
                    },
                    refresh: false,
                },
            )
            .await?;
        if page.status == DatabaseCatalogStatus::Complete {
            Ok(Some(page))
        } else {
            Ok(None)
        }
    }
}

struct BrowseRows {
    rows: Vec<Vec<DatabaseCatalogCell>>,
    count: Option<String>,
}

fn page_cursor(
    request: &DatabaseBrowseRequest,
    row: Option<&Vec<DatabaseCatalogCell>>,
) -> Option<Vec<Option<String>>> {
    let row = row?;
    let mut cursor = Vec::with_capacity(request.sorts.len());
    for sort in &request.sorts {
        let column = request
            .columns
            .iter()
            .position(|name| name == &sort.column)?;
        let cell = row.get(column)?;
        if cell.truncated || cell.text.as_ref().is_some_and(|text| text.len() > 4096) {
            return None;
        }
        cursor.push(cell.text.clone());
    }
    Some(cursor)
}

async fn read_both(
    connection: &DatabaseConnection,
    plan: &BrowsePlan,
    limit: usize,
    count_only: bool,
) -> AppResult<BrowseRows> {
    let rows = if count_only {
        Vec::new()
    } else {
        read_set(connection, &plan.sql, &plan.params, limit).await?
    };
    let count = match &plan.count_sql {
        Some(count) => read_count(connection, count, &plan.count_params).await?,
        None => None,
    };
    Ok(BrowseRows { rows, count })
}

async fn read_set(
    connection: &DatabaseConnection,
    sql: &str,
    params: &[String],
    limit: usize,
) -> AppResult<Vec<Vec<DatabaseCatalogCell>>> {
    let identity = DatabaseQuerySubscription {
        query_id: "browse".into(),
        session_id: "browse".into(),
        session_generation: "browse".into(),
        subscription_generation: "browse".into(),
        owner_window: "browse".into(),
    };
    let flow = QueryFlow::new(identity);
    let collected = std::sync::Mutex::new(Vec::<Vec<DatabaseCatalogCell>>::new());
    let emit = |body: DatabaseQueryEventBody| {
        match body {
            DatabaseQueryEventBody::Columns { .. } => {}
            DatabaseQueryEventBody::Batch {
                result_set_id,
                sequence,
                batch,
            } => {
                let mut rows = collected.lock().map_err(|_| browse_result())?;
                push_batch(&mut rows, batch, limit + 1)?;
                flow.acknowledge(
                    "browse",
                    &DatabaseBatchAck {
                        query: DatabaseQueryControl {
                            query_id: "browse".into(),
                            session_generation: "browse".into(),
                            subscription_generation: "browse".into(),
                        },
                        result_set_id,
                        sequence,
                    },
                )?;
            }
            _ => {}
        }
        Ok(())
    };
    let budget = super::super::flow::FlowBudget::default();
    let bound: Vec<Option<String>> = params.iter().cloned().map(Some).collect();
    let result = connection
        .run_bound(
            sql.to_owned(),
            bound,
            &flow,
            &budget,
            std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
            &emit,
        )
        .await;
    flow.close()?;
    let summary = result?;
    let rows = collected.into_inner().map_err(|_| browse_result())?;
    check_page_complete(summary.rows_read, rows.len())?;
    Ok(rows)
}

fn check_page_complete(read: u64, delivered: usize) -> AppResult<()> {
    // A truncated cell still occupies a row. A missing batch, including the
    // lookahead row, must never be interpreted as the end of the table.
    if read != delivered as u64 {
        return Err(AppError::new(
            "database_browse_page_limit",
            "单页数据超过容量限制，请减少浏览列或缩小筛选范围。",
        ));
    }
    Ok(())
}

async fn read_count(
    connection: &DatabaseConnection,
    sql: &str,
    params: &[String],
) -> AppResult<Option<String>> {
    let identity = DatabaseQuerySubscription {
        query_id: "browse-count".into(),
        session_id: "browse".into(),
        session_generation: "browse".into(),
        subscription_generation: "browse".into(),
        owner_window: "browse".into(),
    };
    let flow = QueryFlow::new(identity);
    let collected = std::sync::Mutex::new(Vec::<Vec<DatabaseCatalogCell>>::new());
    let emit = |body: DatabaseQueryEventBody| {
        match body {
            DatabaseQueryEventBody::Columns { .. } => {}
            DatabaseQueryEventBody::Batch {
                result_set_id,
                sequence,
                batch,
            } => {
                let mut rows = collected.lock().map_err(|_| browse_result())?;
                push_batch(&mut rows, batch, 2)?;
                flow.acknowledge(
                    "browse",
                    &DatabaseBatchAck {
                        query: DatabaseQueryControl {
                            query_id: "browse-count".into(),
                            session_generation: "browse".into(),
                            subscription_generation: "browse".into(),
                        },
                        result_set_id,
                        sequence,
                    },
                )?;
            }
            _ => {}
        }
        Ok(())
    };
    let budget = super::super::flow::FlowBudget::default();
    let bound: Vec<Option<String>> = params.iter().cloned().map(Some).collect();
    let result = connection
        .run_bound(
            sql.to_owned(),
            bound,
            &flow,
            &budget,
            std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
            &emit,
        )
        .await;
    flow.close()?;
    result?;
    let rows = collected.into_inner().map_err(|_| browse_result())?;
    Ok(Some(
        rows.into_iter()
            .flatten()
            .next()
            .and_then(|cell| cell.text)
            .filter(|text| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()))
            .ok_or_else(browse_result)?,
    ))
}

fn push_batch(
    rows: &mut Vec<Vec<DatabaseCatalogCell>>,
    batch: DatabaseBatch,
    cap: usize,
) -> AppResult<()> {
    let count = batch.row_count as usize;
    if count > 500 {
        return Err(browse_result());
    }
    let mut data = Vec::with_capacity(batch.columns.len());
    for column in &batch.columns {
        data.push(
            base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &column.data)
                .map_err(|_| browse_result())?,
        );
    }
    for row in 0..count {
        let mut cells = Vec::with_capacity(batch.columns.len());
        for (index, column) in batch.columns.iter().enumerate() {
            let start = if row == 0 {
                0
            } else {
                column.ends[row - 1] as usize
            };
            let end = column.ends[row] as usize;
            let bytes = data[index].get(start..end).ok_or_else(browse_result)?;
            let is_null = column.nulls[row / 8] & (1 << (row % 8)) != 0;
            let mut truncated = column.truncated[row / 8] & (1 << (row % 8)) != 0;
            let mut text = if is_null {
                None
            } else {
                Some(String::from_utf8(bytes.to_vec()).map_err(|_| browse_result())?)
            };
            if let Some(value) = &mut text
                && value.len() > 4096
            {
                let mut end = 4096;
                while !value.is_char_boundary(end) {
                    end -= 1;
                }
                value.truncate(end);
                truncated = true;
            }
            cells.push(DatabaseCatalogCell { text, truncated });
        }
        if rows.len() < cap {
            rows.push(cells);
        } else if rows.len() == cap {
            // Keep observing (and ACKing) the remaining protocol without storing.
            continue;
        }
    }
    Ok(())
}

fn browse_result() -> AppError {
    AppError::new("database_browse_result", "表浏览结果无效或超过容量限制。")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::manager::{
        execution_tests::{execute, target},
        sqlite_tests::{open, setup},
    };

    #[test]
    fn missing_lookahead_is_not_the_last_page() {
        assert!(check_page_complete(0, 0).is_ok());
        assert!(check_page_complete(101, 101).is_ok());
        assert_eq!(
            check_page_complete(101, 100).unwrap_err().code,
            "database_browse_page_limit"
        );
    }

    #[tokio::test]
    async fn sqlite_numeric_filters_compare_values_instead_of_lexical_text() {
        let (_directory, _repository, profile, manager) = setup();
        let session = open(&manager, &profile, "window-a").await;
        execute(
            &manager,
            &session,
            "INSERT INTO sample VALUES(2,'two'),(10,'ten'),(20,'twenty')",
            None,
        )
        .await
        .unwrap();
        let mut req = request(&session);
        req.filters = vec![DatabaseBrowseFilter {
            column: "id".into(),
            op: DatabaseBrowseFilterOp::Gt,
            value: Some("2".into()),
        }];
        req.count = true;
        let page = manager.browse("window-a", req.clone()).await.unwrap();
        assert_eq!(page.count.as_deref(), Some("2"));
        assert_eq!(
            page.rows
                .iter()
                .map(|row| row[0].text.as_deref().unwrap())
                .collect::<Vec<_>>(),
            vec!["10", "20"]
        );
        req.count_only = true;
        let count = manager.browse("window-a", req).await.unwrap();
        assert_eq!(count.count.as_deref(), Some("2"));
        assert!(count.rows.is_empty());
    }

    #[tokio::test]
    async fn count_only_skips_projection_and_default_unsorted_pages_bound_large_values() {
        let (_directory, _repository, profile, manager) = setup();
        let session = open(&manager, &profile, "window-a").await;
        execute(&manager, &session, "DROP TABLE sample;CREATE TABLE sample(id INTEGER,value TEXT);INSERT INTO sample VALUES(2,replace(hex(zeroblob(1000000)),'0','x')),(1,'small')", None).await.unwrap();
        let mut req = request(&session);
        req.sorts.clear();
        let page = manager.browse("window-a", req.clone()).await.unwrap();
        assert!(!page.statements[0].sql.contains("ORDER BY"));
        assert!(page.statements[0].sql.contains("SUBSTR("));
        assert!(page.rows[0][1].truncated);
        assert!(page.rows[0][1].text.as_ref().unwrap().len() <= 4096);
        req.count = true;
        req.count_only = true;
        req.columns = vec!["missing_projection_column".into()];
        let page = manager.browse("window-a", req).await.unwrap();
        assert_eq!(page.count.as_deref(), Some("2"));
        assert!(page.rows.is_empty());
        assert_eq!(page.statements.len(), 1);
        assert!(page.statements[0].sql.contains("COUNT(*)"));
    }

    #[tokio::test]
    async fn mysql_non_null_order_avoids_expression_sort_but_preserves_nullable_order() {
        let (_directory, _repository, profile, manager) = setup();
        let session = open(&manager, &profile, "window-a").await;
        let mut request = request(&session);
        request.sorts.push(DatabaseBrowseSort {
            column: "value".into(),
            direction: DatabaseBrowseDirection::Asc,
            nulls: DatabaseBrowseNulls::Last,
        });
        let info = [
            ("id".into(), ("int".into(), true)),
            ("value".into(), ("text".into(), false)),
        ]
        .into_iter()
        .collect();
        native_non_null_sort(&mut request, &info);
        for engine in [KnownDatabaseEngine::Mysql, KnownDatabaseEngine::Mariadb] {
            let plan = BrowsePlan::build_with_unique(engine, &request, None).unwrap();
            assert!(
                plan.sql
                    .contains("ORDER BY `sample`.`id` ASC, (`sample`.`value` IS NULL) ASC")
            );
            assert!(!plan.sql.contains("(`sample`.`id` IS NULL)"));
            assert!(plan.count_sql.is_none());
            assert!(plan.sql.contains("LIMIT 3"));
        }
    }

    fn request(session: &DatabaseSession) -> DatabaseBrowseRequest {
        DatabaseBrowseRequest {
            target: target(session),
            schema: Some("main".into()),
            table: "sample".into(),
            columns: vec!["id".into(), "value".into()],
            filters: vec![],
            sorts: vec![DatabaseBrowseSort {
                column: "id".into(),
                direction: DatabaseBrowseDirection::Asc,
                nulls: DatabaseBrowseNulls::Last,
            }],
            after: None,
            offset: 0,
            limit: 2,
            count: false,
            count_only: false,
        }
    }

    #[tokio::test]
    async fn browse_pages_real_sqlite_without_touching_the_user_transaction() {
        let (_directory, _repository, profile, manager) = setup();
        let session = open(&manager, &profile, "window-a").await;
        execute(&manager,&session,"INSERT INTO sample SELECT 2,'two' UNION ALL SELECT 3,NULL UNION ALL SELECT 4,'x'');DROP TABLE sample;--'",None).await.unwrap();
        execute(
            &manager,
            &session,
            "BEGIN;UPDATE sample SET value='uncommitted' WHERE id=1",
            None,
        )
        .await
        .unwrap();
        let mut request = request(&session);
        let first = manager.browse("window-a", request.clone()).await.unwrap();
        assert_eq!(first.mode, DatabaseBrowseMode::Keyset);
        assert!(first.live);
        assert_eq!(first.rows.len(), 2);
        assert_eq!(
            first.rows[0]
                .iter()
                .map(|cell| cell.text.clone())
                .collect::<Vec<_>>(),
            vec![Some("1".into()), Some("original".into())]
        );
        // The independent read connection cannot see the uncommitted UPDATE.
        assert!(first.next.is_some());
        request.after = first.next.clone();
        let second = manager.browse("window-a", request.clone()).await.unwrap();
        assert_eq!(second.mode, DatabaseBrowseMode::Keyset);
        assert_eq!(
            second.rows[0]
                .iter()
                .map(|cell| cell.text.clone())
                .collect::<Vec<_>>(),
            vec![Some("3".into()), None]
        );
        assert_eq!(
            manager
                .get("window-a", &target(&session))
                .unwrap()
                .transaction_state,
            DatabaseTransactionState::Open
        );
        assert!(
            manager
                .browse("wrong-owner", request.clone())
                .await
                .is_err()
        );
        execute(&manager, &session, "ROLLBACK", None).await.unwrap();
        let mut count = request.clone();
        count.after = None;
        count.count = true;
        count.limit = 50;
        count.filters = vec![DatabaseBrowseFilter {
            column: "value".into(),
            op: DatabaseBrowseFilterOp::Contains,
            value: Some("DROP TABLE sample".into()),
        }];
        let filtered = manager.browse("window-a", count).await.unwrap();
        assert_eq!(filtered.count.as_deref(), Some("1"));
        assert_eq!(filtered.rows.len(), 1);
        assert_eq!(filtered.statements.len(), 2);
        assert!(filtered.statements[0].sql.contains("instr("));
        assert!(!filtered.statements[0].sql.contains("DROP TABLE sample"));
        assert_eq!(filtered.statements[0].parameters, vec!["DROP TABLE sample"]);
        assert!(filtered.statements[1].sql.contains("COUNT"));
        assert_eq!(
            filtered.rows[0][1].text.as_deref(),
            Some("x');DROP TABLE sample;--")
        );
        // A browse ID registers a per-owner token. An explicit cancel must be
        // owner scoped, reject stale IDs, and a completed browse must release
        // the token so a later cancel cannot affect an unrelated task.
        let mut cancel_request = request.clone();
        cancel_request.after = None;
        let cancelled = manager
            .browse_with_cancel(
                "window-a",
                cancel_request.clone(),
                Some("browse-count".into()),
            )
            .await;
        assert!(cancelled.is_ok());
        assert!(
            !manager
                .cancel_browse("window-a", &session.id, "browse-count")
                .unwrap()
        );
        assert!(
            !manager
                .cancel_browse("window-a", &session.id, "stale")
                .unwrap()
        );
        assert!(
            manager
                .cancel_browse("other", &session.id, "browse-count")
                .is_err()
        );
    }

    /// A composite unique index is discovered from the real SQLite catalog and
    /// keeps the keyset columns uncast, so SQLite can use the index while a
    /// non-unique sort falls back to bounded OFFSET.
    #[tokio::test]
    async fn browse_uses_a_real_composite_unique_index_and_falls_back_without_one() {
        let (_directory, _repository, profile, manager) = setup();
        let session = open(&manager, &profile, "window-a").await;
        execute(
            &manager,
            &session,
            "CREATE TABLE ledger(tenant TEXT NOT NULL,seq INTEGER NOT NULL,body TEXT,PRIMARY KEY(tenant,seq)) WITHOUT ROWID;INSERT INTO ledger VALUES('a',1,'x'),('a',2,'y'),('b',1,'z'),('b',2,NULL)",
            None,
        )
        .await
        .unwrap();
        let mut request = request(&session);
        request.table = "ledger".into();
        request.columns = vec!["tenant".into(), "seq".into(), "body".into()];
        request.sorts = vec![
            DatabaseBrowseSort {
                column: "tenant".into(),
                direction: DatabaseBrowseDirection::Asc,
                nulls: DatabaseBrowseNulls::Last,
            },
            DatabaseBrowseSort {
                column: "seq".into(),
                direction: DatabaseBrowseDirection::Asc,
                nulls: DatabaseBrowseNulls::Last,
            },
        ];
        request.limit = 2;
        request.after = Some(vec![Some("a".into()), Some("1".into())]);
        let page = manager.browse("window-a", request.clone()).await.unwrap();
        assert_eq!(page.mode, DatabaseBrowseMode::Keyset);
        assert!(page.has_more);
        assert_eq!(
            page.rows
                .iter()
                .map(|row| row[1].text.clone())
                .collect::<Vec<_>>(),
            vec![Some("2".into()), Some("1".into())]
        );
        assert_eq!(page.next, Some(vec![Some("b".into()), Some("1".into())]));
        // The plan is generated from catalog metadata, so the uncast keyset
        // predicate is observable in a direct plan built the same way.
        let info = crate::database::browse_index::column_info(
            KnownDatabaseEngine::Sqlite,
            self::catalog_columns(&manager, &session).await.as_ref(),
        )
        .unwrap();
        let indexes = self::catalog_indexes(&manager, &session).await;
        let keys = crate::database::browse_index::unique_key(
            KnownDatabaseEngine::Sqlite,
            Some(&indexes),
            Some(&info),
            &request.sorts,
        )
        .unwrap();
        assert_eq!(keys, vec!["tenant".to_owned(), "seq".to_owned()]);
        let unique = BrowsePlan::build_with_unique(
            KnownDatabaseEngine::Sqlite,
            &request,
            Some(&UniqueKey {
                columns: keys,
                postgres_types: vec![],
            }),
        )
        .unwrap();
        assert!(
            unique
                .sql
                .contains("(\"tenant\" > ? OR (\"tenant\" IS ? AND \"seq\" > ?))")
                || unique.sql.contains("\"tenant\" > ?")
        );
        let predicate = unique.sql.split(" WHERE ").nth(1).unwrap();
        assert!(!predicate.contains("CAST(\"tenant\" AS TEXT)"));
        assert!(!predicate.contains("CAST(\"seq\" AS TEXT)"));

        // Sorting on a non-unique column stays an OFFSET page.
        let mut unordered = request.clone();
        unordered.sorts = vec![DatabaseBrowseSort {
            column: "body".into(),
            direction: DatabaseBrowseDirection::Asc,
            nulls: DatabaseBrowseNulls::Last,
        }];
        unordered.after = Some(vec![Some("x".into())]);
        let offset = manager.browse("window-a", unordered).await.unwrap();
        assert_eq!(offset.mode, DatabaseBrowseMode::Offset);
    }

    #[tokio::test]
    async fn real_metadata_never_treats_ordinary_integer_or_nullable_unique_as_total_order() {
        let (_directory, _repository, profile, manager) = setup();
        let session = open(&manager, &profile, "window-a").await;
        execute(&manager, &session, "CREATE TABLE duplicates(n INTEGER,payload TEXT);INSERT INTO duplicates VALUES(1,'first'),(1,'second'),(2,'last');CREATE TABLE nullable(k TEXT UNIQUE,payload TEXT);INSERT INTO nullable VALUES(NULL,'first'),(NULL,'second'),('z','last');CREATE TABLE descending(id INTEGER PRIMARY KEY DESC,payload TEXT);INSERT INTO descending VALUES(NULL,'first'),(NULL,'second'),(2,'last');CREATE TABLE tied(id INTEGER PRIMARY KEY,k TEXT);CREATE INDEX tied_order ON tied(k,id);INSERT INTO tied VALUES(1,NULL),(2,NULL),(3,'z')", None).await.unwrap();
        for (table, column) in [("duplicates", "n"), ("nullable", "k"), ("descending", "id")] {
            let mut req = request(&session);
            req.table = table.into();
            req.columns = vec![column.into(), "payload".into()];
            req.sorts[0].column = column.into();
            req.sorts[0].nulls = DatabaseBrowseNulls::First;
            req.limit = 1;
            let mut values = Vec::new();
            for offset in 0..3 {
                req.offset = offset;
                let page = manager.browse("window-a", req.clone()).await.unwrap();
                assert_eq!(page.mode, DatabaseBrowseMode::Offset, "{table}");
                assert!(page.next.is_none());
                values.push(page.rows[0][1].text.clone().unwrap());
            }
            // Both leading rows have the same sort key. SQLite may scan the
            // descending index in reverse, so only their membership is fixed.
            values[..2].sort();
            assert_eq!(values, vec!["first", "second", "last"], "{table}");
        }
        // Nullable leading keys are safe only with a proven non-null unique tie-breaker.
        let mut req = request(&session);
        req.table = "tied".into();
        req.columns = vec!["k".into(), "id".into()];
        req.sorts = vec![
            DatabaseBrowseSort {
                column: "k".into(),
                direction: DatabaseBrowseDirection::Asc,
                nulls: DatabaseBrowseNulls::First,
            },
            DatabaseBrowseSort {
                column: "id".into(),
                direction: DatabaseBrowseDirection::Asc,
                nulls: DatabaseBrowseNulls::Last,
            },
        ];
        req.limit = 1;
        let mut ids = Vec::new();
        for _ in 0..3 {
            let page = manager.browse("window-a", req.clone()).await.unwrap();
            assert_eq!(page.mode, DatabaseBrowseMode::Keyset);
            ids.push(page.rows[0][1].text.clone().unwrap());
            req.after = page.next;
        }
        assert_eq!(ids, vec!["1", "2", "3"]);
    }

    async fn catalog_indexes(
        manager: &DatabaseManager,
        session: &DatabaseSession,
    ) -> DatabaseCatalogPage {
        manager
            .catalog(
                "window-a",
                DatabaseCatalogRequest {
                    target: target(session),
                    query: DatabaseCatalogQuery {
                        section: DatabaseCatalogSection::Indexes,
                        schema: Some("main".into()),
                        object: Some("ledger".into()),
                        search: String::new(),
                        after: None,
                        limit: 200,
                    },
                    refresh: false,
                },
            )
            .await
            .unwrap()
    }

    async fn catalog_columns(
        manager: &DatabaseManager,
        session: &DatabaseSession,
    ) -> Option<DatabaseCatalogPage> {
        Some(
            manager
                .catalog(
                    "window-a",
                    DatabaseCatalogRequest {
                        target: target(session),
                        query: DatabaseCatalogQuery {
                            section: DatabaseCatalogSection::Columns,
                            schema: Some("main".into()),
                            object: Some("ledger".into()),
                            search: String::new(),
                            after: None,
                            limit: 200,
                        },
                        refresh: false,
                    },
                )
                .await
                .unwrap(),
        )
    }
}
