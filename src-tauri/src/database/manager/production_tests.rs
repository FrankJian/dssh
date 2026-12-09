use super::*;
use crate::database::postgres::tests::synthetic_config;
use std::time::Duration;
use tokio::sync::Notify;

pub(super) async fn execute(
    manager: &DatabaseManager,
    session: &DatabaseSession,
    sql: &str,
    approval: Option<String>,
) -> AppResult<Vec<DatabaseQueryEvent>> {
    execute_observed(manager, session, sql, approval, None).await
}
async fn execute_observed(
    manager: &DatabaseManager,
    session: &DatabaseSession,
    sql: &str,
    approval: Option<String>,
    observed: Option<Arc<Notify>>,
) -> AppResult<Vec<DatabaseQueryEvent>> {
    let events = Arc::new(Mutex::new(Vec::new()));
    let finished = Arc::new(Notify::new());
    let received = events.clone();
    let notify = finished.clone();
    let acknowledger = manager.clone();
    let identity = manager
        .execute(
            session.owner_window.clone(),
            ExecuteDatabaseQueryRequest {
                target: target(session),
                sql: sql.into(),
                approval_id: approval,
            },
            Arc::new(move |event| {
                if let DatabaseQueryEventBody::Batch {
                    result_set_id,
                    sequence,
                    ..
                } = &event.body
                {
                    acknowledger.acknowledge(
                        &event.query.owner_window,
                        &DatabaseBatchAck {
                            query: DatabaseQueryControl {
                                query_id: event.query.query_id.clone(),
                                session_generation: event.query.session_generation.clone(),
                                subscription_generation: event
                                    .query
                                    .subscription_generation
                                    .clone(),
                            },
                            result_set_id: result_set_id.clone(),
                            sequence: sequence.clone(),
                        },
                    )?;
                }
                if matches!(&event.body,DatabaseQueryEventBody::Affected {rows_affected,..} if rows_affected=="1") && let Some(observed)=&observed {observed.notify_one();}
                let done = matches!(&event.body, DatabaseQueryEventBody::Finished { .. });
                received.lock().unwrap().push(event);
                if done {
                    notify.notify_one();
                }
                Ok(())
            }),
        )
        .await?;
    tokio::time::timeout(Duration::from_secs(15), finished.notified())
        .await
        .unwrap();
    for _ in 0..1000 {
        if manager
            .get(&identity.owner_window, &target(session))?
            .status
            != DatabaseSessionStatus::Running
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    let result = events.lock().unwrap().clone();
    Ok(result)
}
pub(super) fn target(session: &DatabaseSession) -> DatabaseQueryTarget {
    DatabaseQueryTarget {
        session_id: session.id.clone(),
        session_generation: session.generation.clone(),
    }
}
pub(super) async fn approve(
    manager: &DatabaseManager,
    session: &DatabaseSession,
    sql: &str,
    scope: DatabaseUnlockScope,
) -> String {
    let approval = manager
        .prepare_approval(
            &session.owner_window,
            PrepareDatabaseApprovalRequest {
                target: target(session),
                sql: sql.into(),
            },
        )
        .await
        .unwrap()
        .unwrap();
    manager
        .confirm_approval(
            &session.owner_window,
            ConfirmDatabaseApprovalRequest {
                target: target(session),
                approval_id: approval.approval_id.clone(),
                connection_name: approval.config.name,
                scope,
            },
        )
        .await
        .unwrap();
    approval.approval_id
}
pub(super) fn terminal(events: &[DatabaseQueryEvent]) -> &DatabaseQueryEventBody {
    &events.last().unwrap().body
}
async fn count(connection: &PostgresConnection, table: &str) -> u64 {
    let rows = connection
        .client
        .simple_query(&format!("SELECT count(*) FROM {table}"))
        .await
        .unwrap();
    rows.iter()
        .find_map(|r| match r {
            tokio_postgres::SimpleQueryMessage::Row(r) => r.get(0)?.parse().ok(),
            _ => None,
        })
        .unwrap()
}
#[tokio::test]
#[ignore = "requires explicit local synthetic PostgreSQL; tests only temporary profiles and synthetic tables"]
async fn synthetic_production_pipeline_checks_nonce_read_only_transactions_and_audit_failures() {
    let port = std::env::var("DSSH_DATABASE_TEST_PORT")
        .expect("set synthetic loopback PostgreSQL port")
        .parse()
        .unwrap();
    let config = synthetic_config(port);
    let mut admin_config = config.clone();
    admin_config.environment = DatabaseEnvironment::Development;
    let admin = PostgresConnection::connect(
        admin_config,
        Some(Zeroizing::new("dssh_synthetic".into())),
        None,
        None,
    )
    .await
    .unwrap();
    let table = format!("dssh_production_probe_{:032x}", rand::random::<u128>());
    admin
        .client
        .batch_execute(&format!("CREATE TABLE {table} (id integer)"))
        .await
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let repository = ProfileRepository::initialize(directory.path(), "synthetic.sqlite").unwrap();
    let profile = repository
        .save_database_config(None, None, &config, None)
        .unwrap();
    let manager = test_manager(repository.clone());
    manager.start_production_expiry();
    let session = manager
        .open(
            "synthetic-window",
            OpenDatabaseSessionRequest {
                profile_id: profile.id.clone(),
                expected_revision: profile.revision.clone(),
                password: Some(Zeroizing::new("dssh_synthetic".into())),
            },
        )
        .await
        .unwrap();
    let insert = format!("INSERT INTO {table} VALUES (1)");
    assert!(execute(&manager, &session, &insert, None).await.is_err());
    assert_eq!(count(&admin, &table).await, 0);
    for sql in [
        format!("SET default_transaction_read_only=off; {insert}"),
        "SELECT set_config('default_transaction_read_only','off',false)".into(),
    ] {
        assert!(execute(&manager, &session, &sql, None).await.is_err());
    }
    let id = approve(&manager, &session, &insert, DatabaseUnlockScope::Once {}).await;
    assert!(
        execute(
            &manager,
            &session,
            &(insert.clone() + " "),
            Some(id.clone())
        )
        .await
        .is_err()
    );
    assert!(
        execute(&manager, &session, &insert, Some(id))
            .await
            .is_err()
    );
    let id = approve(&manager, &session, &insert, DatabaseUnlockScope::Once {}).await;
    let result = execute(&manager, &session, &insert, Some(id.clone()))
        .await
        .unwrap();
    assert!(matches!(
        terminal(&result),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Done,
            failure: None,
            ..
        }
    ));
    assert_eq!(count(&admin, &table).await, 1);
    assert!(
        execute(&manager, &session, &insert, Some(id))
            .await
            .is_err()
    );
    let select = execute(&manager, &session, "SHOW transaction_read_only", None).await;
    assert!(select.is_err()); // SHOW is conservatively classified unknown.
    let select = execute(&manager, &session, "SELECT 1", None).await.unwrap();
    assert!(matches!(
        terminal(&select),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Done,
            ..
        }
    ));
    let begin = format!("BEGIN; INSERT INTO {table} VALUES (2)");
    let id = approve(
        &manager,
        &session,
        &begin,
        DatabaseUnlockScope::Timed { seconds: 1 },
    )
    .await;
    let result = execute(&manager, &session, &begin, Some(id)).await.unwrap();
    assert!(matches!(
        terminal(&result),
        DatabaseQueryEventBody::Finished {
            transaction_state: DatabaseTransactionState::Open,
            ..
        }
    ));
    assert!(
        manager
            .close(&session.owner_window, &target(&session))
            .is_err()
    );
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let status = manager
        .production_status(&session.owner_window, &target(&session))
        .unwrap();
    assert!(status.locked && status.write_transaction);
    assert!(execute(&manager, &session, "COMMIT", None).await.is_err());
    assert!(execute(&manager, &session, "SELECT 1", None).await.is_err());
    let rollback = execute(&manager, &session, "ROLLBACK", None).await.unwrap();
    assert!(matches!(
        terminal(&rollback),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Done,
            transaction_state: DatabaseTransactionState::Idle,
            ..
        }
    ));
    assert_eq!(count(&admin, &table).await, 1);
    let id = approve(&manager, &session, &begin, DatabaseUnlockScope::Once {}).await;
    execute(&manager, &session, &begin, Some(id)).await.unwrap();
    let id = approve(&manager, &session, "COMMIT", DatabaseUnlockScope::Once {}).await;
    execute(&manager, &session, "COMMIT", Some(id))
        .await
        .unwrap();
    assert_eq!(count(&admin, &table).await, 2);
    let sqlite = rusqlite::Connection::open(directory.path().join("synthetic.sqlite")).unwrap();
    sqlite.execute_batch("CREATE TRIGGER fail_authorization BEFORE INSERT ON database_audit WHEN NEW.action='confirmed' BEGIN SELECT RAISE(FAIL,'synthetic'); END;").unwrap();
    let pending = manager
        .prepare_approval(
            &session.owner_window,
            PrepareDatabaseApprovalRequest {
                target: target(&session),
                sql: insert.clone(),
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert!(
        manager
            .confirm_approval(
                &session.owner_window,
                ConfirmDatabaseApprovalRequest {
                    target: target(&session),
                    approval_id: pending.approval_id.clone(),
                    connection_name: profile.config.name.clone(),
                    scope: DatabaseUnlockScope::Once {}
                }
            )
            .await
            .is_err()
    );
    assert!(
        execute(&manager, &session, &insert, Some(pending.approval_id))
            .await
            .is_err()
    );
    assert_eq!(count(&admin, &table).await, 2);
    sqlite.execute_batch("DROP TRIGGER fail_authorization; CREATE TRIGGER fail_sent BEFORE INSERT ON database_audit WHEN NEW.action='sent' BEGIN SELECT RAISE(FAIL,'synthetic'); END;").unwrap();
    let id = approve(&manager, &session, &insert, DatabaseUnlockScope::Once {}).await;
    let rejected = execute(&manager, &session, &insert, Some(id))
        .await
        .unwrap();
    assert!(matches!(
        terminal(&rejected),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Failed,
            ..
        }
    ));
    assert_eq!(count(&admin, &table).await, 2);
    sqlite.execute_batch("DROP TRIGGER fail_sent; CREATE TRIGGER fail_finish BEFORE INSERT ON database_audit WHEN NEW.action='finished' BEGIN SELECT RAISE(FAIL,'synthetic'); END;").unwrap();
    let id = approve(&manager, &session, &insert, DatabaseUnlockScope::Once {}).await;
    let incomplete = execute(&manager, &session, &insert, Some(id))
        .await
        .unwrap();
    assert!(
        matches!(terminal(&incomplete),DatabaseQueryEventBody::Finished {outcome:DatabaseQueryOutcome::Done,failure:Some(failure),..} if failure.code=="database_audit_incomplete")
    );
    assert_eq!(count(&admin, &table).await, 3);
    assert!(
        manager
            .production_status(&session.owner_window, &target(&session))
            .unwrap()
            .audit_incomplete
    );
    sqlite.execute_batch("DROP TRIGGER fail_finish;").unwrap();
    let other = manager
        .open(
            "other-window",
            OpenDatabaseSessionRequest {
                profile_id: profile.id.clone(),
                expected_revision: profile.revision.clone(),
                password: Some(Zeroizing::new("dssh_synthetic".into())),
            },
        )
        .await
        .unwrap();
    let id = approve(&manager, &session, &insert, DatabaseUnlockScope::Once {}).await;
    assert!(
        execute(&manager, &other, &insert, Some(id.clone()))
            .await
            .is_err()
    );
    execute(&manager, &session, &insert, Some(id))
        .await
        .unwrap();
    assert_eq!(count(&admin, &table).await, 4);
    let id = approve(&manager, &other, &begin, DatabaseUnlockScope::Once {}).await;
    execute(&manager, &other, &begin, Some(id)).await.unwrap();
    assert!(
        manager
            .rollback_and_close(&session.owner_window, target(&other))
            .await
            .is_err()
    );
    assert!(
        manager
            .rollback_and_close(&other.owner_window, target(&other))
            .await
            .unwrap()
            .rollback_confirmed
    );
    assert!(manager.get(&other.owner_window, &target(&other)).is_err());
    assert_eq!(count(&admin, &table).await, 4);
    let lost = manager
        .open(
            "lost-window",
            OpenDatabaseSessionRequest {
                profile_id: profile.id.clone(),
                expected_revision: profile.revision.clone(),
                password: Some(Zeroizing::new("dssh_synthetic".into())),
            },
        )
        .await
        .unwrap();
    let id = approve(
        &manager,
        &lost,
        "SELECT pg_backend_pid()",
        DatabaseUnlockScope::Once {},
    )
    .await;
    let pid_result = execute(&manager, &lost, "SELECT pg_backend_pid()", Some(id))
        .await
        .unwrap();
    use base64::Engine;
    let pid = pid_result
        .iter()
        .find_map(|event| match &event.body {
            DatabaseQueryEventBody::Batch { batch, .. } => Some(
                String::from_utf8(
                    base64::engine::general_purpose::STANDARD
                        .decode(&batch.columns[0].data)
                        .unwrap(),
                )
                .unwrap()
                .parse::<u32>()
                .unwrap(),
            ),
            _ => None,
        })
        .unwrap();
    let sql = format!(
        "BEGIN; {insert}; SELECT repeat('x',1024) FROM generate_series(1,32); SELECT pg_sleep(30)"
    );
    let id = approve(&manager, &lost, &sql, DatabaseUnlockScope::Once {}).await;
    let affected = Arc::new(Notify::new());
    let observed = affected.clone();
    let task_manager = manager.clone();
    let task_session = lost.clone();
    let interrupted = tokio::spawn(async move {
        execute_observed(&task_manager, &task_session, &sql, Some(id), Some(observed)).await
    });
    tokio::time::timeout(Duration::from_secs(5), affected.notified())
        .await
        .unwrap();
    admin
        .client
        .simple_query(&format!("SELECT pg_terminate_backend({pid})"))
        .await
        .unwrap();
    let interrupted = interrupted.await.unwrap().unwrap();
    assert!(matches!(
        terminal(&interrupted),
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Unknown,
            transaction_state: DatabaseTransactionState::Unknown,
            ..
        }
    ));
    assert!(
        manager
            .production_status(&lost.owner_window, &target(&lost))
            .unwrap()
            .locked
    );
    assert!(
        manager
            .rollback_and_close(&lost.owner_window, target(&lost))
            .await
            .is_err()
    );
    manager.close(&lost.owner_window, &target(&lost)).unwrap();
    assert_eq!(count(&admin, &table).await, 4);
    execute(&manager, &session, "SELECT 1", None).await.unwrap();
    let schema = format!("dssh_scope_{:032x}", rand::random::<u128>());
    admin
        .client
        .batch_execute(&format!("CREATE SCHEMA {schema}"))
        .await
        .unwrap();
    admin
        .client
        .batch_execute(&format!("CREATE TABLE {schema}.{table} (id integer)"))
        .await
        .unwrap();
    let stale = approve(&manager, &session, &insert, DatabaseUnlockScope::Once {}).await;
    let connection = manager
        .sessions
        .lock()
        .unwrap()
        .get(&session.id)
        .unwrap()
        .connection
        .as_ref()
        .unwrap()
        .clone();
    connection
        .as_postgres()
        .client
        .batch_execute(&format!("SET search_path TO {schema}"))
        .await
        .unwrap();
    let stopped = execute(&manager, &session, &insert, Some(stale))
        .await
        .unwrap();
    assert!(
        matches!(terminal(&stopped),DatabaseQueryEventBody::Finished {outcome:DatabaseQueryOutcome::Failed,failure:Some(failure),..} if failure.code=="database_approval_invalid")
    );
    assert_eq!(count(&admin, &format!("{schema}.{table}")).await, 0);
    drop(connection);
    let reset = "SET search_path TO public";
    let id = approve(&manager, &session, reset, DatabaseUnlockScope::Once {}).await;
    execute(&manager, &session, reset, Some(id)).await.unwrap();
    let change_schema = format!("SET search_path TO {schema}");
    let id = approve(
        &manager,
        &session,
        &change_schema,
        DatabaseUnlockScope::Timed { seconds: 900 },
    )
    .await;
    execute(&manager, &session, &change_schema, Some(id))
        .await
        .unwrap();
    let status = manager
        .production_status(&session.owner_window, &target(&session))
        .unwrap();
    assert!(status.locked);
    assert_eq!(
        status.context.current_schema.as_deref(),
        Some(schema.as_str())
    );
    let snapshot = manager
        .prepare_approval(
            &session.owner_window,
            PrepareDatabaseApprovalRequest {
                target: target(&session),
                sql: "CREATE TABLE scoped_probe (id int)".into(),
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(snapshot.context.search_path, schema);
    assert!(snapshot.unlock_required);
    manager
        .discard_approval(
            &session.owner_window,
            &target(&session),
            &snapshot.approval_id,
        )
        .unwrap();
    let reset = "SET search_path TO public";
    let id = approve(&manager, &session, reset, DatabaseUnlockScope::Once {}).await;
    execute(&manager, &session, reset, Some(id)).await.unwrap();
    admin
        .client
        .batch_execute(&format!(
            "DROP TABLE {schema}.{table}; DROP SCHEMA {schema}"
        ))
        .await
        .unwrap();
    let role = format!("dssh_scope_role_{:032x}", rand::random::<u128>());
    admin.client.batch_execute(&format!("CREATE ROLE {role} NOLOGIN; GRANT USAGE ON SCHEMA public TO {role}; GRANT SELECT,INSERT ON {table} TO {role}")).await.unwrap();
    let change_role = format!("SET ROLE {role}");
    let id = approve(
        &manager,
        &session,
        &change_role,
        DatabaseUnlockScope::Timed { seconds: 900 },
    )
    .await;
    execute(&manager, &session, &change_role, Some(id))
        .await
        .unwrap();
    let status = manager
        .production_status(&session.owner_window, &target(&session))
        .unwrap();
    assert!(status.locked);
    assert_eq!(status.context.current_user, role);
    let reset_role = "RESET ROLE";
    let id = approve(&manager, &session, reset_role, DatabaseUnlockScope::Once {}).await;
    execute(&manager, &session, reset_role, Some(id))
        .await
        .unwrap();
    admin.client.batch_execute(&format!("REVOKE SELECT,INSERT ON {table} FROM {role}; REVOKE USAGE ON SCHEMA public FROM {role}; DROP ROLE {role}")).await.unwrap();
    let ddl_table = format!("dssh_ddl_{:032x}", rand::random::<u128>());
    let create = format!("CREATE TABLE {ddl_table} (id int)");
    let id = approve(&manager, &session, &create, DatabaseUnlockScope::Once {}).await;
    execute(&manager, &session, &create, Some(id))
        .await
        .unwrap();
    execute(&manager, &session, "ROLLBACK", None).await.unwrap();
    assert_eq!(count(&admin, &ddl_table).await, 0); // Autocommitted DDL still exists after a later rollback.
    let drop_ddl = format!("DROP TABLE {ddl_table}");
    let id = approve(&manager, &session, &drop_ddl, DatabaseUnlockScope::Once {}).await;
    execute(&manager, &session, &drop_ddl, Some(id))
        .await
        .unwrap();
    let analysis = format!("EXPLAIN ANALYZE INSERT INTO {table} VALUES (9)");
    assert!(execute(&manager, &session, &analysis, None).await.is_err());
    assert_eq!(count(&admin, &table).await, 4);
    let id = approve(&manager, &session, &analysis, DatabaseUnlockScope::Once {}).await;
    execute(&manager, &session, &analysis, Some(id))
        .await
        .unwrap();
    assert_eq!(count(&admin, &table).await, 5);
    let broken = "BEGIN; SELECT 1/0";
    let id = approve(&manager, &session, broken, DatabaseUnlockScope::Once {}).await;
    let failed = execute(&manager, &session, broken, Some(id)).await.unwrap();
    assert!(matches!(
        terminal(&failed),
        DatabaseQueryEventBody::Finished {
            transaction_state: DatabaseTransactionState::Failed,
            ..
        }
    ));
    assert!(
        manager
            .prepare_approval(
                &session.owner_window,
                PrepareDatabaseApprovalRequest {
                    target: target(&session),
                    sql: "ROLLBACK".into()
                }
            )
            .await
            .unwrap()
            .is_none()
    );
    let rollback = execute(&manager, &session, "ROLLBACK", None).await.unwrap();
    assert!(matches!(
        terminal(&rollback),
        DatabaseQueryEventBody::Finished {
            transaction_state: DatabaseTransactionState::Idle,
            outcome: DatabaseQueryOutcome::Done,
            ..
        }
    ));
    let id = approve(
        &manager,
        &session,
        &insert,
        DatabaseUnlockScope::Timed { seconds: 900 },
    )
    .await;
    manager.relock_all();
    assert!(
        execute(&manager, &session, &insert, Some(id))
            .await
            .is_err()
    );
    assert!(
        manager
            .prepare_approval(
                "other-window",
                PrepareDatabaseApprovalRequest {
                    target: target(&session),
                    sql: insert.clone()
                }
            )
            .await
            .is_err()
    );
    manager.invalidate_profile(&profile.id);
    assert!(
        manager
            .get(&session.owner_window, &target(&session))
            .is_err()
    );
    admin
        .client
        .batch_execute(&format!("DROP TABLE {table}"))
        .await
        .unwrap();
    let raw = std::fs::read(directory.path().join("synthetic.sqlite")).unwrap();
    assert!(
        !raw.windows(insert.len())
            .any(|bytes| bytes == insert.as_bytes())
    );
}
