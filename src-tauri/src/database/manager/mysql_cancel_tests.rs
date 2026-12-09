use super::production_tests::{target, terminal};
use super::*;
use mysql_async::prelude::Queryable;
#[tokio::test]
#[ignore = "requires synthetic MySQL/MariaDB with dssh_no_attrs restricted fixture account"]
async fn synthetic_mysql_and_mariadb_cancel_permission_failure_reports_unknown_without_replay() {
    for (engine, variable) in [
        ("mysql", "DSSH_DATABASE_MYSQL_TEST_PORT"),
        ("mariadb", "DSSH_DATABASE_MARIADB_TEST_PORT"),
    ] {
        let port = std::env::var(variable).unwrap().parse().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let repository = ProfileRepository::initialize(directory.path(), "config.sqlite").unwrap();
        let manager = test_manager(repository.clone());
        let mut config = crate::database::postgres::tests::synthetic_config(port);
        config.engine = DatabaseEngine(engine.into());
        config.environment = DatabaseEnvironment::Development;
        if let DatabaseTarget::Network { username, .. } = &mut config.target {
            *username = "dssh_no_attrs".into();
        }
        let profile = repository
            .save_database_config(None, None, &config, None)
            .unwrap();
        let session = manager
            .open(
                "mysql-no-cancel-rights",
                OpenDatabaseSessionRequest {
                    profile_id: profile.id,
                    expected_revision: profile.revision,
                    password: Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
                },
            )
            .await
            .unwrap();
        let info = manager
            .engine_info(&session.owner_window, &target(&session))
            .unwrap();
        assert_eq!(
            info.cancellation,
            DatabaseCancellationSupport::PermissionRequired
        );
        assert!(!info.capabilities.supports_cancel);
        assert!(info.capabilities.supports_read_only);
        assert!(info.server_version.is_some());
        let native_id = {
            let entries = manager.sessions.lock().unwrap();
            let DatabaseConnection::Mysql(connection) =
                entries[&session.id].connection.as_deref().unwrap()
            else {
                panic!()
            };
            connection.test_connection_id()
        };
        let events = Arc::new(Mutex::new(Vec::new()));
        let capture = events.clone();
        let done = Arc::new(tokio::sync::Notify::new());
        let notify = done.clone();
        let identity = manager
            .execute(
                session.owner_window.clone(),
                ExecuteDatabaseQueryRequest {
                    target: target(&session),
                    sql: "SELECT SLEEP(30)".into(),
                    approval_id: None,
                },
                Arc::new(move |event| {
                    let finished = matches!(event.body, DatabaseQueryEventBody::Finished { .. });
                    capture.lock().unwrap().push(event);
                    if finished {
                        notify.notify_one();
                    }
                    Ok(())
                }),
            )
            .await
            .unwrap();
        let mut probe = mysql_async::Conn::new(
            mysql_async::OptsBuilder::default()
                .ip_or_hostname("127.0.0.1")
                .tcp_port(port)
                .user(Some("dssh_no_attrs"))
                .pass(Some("dssh_synthetic"))
                .prefer_socket(false),
        )
        .await
        .unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(3),async{loop{let active:Option<u64>=probe.exec_first("SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE ID=? AND INFO='SELECT SLEEP(30)'",(native_id,)).await.unwrap();if active==Some(1){break;}tokio::time::sleep(std::time::Duration::from_millis(5)).await;}}).await.unwrap();
        assert!(
            manager
                .cancel_query(
                    "wrong-owner",
                    &DatabaseQueryControl {
                        query_id: identity.query_id.clone(),
                        session_generation: identity.session_generation.clone(),
                        subscription_generation: identity.subscription_generation.clone()
                    }
                )
                .is_err()
        );
        let control = DatabaseQueryControl {
            query_id: identity.query_id,
            session_generation: identity.session_generation,
            subscription_generation: identity.subscription_generation,
        };
        assert!(
            manager
                .cancel_query(&session.owner_window, &control)
                .unwrap()
        );
        tokio::time::timeout(std::time::Duration::from_secs(8), done.notified())
            .await
            .unwrap();
        assert!(
            matches!(terminal(&events.lock().unwrap()),DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Unknown,failure:Some(failure),..}if failure.message.contains("权限")),
            "{engine}: {:?}",
            terminal(&events.lock().unwrap())
        );
        assert_eq!(
            manager
                .get(&session.owner_window, &target(&session))
                .unwrap()
                .status,
            DatabaseSessionStatus::Invalidated
        );
        assert!(
            manager
                .execute(
                    session.owner_window.clone(),
                    ExecuteDatabaseQueryRequest {
                        target: target(&session),
                        sql: "SELECT 42".into(),
                        approval_id: None
                    },
                    Arc::new(|_| Ok(()))
                )
                .await
                .is_err()
        );
        assert!(
            manager
                .cancel_query(&session.owner_window, &control)
                .is_err()
        );
        // Explicit test-fixture cleanup only: the account owns this exact known synthetic thread.
        let _ = probe.query_drop(format!("KILL QUERY {native_id}")).await;
        probe.disconnect().await.unwrap();
        manager
            .close(&session.owner_window, &target(&session))
            .unwrap();
    }
}
