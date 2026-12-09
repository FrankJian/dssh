use super::production_tests::{approve, execute, target, terminal};
use super::*;
use base64::Engine;
pub(super) fn setup(
    production: bool,
) -> (
    tempfile::TempDir,
    ProfileRepository,
    DatabaseProfile,
    DatabaseManager,
) {
    let directory = tempfile::tempdir().unwrap();
    let config_dir = directory.path().join("private");
    let data_dir = directory.path().join("data");
    std::fs::create_dir_all(&data_dir).unwrap();
    let repository = ProfileRepository::initialize(config_dir, "config.sqlite").unwrap();
    let path = data_dir.join("user.sqlite");
    rusqlite::Connection::open(&path).unwrap().execute_batch("CREATE TABLE sample(id INTEGER PRIMARY KEY,value TEXT);INSERT INTO sample VALUES(1,'original')").unwrap();
    let config = DatabaseConfig {
        name: "Synthetic SQLite".into(),
        engine: DatabaseEngine("sqlite".into()),
        environment: if production {
            DatabaseEnvironment::Production
        } else {
            DatabaseEnvironment::Development
        },
        target: DatabaseTarget::File {
            path: path.to_string_lossy().into_owned(),
        },
    };
    let profile = repository
        .save_database_config(None, None, &config, None)
        .unwrap();
    let manager = test_manager(repository.clone());
    (directory, repository, profile, manager)
}
pub(super) async fn open(
    manager: &DatabaseManager,
    profile: &DatabaseProfile,
    owner: &str,
) -> DatabaseSession {
    manager
        .open(
            owner,
            OpenDatabaseSessionRequest {
                profile_id: profile.id.clone(),
                expected_revision: profile.revision.clone(),
                password: None,
            },
        )
        .await
        .unwrap()
}
fn first_text(events: &[DatabaseQueryEvent]) -> String {
    events
        .iter()
        .find_map(|event| match &event.body {
            DatabaseQueryEventBody::Batch { batch, .. } => Some(
                String::from_utf8(
                    base64::engine::general_purpose::STANDARD
                        .decode(&batch.columns[0].data)
                        .unwrap(),
                )
                .unwrap(),
            ),
            _ => None,
        })
        .unwrap()
}
#[tokio::test]
async fn sqlite_sessions_keep_transactions_temp_tables_and_exact_values_separate() {
    let (_directory, _repository, profile, manager) = setup(false);
    let a = open(&manager, &profile, "window-a").await;
    let b = open(&manager, &profile, "window-b").await;
    let info = manager.engine_info(&a.owner_window, &target(&a)).unwrap();
    assert_eq!(info.capabilities.engine.0, "sqlite");
    assert_eq!(info.server_version.as_deref(), Some(rusqlite::version()));
    assert!(!info.capabilities.supports_ssh);
    assert_eq!(info.cancellation, DatabaseCancellationSupport::Available);
    assert!(manager.engine_info("wrong-owner", &target(&a)).is_err());

    let result=execute(&manager,&a,"CREATE TEMP TABLE draft(value TEXT); INSERT INTO draft VALUES('a;b'); BEGIN; UPDATE sample SET value='uncommitted' WHERE id=1",None).await.unwrap();
    assert!(matches!(
        terminal(&result),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Done,
            transaction_state: DatabaseTransactionState::Open,
            ..
        }
    ));
    assert_eq!(
        first_text(
            &execute(&manager, &a, "SELECT value FROM draft", None)
                .await
                .unwrap()
        ),
        "a;b"
    );
    assert_eq!(
        first_text(
            &execute(&manager, &b, "SELECT value FROM sample WHERE id=1", None)
                .await
                .unwrap()
        ),
        "original"
    );
    let missing = execute(&manager, &b, "SELECT value FROM draft", None)
        .await
        .unwrap();
    assert!(matches!(
        terminal(&missing),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Failed,
            ..
        }
    ));
    execute(&manager, &a, "ROLLBACK", None).await.unwrap();
    assert_eq!(
        first_text(
            &execute(&manager, &a, "SELECT value FROM sample WHERE id=1", None)
                .await
                .unwrap()
        ),
        "original"
    );
    let values = execute(
        &manager,
        &a,
        "SELECT 9007199254740993,NULL,'',x'00ff','中🙂';SELECT 1 WHERE 0",
        None,
    )
    .await
    .unwrap();
    let batches: Vec<_> = values
        .iter()
        .filter_map(|event| match &event.body {
            DatabaseQueryEventBody::Batch { batch, .. } => Some(batch),
            _ => None,
        })
        .collect();
    assert_eq!(batches.len(), 1);
    let batch = batches[0];
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(&batch.columns[0].data)
            .unwrap(),
        b"9007199254740993"
    );
    assert_eq!(batch.columns[1].nulls, [1]);
    assert_eq!(batch.columns[2].nulls, [0]);
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(&batch.columns[3].data)
            .unwrap(),
        [0, 255]
    );
    manager.close("window-a", &target(&a)).unwrap();
    manager.close("window-b", &target(&b)).unwrap();
}

