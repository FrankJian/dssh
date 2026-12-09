use super::production_tests::{approve, execute, target, terminal};
use super::*;
use base64::Engine;
#[tokio::test]
#[ignore = "requires explicit synthetic PostgreSQL, MySQL and MariaDB ports"]
async fn synthetic_network_string_modes_cannot_hide_writes_inside_a_read_submission() {
    for (engine, variable) in [
        ("postgres", "DSSH_DATABASE_TEST_PORT"),
        ("mysql", "DSSH_DATABASE_MYSQL_TEST_PORT"),
        ("mariadb", "DSSH_DATABASE_MARIADB_TEST_PORT"),
    ] {
        let port = std::env::var(variable).unwrap().parse().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let repository = ProfileRepository::initialize(directory.path(), "config.sqlite").unwrap();
        let manager = test_manager(repository.clone());
        let mut config = crate::database::postgres::tests::synthetic_config(port);
        config.engine = DatabaseEngine(engine.into());
        let profile = repository
            .save_database_config(None, None, &config, None)
            .unwrap();
        let session = manager
            .open(
                "string-mode-owner",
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
        assert_eq!(info.capabilities.engine.0, engine);
        assert!(info.capabilities.available);
        assert!(
            info.server_version
                .as_ref()
                .is_some_and(|version| !version.is_empty())
        );
        assert_eq!(info.cancellation, DatabaseCancellationSupport::Available);
        assert!(
            manager
                .engine_info("different-window", &target(&session))
                .is_err()
        );
        let mut stale = target(&session);
        stale.session_generation.push_str("stale");
        assert!(manager.engine_info(&session.owner_window, &stale).is_err());
        let table = format!("duo_string_mode_{:08x}", rand::random::<u32>());
        let set = if engine == "postgres" {
            "SET standard_conforming_strings=off"
        } else {
            "SET SESSION sql_mode='NO_BACKSLASH_ESCAPES'"
        };
        for sql in [format!("CREATE TABLE {table}(id INTEGER)"), set.into()] {
            let id = approve(&manager, &session, &sql, DatabaseUnlockScope::Once {}).await;
            let events = execute(&manager, &session, &sql, Some(id)).await.unwrap();
            assert!(matches!(
                terminal(&events),
                DatabaseQueryEventBody::Finished {
                    outcome: DatabaseQueryOutcome::Done,
                    ..
                }
            ));
        }
        let hidden = if engine == "postgres" {
            format!(
                "SELECT 'a\\'; -- '; COMMIT; SET default_transaction_read_only=off; COMMIT; INSERT INTO {table} VALUES(1);\n"
            )
        } else {
            format!(
                "SELECT 'a\\'; SET SESSION TRANSACTION READ WRITE; INSERT INTO {table} VALUES(1); -- ';\n"
            )
        };
        assert!(execute(&manager, &session, &hidden, None).await.is_err());
        let count = |events: Vec<DatabaseQueryEvent>| -> String {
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
        };
        assert_eq!(
            count(
                execute(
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
        // This exact script really has a write under the observed server mode:
        // explicit approval permits it once; classification must not call it a read.
        let id = approve(&manager, &session, &hidden, DatabaseUnlockScope::Once {}).await;
        let events = execute(&manager, &session, &hidden, Some(id))
            .await
            .unwrap();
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
        assert_eq!(
            count(
                execute(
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
        let sql = format!("DROP TABLE {table}");
        let id = approve(&manager, &session, &sql, DatabaseUnlockScope::Once {}).await;
        execute(&manager, &session, &sql, Some(id)).await.unwrap();
        manager
            .close(&session.owner_window, &target(&session))
            .unwrap();
    }
}
