use super::*;
use crate::{
    database::catalog::{CatalogPlan, read},
    models::database_catalog::*,
};
impl DatabaseManager {
    pub async fn catalog(
        &self,
        owner: &str,
        request: DatabaseCatalogRequest,
    ) -> AppResult<DatabaseCatalogPage> {
        request.query.validate()?;
        // The backend owns completion/cleanup even when an IPC listener disappears.
        let manager = self.clone();
        let owner = owner.to_owned();
        tauri::async_runtime::spawn(async move { manager.read_catalog(&owner, request).await })
            .await
            .map_err(|_| manager_error())?
    }
    async fn read_catalog(
        &self,
        owner: &str,
        request: DatabaseCatalogRequest,
    ) -> AppResult<DatabaseCatalogPage> {
        let (info, mut config, password, lifetime) = {
            let sessions = self.sessions.lock().map_err(|_| manager_error())?;
            let entry = sessions
                .get(&request.target.session_id)
                .filter(|entry| {
                    owns(&entry.info, owner, &request.target.session_generation)
                        && entry.connection.as_ref().is_some_and(|c| !c.is_closed())
                })
                .ok_or_else(changed)?;
            let binding = entry.gate.as_ref().ok_or_else(changed)?.binding();
            (
                entry.info.clone(),
                binding.config.clone(),
                entry.catalog_password.clone(),
                entry.catalog_owner.lifetime.clone(),
            )
        };
        let engine = config.engine.known().ok_or_else(changed)?;
        let plan = CatalogPlan::build(engine, &request.query)?;
        // Session generation prevents cached metadata crossing temporary credential/owner boundaries.
        let scope = serde_json::to_string(&(
            owner,
            &info.id,
            &info.generation,
            &info.profile_revision,
            request.query.section,
            &request.query.schema,
            &request.query.object,
        ))
        .map_err(|_| manager_error())?;
        let key = serde_json::to_string(&(&scope, &request.query)).map_err(|_| manager_error())?;
        let ticket = self
            .catalog_cache
            .ticket(&info.profile_id, scope, key, request.refresh)?;
        let work = async {
            let _profile = tokio::select! {biased;_=lifetime.cancelled()=>return Err(changed()),result=ticket.lock()=>result?};
            if !self.catalog_cache.current(&ticket) {
                return Err(catalog_changed());
            }
            self.catalog_profile_current(&info).await?;
            if let Some(page) = self.catalog_cache.get(&ticket)? {
                self.get(owner, &request.target)?;
                return Ok((*page).clone());
            }
            let _active = tokio::select! {biased;_=lifetime.cancelled()=>return Err(changed()),result=self.catalog_cache.active()=>result?};
            // Metadata always uses a separate physical read-only connection to the configured scope.
            config.read_only = true;
            let ssh = self.ssh_for(&config).await?;
            let connection = tokio::select! {
             biased;
             _=lifetime.cancelled()=>return Err(changed()),
             result=DatabaseConnection::connect(config,password.map(|value|(*value).clone()),ssh,self.pool.clone(),self.repository.database_file_path().to_path_buf())=>result?,
            };
            let result = tokio::select! {
             biased;
             _=lifetime.cancelled()=>Err(changed()),
             result=read::read(&connection,plan,&self.budget,ticket.version.to_string())=>result,
            };
            if result.is_err() {
                // Never reuse a partially consumed catalog connection; hold capacity through cancellation/fence.
                let _ = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                    let _ = connection.cancel().await;
                    let _ = connection.fence().await;
                })
                .await;
            }
            drop(connection);
            let page = result?;
            self.catalog_profile_current(&info).await?;
            self.get(owner, &request.target)?;
            if lifetime.is_cancelled() {
                return Err(changed());
            }
            Ok((*self.catalog_cache.put(&ticket, page)?).clone())
        };
        work.await
    }
    async fn catalog_profile_current(&self, info: &DatabaseSession) -> AppResult<()> {
        let repo = self.repository.clone();
        let id = info.profile_id.clone();
        let profile = background(move || repo.get_database_profile(&id)).await?;
        if profile.revision != info.profile_revision || profile.unavailable_reason.is_some() {
            return Err(changed());
        }
        Ok(())
    }
}
fn catalog_changed() -> AppError {
    AppError::new(
        "database_catalog_changed",
        "结构已刷新，请重新加载当前范围。",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::manager::{
        execution_tests::{execute, target},
        sqlite_tests::{open, setup},
    };
    fn request(session: &DatabaseSession) -> DatabaseCatalogRequest {
        DatabaseCatalogRequest {
            target: target(session),
            query: DatabaseCatalogQuery {
                section: DatabaseCatalogSection::Objects,
                schema: Some("main".into()),
                object: None,
                search: String::new(),
                after: None,
                limit: 100,
            },
            refresh: false,
        }
    }
    #[tokio::test]
    async fn catalog_is_owner_scoped_cached_and_does_not_modify_the_user_transaction() {
        let (_directory, _repository, profile, manager) = setup();
        let session = open(&manager, &profile, "window-a").await;
        execute(&manager,&session,"CREATE TEMP TABLE private_temp(value TEXT);BEGIN;UPDATE sample SET value='uncommitted' WHERE id=1",None).await.unwrap();
        let initial = manager
            .catalog("window-a", request(&session))
            .await
            .unwrap();
        assert!(
            initial
                .rows
                .iter()
                .any(|row| row[0].text.as_deref() == Some("sample"))
        );
        assert!(
            !initial
                .rows
                .iter()
                .any(|row| row[0].text.as_deref() == Some("private_temp"))
        );
        assert_eq!(
            manager
                .get("window-a", &target(&session))
                .unwrap()
                .transaction_state,
            DatabaseTransactionState::Open
        );
        let cached = manager
            .catalog("window-a", request(&session))
            .await
            .unwrap();
        assert_eq!(initial, cached);
        assert!(
            manager
                .catalog("wrong-owner", request(&session))
                .await
                .is_err()
        );
        let mut stale = request(&session);
        stale.target.session_generation = "stale".into();
        assert!(manager.catalog("window-a", stale).await.is_err());
        execute(&manager, &session, "ROLLBACK", None).await.unwrap();
        let DatabaseTarget::File { path } = &profile.config.target else {
            panic!("sqlite fixture")
        };
        rusqlite::Connection::open(path)
            .unwrap()
            .execute_batch("CREATE TABLE after_cache(id INTEGER)")
            .unwrap();
        let cached_again = manager
            .catalog("window-a", request(&session))
            .await
            .unwrap();
        assert_eq!(initial, cached_again);
        let mut refresh = request(&session);
        refresh.refresh = true;
        let refreshed = manager.catalog("window-a", refresh).await.unwrap();
        assert_ne!(initial.cache_version, refreshed.cache_version);
        assert!(
            refreshed
                .rows
                .iter()
                .any(|row| row[0].text.as_deref() == Some("after_cache"))
        );
        let other = open(&manager, &profile, "window-b").await;
        let other_page = manager.catalog("window-b", request(&other)).await.unwrap();
        assert_ne!(refreshed.cache_version, other_page.cache_version);
        manager.close_owner("window-a");
        assert!(
            manager
                .catalog("window-a", request(&session))
                .await
                .is_err()
        );
        assert!(manager.catalog("window-b", request(&other)).await.is_ok());
    }
    #[tokio::test]
    async fn oversized_temporary_credentials_are_rejected_before_creating_any_runtime_resource() {
        let (_directory, _repository, profile, manager) = setup();
        let password = || Zeroizing::new("中".repeat(22 * 1024));
        let error = manager
            .open(
                "window-a",
                OpenDatabaseSessionRequest {
                    database: None,
                    source_session: None,
                    profile_id: profile.id.clone(),
                    expected_revision: profile.revision.clone(),
                    password: Some(password()),
                },
            )
            .await
            .expect_err("oversized credentials must be rejected");
        assert_eq!(error.code, "database_password_limit");
        let Err(error) = manager
            .test(TestDatabaseConnectionRequest {
                profile_id: None,
                expected_revision: None,
                config: profile.config.clone(),
                password: Some(password()),
            })
            .await
        else {
            panic!("oversized credentials must be rejected");
        };
        assert_eq!(error.code, "database_password_limit");
        let diagnostics = manager.diagnostics("window-a").unwrap();
        assert_eq!(diagnostics.owner_session_count, 0);
        assert_eq!(diagnostics.application_connection_tests, 0);
        assert_eq!(manager.catalog_cache.admitted(), 0);
        let session = open(&manager, &profile, "window-a").await;
        assert!(manager.catalog("window-a", request(&session)).await.is_ok());
        manager.close_owner("window-a");
    }
    #[tokio::test]
    async fn cached_metadata_is_rejected_after_configuration_revision_changes() {
        let (_directory, repository, profile, manager) = setup();
        let session = open(&manager, &profile, "window-a").await;
        manager
            .catalog("window-a", request(&session))
            .await
            .unwrap();
        let mut config = profile.config.clone();
        config.name = "Synthetic revised".into();
        repository
            .save_database_config(Some(&profile.id), Some(&profile.revision), &config, None)
            .unwrap();
        assert!(
            manager
                .catalog("window-a", request(&session))
                .await
                .is_err()
        );
        manager.close_owner("window-a");
    }
    #[tokio::test]
    async fn metadata_request_queued_behind_singleflight_is_cancelled_when_its_owner_disappears() {
        let (_directory, _repository, profile, manager) = setup();
        let session = open(&manager, &profile, "window-a").await;
        let held = manager
            .catalog_cache
            .ticket(&profile.id, "held".into(), "held".into(), false)
            .unwrap();
        let guard = held.lock().await.unwrap();
        let running = manager.clone();
        let query = request(&session);
        let task = tokio::spawn(async move { running.catalog("window-a", query).await });
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            while manager.catalog_cache.admitted() < 2 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        manager.close_owner("window-a");
        assert!(
            tokio::time::timeout(std::time::Duration::from_secs(2), task)
                .await
                .unwrap()
                .unwrap()
                .is_err()
        );
        drop(guard);
    }
}

#[cfg(test)]
mod network_tests {
    use super::*;
    use crate::database::manager::execution_tests::{execute, target};
    async fn fixture_sql(manager: &DatabaseManager, session: &DatabaseSession, sql: &str) {
        let events = execute(manager, session, sql, None).await.unwrap();
        assert!(
            events.iter().any(|event| matches!(
                event.body,
                DatabaseQueryEventBody::Finished {
                    outcome: DatabaseQueryOutcome::Done,
                    ..
                }
            )),
            "synthetic fixture SQL did not finish successfully"
        );
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while manager
                .get(&session.owner_window, &target(session))
                .unwrap()
                .status
                != DatabaseSessionStatus::Ready
            {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    #[ignore = "requires explicitly configured synthetic loopback PostgreSQL, MySQL and MariaDB"]
    async fn synthetic_network_catalogs_page_structure_permissions_and_transaction_isolation() {
        for (engine, variable) in [
            ("postgres", "DSSH_DATABASE_TEST_PORT"),
            ("mysql", "DSSH_DATABASE_MYSQL_TEST_PORT"),
            ("mariadb", "DSSH_DATABASE_MARIADB_TEST_PORT"),
        ] {
            let port = std::env::var(variable)
                .expect("explicit synthetic port")
                .parse::<u16>()
                .expect("synthetic port");
            assert_ne!(port, 0);
            let directory = tempfile::tempdir().unwrap();
            let repository =
                ProfileRepository::initialize(directory.path().join("private"), "config.sqlite")
                    .unwrap();
            let config = DatabaseConfig {
                name: format!("Synthetic {engine} catalog"),
                engine: DatabaseEngine(engine.into()),
                read_only: false,
                target: DatabaseTarget::Network {
                    host: "127.0.0.1".into(),
                    port,
                    username: "dssh_synthetic".into(),
                    database: "dssh_synthetic".into(),
                    schema: None,
                    tls: DatabaseTls {
                        mode: DatabaseTlsMode::Disabled,
                        ca_file: None,
                    },
                    ssh_profile_id: None,
                },
            };
            let profile = repository
                .save_database_config(None, None, &config, None)
                .unwrap();
            let manager = test_manager(repository);
            let session = manager
                .open(
                    "catalog-test",
                    OpenDatabaseSessionRequest {
                        database: None,
                        source_session: None,
                        profile_id: profile.id,
                        expected_revision: profile.revision,
                        password: Some(Zeroizing::new("dssh_synthetic".into())),
                    },
                )
                .await
                .unwrap();
            let schema = if engine == "postgres" {
                "public"
            } else {
                "dssh_synthetic"
            };
            let mut cleanup = String::from(
                "DROP TABLE IF EXISTS catalog_child;DROP TABLE IF EXISTS catalog_parent;",
            );
            for i in 0..230 {
                cleanup.push_str(&format!("DROP TABLE IF EXISTS catalog_page_{i:04};"));
            }
            let quote = if engine == "postgres" { '"' } else { '`' };
            cleanup.push_str(&format!(
                "DROP TABLE IF EXISTS catalog_case;DROP TABLE IF EXISTS {quote}Catalog_Case{quote};"
            ));
            fixture_sql(&manager, &session, &cleanup).await;
            let mut sql = String::from(
                "CREATE TABLE catalog_parent(a INTEGER,b INTEGER,PRIMARY KEY(a,b));CREATE TABLE catalog_child(id INTEGER PRIMARY KEY,a INTEGER,b INTEGER,FOREIGN KEY(a,b) REFERENCES catalog_parent(a,b));CREATE INDEX catalog_child_ab ON catalog_child(a,b);CREATE TEMPORARY TABLE session_secret(id INTEGER);INSERT INTO catalog_parent VALUES(1,2);INSERT INTO catalog_child VALUES(1,1,2);",
            );
            for i in 0..230 {
                sql.push_str(&format!(
                    "CREATE TABLE catalog_page_{i:04}(id INTEGER PRIMARY KEY,value TEXT);"
                ));
            }
            sql.push_str(&format!("CREATE TABLE catalog_case(id INTEGER);CREATE TABLE {quote}Catalog_Case{quote}(different TEXT);"));
            fixture_sql(&manager, &session, &sql).await;
            fixture_sql(
                &manager,
                &session,
                "BEGIN;UPDATE catalog_child SET a=1 WHERE id=1",
            )
            .await;
            let query = |section| DatabaseCatalogRequest {
                target: target(&session),
                query: DatabaseCatalogQuery {
                    section,
                    schema: Some(schema.into()),
                    object: Some("catalog_child".into()),
                    search: String::new(),
                    after: None,
                    limit: 100,
                },
                refresh: false,
            };
            let mut collations = query(DatabaseCatalogSection::Collations);
            collations.query.schema = None;
            collations.query.object = None;
            collations.query.limit = 10;
            let page = manager
                .catalog("catalog-test", collations.clone())
                .await
                .unwrap_or_else(|error| panic!("{engine} collations: {error:?}"));
            if engine == "postgres" {
                assert_eq!(page.status, DatabaseCatalogStatus::Unsupported);
            } else {
                assert_eq!(page.columns, ["name"]);
                assert_eq!(page.status, DatabaseCatalogStatus::Truncated);
                assert_eq!(page.rows.len(), 10);
                let last = page.rows.last().unwrap()[0].text.clone().unwrap();
                assert_eq!(page.next.as_deref(), Some(last.as_str()));
                collations.query.after = page.next;
                let second = manager.catalog("catalog-test", collations).await.unwrap();
                assert_eq!(second.rows.len(), 10);
                assert!(second.rows[0][0].text.as_deref().unwrap() > last.as_str());
            }
            for section in [
                DatabaseCatalogSection::Columns,
                DatabaseCatalogSection::Indexes,
                DatabaseCatalogSection::ForeignKeys,
                DatabaseCatalogSection::Ddl,
            ] {
                let page = manager
                    .catalog("catalog-test", query(section))
                    .await
                    .unwrap_or_else(|error| panic!("{engine} {section:?}: {error:?}"));
                if engine == "postgres" && section == DatabaseCatalogSection::Ddl {
                    assert_eq!(page.status, DatabaseCatalogStatus::Unsupported);
                    continue;
                }
                assert_eq!(
                    page.status,
                    DatabaseCatalogStatus::Complete,
                    "{engine} {section:?}"
                );
                assert!(!page.rows.is_empty(), "{engine} {section:?}");
                if section == DatabaseCatalogSection::ForeignKeys {
                    assert_eq!(page.rows.len(), 2, "{engine}");
                    assert_eq!(page.rows[0][2].text.as_deref(), Some("a"));
                    assert_eq!(page.rows[0][5].text.as_deref(), Some("a"));
                    assert_eq!(page.rows[1][2].text.as_deref(), Some("b"));
                    assert_eq!(page.rows[1][5].text.as_deref(), Some("b"));
                }
            }
            for (object, column) in [("catalog_case", "id"), ("Catalog_Case", "different")] {
                let mut scoped = query(DatabaseCatalogSection::Columns);
                scoped.query.object = Some(object.into());
                let exact = manager.catalog("catalog-test", scoped).await.unwrap();
                assert_eq!(exact.rows.len(), 1, "{engine} case-sensitive metadata");
                assert_eq!(exact.rows[0][0].text.as_deref(), Some(column));
            }
            let mut request = query(DatabaseCatalogSection::Objects);
            request.query.object = None;
            request.query.limit = 73;
            request.query.search = "catalog_page_".into();
            let mut names = Vec::new();
            loop {
                let page = manager
                    .catalog("catalog-test", request.clone())
                    .await
                    .unwrap();
                names.extend(page.rows.iter().map(|row| row[0].text.clone().unwrap()));
                if page.next.is_none() {
                    assert_eq!(page.status, DatabaseCatalogStatus::Complete);
                    break;
                }
                assert_eq!(page.status, DatabaseCatalogStatus::Truncated);
                request.query.after = page.next;
            }
            assert_eq!(names.len(), 230, "{engine}");
            assert!(names.windows(2).all(|w| w[0] < w[1]));
            assert_eq!(
                manager
                    .get("catalog-test", &target(&session))
                    .unwrap()
                    .transaction_state,
                DatabaseTransactionState::Open
            );
            for section in [
                DatabaseCatalogSection::Databases,
                DatabaseCatalogSection::Schemas,
            ] {
                let mut request = query(section);
                request.query.schema = None;
                request.query.object = None;
                let page = manager.catalog("catalog-test", request).await.unwrap();
                assert!(!page.rows.is_empty(), "{engine} {section:?}");
            }
            if engine != "postgres" {
                let mut denied = query(DatabaseCatalogSection::Ddl);
                denied.query.schema = Some("mysql".into());
                denied.query.object = Some("user".into());
                let page = manager
                    .catalog("catalog-test", denied.clone())
                    .await
                    .unwrap();
                assert_eq!(page.status, DatabaseCatalogStatus::Unavailable, "{engine}");
                let mut readonly = config.clone();
                readonly.read_only = true;
                let isolated = DatabaseConnection::connect(
                    readonly,
                    Some(Zeroizing::new("dssh_synthetic".into())),
                    None,
                    None,
                    manager.repository.database_file_path().to_path_buf(),
                )
                .await
                .unwrap();
                let mut explicit =
                    CatalogPlan::build(config.engine.known().unwrap(), &denied.query).unwrap();
                explicit.exists = None;
                let rejected = read::read(
                    &isolated,
                    explicit,
                    &manager.budget,
                    "permission-check".into(),
                )
                .await
                .unwrap();
                assert_eq!(
                    rejected.status,
                    DatabaseCatalogStatus::PermissionRequired,
                    "{engine}"
                );
                assert!(page.rows.is_empty());
            }
            assert!(
                manager
                    .catalog("wrong-owner", query(DatabaseCatalogSection::Columns))
                    .await
                    .is_err()
            );
            let mut unscoped = config.clone();
            if let DatabaseTarget::Network { database, .. } = &mut unscoped.target {
                database.clear();
            }
            let root_profile = manager
                .repository
                .save_database_config(None, None, &unscoped, None)
                .unwrap();
            let root = manager
                .open(
                    "catalog-test",
                    OpenDatabaseSessionRequest {
                        database: None,
                        source_session: None,
                        profile_id: root_profile.id.clone(),
                        expected_revision: root_profile.revision.clone(),
                        password: Some(Zeroizing::new("dssh_synthetic".into())),
                    },
                )
                .await
                .unwrap();
            let databases = manager
                .catalog(
                    "catalog-test",
                    DatabaseCatalogRequest {
                        target: target(&root),
                        query: DatabaseCatalogQuery {
                            section: DatabaseCatalogSection::Databases,
                            schema: None,
                            object: None,
                            search: String::new(),
                            after: None,
                            limit: 200,
                        },
                        refresh: false,
                    },
                )
                .await
                .unwrap();
            assert!(
                databases
                    .rows
                    .iter()
                    .any(|row| row[0].text.as_deref() == Some("dssh_synthetic")),
                "{engine}"
            );
            if engine == "postgres" {
                for (owner, generation) in [
                    ("wrong-owner", root.generation.clone()),
                    ("catalog-test", "stale".into()),
                ] {
                    assert!(
                        manager
                            .open(
                                owner,
                                OpenDatabaseSessionRequest {
                                    profile_id: root_profile.id.clone(),
                                    expected_revision: root_profile.revision.clone(),
                                    password: None,
                                    database: Some("dssh_synthetic".into()),
                                    source_session: Some(DatabaseQueryTarget {
                                        session_id: root.id.clone(),
                                        session_generation: generation
                                    }),
                                }
                            )
                            .await
                            .is_err()
                    );
                }
                let scoped = manager
                    .open(
                        "catalog-test",
                        OpenDatabaseSessionRequest {
                            profile_id: root_profile.id.clone(),
                            expected_revision: root_profile.revision.clone(),
                            password: None,
                            database: Some("dssh_synthetic".into()),
                            source_session: Some(target(&root)),
                        },
                    )
                    .await
                    .unwrap();
                assert_eq!(
                    manager
                        .current_context("catalog-test", &target(&scoped))
                        .await
                        .unwrap()
                        .database,
                    "dssh_synthetic"
                );
                let stored = manager
                    .repository
                    .get_database_profile(&root_profile.id)
                    .unwrap();
                assert!(
                    matches!(stored.config.target, DatabaseTarget::Network {database,..} if database.is_empty())
                );
            }
            manager.close_owner("catalog-test");
        }
    }
}