#[tokio::test]
async fn one_tab_runs_one_query_while_another_tab_stays_available() {
    let (_directory, _repository, profile, manager) = setup(false);
    let a = open(&manager, &profile, "window-a").await;
    let b = open(&manager, &profile, "window-b").await;
    let first = manager
        .execute(
            a.owner_window.clone(),
            ExecuteDatabaseQueryRequest {
                target: target(&a),
                sql: "WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM seq WHERE x<1000000000) SELECT sum(x) FROM seq".into(),
                approval_id: None,
            },
            Arc::new(|_| Ok(())),
        )
        .await
        .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        while manager.get(&a.owner_window, &target(&a)).unwrap().status
            != DatabaseSessionStatus::Running
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let busy = manager
        .execute(
            a.owner_window.clone(),
            ExecuteDatabaseQueryRequest {
                target: target(&a),
                sql: "SELECT 2".into(),
                approval_id: None,
            },
            Arc::new(|_| Ok(())),
        )
        .await
        .unwrap_err();
    assert_eq!(busy.code, "database_session_busy");
    // The second tab still has its own physical session and is not blocked by
    // the long query in the first tab.
    assert_eq!(
        first_text(&execute(&manager, &b, "SELECT 42", None).await.unwrap()),
        "42"
    );
    let control = DatabaseQueryControl {
        query_id: first.query_id,
        session_generation: first.session_generation,
        subscription_generation: first.subscription_generation,
    };
    assert!(manager.cancel_query(&a.owner_window, &control).unwrap());
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while manager.get(&a.owner_window, &target(&a)).unwrap().status
            != DatabaseSessionStatus::Ready
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    manager.close(&a.owner_window, &target(&a)).unwrap();
    manager.close(&b.owner_window, &target(&b)).unwrap();
}
#[tokio::test]
async fn sqlite_production_uses_bound_approvals_and_cannot_disable_engine_protection() {
    let (_directory, _repository, profile, manager) = setup(true);
    let session = open(&manager, &profile, "sqlite-production").await;
    assert_eq!(
        first_text(
            &execute(
                &manager,
                &session,
                "SELECT value FROM sample WHERE id=1",
                None
            )
            .await
            .unwrap()
        ),
        "original"
    );
    assert!(
        execute(
            &manager,
            &session,
            "UPDATE sample SET value='changed' WHERE id=1",
            None
        )
        .await
        .is_err()
    );
    let sql = "UPDATE sample SET value='changed' WHERE id=1";
    let id = approve(&manager, &session, sql, DatabaseUnlockScope::Once {}).await;
    let result = execute(&manager, &session, sql, Some(id.clone()))
        .await
        .unwrap();
    assert!(matches!(
        terminal(&result),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Done,
            ..
        }
    ));
    assert!(execute(&manager, &session, sql, Some(id)).await.is_err());
    for sql in [
        "PRAGMA query_only=OFF;UPDATE sample SET value='bypassed' WHERE id=1",
        "PRAGMA writable_schema=ON",
        "SELECT load_extension('anything')",
    ] {
        let id = approve(&manager, &session, sql, DatabaseUnlockScope::Once {}).await;
        let result = execute(&manager, &session, sql, Some(id)).await.unwrap();
        assert!(matches!(
            terminal(&result),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Failed,
                ..
            }
        ));
    }
    assert_eq!(
        first_text(
            &execute(
                &manager,
                &session,
                "SELECT value FROM sample WHERE id=1",
                None
            )
            .await
            .unwrap()
        ),
        "changed"
    );
    let begin = "BEGIN;UPDATE sample SET value='pending' WHERE id=1";
    let id = approve(&manager, &session, begin, DatabaseUnlockScope::Once {}).await;
    execute(&manager, &session, begin, Some(id)).await.unwrap();
    assert!(execute(&manager, &session, "COMMIT", None).await.is_err());
    execute(&manager, &session, "ROLLBACK", None).await.unwrap();
    assert_eq!(
        first_text(
            &execute(
                &manager,
                &session,
                "SELECT value FROM sample WHERE id=1",
                None
            )
            .await
            .unwrap()
        ),
        "changed"
    );
    manager
        .close(&session.owner_window, &target(&session))
        .unwrap();
}
#[tokio::test]
async fn sqlite_missing_files_and_private_aliases_are_never_opened_or_created() {
    let (directory, repository, profile, manager) = setup(false);
    let missing = directory.path().join("absent.sqlite");
    let mut config = profile.config.clone();
    config.target = DatabaseTarget::File {
        path: missing.to_string_lossy().into_owned(),
    };
    assert!(
        manager
            .test(TestDatabaseConnectionRequest {
                config: config.clone(),
                password: None,
                profile_id: None,
                expected_revision: None
            })
            .await
            .is_err()
    );
    assert!(!missing.exists());
    for path in [repository.database_file_path().to_path_buf(), {
        let alias = directory.path().join("alias.sqlite");
        std::fs::hard_link(repository.database_file_path(), &alias).unwrap();
        alias
    }] {
        config.target = DatabaseTarget::File {
            path: path.to_string_lossy().into_owned(),
        };
        let result = manager
            .test(TestDatabaseConnectionRequest {
                config: config.clone(),
                password: None,
                profile_id: None,
                expected_revision: None,
            })
            .await;
        assert!(result.is_err());
    }
    let session = open(&manager, &profile, "sqlite-isolation").await;
    let path = repository
        .database_file_path()
        .to_string_lossy()
        .replace('\'', "''");
    let result = execute(
        &manager,
        &session,
        &format!("ATTACH '{path}' AS private"),
        None,
    )
    .await
    .unwrap();
    assert!(matches!(
        terminal(&result),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Failed,
            ..
        }
    ));
    manager
        .close(&session.owner_window, &target(&session))
        .unwrap();
}

