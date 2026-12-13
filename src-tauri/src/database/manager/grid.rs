use super::*;
use crate::{
    database::{
        browse_index::{column_info, postgres_type, unique_key},
        grid_edit::*,
    },
    models::{database_browse::*, database_catalog::*},
};

fn value<'a>(page: &'a DatabaseCatalogPage, row: usize, name: &str) -> Option<&'a str> {
    let index = page.columns.iter().position(|col| col == name)?;
    let cell = page.rows.get(row)?.get(index)?;
    if cell.truncated {
        None
    } else {
        cell.text.as_deref()
    }
}
fn yes(value: Option<&str>) -> bool {
    matches!(value, Some("1" | "t" | "true"))
}
impl DatabaseManager {
    pub async fn grid_plan(
        &self,
        owner: &str,
        request: &GridEditRequest,
    ) -> AppResult<GridEditPlan> {
        request.validate()?;
        let engine = self.engine(owner, &request.target)?;
        let mut pages = Vec::new();
        for section in [
            DatabaseCatalogSection::Columns,
            DatabaseCatalogSection::Indexes,
            DatabaseCatalogSection::Objects,
        ] {
            let page = self
                .catalog(
                    owner,
                    DatabaseCatalogRequest {
                        target: request.target.clone(),
                        query: DatabaseCatalogQuery {
                            section,
                            schema: Some(request.schema.clone()),
                            object: if section == DatabaseCatalogSection::Objects {
                                None
                            } else {
                                Some(request.table.clone())
                            },
                            search: if section == DatabaseCatalogSection::Objects {
                                request.table.clone()
                            } else {
                                String::new()
                            },
                            after: None,
                            limit: 200,
                        },
                        refresh: true,
                    },
                )
                .await?;
            if page.status != DatabaseCatalogStatus::Complete
                || page.next.is_some()
                || page.rows.iter().flatten().any(|cell| cell.truncated)
            {
                return Err(invalid("表元数据不完整，无法安全提交更改。"));
            }
            pages.push(page);
        }
        let columns = &pages[0];
        let indexes = &pages[1];
        let objects = &pages[2];
        if !objects.rows.iter().any(|row| {
            row.first().and_then(|cell| cell.text.as_deref()) == Some(request.table.as_str())
                && row.get(1).and_then(|cell| cell.text.as_deref()) == Some("table")
        }) {
            return Err(invalid("仅支持实际表的结果编辑。"));
        }
        if matches!(
            engine,
            KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb
        ) {
            let ddl = self
                .catalog(
                    owner,
                    DatabaseCatalogRequest {
                        target: request.target.clone(),
                        query: DatabaseCatalogQuery {
                            section: DatabaseCatalogSection::Ddl,
                            schema: Some(request.schema.clone()),
                            object: Some(request.table.clone()),
                            search: String::new(),
                            after: None,
                            limit: 1,
                        },
                        refresh: true,
                    },
                )
                .await?;
            let definition = ddl
                .rows
                .first()
                .and_then(|row| row.last())
                .filter(|cell| !cell.truncated)
                .and_then(|cell| cell.text.as_deref())
                .unwrap_or_default()
                .to_ascii_uppercase();
            if ddl.status != DatabaseCatalogStatus::Complete
                || !definition.starts_with("CREATE TABLE")
                || !super::super::grid_edit::innodb_definition(&definition)
            {
                return Err(invalid("表格写入需要 InnoDB 存储引擎。"));
            }
        }
        let mut primary = Vec::new();
        for row in 0..columns.rows.len() {
            let name = value(columns, row, "name").ok_or_else(|| invalid("列名称无效。"))?;
            let pk = value(columns, row, "primary_position")
                .and_then(|v| v.parse::<u32>().ok())
                .unwrap_or(0);
            if pk > 0 || value(columns, row, "column_key") == Some("PRI") {
                primary.push(name.to_owned());
            }
        }
        if primary.is_empty() {
            for row in 0..indexes.rows.len() {
                if yes(value(indexes, row, "is_primary")) {
                    primary.push(
                        value(indexes, row, "column_name")
                            .ok_or_else(|| invalid("主键元数据无效。"))?
                            .to_owned(),
                    );
                }
            }
        }
        let info = column_info(engine, Some(columns)).ok_or_else(|| invalid("列元数据不完整。"))?;
        let sorts = primary
            .iter()
            .map(|column| DatabaseBrowseSort {
                column: column.clone(),
                direction: DatabaseBrowseDirection::Asc,
                nulls: DatabaseBrowseNulls::Last,
            })
            .collect::<Vec<_>>();
        if primary.is_empty() || unique_key(engine, Some(indexes), Some(&info), &sorts).is_none() {
            return Err(invalid("无法验证完整、非空的主键。"));
        }
        let mut edit_columns = Vec::new();
        for row in 0..columns.rows.len() {
            let generated = value(columns, row, "generated").is_some_and(|v| !v.is_empty())
                || value(columns, row, "hidden").is_some_and(|v| v != "0")
                || value(columns, row, "identity").is_some_and(|v| !v.is_empty())
                || value(columns, row, "extra").is_some_and(|v| {
                    v.to_ascii_lowercase().contains("virtual generated")
                        || v.to_ascii_lowercase().contains("stored generated")
                        || v.to_ascii_lowercase().contains("auto_increment")
                });
            edit_columns.push(EditColumn {
                name: value(columns, row, "name").unwrap_or_default().into(),
                pg_type: value(columns, row, "type").and_then(postgres_type),
                generated,
            });
        }
        build(engine, request, &edit_columns, &primary)
    }
    pub async fn execute_grid(
        &self,
        owner: String,
        request: GridEditRequest,
        emit: Arc<dyn Fn(DatabaseQueryEvent) -> AppResult<()> + Send + Sync>,
    ) -> AppResult<DatabaseQuerySubscription> {
        let plan = self.grid_plan(&owner, &request).await?;
        let query = ExecuteDatabaseQueryRequest {
            target: request.target,
            sql: plan.review_sql.clone(),
        };
        self.execute_internal(owner, query, emit, Some(plan)).await
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        execution_tests::{execute, target, terminal},
        sqlite_tests::{open, setup},
    };
    use super::*;
    use tokio::sync::Notify;
    fn field(column: &str, value: Option<&str>) -> GridField {
        GridField {
            column: column.into(),
            value: value.map(str::to_owned),
        }
    }
    fn update(session: &DatabaseSession, value: &str, original: &str) -> GridEditRequest {
        GridEditRequest {
            target: target(session),
            schema: "main".into(),
            table: "sample".into(),

            changes: vec![GridChange {
                kind: GridChangeKind::Update,
                values: vec![field("value", Some(value))],
                original: vec![field("id", Some("1")), field("value", Some(original))],
            }],
        }
    }
    async fn edit(
        manager: &DatabaseManager,
        session: &DatabaseSession,
        request: GridEditRequest,
    ) -> AppResult<Vec<DatabaseQueryEvent>> {
        let done = Arc::new(Notify::new());
        let notify = done.clone();
        let events = Arc::new(Mutex::new(Vec::new()));
        let received = events.clone();
        manager
            .execute_grid(
                session.owner_window.clone(),
                request,
                Arc::new(move |event| {
                    let finished = matches!(event.body, DatabaseQueryEventBody::Finished { .. });
                    received.lock().unwrap().push(event);
                    if finished {
                        notify.notify_one();
                    }
                    Ok(())
                }),
            )
            .await?;
        tokio::time::timeout(std::time::Duration::from_secs(15), done.notified())
            .await
            .unwrap();
        Ok(events.lock().unwrap().clone())
    }
    #[tokio::test]
    async fn grid_bound_writes_preserve_values_nulls_and_rollback_conflicting_batches() {
        let (_dir, _repo, profile, manager) = setup();
        let session = open(&manager, &profile, "grid-owner").await;
        let selected = execute(&manager, &session, "SELECT * FROM sample", None)
            .await
            .unwrap();
        let columns = selected
            .iter()
            .find_map(|event| {
                if let DatabaseQueryEventBody::Columns { columns, .. } = &event.body {
                    Some(columns)
                } else {
                    None
                }
            })
            .unwrap();
        assert!(
            columns.iter().all(|column| column
                .origin
                .as_ref()
                .is_some_and(|origin| origin.schema == "main"
                    && origin.table == "sample"
                    && origin.column == column.name))
        );
        execute(&manager,&session,"CREATE TABLE grid_audit(value TEXT); CREATE TRIGGER grid_after_update AFTER UPDATE ON sample BEGIN INSERT INTO grid_audit VALUES(new.value); END",None).await.unwrap();
        let literal = "quote '; DROP TABLE sample; -- 中文";
        let request = update(&session, literal, "original");
        let plan = manager
            .grid_plan(&session.owner_window, &request)
            .await
            .unwrap();
        assert!(!plan.review_sql.contains(literal));
        assert_eq!(plan.statements[0].params[0].as_deref(), Some(literal));
        let events = edit(&manager, &session, request).await.unwrap();
        assert!(matches!(
            terminal(&events),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                ..
            }
        ));
        let mut conflict = update(&session, "first change", literal);
        conflict.changes.push(GridChange {
            kind: GridChangeKind::Delete,
            values: vec![],
            original: vec![field("id", Some("99")), field("value", Some("absent"))],
        });
        let events = edit(&manager, &session, conflict).await.unwrap();
        assert!(matches!(
            terminal(&events),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Failed,
                transaction_state: DatabaseTransactionState::Idle,
                ..
            }
        ));
        let mut null = update(&session, "", literal);
        null.changes[0].values[0].value = None;
        let events = edit(&manager, &session, null).await.unwrap();
        assert!(matches!(
            terminal(&events),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                ..
            }
        ));
        let insert = GridEditRequest {
            target: target(&session),
            schema: "main".into(),
            table: "sample".into(),

            changes: vec![GridChange {
                kind: GridChangeKind::Insert,
                values: vec![field("value", Some("new"))],
                original: vec![],
            }],
        };
        assert!(matches!(
            terminal(&edit(&manager, &session, insert).await.unwrap()),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                ..
            }
        ));
        let deletion = GridEditRequest {
            target: target(&session),
            schema: "main".into(),
            table: "sample".into(),

            changes: vec![GridChange {
                kind: GridChangeKind::Delete,
                values: vec![],
                original: vec![field("id", Some("2")), field("value", Some("new"))],
            }],
        };
        assert!(matches!(
            terminal(&edit(&manager, &session, deletion).await.unwrap()),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                ..
            }
        ));
        let checked = execute(
            &manager,
            &session,
            "SELECT COUNT(*) FROM sample WHERE id=1 AND value IS NULL",
            None,
        )
        .await
        .unwrap();
        assert!(matches!(
            terminal(&checked),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                ..
            }
        ));
    }
    #[tokio::test]
    async fn grid_checks_owner_before_committing() {
        let (_dir, _repo, profile, manager) = setup();
        let session = open(&manager, &profile, "grid-owner").await;
        let request = update(&session, "approved", "original");
        assert!(manager.grid_plan("wrong-owner", &request).await.is_err());
        let result = edit(&manager, &session, request).await.unwrap();
        assert!(matches!(
            terminal(&result),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                ..
            }
        ));
    }
    #[tokio::test]
    async fn grid_never_takes_over_an_existing_transaction() {
        let (_dir, _repo, profile, manager) = setup();
        let session = open(&manager, &profile, "grid-owner").await;
        execute(&manager, &session, "BEGIN", None).await.unwrap();
        assert!(
            edit(&manager, &session, update(&session, "bad", "original"))
                .await
                .is_err()
        );
        assert_eq!(
            manager
                .get(&session.owner_window, &target(&session))
                .unwrap()
                .transaction_state,
            DatabaseTransactionState::Open
        );
        execute(&manager, &session, "ROLLBACK", None).await.unwrap();
    }
    #[test]
    fn engine_check_ignores_quoted_fake_options() {
        assert!(crate::database::grid_edit::innodb_definition(
            "CREATE TABLE t(id int) ENGINE=InnoDB"
        ));
        assert!(!crate::database::grid_edit::innodb_definition(
            "CREATE TABLE t(id text COMMENT ') ENGINE=InnoDB') ENGINE=MyISAM"
        ));
        assert!(!crate::database::grid_edit::innodb_definition(
            "CREATE TABLE t(id int) ENGINE=MyISAM COMMENT=') ENGINE=InnoDB'"
        ));
    }
}

