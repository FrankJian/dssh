use super::production_tests::{approve, execute, target, terminal};
use super::*;
use base64::Engine;

async fn submit(
    manager: &DatabaseManager,
    session: &DatabaseSession,
    sql: &str,
) -> Vec<DatabaseQueryEvent> {
    let id = approve(manager, session, sql, DatabaseUnlockScope::Once {}).await;
    execute(manager, session, sql, Some(id)).await.unwrap()
}
fn done(events: &[DatabaseQueryEvent]) {
    assert!(
        matches!(
            terminal(events),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                ..
            }
        ),
        "{:?}",
        terminal(events)
    );
}
fn text(events: &[DatabaseQueryEvent]) -> String {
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
fn native(manager: &DatabaseManager, session: &DatabaseSession) -> Arc<DatabaseConnection> {
    manager.sessions.lock().unwrap()[&session.id]
        .connection
        .as_ref()
        .unwrap()
        .clone()
}
fn mysql(connection: &DatabaseConnection) -> &super::super::mysql::MysqlConnection {
    let DatabaseConnection::Mysql(connection) = connection else {
        panic!()
    };
    connection
}

#[tokio::test]
#[ignore = "requires explicit synthetic MySQL/MariaDB ports with function-creation fixture"]
async fn synthetic_mysql_and_mariadb_readonly_settings_functions_ddl_and_rollback_warnings() {
    for (engine, variable) in [
        ("mysql", "DSSH_DATABASE_MYSQL_TEST_PORT"),
        ("mariadb", "DSSH_DATABASE_MARIADB_TEST_PORT"),
    ] {
        let port = std::env::var(variable).unwrap().parse().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(directory.path(), "config.sqlite").unwrap();
        let manager = test_manager(repo.clone());
        let mut config = crate::database::postgres::tests::synthetic_config(port);
        config.engine = DatabaseEngine(engine.into());
        let profile = repo
            .save_database_config(None, None, &config, None)
            .unwrap();
        let session = manager
            .open(
                "mysql-policy",
                OpenDatabaseSessionRequest {
                    profile_id: profile.id.clone(),
                    expected_revision: profile.revision.clone(),
                    password: Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
                },
            )
            .await
            .unwrap();
        let suffix = format!("{:08x}", rand::random::<u32>());
        let table = format!("duo_policy_{suffix}");
        let nontransactional = format!("duo_nontransactional_{suffix}");
        let ddl = format!("duo_ddl_{suffix}");
        done(&submit(&manager,&session,&format!("CREATE TABLE {table}(id INT PRIMARY KEY) ENGINE=InnoDB;CREATE TABLE {nontransactional}(id INT PRIMARY KEY) ENGINE=MyISAM;DROP FUNCTION IF EXISTS json_agg;CREATE FUNCTION json_agg(v INT) RETURNS INT DETERMINISTIC SQL SECURITY INVOKER BEGIN INSERT INTO {table} VALUES(v);RETURN v;END")).await);
        for sql in [
            format!("INSERT INTO {table} VALUES(1)"),
            format!("SET SESSION TRANSACTION READ WRITE; INSERT INTO {table} VALUES(1)"),
            format!("/*! SET SESSION TRANSACTION READ WRITE */;INSERT INTO {table} VALUES(1)"),
            "SELECT json_agg(77)".into(),
            "EXPLAIN SELECT json_agg(77)".into(),
            format!("START TRANSACTION READ WRITE;INSERT INTO {table} VALUES(1)"),
        ] {
            assert!(
                execute(&manager, &session, &sql, None).await.is_err(),
                "{engine}: {sql}"
            );
        }
        assert_eq!(
            text(
                &execute(
                    &manager,
                    &session,
                    &format!("SELECT count(*) FROM {table}"),
                    None
                )
                .await
                .unwrap()
            ),
            "0"
        );
        // Exercise the native constraint independently of the classifier.
        let connection = native(&manager, &session);
        connection.production_policy(false).await.unwrap();
        assert_eq!(
            mysql(&connection)
                .test_sql(&format!("INSERT INTO {table} VALUES(1)"))
                .await
                .err()
                .unwrap()
                .code,
            "database_read_only"
        );
        assert_eq!(
            mysql(&connection)
                .test_sql("SELECT json_agg(77)")
                .await
                .err()
                .unwrap()
                .code,
            "database_read_only"
        );
        done(&submit(&manager, &session, "SELECT json_agg(77)").await);
        assert_eq!(
            text(
                &execute(
                    &manager,
                    &session,
                    &format!("SELECT count(*) FROM {table}"),
                    None
                )
                .await
                .unwrap()
            ),
            "1"
        );
        // A native READ ONLY transaction is observed from the server flags.
        done(&submit(&manager, &session, "START TRANSACTION READ ONLY").await);
        connection.production_policy(false).await.unwrap();
        done(&submit(&manager, &session, &format!("SELECT count(*) FROM {table}")).await);
        let failure = submit(
            &manager,
            &session,
            &format!("INSERT INTO {table} VALUES(1)"),
        )
        .await;
        assert!(matches!(
            terminal(&failure),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Failed,
                ..
            }
        ));
        done(&execute(&manager, &session, "ROLLBACK", None).await.unwrap());
        // DDL commits an earlier write; a later rollback cannot undo it.
        let events=submit(&manager,&session,&format!("START TRANSACTION;INSERT INTO {table} VALUES(2);CREATE TABLE {ddl}(id INT) ENGINE=InnoDB")).await;
        done(&events);
        assert!(matches!(
            terminal(&events),
            DatabaseQueryEventBody::Finished {
                transaction_state: DatabaseTransactionState::Idle,
                ..
            }
        ));
        done(&execute(&manager, &session, "ROLLBACK", None).await.unwrap());
        assert_eq!(
            text(
                &execute(
                    &manager,
                    &session,
                    &format!("SELECT count(*) FROM {table}"),
                    None
                )
                .await
                .unwrap()
            ),
            "2"
        );
        done(
            &submit(
                &manager,
                &session,
                &format!("START TRANSACTION;INSERT INTO {table} VALUES(3)"),
            )
            .await,
        );
        assert!(execute(&manager, &session, "COMMIT", None).await.is_err());
        done(&submit(&manager, &session, "COMMIT").await);
        let failed = submit(
            &manager,
            &session,
            &format!(
                "START TRANSACTION;INSERT INTO {table} VALUES(4);INSERT INTO {table} VALUES(4)"
            ),
        )
        .await;
        assert!(matches!(
            terminal(&failed),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Failed,
                transaction_state: DatabaseTransactionState::Open,
                ..
            }
        ));
        manager
            .relock(&session.owner_window, &target(&session))
            .await
            .unwrap();
        done(&execute(&manager, &session, "ROLLBACK", None).await.unwrap());
        assert_eq!(
            text(
                &execute(
                    &manager,
                    &session,
                    &format!("SELECT count(*) FROM {table}"),
                    None
                )
                .await
                .unwrap()
            ),
            "3"
        );
        // MyISAM changes survive ROLLBACK. Its warning cannot become a success receipt.
        done(
            &submit(
                &manager,
                &session,
                &format!("START TRANSACTION;INSERT INTO {nontransactional} VALUES(1)"),
            )
            .await,
        );
        let rollback = execute(&manager, &session, "ROLLBACK", None).await.unwrap();
        assert!(
            matches!(terminal(&rollback),DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Failed,failure:Some(failure),..} if failure.code=="database_rollback_incomplete"),
            "{engine}: {:?}",
            terminal(&rollback)
        );
        assert_eq!(
            text(
                &execute(
                    &manager,
                    &session,
                    &format!("SELECT count(*) FROM {nontransactional}"),
                    None
                )
                .await
                .unwrap()
            ),
            "1"
        );

        done(
            &submit(
                &manager,
                &session,
                &format!("START TRANSACTION;INSERT INTO {nontransactional} VALUES(3)"),
            )
            .await,
        );
        let batch = submit(&manager, &session, "ROLLBACK; SELECT 1").await;
        done(&batch);
        assert!(batch.iter().any(|event|matches!(&event.body,DatabaseQueryEventBody::Message{message,..}if message.contains("警告")&&message.contains("不证明"))));
        let other = manager
            .open(
                "mysql-policy-close",
                OpenDatabaseSessionRequest {
                    profile_id: profile.id.clone(),
                    expected_revision: profile.revision.clone(),
                    password: Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
                },
            )
            .await
            .unwrap();
        done(
            &submit(
                &manager,
                &other,
                &format!("START TRANSACTION;INSERT INTO {nontransactional} VALUES(2)"),
            )
            .await,
        );
        assert!(
            !manager
                .rollback_and_close(&other.owner_window, target(&other))
                .await
                .unwrap()
                .rollback_confirmed
        );
        assert_eq!(
            text(
                &execute(
                    &manager,
                    &session,
                    &format!("SELECT count(*) FROM {nontransactional}"),
                    None
                )
                .await
                .unwrap()
            ),
            "3"
        );
        // The snapshot uses actual database, role and SQL mode, not the profile default.
        let sql = format!("INSERT INTO dssh_synthetic.{table} VALUES(5)");
        let nonce = approve(
            &manager,
            &session,
            &sql,
            DatabaseUnlockScope::Timed { seconds: 60 },
        )
        .await;
        mysql(&connection)
            .test_sql("USE information_schema")
            .await
            .unwrap();
        let rejected = execute(&manager, &session, &sql, Some(nonce.clone()))
            .await
            .unwrap();
        assert!(
            matches!(terminal(&rejected),DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Failed,failure:Some(failure),..}if failure.code=="database_approval_invalid")
        );
        assert!(
            execute(&manager, &session, &sql, Some(nonce))
                .await
                .is_err()
        );
        assert!(
            manager
                .production_status(&session.owner_window, &target(&session))
                .unwrap()
                .locked
        );
        done(&submit(&manager, &session, "USE dssh_synthetic").await);
        assert_eq!(
            text(
                &execute(
                    &manager,
                    &session,
                    &format!("SELECT count(*) FROM {table}"),
                    None
                )
                .await
                .unwrap()
            ),
            "3"
        );
        let sql = "SET SESSION sql_mode='ANSI_QUOTES'";
        let id = approve(
            &manager,
            &session,
            sql,
            DatabaseUnlockScope::Timed { seconds: 60 },
        )
        .await;
        done(&execute(&manager, &session, sql, Some(id)).await.unwrap());
        assert!(
            manager
                .production_status(&session.owner_window, &target(&session))
                .unwrap()
                .locked
        );
        done(&submit(&manager,&session,&format!("DROP FUNCTION json_agg;DROP TABLE {table};DROP TABLE {nontransactional};DROP TABLE {ddl}")).await);
        drop(connection);
        manager
            .close(&session.owner_window, &target(&session))
            .unwrap();
    }
}