#[tokio::test]
async fn sqlite_interrupt_fences_before_successor_and_lock_errors_remain_reusable() {
    let (_directory, _repository, profile, manager) = setup(false);
    let session = open(&manager, &profile, "sqlite-cancel").await;
    let connection = manager.sessions.lock().unwrap()[&session.id]
        .connection
        .as_ref()
        .unwrap()
        .clone();
    let received = Arc::new(Mutex::new(Vec::new()));
    let events = received.clone();
    let finished = Arc::new(tokio::sync::Notify::new());
    let notify = finished.clone();
    let query=manager.execute(session.owner_window.clone(),ExecuteDatabaseQueryRequest{target:target(&session),sql:"WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM seq WHERE x<1000000000) SELECT sum(x) FROM seq".into(),approval_id:None},Arc::new(move|event|{if matches!(event.body,DatabaseQueryEventBody::Finished{..}){notify.notify_one();}events.lock().unwrap().push(event);Ok(())})).await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        while connection.as_sqlite().work_units() == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        }
    })
    .await
    .unwrap();
    let control = DatabaseQueryControl {
        query_id: query.query_id,
        session_generation: query.session_generation,
        subscription_generation: query.subscription_generation,
    };
    assert!(
        manager
            .cancel_query(&session.owner_window, &control)
            .unwrap()
    );
    tokio::time::timeout(std::time::Duration::from_secs(5), finished.notified())
        .await
        .unwrap();
    assert!(matches!(
        terminal(&received.lock().unwrap()),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Cancelled,
            ..
        }
    ));
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        while manager
            .get(&session.owner_window, &target(&session))
            .unwrap()
            .status
            != DatabaseSessionStatus::Ready
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert!(
        manager
            .cancel_query(&session.owner_window, &control)
            .is_err()
    );
    assert_eq!(
        first_text(
            &execute(&manager, &session, "SELECT 42", None)
                .await
                .unwrap()
        ),
        "42"
    );
    let DatabaseTarget::File { path } = &profile.config.target else {
        panic!()
    };
    let lock = rusqlite::Connection::open(path).unwrap();
    lock.execute_batch("BEGIN EXCLUSIVE").unwrap();
    let result = execute(
        &manager,
        &session,
        "UPDATE sample SET value='blocked' WHERE id=1",
        None,
    )
    .await
    .unwrap();
    assert!(
        matches!(terminal(&result),DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Failed,failure:Some(failure),..} if failure.code=="database_busy")
    );
    lock.execute_batch("ROLLBACK").unwrap();
    assert_eq!(
        first_text(
            &execute(&manager, &session, "SELECT value FROM sample", None)
                .await
                .unwrap()
        ),
        "original"
    );
    drop(connection);
    manager
        .close(&session.owner_window, &target(&session))
        .unwrap();
}
#[tokio::test]
async fn sqlite_returning_cap_native_tail_and_heap_guard_do_not_fake_success() {
    let (_directory, _repository, profile, manager) = setup(false);
    let session = open(&manager, &profile, "sqlite-preview").await;
    let result=execute(&manager,&session,"WITH RECURSIVE seq(x) AS(SELECT 2 UNION ALL SELECT x+1 FROM seq WHERE x<10002) INSERT INTO sample SELECT x,'inserted' FROM seq RETURNING id;SELECT count(*) FROM sample",None).await.unwrap();
    assert!(
        matches!(terminal(&result),DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Done,truncation:Some(DatabaseTruncationReason::RowLimit),rows_read,..} if rows_read=="10002")
    );
    assert_eq!(
        first_text(
            &execute(&manager, &session, "SELECT count(*) FROM sample", None)
                .await
                .unwrap()
        ),
        "10002"
    );
    let connection = manager.sessions.lock().unwrap()[&session.id]
        .connection
        .as_ref()
        .unwrap()
        .clone();
    let sqlite = connection.as_sqlite();
    sqlite.set_heap_limit(1);
    let result=execute(&manager,&session,"WITH RECURSIVE seq(x) AS(SELECT 10003 UNION ALL SELECT x+1 FROM seq WHERE x<75539) INSERT INTO sample SELECT x,zeroblob(1024) FROM seq RETURNING value",None).await.unwrap();
    assert!(
        matches!(terminal(&result),DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Failed,failure:Some(failure),..} if failure.code=="database_result_limit")
    );
    sqlite.set_heap_limit(128 * 1024 * 1024);
    assert_eq!(
        first_text(
            &execute(&manager, &session, "SELECT count(*) FROM sample", None)
                .await
                .unwrap()
        ),
        "10002"
    );
    drop(connection);
    manager
        .close(&session.owner_window, &target(&session))
        .unwrap();
}
#[tokio::test]
async fn sqlite_lost_connection_and_configuration_revision_invalidate_without_replay() {
    let (directory, repository, profile, manager) = setup(false);
    let session = open(&manager, &profile, "sqlite-invalidated").await;
    let result = execute(
        &manager,
        &session,
        "UPDATE sample SET value='changed_once' WHERE id=1",
        None,
    )
    .await
    .unwrap();
    assert!(matches!(
        terminal(&result),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Done,
            ..
        }
    ));

    // Simulate a transport/link loss by dropping the only manager-held
    // physical connection. The logical session must become invalidated and
    // reject the old generation.
    assert!(
        manager
            .sessions
            .lock()
            .unwrap()
            .get_mut(&session.id)
            .unwrap()
            .connection
            .take()
            .is_some()
    );
    let invalidated = manager
        .get(&session.owner_window, &target(&session))
        .unwrap();
    assert_eq!(invalidated.status, DatabaseSessionStatus::Invalidated);
    assert_eq!(
        invalidated.transaction_state,
        DatabaseTransactionState::Unknown
    );
    assert!(invalidated.production_locked);
    let replay = manager
        .execute(
            session.owner_window.clone(),
            ExecuteDatabaseQueryRequest {
                target: target(&session),
                sql: "UPDATE sample SET value='must_not_replay' WHERE id=1".into(),
                approval_id: None,
            },
            Arc::new(|_| Ok(())),
        )
        .await
        .err()
        .unwrap();
    assert_eq!(replay.code, "database_session_changed");
    let value: String = rusqlite::Connection::open(directory.path().join("data/user.sqlite"))
        .unwrap()
        .query_row("SELECT value FROM sample WHERE id=1", [], |row| row.get(0))
        .unwrap();
    assert_eq!(value, "changed_once");

    let next = open(&manager, &profile, "sqlite-reconfigured").await;
    let target_next = target(&next);
    let _ = execute(&manager, &next, "SELECT 1", None).await.unwrap();
    let mut changed = profile.config.clone();
    changed.name = "Synthetic SQLite changed".into();
    repository
        .save_database_config(Some(&profile.id), Some(&profile.revision), &changed, None)
        .unwrap();
    manager.invalidate_profile(&profile.id);
    assert!(manager.get(&next.owner_window, &target_next).is_err());
    assert!(
        manager
            .sessions
            .lock()
            .unwrap()
            .values()
            .all(|entry| entry.info.profile_id != profile.id)
    );
}