#[cfg(test)]
mod network_tests {
    use super::super::execution_tests::{execute, target, terminal};
    use super::*;
    use tokio::sync::Notify;
    fn field(column: &str, value: Option<&str>) -> GridField {
        GridField {
            column: column.into(),
            value: value.map(str::to_owned),
        }
    }
    async fn write(
        manager: &DatabaseManager,
        session: &DatabaseSession,
        request: GridEditRequest,
    ) -> Vec<DatabaseQueryEvent> {
        let done = Arc::new(Notify::new());
        let notify = done.clone();
        let events = Arc::new(Mutex::new(Vec::new()));
        let copy = events.clone();
        manager
            .execute_grid(
                session.owner_window.clone(),
                request,
                Arc::new(move |event| {
                    let finished = matches!(event.body, DatabaseQueryEventBody::Finished { .. });
                    copy.lock().unwrap().push(event);
                    if finished {
                        notify.notify_one();
                    }
                    Ok(())
                }),
            )
            .await
            .unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(15), done.notified())
            .await
            .unwrap();
        for _ in 0..1000 {
            if manager
                .get(&session.owner_window, &target(session))
                .unwrap()
                .status
                != DatabaseSessionStatus::Running
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        }
        events.lock().unwrap().clone()
    }
    #[tokio::test]
    #[ignore = "requires explicit synthetic PostgreSQL, MySQL and MariaDB loopback ports"]
    async fn synthetic_grid_network_bindings_and_atomic_conflicts() {
        for (engine, variable) in [
            ("postgres", "DSSH_DATABASE_TEST_PORT"),
            ("mysql", "DSSH_DATABASE_MYSQL_TEST_PORT"),
            ("mariadb", "DSSH_DATABASE_MARIADB_TEST_PORT"),
        ] {
            let port = std::env::var(variable)
                .expect("explicit synthetic loopback port")
                .parse()
                .unwrap();
            let directory = tempfile::tempdir().unwrap();
            let repository =
                ProfileRepository::initialize(directory.path(), "grid.sqlite").unwrap();
            let mut config = crate::database::postgres::tests::synthetic_config(port);
            config.engine = DatabaseEngine(engine.into());
            config.read_only = false;
            let profile = repository
                .save_database_config(None, None, &config, None)
                .unwrap();
            let manager = test_manager(repository);
            let session = manager
                .open(
                    "grid-network",
                    OpenDatabaseSessionRequest {
                        database: None,
                        source_session: None,
                        profile_id: profile.id.clone(),
                        expected_revision: profile.revision.clone(),
                        password: Some(Zeroizing::new("dssh_synthetic".into())),
                    },
                )
                .await
                .unwrap();
            let create = if engine == "postgres" {
                "DROP TABLE IF EXISTS grid_edit_probe; CREATE TABLE grid_edit_probe(id BIGINT PRIMARY KEY,value TEXT); INSERT INTO grid_edit_probe VALUES(1,'original')"
            } else {
                "DROP TABLE IF EXISTS grid_edit_probe; CREATE TABLE grid_edit_probe(id BIGINT PRIMARY KEY,value TEXT) ENGINE=InnoDB; INSERT INTO grid_edit_probe VALUES(1,'original')"
            };
            let events = execute(&manager, &session, create, None).await.unwrap();
            assert!(
                matches!(
                    terminal(&events),
                    DatabaseQueryEventBody::Finished {
                        outcome: DatabaseQueryOutcome::Done,
                        ..
                    }
                ),
                "{engine}: {:?}",
                terminal(&events)
            );
            let schema = if engine == "postgres" {
                "public"
            } else {
                "dssh_synthetic"
            };
            let selected = execute(&manager, &session, "SELECT * FROM grid_edit_probe", None)
                .await
                .unwrap();
            let columns = selected
                .iter()
                .find_map(|event| {
                    if let DatabaseQueryEventBody::Columns { columns, .. } = &event.body {
                        Some(columns)
                    } else {
                        None
                    }
                })
                .unwrap();
            assert!(
                columns
                    .iter()
                    .all(|column| column
                        .origin
                        .as_ref()
                        .is_some_and(|origin| origin.schema == schema
                            && origin.table == "grid_edit_probe"
                            && origin.column == column.name)),
                "{engine}: real origins {columns:?}"
            );
            let mut request = GridEditRequest {
                target: target(&session),
                schema: schema.into(),
                table: "grid_edit_probe".into(),

                changes: vec![GridChange {
                    kind: GridChangeKind::Update,
                    values: vec![field("value", Some("literal '; -- 中文"))],
                    original: vec![field("id", Some("1")), field("value", Some("original"))],
                }],
            };
            let events = write(&manager, &session, request.clone()).await;
            assert!(
                matches!(
                    terminal(&events),
                    DatabaseQueryEventBody::Finished {
                        outcome: DatabaseQueryOutcome::Done,
                        ..
                    }
                ),
                "{engine}: {:?}",
                terminal(&events)
            );
            request.changes[0].original[1].value = Some("literal '; -- 中文".into());
            request.changes[0].values[0].value = None;
            let mut conflict = request.clone();
            conflict.changes.push(GridChange {
                kind: GridChangeKind::Delete,
                values: vec![],
                original: vec![field("id", Some("99")), field("value", Some("missing"))],
            });
            let events = write(&manager, &session, conflict).await;
            assert!(
                matches!(
                    terminal(&events),
                    DatabaseQueryEventBody::Finished {
                        outcome: DatabaseQueryOutcome::Failed,
                        transaction_state: DatabaseTransactionState::Idle,
                        ..
                    }
                ),
                "{engine}: {:?}",
                terminal(&events)
            );
            // This succeeds only if the earlier update in the conflicting batch rolled back.
            let events = write(&manager, &session, request.clone()).await;
            assert!(
                matches!(
                    terminal(&events),
                    DatabaseQueryEventBody::Finished {
                        outcome: DatabaseQueryOutcome::Done,
                        ..
                    }
                ),
                "{engine}: {:?}",
                terminal(&events)
            );
            request.changes = vec![GridChange {
                kind: GridChangeKind::Insert,
                values: vec![
                    field("id", Some("9007199254740993")),
                    field("value", Some("new")),
                ],
                original: vec![],
            }];
            let events = write(&manager, &session, request.clone()).await;
            assert!(
                matches!(
                    terminal(&events),
                    DatabaseQueryEventBody::Finished {
                        outcome: DatabaseQueryOutcome::Done,
                        ..
                    }
                ),
                "{engine}: {:?}",
                terminal(&events)
            );
            request.changes = vec![GridChange {
                kind: GridChangeKind::Delete,
                values: vec![],
                original: vec![
                    field("id", Some("9007199254740993")),
                    field("value", Some("new")),
                ],
            }];
            let events = write(&manager, &session, request).await;
            assert!(
                matches!(
                    terminal(&events),
                    DatabaseQueryEventBody::Finished {
                        outcome: DatabaseQueryOutcome::Done,
                        ..
                    }
                ),
                "{engine}: {:?}",
                terminal(&events)
            );
            manager
                .close(&session.owner_window, &target(&session))
                .unwrap();
        }
    }
}
