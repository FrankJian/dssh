use super::execution_tests::{execute, target, terminal};
use super::*;
use base64::Engine;

#[tokio::test]
#[ignore = "requires explicit synthetic MySQL and MariaDB loopback ports"]
async fn synthetic_mysql_mariadb_browse_keyset_preserves_prepared_text_values() {
    use crate::models::database_browse::*;
    for (engine, variable) in [
        ("mysql", "DSSH_DATABASE_MYSQL_TEST_PORT"),
        ("mariadb", "DSSH_DATABASE_MARIADB_TEST_PORT"),
    ] {
        let port = std::env::var(variable).unwrap().parse().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let repository = ProfileRepository::initialize(directory.path(), "config.sqlite").unwrap();
        let mut config = crate::database::postgres::tests::synthetic_config(port);
        config.engine = DatabaseEngine(engine.into());
        config.read_only = false;
        let profile = repository
            .save_database_config(None, None, &config, None)
            .unwrap();
        let manager = test_manager(repository);
        let session = manager
            .open(
                "browse-protocol",
                OpenDatabaseSessionRequest {
                    database: None,
                    source_session: None,
                    profile_id: profile.id,
                    expected_revision: profile.revision,
                    password: Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
                },
            )
            .await
            .unwrap();
        let events = execute(&manager, &session, "CREATE TABLE browse_protocol_fixture(id BIGINT UNSIGNED PRIMARY KEY,amount DECIMAL(30,18),created_at DATETIME);INSERT INTO browse_protocol_fixture VALUES(9007199254740993,1.234567890123456789,'2026-01-02 03:04:05'),(9007199254740994,2.234567890123456789,'2026-01-03 03:04:05'),(9007199254740995,NULL,NULL)", None).await.unwrap();
        assert!(matches!(
            terminal(&events),
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                ..
            }
        ));
        let mut request = DatabaseBrowseRequest {
            target: target(&session),
            schema: Some("dssh_synthetic".into()),
            table: "browse_protocol_fixture".into(),
            columns: vec!["id".into(), "amount".into(), "created_at".into()],
            filters: vec![],
            sorts: vec![DatabaseBrowseSort {
                column: "id".into(),
                direction: DatabaseBrowseDirection::Asc,
                nulls: DatabaseBrowseNulls::First,
            }],
            after: None,
            offset: 0,
            limit: 1,
            count: false,
            count_only: false,
        };
        let reader_id = |count_only| {
            let mut sessions = manager.sessions.lock().unwrap();
            let entry = sessions.get_mut(&session.id).unwrap();
            let slot = entry.catalog_owner.readers.slot(count_only);
            let reader = slot
                .take()
                .expect("completed page should return its reader");
            let DatabaseConnection::Mysql(mysql) = &reader else {
                panic!()
            };
            let id = mysql.test_connection_id();
            slot.put(reader);
            id
        };
        let mut first_id = None;
        for (index, id) in ["9007199254740993", "9007199254740994", "9007199254740995"]
            .iter()
            .enumerate()
        {
            let page = manager
                .browse("browse-protocol", request.clone())
                .await
                .unwrap();
            let current = reader_id(false);
            assert_eq!(*first_id.get_or_insert(current), current, "{engine}");
            assert_eq!(page.mode, DatabaseBrowseMode::Keyset, "{engine}");
            assert_eq!(page.rows.len(), 1);
            assert_eq!(page.rows[0][0].text.as_deref(), Some(*id));
            if index < 2 {
                assert_eq!(
                    page.rows[0][1].text.as_deref(),
                    Some(if index == 0 {
                        "1.234567890123456789"
                    } else {
                        "2.234567890123456789"
                    })
                );
                assert!(
                    page.rows[0][2]
                        .text
                        .as_deref()
                        .unwrap()
                        .starts_with("2026-01-0")
                );
                assert!(page.has_more);
                request.after = page.next;
            } else {
                assert!(!page.has_more);
                assert!(page.rows[0][1].text.is_none());
            }
        }
        request.after = None;
        let mut count = request.clone();
        count.count = true;
        count.count_only = true;
        assert_eq!(
            manager
                .browse("browse-protocol", count)
                .await
                .unwrap()
                .count
                .as_deref(),
            Some("3")
        );
        assert_ne!(Some(reader_id(true)), first_id);
        let first = manager.browse("browse-protocol", request).await.unwrap();
        assert_eq!(Some(reader_id(false)), first_id);
        assert_eq!(first.rows[0][0].text.as_deref(), Some("9007199254740993"));
    }
}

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
async fn synthetic_mysql_and_mariadb_sessions_stream_types_cancel_and_access_policy() {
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
        config.read_only = false;
        let profile = repo
            .save_database_config(None, None, &config, None)
            .unwrap();
        let manager = test_manager(repo);
        let open = |owner: &'static str| {
            manager.open(
                owner,
                OpenDatabaseSessionRequest {
                    database: None,
                    source_session: None,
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
    }
}

// Manual only. Seed an isolated loopback instance with tests/database/bench/mysql-million.sql.
#[tokio::test]
#[ignore = "requires an explicitly seeded million-row loopback MySQL instance"]
async fn million_row_mysql_first_page() {
    use crate::models::{database_browse::*, database_catalog::*};
    let port = std::env::var("DSSH_DATABASE_MYSQL_TEST_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let repository = ProfileRepository::initialize(directory.path(), "config.sqlite").unwrap();
    let mut config = crate::database::postgres::tests::synthetic_config(port);
    config.engine = DatabaseEngine("mysql".into());
    let profile = repository
        .save_database_config(None, None, &config, None)
        .unwrap();
    let manager = test_manager(repository);
    let owner = "bench";
    let elapsed = |start: Instant| start.elapsed().as_secs_f64() * 1000.;
    for sample in 1..=30 {
        let start = Instant::now();
        let session = manager
            .open(
                owner,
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
        let connect = elapsed(start);
        let req = DatabaseBrowseRequest {
            target: target(&session),
            schema: Some("dssh_synthetic".into()),
            table: "bench_users".into(),
            columns: [
                "id",
                "username",
                "email",
                "age",
                "balance",
                "is_active",
                "created_at",
                "updated_at",
            ]
            .map(String::from)
            .to_vec(),
            filters: vec![],
            sorts: vec![DatabaseBrowseSort {
                column: "id".into(),
                direction: DatabaseBrowseDirection::Asc,
                nulls: DatabaseBrowseNulls::First,
            }],
            after: None,
            offset: 0,
            limit: 500,
            count: false,
            count_only: false,
        };
        let catalog = |section| {
            manager.catalog(
                owner,
                DatabaseCatalogRequest {
                    target: req.target.clone(),
                    refresh: false,
                    query: DatabaseCatalogQuery {
                        section,
                        schema: req.schema.clone(),
                        object: Some(req.table.clone()),
                        search: String::new(),
                        after: None,
                        limit: 200,
                    },
                },
            )
        };
        // Optional stdin bridge for the manual browser run. The caller can
        // only advance this fixed read sequence, never submit SQL or targets.
        if std::env::var("DSSH_BENCH_BROWSER").as_deref() == Ok("1") {
            let wait = |step: &str| {
                let mut line = String::new();
                std::io::stdin().read_line(&mut line).unwrap();
                assert_eq!(line.trim(), step);
            };
            println!("READY {sample}");
            wait("catalog");
            let (columns, indexes) = tokio::try_join!(
                catalog(DatabaseCatalogSection::Columns),
                catalog(DatabaseCatalogSection::Indexes)
            )
            .unwrap();
            println!(
                "META {}",
                serde_json::to_string(&(columns, indexes)).unwrap()
            );
            wait("page");
            let page = manager.browse(owner, req.clone()).await.unwrap();
            assert_eq!(page.rows.len(), 500);
            println!("DATA {}", serde_json::to_string(&page).unwrap());
            wait("done");
            manager.close(owner, &req.target).unwrap();
            continue;
        }
        for state in ["fresh", "warm"] {
            let started = Instant::now();
            let (columns, indexes) = tokio::try_join!(
                catalog(DatabaseCatalogSection::Columns),
                catalog(DatabaseCatalogSection::Indexes)
            )
            .unwrap();
            assert_eq!(columns.rows.len(), 8);
            assert!(!indexes.rows.is_empty());
            let meta = elapsed(started);
            let result = manager.browse(owner, req.clone()).await.unwrap();
            let read = elapsed(started);
            let payload = serde_json::to_vec(&result).unwrap();
            let total = elapsed(started);
            assert_eq!(result.rows.len(), 500);
            assert_eq!(result.rows[499][0].text.as_deref(), Some("500"));
            assert_eq!(result.mode, DatabaseBrowseMode::Keyset);
            assert!(result.has_more && result.next.is_some());
            if sample == 1 && state == "fresh" {
                println!("SQL {}", result.statements[0].sql);
            }
            println!(
                "PAGE,{sample},{state},{connect:.3},{meta:.3},{:.3},{:.3},{total:.3},{}",
                read - meta,
                total - read,
                payload.len()
            );
            if state == "warm" {
                let mut next = req.clone();
                next.after = result.next;
                let t = Instant::now();
                let page = manager.browse(owner, next).await.unwrap();
                let _payload = serde_json::to_vec(&page).unwrap();
                let next_ms = elapsed(t);
                assert_eq!(page.rows.len(), 500);
                assert_eq!(page.rows[0][0].text.as_deref(), Some("501"));
                assert_eq!(page.rows[499][0].text.as_deref(), Some("1000"));
                let mut count = req.clone();
                count.columns.truncate(1);
                count.sorts.clear();
                count.count = true;
                count.count_only = true;
                let t = Instant::now();
                let counted = manager.browse(owner, count).await.unwrap();
                let count_ms = elapsed(t);
                assert_eq!(counted.count.as_deref(), Some("1000000"));
                println!("MORE,{sample},{next_ms:.3},{count_ms:.3}");
            }
        }
        manager.close(owner, &req.target).unwrap();
    }
}