#[tokio::test]
async fn sqlite_attach_validates_literal_targets_and_context_changes_revoke_grants() {
    let (directory, repository, profile, manager) = setup(true);
    let session = open(&manager, &profile, "sqlite-attach").await;
    let outside = directory.path().join("data/other.sqlite");
    rusqlite::Connection::open(&outside)
        .unwrap()
        .execute_batch("CREATE TABLE related(id INTEGER)")
        .unwrap();
    let attach = format!(
        "ATTACH '{}' AS other",
        outside.to_string_lossy().replace('\'', "''")
    );
    let id = approve(
        &manager,
        &session,
        &attach,
        DatabaseUnlockScope::Timed { seconds: 60 },
    )
    .await;
    let result = execute(&manager, &session, &attach, Some(id))
        .await
        .unwrap();
    assert!(matches!(
        terminal(&result),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Done,
            ..
        }
    ));
    assert!(
        manager
            .production_status(&session.owner_window, &target(&session))
            .unwrap()
            .locked
    );
    let path = repository
        .database_file_path()
        .to_string_lossy()
        .replace('\'', "''");
    for sql in [
        format!("ATTACH '{path}' AS private"),
        format!("ATTACH (SELECT '{path}') AS private"),
        format!(
            "ATTACH '{}' AS newdb",
            directory.path().join("never.sqlite").display()
        ),
    ] {
        let id = approve(&manager, &session, &sql, DatabaseUnlockScope::Once {}).await;
        let result = execute(&manager, &session, &sql, Some(id)).await.unwrap();
        assert!(matches!(
            terminal(&result),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Failed,
                ..
            }
        ));
    }
    assert!(!directory.path().join("never.sqlite").exists());
    manager
        .close(&session.owner_window, &target(&session))
        .unwrap();
}
#[tokio::test]
async fn sqlite_io_uncertainty_isolates_without_reusing_the_physical_session() {
    let (_directory, _repository, profile, manager) = setup(false);
    let session = open(&manager, &profile, "sqlite-io").await;
    let connection = manager.sessions.lock().unwrap()[&session.id]
        .connection
        .as_ref()
        .unwrap()
        .clone();
    assert_eq!(
        connection
            .as_sqlite()
            .inject_io_failure()
            .await
            .err()
            .unwrap()
            .code,
        "database_query_unknown"
    );
    assert_eq!(
        manager
            .get(&session.owner_window, &target(&session))
            .unwrap()
            .status,
        DatabaseSessionStatus::Invalidated
    );
    assert!(
        execute(
            &manager,
            &session,
            "UPDATE sample SET value='never-replay'",
            None
        )
        .await
        .is_err()
    );
    drop(connection);
    manager
        .close(&session.owner_window, &target(&session))
        .unwrap();
}
#[cfg(unix)]
#[tokio::test]
async fn sqlite_readonly_file_stays_readable_after_an_approved_write_is_refused() {
    use std::os::unix::fs::PermissionsExt;
    let (_directory, _repository, profile, manager) = setup(true);
    let DatabaseTarget::File { path } = &profile.config.target else {
        panic!()
    };
    let original = std::fs::metadata(path).unwrap().permissions();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o444)).unwrap();
    let session = open(&manager, &profile, "sqlite-readonly-file").await;
    assert_eq!(
        first_text(
            &execute(&manager, &session, "SELECT value FROM sample", None)
                .await
                .unwrap()
        ),
        "original"
    );
    let sql = "UPDATE sample SET value='forbidden'";
    let id = approve(&manager, &session, sql, DatabaseUnlockScope::Once {}).await;
    let result = execute(&manager, &session, sql, Some(id)).await.unwrap();
    assert!(matches!(
        terminal(&result),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Failed,
            ..
        }
    ));
    assert_eq!(
        first_text(
            &execute(&manager, &session, "SELECT value FROM sample", None)
                .await
                .unwrap()
        ),
        "original"
    );
    manager
        .close(&session.owner_window, &target(&session))
        .unwrap();
    std::fs::set_permissions(path, original).unwrap();
}

