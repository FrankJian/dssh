use super::production_tests::{approve, execute, target, terminal};
use super::*;
use base64::Engine;

fn decode(events: &[DatabaseQueryEvent], column: usize) -> Vec<u8> {
    events
        .iter()
        .find_map(|event| match &event.body {
            DatabaseQueryEventBody::Batch { batch, .. } => Some(
                base64::engine::general_purpose::STANDARD
                    .decode(&batch.columns[column].data)
                    .unwrap(),
            ),
            _ => None,
        })
        .unwrap()
}
#[tokio::test]
#[ignore = "requires explicit synthetic MySQL and MariaDB loopback ports"]
async fn synthetic_mysql_and_mariadb_sessions_stream_types_cancel_and_production_policy() {
    for (engine, variable) in [
        ("mysql", "DSSH_DATABASE_MYSQL_TEST_PORT"),
        ("mariadb", "DSSH_DATABASE_MARIADB_TEST_PORT"),
    ] {
        let port: u16 = std::env::var(variable)
            .expect("set explicit synthetic loopback port")
            .parse()
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "config.sqlite").unwrap();
        let mut config = crate::database::postgres::tests::synthetic_config(port);
        config.engine = DatabaseEngine(engine.into());
        config.environment = DatabaseEnvironment::Development;
        let profile = repo
            .save_database_config(None, None, &config, None)
            .unwrap();
        let manager = test_manager(repo);
        let open = |owner: &'static str| {
            manager.open(
                owner,
                OpenDatabaseSessionRequest {
                    profile_id: profile.id.clone(),
                    expected_revision: profile.revision.clone(),
                    password: Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
                },
            )
        };
        let a = open("mysql-a")
            .await
            .unwrap_or_else(|e| panic!("{engine}: {e:?}"));
        let b = open("mysql-b").await.unwrap();
        let events=execute(&manager,&a,"SELECT CAST(9007199254740993 AS UNSIGNED) AS big,CAST(1.234567890123456789 AS DECIMAL(30,18)) AS precise,UNHEX('00ff') AS bytes,NULL AS absent,'' AS empty_value,'中🙂' AS unicode; SELECT 42",None).await.unwrap();
        assert!(
            matches!(terminal(&events),DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Done,rows_read,..}if rows_read=="2"),
            "{engine}: {:?}",
            terminal(&events)
        );
        assert_eq!(decode(&events, 0), b"9007199254740993");
        assert_eq!(decode(&events, 1), b"1.234567890123456789");
        assert_eq!(decode(&events, 2), [0, 255]);
        assert_eq!(decode(&events, 5), "中🙂".as_bytes());
        let first = events
            .iter()
            .find_map(|event| match &event.body {
                DatabaseQueryEventBody::Batch { batch, .. } => Some(batch),
                _ => None,
            })
            .unwrap();
        assert_eq!(first.columns[3].nulls[0] & 1, 1);
        assert_eq!(first.columns[4].nulls[0] & 1, 0);
        assert!(first.columns[4].data.is_empty());
        assert_eq!(events.iter().filter(|event|matches!(&event.body,DatabaseQueryEventBody::Affected{rows_affected,..}if rows_affected=="1")).count(),2);
        let dates = execute(
            &manager,
            &a,
            "SELECT CAST('2026-12-08 01:02:03.123456' AS DATETIME(6));SELECT 1 WHERE FALSE",
            None,
        )
        .await
        .unwrap();
        assert_eq!(decode(&dates, 0), b"2026-12-08 01:02:03.123456");
        assert_eq!(
            dates
                .iter()
                .filter(|event| matches!(event.body, DatabaseQueryEventBody::Columns { .. }))
                .count(),
            2
        );
        assert_eq!(
            dates
                .iter()
                .filter(|event| matches!(event.body, DatabaseQueryEventBody::Batch { .. }))
                .count(),
            1
        );

        let events=execute(&manager,&a,"CREATE TEMPORARY TABLE isolated(id INTEGER);INSERT INTO isolated VALUES(1);START TRANSACTION;SELECT * FROM isolated",None).await.unwrap();
        assert!(matches!(
            terminal(&events),
            DatabaseQueryEventBody::Finished {
                transaction_state: DatabaseTransactionState::Open,
                ..
            }
        ));
        let events = execute(&manager, &b, "SELECT * FROM isolated", None)
            .await
            .unwrap();
        assert!(matches!(
            terminal(&events),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Failed,
                ..
            }
        ));
        execute(&manager, &a, "ROLLBACK", None).await.unwrap();
        let capture = Arc::new(Mutex::new(Vec::new()));
        let received = capture.clone();
        let notify = Arc::new(tokio::sync::Notify::new());
        let finished = notify.clone();
        let query = manager
            .execute(
                a.owner_window.clone(),
                ExecuteDatabaseQueryRequest {
                    target: target(&a),
                    sql: "SELECT SLEEP(30)".into(),
                    approval_id: None,
                },
                Arc::new(move |event| {
                    if matches!(event.body, DatabaseQueryEventBody::Finished { .. }) {
                        finished.notify_one();
                    }
                    received.lock().unwrap().push(event);
                    Ok(())
                }),
            )
            .await
            .unwrap();
        // Observe the actual server query before cancellation; elapsed time is not acceptance.
        use mysql_async::prelude::Queryable;
        let id = {
            let sessions = manager.sessions.lock().unwrap();
            let DatabaseConnection::Mysql(connection) =
                sessions[&a.id].connection.as_deref().unwrap()
            else {
                panic!()
            };
            connection.test_connection_id()
        };
        let mut probe = mysql_async::Conn::new(
            mysql_async::OptsBuilder::default()
                .ip_or_hostname("127.0.0.1")
                .tcp_port(port)
                .user(Some("dssh_synthetic"))
                .pass(Some("dssh_synthetic"))
                .prefer_socket(false),
        )
        .await
        .unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(3),async{
            loop{let running:Option<u64>=probe.exec_first("SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE ID=? AND INFO='SELECT SLEEP(30)'",(id,)).await.unwrap();if running==Some(1){break;}tokio::time::sleep(std::time::Duration::from_millis(5)).await;}
        }).await.unwrap();
        let info = manager.engine_info(&a.owner_window, &target(&a)).unwrap();
        assert_eq!(info.capabilities.engine.0, engine);
        assert!(info.server_version.is_some());
        assert_eq!(
            manager.get(&a.owner_window, &target(&a)).unwrap().status,
            DatabaseSessionStatus::Running
        );
        probe.disconnect().await.unwrap();
        let control = DatabaseQueryControl {
            query_id: query.query_id,
            session_generation: query.session_generation,
            subscription_generation: query.subscription_generation,
        };
        manager.cancel_query(&a.owner_window, &control).unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(8), notify.notified())
            .await
            .unwrap();
        assert!(matches!(
            terminal(&capture.lock().unwrap()),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Cancelled,
                ..
            }
        ));
        tokio::time::timeout(std::time::Duration::from_secs(3), async {
            while manager.get(&a.owner_window, &target(&a)).unwrap().status
                != DatabaseSessionStatus::Ready
            {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(manager.cancel_query(&a.owner_window, &control).is_err());
        assert_eq!(
            decode(&execute(&manager, &a, "SELECT 42", None).await.unwrap(), 0),
            b"42"
        );
        for count in [10_000, 10_001] {
            let sql = format!(
                "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<101) SELECT a.n FROM seq a CROSS JOIN seq b LIMIT {count}"
            );
            let events = execute(&manager, &a, &sql, None).await.unwrap();
            assert!(
                matches!(terminal(&events),DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Done,rows_read,truncation,..} if rows_read==&count.to_string() && (*truncation==Some(DatabaseTruncationReason::RowLimit))==(count>10_000)),
                "{engine} cap: {:?}",
                terminal(&events)
            );
        }
        let events = execute(
            &manager,
            &a,
            "SELECT REPEAT('中',1000000),REPEAT(UNHEX('00ff'),500000)",
            None,
        )
        .await
        .unwrap();
        assert!(matches!(
            terminal(&events),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                truncation: Some(DatabaseTruncationReason::ValueLimit),
                ..
            }
        ));
        assert!(std::str::from_utf8(&decode(&events, 0)).is_ok());
        assert!(decode(&events, 0).len() <= 4096);
        assert_eq!(decode(&events, 1).len(), 4096);
        let events = execute(&manager, &a, "SELECT REPEAT('x',8388609)", None)
            .await
            .unwrap();
        assert!(
            matches!(terminal(&events),DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Failed,failure:Some(failure),..} if failure.code=="database_result_limit"),
            "{engine} large: {:?}",
            terminal(&events)
        );
        let events=execute(&manager,&a,"CREATE TEMPORARY TABLE side_effects(id INTEGER);INSERT INTO side_effects VALUES(1);SELECT * FROM missing_synthetic_table;INSERT INTO side_effects VALUES(2)",None).await.unwrap();
        assert!(matches!(
            terminal(&events),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Failed,
                ..
            }
        ));
        assert!(events.iter().any(|event|matches!(&event.body,DatabaseQueryEventBody::Affected{statement_index:1,rows_affected} if rows_affected=="1")));
        assert_eq!(
            decode(
                &execute(&manager, &a, "SELECT count(*) FROM side_effects", None)
                    .await
                    .unwrap(),
                0
            ),
            b"1"
        );
        manager.close(&a.owner_window, &target(&a)).unwrap();
        manager.close(&b.owner_window, &target(&b)).unwrap();
        let mut production = config.clone();
        production.environment = DatabaseEnvironment::Production;
        let profile = manager
            .repository
            .save_database_config(None, None, &production, None)
            .unwrap();
        let session = manager
            .open(
                "mysql-production",
                OpenDatabaseSessionRequest {
                    profile_id: profile.id.clone(),
                    expected_revision: profile.revision.clone(),
                    password: Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
                },
            )
            .await
            .unwrap();
        assert!(
            execute(
                &manager,
                &session,
                "CREATE TEMPORARY TABLE protected_data(id INTEGER)",
                None
            )
            .await
            .is_err()
        );
        let sql = "CREATE TEMPORARY TABLE protected_data(id INTEGER)";
        let id = approve(&manager, &session, sql, DatabaseUnlockScope::Once {}).await;
        let events = execute(&manager, &session, sql, Some(id)).await.unwrap();
        assert!(matches!(
            terminal(&events),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                ..
            }
        ));
        let sql = "START TRANSACTION;INSERT INTO protected_data VALUES(1)";
        let id = approve(&manager, &session, sql, DatabaseUnlockScope::Once {}).await;
        let events = execute(&manager, &session, sql, Some(id)).await.unwrap();
        assert!(matches!(
            terminal(&events),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                transaction_state: DatabaseTransactionState::Open,
                ..
            }
        ));
        assert!(execute(&manager, &session, "COMMIT", None).await.is_err());
        execute(&manager, &session, "ROLLBACK", None).await.unwrap();
        manager
            .close(&session.owner_window, &target(&session))
            .unwrap();
    }
}