#[tokio::test]
async fn sqlite_close_rolls_back_only_its_owner_and_file_connections_reject_passwords() {
    let (_directory, repository, profile, manager) = setup(false);
    let a = open(&manager, &profile, "sqlite-owner-a").await;
    let b = open(&manager, &profile, "sqlite-owner-b").await;
    execute(
        &manager,
        &a,
        "BEGIN;UPDATE sample SET value='pending'",
        None,
    )
    .await
    .unwrap();
    assert!(manager.close(&a.owner_window, &target(&a)).is_err());
    let closed = manager
        .rollback_and_close(&a.owner_window, target(&a))
        .await
        .unwrap();
    assert!(closed.rollback_confirmed);
    assert_eq!(
        first_text(
            &execute(&manager, &b, "SELECT value FROM sample", None)
                .await
                .unwrap()
        ),
        "original"
    );
    let a = open(&manager, &profile, "sqlite-owner-a").await;
    execute(
        &manager,
        &a,
        "BEGIN;UPDATE sample SET value='abandoned'",
        None,
    )
    .await
    .unwrap();
    manager.close_owner(&a.owner_window);
    assert!(manager.get(&a.owner_window, &target(&a)).is_err());
    let DatabaseTarget::File { path } = &profile.config.target else {
        panic!()
    };
    let probe = rusqlite::Connection::open(path).unwrap();
    probe
        .busy_timeout(std::time::Duration::from_millis(20))
        .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            if probe.execute_batch("BEGIN IMMEDIATE;ROLLBACK").is_ok() {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        first_text(
            &execute(&manager, &b, "SELECT value FROM sample", None)
                .await
                .unwrap()
        ),
        "original"
    );
    assert_eq!(
        manager
            .test(TestDatabaseConnectionRequest {
                config: profile.config.clone(),
                password: Some(zeroize::Zeroizing::new("synthetic-unused".into())),
                profile_id: None,
                expected_revision: None,
            })
            .await
            .err()
            .unwrap()
            .code,
        "database_sqlite_credentials"
    );
    assert!(repository.get_database_profile(&profile.id).is_ok());
    manager.close(&b.owner_window, &target(&b)).unwrap();
}

#[tokio::test]
async fn sqlite_runtime_records_history_without_replay_or_retroactive_sql_opt_in() {
    let (_directory, repository, profile, manager) = setup(false);
    let session = open(&manager, &profile, "history-owner").await;
    let sql = "SELECT 'synthetic-no-history-literal'";
    let events = execute(&manager, &session, sql, None).await.unwrap();
    assert!(matches!(
        terminal(&events),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Done,
            ..
        }
    ));
    let history = repository.list_database_history().unwrap();
    assert_eq!(history.len(), 1);
    assert!(history[0].sql.is_none());
    assert_eq!(history[0].profile_id, profile.id);
    repository.set_database_sql_history_enabled(true).unwrap();
    assert!(
        manager
            .execute(
                "wrong-owner".into(),
                ExecuteDatabaseQueryRequest {
                    target: target(&session),
                    sql: "SELECT 'synthetic-wrong-owner'".into(),
                    approval_id: None
                },
                Arc::new(|_| Ok(()))
            )
            .await
            .is_err()
    );
    assert_eq!(repository.list_database_history().unwrap().len(), 1);
    execute(
        &manager,
        &session,
        "INSERT INTO sample VALUES(2,'synthetic-explicit-history')",
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        repository.list_database_history().unwrap()[0]
            .sql
            .as_deref(),
        Some("INSERT INTO sample VALUES(2,'synthetic-explicit-history')")
    );
    let conn = rusqlite::Connection::open(_directory.path().join("private/config.sqlite")).unwrap();
    conn.execute_batch("CREATE TRIGGER fail_history BEFORE INSERT ON database_history BEGIN SELECT RAISE(FAIL,'synthetic'); END;").unwrap();
    let events = execute(
        &manager,
        &session,
        "INSERT INTO sample VALUES(3,'synthetic-history-failure')",
        None,
    )
    .await
    .unwrap();
    assert!(
        matches!(terminal(&events),DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Done,failure:Some(DatabaseFailure{code,..}),..} if code=="database_history_store")
    );
    conn.execute_batch("DROP TRIGGER fail_history;").unwrap();
    assert_eq!(
        first_text(
            &execute(
                &manager,
                &session,
                "SELECT count(*) FROM sample WHERE id=3",
                None
            )
            .await
            .unwrap()
        ),
        "1"
    );
    conn.execute_batch("CREATE TRIGGER fail_history_finish BEFORE UPDATE ON database_history BEGIN SELECT RAISE(FAIL,'synthetic'); END;").unwrap();
    let events = execute(
        &manager,
        &session,
        "INSERT INTO sample VALUES(4,'synthetic-finish-failure')",
        None,
    )
    .await
    .unwrap();
    assert!(
        matches!(terminal(&events),DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Done,failure:Some(DatabaseFailure{code,..}),..} if code=="database_history_store")
    );
    conn.execute_batch("DROP TRIGGER fail_history_finish;")
        .unwrap();
    assert_eq!(
        first_text(
            &execute(
                &manager,
                &session,
                "SELECT count(*) FROM sample WHERE id=4",
                None
            )
            .await
            .unwrap()
        ),
        "1"
    );
    assert_eq!(
        first_text(
            &execute(
                &manager,
                &session,
                "SELECT 'synthetic-result-' || 'only-output'",
                None
            )
            .await
            .unwrap()
        ),
        "synthetic-result-only-output"
    );
    repository
        .save_database_space(
            &DatabaseSpace {
                id: "history-space".into(),
                name: "Synthetic history".into(),
                color: "#84c6ae".into(),
                icon: "folder".into(),
                profile_ids: vec![profile.id.clone()],
            },
            0,
        )
        .unwrap();
    repository
        .save_database_query(&SavedDatabaseQuery {
            id: "history-saved".into(),
            space_id: "history-space".into(),
            profile_id: profile.id.clone(),
            name: "Explicit saved SQL".into(),
            sql: "SELECT 777;".into(),
        })
        .unwrap();
    // Re-opening the configuration restores explicit local records and opt-in,
    // without creating a transport, restoring result snapshots or replaying SQL.
    let reopened =
        ProfileRepository::initialize(_directory.path().join("private"), "config.sqlite").unwrap();
    assert_eq!(
        reopened
            .get_saved_database_query("history-saved")
            .unwrap()
            .sql,
        "SELECT 777;"
    );
    assert!(reopened.database_sql_history_enabled().unwrap());
    assert!(!reopened.list_database_history().unwrap().is_empty());
    assert!(
        test_manager(reopened)
            .list("history-owner")
            .unwrap()
            .is_empty()
    );
    for file in ["config.sqlite", "config.sqlite-wal"] {
        let path = _directory.path().join("private").join(file);
        if let Ok(bytes) = std::fs::read(path) {
            for marker in [
                "synthetic-no-history-literal",
                "synthetic-result-only-output",
            ] {
                assert!(
                    !bytes
                        .windows(marker.len())
                        .any(|window| window == marker.as_bytes())
                );
            }
        }
    }
    manager.close("history-owner", &target(&session)).unwrap();
}
