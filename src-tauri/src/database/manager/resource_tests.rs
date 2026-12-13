use super::*;
use crate::database::postgres::tests::synthetic_config;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

#[tokio::test]
async fn connection_tests_reject_overload_and_caller_abort_releases_the_handshake_slot() {
    let directory = tempfile::tempdir().unwrap();
    let repository = ProfileRepository::initialize(directory.path(), "resources.sqlite").unwrap();
    let manager = test_manager(repository);
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let mut config = synthetic_config(listener.local_addr().unwrap().port());
    config.read_only = false;
    let accepted = Arc::new(AtomicUsize::new(0));
    let observed = accepted.clone();
    let server = tokio::spawn(async move {
        let mut streams = Vec::new();
        // Accept but never authenticate, so the resource is a real pending handshake.
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            streams.push(stream);
            observed.fetch_add(1, Ordering::Release);
        }
    });
    let start = |manager: DatabaseManager, config: DatabaseConfig| {
        tokio::spawn(async move {
            manager
                .test(TestDatabaseConnectionRequest {
                    config,
                    password: Some(Zeroizing::new("synthetic-only".into())),
                    profile_id: None,
                    expected_revision: None,
                })
                .await
        })
    };
    let mut calls: Vec<_> = (0..4)
        .map(|_| start(manager.clone(), config.clone()))
        .collect();
    tokio::time::timeout(Duration::from_secs(3), async {
        while accepted.load(Ordering::Acquire) != 4 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(manager.test_slots.available_permits(), 0);
    let rejected = manager
        .test(TestDatabaseConnectionRequest {
            config: config.clone(),
            password: Some(Zeroizing::new("synthetic-only".into())),
            profile_id: None,
            expected_revision: None,
        })
        .await
        .err()
        .unwrap();
    assert_eq!(rejected.code, "database_test_limit");
    assert_eq!(accepted.load(Ordering::Acquire), 4);
    let cancelled = calls.pop().unwrap();
    cancelled.abort();
    assert!(cancelled.await.err().unwrap().is_cancelled());
    assert_eq!(manager.test_slots.available_permits(), 1);
    calls.push(start(manager.clone(), config));
    tokio::time::timeout(Duration::from_secs(3), async {
        while accepted.load(Ordering::Acquire) != 5 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    for call in calls {
        call.abort();
        assert!(call.await.err().unwrap().is_cancelled());
    }
    assert_eq!(manager.test_slots.available_permits(), 4);
    assert!(manager.sessions.lock().unwrap().is_empty());
    server.abort();
    assert!(server.await.err().unwrap().is_cancelled());
}

struct CapturedQuery {
    identity: DatabaseQuerySubscription,
    events: tokio::sync::mpsc::Receiver<DatabaseQueryEvent>,
}
impl CapturedQuery {
    fn control(&self) -> DatabaseQueryControl {
        DatabaseQueryControl {
            query_id: self.identity.query_id.clone(),
            session_generation: self.identity.session_generation.clone(),
            subscription_generation: self.identity.subscription_generation.clone(),
        }
    }
    async fn next(&mut self) -> DatabaseQueryEvent {
        // A lost transport still goes through the cancellation/fence deadline
        // (10s) before the worker publishes its conservative terminal event.
        tokio::time::timeout(Duration::from_secs(20), self.events.recv())
            .await
            .unwrap()
            .unwrap()
    }
    async fn terminal(
        &mut self,
        manager: &DatabaseManager,
        acknowledge: bool,
    ) -> DatabaseQueryEventBody {
        loop {
            let event = self.next().await;
            if let DatabaseQueryEventBody::Batch {
                result_set_id,
                sequence,
                ..
            } = &event.body
                && acknowledge
            {
                // A batch may race the terminal event; a late ACK is rejected
                // and must not turn this consumer into a test failure.
                let _ = manager.acknowledge(
                    &self.identity.owner_window,
                    &DatabaseBatchAck {
                        query: self.control(),
                        result_set_id: result_set_id.clone(),
                        sequence: sequence.clone(),
                    },
                );
            }
            if matches!(event.body, DatabaseQueryEventBody::Finished { .. }) {
                return event.body;
            }
        }
    }
}
async fn capture(manager: &DatabaseManager, session: &DatabaseSession, sql: &str) -> CapturedQuery {
    let (sender, events) = tokio::sync::mpsc::channel(16);
    let identity = manager
        .execute(
            session.owner_window.clone(),
            ExecuteDatabaseQueryRequest {
                target: DatabaseQueryTarget {
                    session_id: session.id.clone(),
                    session_generation: session.generation.clone(),
                },
                sql: sql.into(),
            },
            Arc::new(move |event| {
                sender.try_send(event).map_err(|_| {
                    AppError::new(
                        "synthetic_consumer_closed",
                        "synthetic test consumer unavailable",
                    )
                })
            }),
        )
        .await
        .unwrap();
    CapturedQuery { identity, events }
}
async fn ready(manager: &DatabaseManager, session: &DatabaseSession) {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let info = manager
                .get(
                    &session.owner_window,
                    &DatabaseQueryTarget {
                        session_id: session.id.clone(),
                        session_generation: session.generation.clone(),
                    },
                )
                .unwrap();
            if info.status == DatabaseSessionStatus::Ready {
                break;
            }
            assert!(matches!(
                info.status,
                DatabaseSessionStatus::Running | DatabaseSessionStatus::Cancelling
            ));
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    })
    .await
    .unwrap();
}

/// Forwards bytes through a loopback proxy with real one-way delay and global
/// throughput. The proxy never records payloads or credentials, so the test
/// can exercise the production driver and cancellation paths over ~100ms RTT.
struct SlowLink {
    port: u16,
    task: tokio::task::JoinHandle<()>,
    abort: tokio::task::AbortHandle,
}
impl SlowLink {
    async fn start(upstream: u16, rtt: Duration, bytes_per_second: usize) -> Self {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            let mut tasks = tokio::task::JoinSet::new();
            loop {
                let listener = &listener;
                let Ok((inbound, _)) = listener.accept().await else {
                    break;
                };
                tasks.spawn(async move {
                    let Ok(upstream) =
                        tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, upstream))
                            .await
                    else {
                        return;
                    };
                    let (inbound_read, inbound_write) = inbound.into_split();
                    let (upstream_read, upstream_write) = upstream.into_split();
                    let delay = rtt / 2;
                    let chunk = (bytes_per_second / 10).max(1024);
                    let pace = Duration::from_secs_f64(chunk as f64 / bytes_per_second as f64);
                    let forward =
                        |mut reader: tokio::net::tcp::OwnedReadHalf,
                         mut writer: tokio::net::tcp::OwnedWriteHalf| async move {
                            let mut bytes = vec![0u8; chunk];
                            loop {
                                let read = reader.read(&mut bytes).await;
                                let Ok(read) = read else { break };
                                if read == 0 {
                                    break;
                                }
                                // Both directions pay the same one-way delay, so a
                                // request/response round trip observes the full RTT.
                                tokio::time::sleep(delay).await;
                                if writer.write_all(&bytes[..read]).await.is_err() {
                                    return;
                                }
                                tokio::time::sleep(pace).await;
                            }
                            let _ = writer.shutdown().await;
                        };
                    tokio::join!(
                        forward(inbound_read, upstream_write),
                        forward(upstream_read, inbound_write)
                    );
                });
                while tasks.try_join_next().is_some() {}
            }
            tasks.abort_all();
        });
        let abort = task.abort_handle();
        Self { port, task, abort }
    }
    /// Drops the accepted connections without sending an application error.
    async fn cut(&self) {
        self.abort.abort();
    }
    async fn stop(self) {
        self.abort.abort();
        let _ = self.task.await;
    }
}

#[tokio::test]
#[ignore = "requires explicit loopback synthetic PostgreSQL"]
async fn synthetic_backpressure_cancel_fence_and_late_controls_never_cancel_successors() {
    let port = std::env::var("DSSH_DATABASE_TEST_PORT")
        .expect("set synthetic PostgreSQL port")
        .parse()
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let repository =
        ProfileRepository::initialize(directory.path(), "backpressure.sqlite").unwrap();
    let mut config = synthetic_config(port);
    config.read_only = false;
    let profile = repository
        .save_database_config(None, None, &config, None)
        .unwrap();
    let manager = test_manager(repository);
    let session = manager
        .open(
            "synthetic-flow-window",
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
    let mut query = capture(
        &manager,
        &session,
        "SELECT g, repeat('x',1000) FROM generate_series(1,1000000) g",
    )
    .await;
    let mut last_batch = None;
    let mut batches = 0;
    while batches < 4 {
        let event = query.next().await;
        if let DatabaseQueryEventBody::Batch {
            result_set_id,
            sequence,
            ..
        } = event.body
        {
            batches += 1;
            last_batch = Some((result_set_id, sequence));
        }
    }
    // A consumer that refuses ACKs reaches a plateau; the bounded receiver has
    // no fifth data event while the backend's control path remains available.
    let held_bytes = manager.budget.used_bytes();
    assert!(held_bytes > 0 && held_bytes <= crate::database::flow::QUERY_IN_FLIGHT_BYTES);
    assert!(
        tokio::time::timeout(Duration::from_millis(250), query.events.recv())
            .await
            .is_err()
    );
    assert_eq!(manager.budget.used_bytes(), held_bytes);
    let diagnostic = manager.diagnostics(&session.owner_window).unwrap();
    assert_eq!(diagnostic.owner_session_count, 1);
    assert_eq!(diagnostic.owner_active_queries, 1);
    assert_eq!(diagnostic.queries[0].pending_batches, 4);
    assert_eq!(
        diagnostic.application_in_flight.used_bytes,
        held_bytes as u32
    );
    assert!(
        diagnostic.application_construction.used_bytes
            <= diagnostic.application_construction.limit_bytes
    );
    let outsider = manager.diagnostics("other-window").unwrap();
    assert!(outsider.queries.is_empty());
    assert!(outsider.metadata.is_empty());
    assert_eq!(outsider.owner_session_count, 0);
    let serialized = serde_json::to_string(&diagnostic).unwrap();
    for forbidden in [
        "SELECT",
        "password",
        "dssh_synthetic",
        "ownerWindow",
        "approvalId",
    ] {
        assert!(!serialized.contains(forbidden));
    }

    let old_control = query.control();
    let _saturated_tests = manager
        .test_slots
        .clone()
        .acquire_many_owned(4)
        .await
        .unwrap();
    assert_eq!(manager.test_slots.available_permits(), 0);
    assert!(manager.cancel_query("other-window", &old_control).is_err());
    let mut forged = old_control.clone();
    forged.subscription_generation = "old".into();
    assert!(
        manager
            .cancel_query(&session.owner_window, &forged)
            .is_err()
    );
    assert!(
        manager
            .cancel_query(&session.owner_window, &old_control)
            .unwrap()
    );
    assert!(matches!(
        query.terminal(&manager, false).await,
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Cancelled,
            ..
        }
    ));
    let (result_set_id, sequence) = last_batch.unwrap();
    let ack = DatabaseBatchAck {
        query: old_control.clone(),
        result_set_id,
        sequence,
    };
    manager.acknowledge(&session.owner_window, &ack).unwrap();
    ready(&manager, &session).await;
    assert_eq!(manager.budget.used_bytes(), 0);
    assert_eq!(manager.budget.build_bytes(), 0);
    let mut next = capture(&manager, &session, "SELECT pg_sleep(0.1), 42").await;
    assert!(
        manager
            .cancel_query(&session.owner_window, &old_control)
            .is_err()
    );
    assert!(manager.acknowledge(&session.owner_window, &ack).is_err());
    assert!(matches!(
        next.terminal(&manager, true).await,
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Done,
            ..
        }
    ));
    ready(&manager, &session).await;
    // Exercise both sides of completion/cancel races, then immediately reuse.
    for attempt in 0..8 {
        let mut racing = capture(
            &manager,
            &session,
            if attempt % 2 == 0 {
                "SELECT pg_sleep(0.001), 7"
            } else {
                "SELECT 7"
            },
        )
        .await;
        if attempt % 2 == 0 {
            manager
                .cancel_query(&session.owner_window, &racing.control())
                .unwrap();
            assert!(matches!(
                racing.terminal(&manager, true).await,
                DatabaseQueryEventBody::Finished {
                    outcome: DatabaseQueryOutcome::Done | DatabaseQueryOutcome::Cancelled,
                    ..
                }
            ));
        } else {
            assert!(matches!(
                racing.terminal(&manager, true).await,
                DatabaseQueryEventBody::Finished {
                    outcome: DatabaseQueryOutcome::Done,
                    ..
                }
            ));
            // Completion is already known: a racing control must not send a new
            // server cancellation, regardless of whether ACK cleanup just finished.
            assert!(matches!(
                manager.cancel_query(&session.owner_window, &racing.control()),
                Ok(false) | Err(_)
            ));
        }
        ready(&manager, &session).await;
        let mut successor = capture(&manager, &session, "SELECT 42").await;
        assert!(
            manager
                .cancel_query(&session.owner_window, &racing.control())
                .is_err()
        );
        assert!(matches!(
            successor.terminal(&manager, true).await,
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Done,
                ..
            }
        ));
        ready(&manager, &session).await;
    }
    assert_eq!(manager.budget.used_bytes(), 0);
    assert_eq!(manager.budget.build_bytes(), 0);
    let observer = manager
        .open(
            "synthetic-observer-window",
            OpenDatabaseSessionRequest {
                database: None,
                source_session: None,
                profile_id: session.profile_id.clone(),
                expected_revision: session.profile_revision.clone(),
                password: Some(Zeroizing::new("dssh_synthetic".into())),
            },
        )
        .await
        .unwrap();
    let connection = manager.sessions.lock().unwrap()[&session.id]
        .connection
        .as_ref()
        .unwrap()
        .clone();
    let pid = connection
        .as_postgres()
        .client
        .simple_query("SELECT pg_backend_pid()::text")
        .await
        .unwrap()
        .into_iter()
        .find_map(|row| match row {
            tokio_postgres::SimpleQueryMessage::Row(row) => row.get(0).map(str::to_owned),
            _ => None,
        })
        .unwrap();
    let pid: u32 = pid.parse().unwrap();
    drop(connection);
    let mut abandoned = capture(
        &manager,
        &session,
        "SELECT g, repeat('x',1000) FROM generate_series(1,1000000) g",
    )
    .await;
    let mut count = 0;
    while count < 4 {
        if matches!(
            abandoned.next().await.body,
            DatabaseQueryEventBody::Batch { .. }
        ) {
            count += 1;
        }
    }
    manager.close_owner(&session.owner_window);
    assert_eq!(manager.budget.used_bytes(), 0);
    // abort() schedules destruction of the worker future; construction leases
    // are returned when that future is actually dropped, not inside this sync call.
    tokio::time::timeout(Duration::from_secs(3), async {
        while manager.budget.build_bytes() != 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(manager.budget.build_bytes(), 0);
    assert!(manager.list(&session.owner_window).unwrap().is_empty());
    assert!(
        manager
            .cancel_query(&session.owner_window, &abandoned.control())
            .is_err()
    );
    let mut unaffected = capture(&manager, &observer, "SELECT 42").await;
    assert!(matches!(
        unaffected.terminal(&manager, true).await,
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Done,
            ..
        }
    ));
    ready(&manager, &observer).await;
    let inspector = manager.sessions.lock().unwrap()[&observer.id]
        .connection
        .as_ref()
        .unwrap()
        .clone();
    tokio::time::timeout(Duration::from_secs(3),async {
        loop {
            let values=inspector.as_postgres().client.simple_query(&format!("SELECT count(*)::text FROM pg_stat_activity WHERE pid={pid}")).await.unwrap();
            if values.iter().any(|row|matches!(row,tokio_postgres::SimpleQueryMessage::Row(row) if row.get(0)==Some("0"))){break;}
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    drop(inspector);
    manager
        .close(
            &observer.owner_window,
            &DatabaseQueryTarget {
                session_id: observer.id,
                session_generation: observer.generation,
            },
        )
        .unwrap();
}

#[tokio::test]
#[ignore = "requires explicit loopback synthetic PostgreSQL"]
async fn synthetic_cancel_transport_timeout_isolates_the_session_without_replaying_sql() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let port: u16 = std::env::var("DSSH_DATABASE_TEST_PORT")
        .expect("set synthetic PostgreSQL port")
        .parse()
        .unwrap();
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let proxy_port = listener.local_addr().unwrap().port();
    let cancel_received = Arc::new(tokio::sync::Notify::new());
    let observed = cancel_received.clone();
    let proxy = tokio::spawn(async move {
        let mut connections = tokio::task::JoinSet::new();
        loop {
            let (mut inbound, _) = listener.accept().await.unwrap();
            let observed = observed.clone();
            connections.spawn(async move {
                let mut header = [0; 8];
                if inbound.read_exact(&mut header).await.is_err() {
                    return;
                }
                if header[4..8] == 80_877_102u32.to_be_bytes() {
                    // Simulate a route that accepts cancellation but never confirms EOF.
                    // Never forward it, so a local cancel request cannot imply success.
                    let mut opaque_token = [0; 8];
                    inbound.read_exact(&mut opaque_token).await.unwrap();
                    observed.notify_one();
                    std::future::pending::<()>().await;
                    drop(inbound);
                } else {
                    let mut upstream =
                        tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port))
                            .await
                            .unwrap();
                    upstream.write_all(&header).await.unwrap();
                    let _ = tokio::io::copy_bidirectional(&mut inbound, &mut upstream).await;
                }
            });
            while connections.try_join_next().is_some() {}
        }
    });
    let directory = tempfile::tempdir().unwrap();
    let repository =
        ProfileRepository::initialize(directory.path(), "cancel-timeout.sqlite").unwrap();
    let mut config = synthetic_config(proxy_port);
    config.read_only = false;
    let profile = repository
        .save_database_config(None, None, &config, None)
        .unwrap();
    let manager = test_manager(repository);
    let session = manager
        .open(
            "synthetic-timeout-window",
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
    let connection = manager.sessions.lock().unwrap()[&session.id]
        .connection
        .as_ref()
        .unwrap()
        .clone();
    connection
        .as_postgres()
        .client
        .batch_execute("CREATE TEMP TABLE dssh_unknown_preview (id integer)")
        .await
        .unwrap();
    drop(connection);
    let mut query = capture(&manager, &session, "INSERT INTO dssh_unknown_preview SELECT generate_series(1,10001) RETURNING id; SELECT repeat('x',1024) FROM generate_series(1,32); SELECT pg_sleep(20)").await;
    let mut shown = 0;
    loop {
        let event = query.next().await;
        match event.body {
            DatabaseQueryEventBody::Batch {
                result_set_id,
                sequence,
                batch,
            } => {
                shown += u64::from(batch.row_count);
                manager
                    .acknowledge(
                        &session.owner_window,
                        &DatabaseBatchAck {
                            query: query.control(),
                            result_set_id,
                            sequence,
                        },
                    )
                    .unwrap();
            }
            DatabaseQueryEventBody::Affected {
                statement_index: 0,
                rows_affected,
            } => {
                assert_eq!(rows_affected, "10001");
                break;
            }
            DatabaseQueryEventBody::Finished { .. } => {
                panic!("preview cap must not finish the script before the sleeping suffix")
            }
            _ => {}
        }
    }
    assert_eq!(shown, crate::database::postgres_query::PREVIEW_ROWS);

    assert!(
        manager
            .cancel_query(&session.owner_window, &query.control())
            .unwrap()
    );
    tokio::time::timeout(Duration::from_secs(3), cancel_received.notified())
        .await
        .unwrap();
    assert!(matches!(
        query.terminal(&manager, true).await,
        DatabaseQueryEventBody::Finished {
            outcome: DatabaseQueryOutcome::Unknown,
            transaction_state: DatabaseTransactionState::Unknown,
            ..
        }
    ));
    let target = DatabaseQueryTarget {
        session_id: session.id.clone(),
        session_generation: session.generation.clone(),
    };
    tokio::time::timeout(Duration::from_secs(3), async {
        while manager.get(&session.owner_window, &target).unwrap().status
            != DatabaseSessionStatus::Invalidated
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let retry = manager
        .execute(
            session.owner_window.clone(),
            ExecuteDatabaseQueryRequest {
                target: target.clone(),
                sql: "SELECT 42".into(),
            },
            Arc::new(|_| Ok(())),
        )
        .await;
    assert!(retry.is_err());
    assert_eq!(manager.budget.used_bytes(), 0);
    assert_eq!(manager.budget.build_bytes(), 0);
    manager.close(&session.owner_window, &target).unwrap();
    proxy.abort();
    assert!(proxy.await.unwrap_err().is_cancelled());
}

#[tokio::test]
#[ignore = "requires explicit loopback synthetic PostgreSQL; observes real consumer timeouts"]
async fn synthetic_disappeared_consumer_has_bounded_wait_and_reclaims_credit_after_stop() {
    let port = std::env::var("DSSH_DATABASE_TEST_PORT")
        .expect("set synthetic PostgreSQL port")
        .parse()
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let repository =
        ProfileRepository::initialize(directory.path(), "consumer-timeout.sqlite").unwrap();
    let mut config = synthetic_config(port);
    config.read_only = false;
    let profile = repository
        .save_database_config(None, None, &config, None)
        .unwrap();
    let manager = test_manager(repository);
    let session = manager
        .open(
            "synthetic-absent-consumer",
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
    let mut query = capture(
        &manager,
        &session,
        "SELECT g, repeat('x',1000) FROM generate_series(1,1000000) g",
    )
    .await;
    let mut batches = 0;
    while batches < 4 {
        if matches!(
            query.next().await.body,
            DatabaseQueryEventBody::Batch { .. }
        ) {
            batches += 1;
        }
    }
    let held = manager.budget.used_bytes();
    assert!(held > 0);
    let terminal = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let event = query.events.recv().await.unwrap();
            assert!(!matches!(event.body, DatabaseQueryEventBody::Batch { .. }));
            if matches!(event.body, DatabaseQueryEventBody::Finished { .. }) {
                break event.body;
            }
        }
    })
    .await
    .unwrap();
    assert!(
        matches!(terminal,DatabaseQueryEventBody::Finished{outcome:DatabaseQueryOutcome::Failed,failure:Some(failure),..} if failure.code=="database_consumer_timeout")
    );
    let stopped = Instant::now();
    let target = DatabaseQueryTarget {
        session_id: session.id,
        session_generation: session.generation,
    };
    tokio::time::timeout(Duration::from_secs(7), async {
        loop {
            if manager.get(&session.owner_window, &target).unwrap().status
                == DatabaseSessionStatus::Invalidated
            {
                break;
            }
            assert_eq!(manager.budget.used_bytes(), held);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert!(stopped.elapsed() < Duration::from_secs(7));
    assert_eq!(manager.budget.used_bytes(), 0);
    assert_eq!(manager.budget.build_bytes(), 0);
    assert!(
        manager
            .cancel_query(&session.owner_window, &query.control())
            .is_err()
    );
    manager.close(&session.owner_window, &target).unwrap();
}

fn process_rss_bytes() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok();
    if let Some(status) = status
        && let Some(line) = status.lines().find(|line| line.starts_with("VmRSS:"))
    {
        let kib: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
        return Some(kib * 1024);
    }
    let output = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .ok()?;
    let kib: u64 = String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .ok()?;
    Some(kib * 1024)
}

/// A stop in production is a transport loss, not a cooperative cancel. Every
/// active task must reach a terminal state, sessions/credit/leases must return
/// to zero within the design 10s target, and the memory sample must be reported
/// separately from application byte budgets.
#[tokio::test]
#[ignore = "requires explicit loopback synthetic PostgreSQL; stops real handlers"]
async fn synthetic_server_stop_reclaims_tasks_sequences_and_leases_within_ten_seconds() {
    let port: u16 = std::env::var("DSSH_DATABASE_TEST_PORT")
        .expect("set synthetic PostgreSQL port")
        .parse()
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let repository = ProfileRepository::initialize(directory.path(), "server-stop.sqlite").unwrap();
    let mut config = synthetic_config(port);
    config.read_only = false;
    let profile = repository
        .save_database_config(None, None, &config, None)
        .unwrap();
    let manager = test_manager(repository);
    let mut owners = Vec::new();
    for index in 0..4 {
        let owner = format!("synthetic-stop-{index}");
        let session = manager
            .open(
                &owner,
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
        owners.push((owner, session));
    }
    let mut queries = Vec::new();
    for (_, session) in &owners {
        queries.push(
            capture(
                &manager,
                session,
                "SELECT g, repeat('z',1024) FROM generate_series(1,1000000) g",
            )
            .await,
        );
    }
    let mut backend_pids = Vec::new();
    for (_, session) in &owners {
        let connection = manager.sessions.lock().unwrap()[&session.id]
            .connection
            .as_ref()
            .unwrap()
            .clone();
        let pid = connection
            .as_postgres()
            .client
            .simple_query("SELECT pg_backend_pid()::text")
            .await
            .unwrap()
            .into_iter()
            .find_map(|row| match row {
                tokio_postgres::SimpleQueryMessage::Row(row) => row.get(0).map(str::to_owned),
                _ => None,
            })
            .unwrap();
        backend_pids.push(pid.parse::<u32>().unwrap());
    }
    for query in &mut queries {
        let mut batches = 0;
        while batches < 2 {
            let event = query.next().await;
            if let DatabaseQueryEventBody::Batch {
                result_set_id,
                sequence,
                ..
            } = event.body
            {
                manager
                    .acknowledge(
                        &query.identity.owner_window,
                        &DatabaseBatchAck {
                            query: query.control(),
                            result_set_id,
                            sequence,
                        },
                    )
                    .unwrap();
                batches += 1;
            }
        }
    }
    let before = process_rss_bytes();
    let admin = PostgresConnection::connect(
        {
            let mut config = config.clone();
            config.read_only = false;
            config
        },
        Some(Zeroizing::new("dssh_synthetic".into())),
        None,
        None,
    )
    .await
    .unwrap();
    for pid in &backend_pids {
        admin
            .client
            .batch_execute(&format!("SELECT pg_terminate_backend({pid})"))
            .await
            .unwrap();
    }
    let reclaimed = Instant::now();
    let mut terminals = Vec::new();
    for query in &mut queries {
        terminals.push(query.terminal(&manager, false).await);
    }
    let terminal_elapsed = reclaimed.elapsed();
    assert!(
        terminal_elapsed < Duration::from_secs(10),
        "terminal events took {terminal_elapsed:?}"
    );
    for body in &terminals {
        assert!(
            matches!(
                body,
                DatabaseQueryEventBody::Finished {
                    outcome: DatabaseQueryOutcome::Failed
                        | DatabaseQueryOutcome::Unknown
                        | DatabaseQueryOutcome::Cancelled,
                    ..
                }
            ),
            "a stopped server cannot leave any task running"
        );
    }
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let idle = owners.iter().all(|(owner, _)| {
                manager
                    .diagnostics(owner)
                    .is_ok_and(|diagnostics| diagnostics.owner_active_queries == 0)
            });
            if idle && manager.budget.used_bytes() == 0 && manager.budget.build_bytes() == 0 {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("tasks and credit must be reclaimed within 10s");
    let elapsed = reclaimed.elapsed();
    assert!(elapsed < Duration::from_secs(10));
    for (owner, session) in &owners {
        let diagnostics = manager.diagnostics(owner).unwrap();
        assert_eq!(diagnostics.owner_active_queries, 0);
        assert_eq!(diagnostics.application_in_flight.used_bytes, 0);
        assert_eq!(diagnostics.application_construction.used_bytes, 0);
        assert!(diagnostics.queries.is_empty());
        assert!(diagnostics.metadata.is_empty());
        let target = DatabaseQueryTarget {
            session_id: session.id.clone(),
            session_generation: session.generation.clone(),
        };
        assert!(
            manager
                .execute(
                    owner.clone(),
                    ExecuteDatabaseQueryRequest {
                        target,
                        sql: "SELECT 1".into(),
                    },
                    Arc::new(|_| Ok(())),
                )
                .await
                .is_err(),
            "a lost transport must not accept a successor on the old generation"
        );
        manager.close_owner(owner);
        assert!(manager.list(owner).unwrap().is_empty());
        assert_eq!(manager.diagnostics(owner).unwrap().owner_session_count, 0);
    }
    // The design asks for memory 10s and 30s after the service stops. This is
    // a short-lived sample of the test process only; it is not a WebView tree
    // measurement and cannot prove allocator return.
    tokio::time::sleep(Duration::from_secs(10)).await;
    let after_ten = process_rss_bytes();
    tokio::time::sleep(Duration::from_secs(20)).await;
    let after_thirty = process_rss_bytes();
    eprintln!(
        "server-stop reclaim: elapsed_ms={} rss_before={before:?} rss_10s={after_ten:?} rss_30s={after_thirty:?}",
        elapsed.as_millis()
    );
    drop(admin);
}

/// Unlike `pg_terminate_backend`, a container stop kills the listening process
/// and the port itself. This is the service-stop scenario in the design: new
/// connects fail, existing sessions lose their transport, and every task,
/// subscription and lease must still be reclaimed without an admin helper.
#[tokio::test]
#[ignore = "requires an explicit disposable PostgreSQL container and docker stop"]
async fn synthetic_container_stop_reclaims_tasks_and_rejects_new_connections() {
    let port: u16 = std::env::var("DSSH_DATABASE_STOP_TEST_PORT")
        .expect("set disposable PostgreSQL host port")
        .parse()
        .unwrap();
    let container = std::env::var("DSSH_DATABASE_STOP_TEST_CONTAINER")
        .expect("set the disposable container name to stop");
    let directory = tempfile::tempdir().unwrap();
    let repository =
        ProfileRepository::initialize(directory.path(), "container-stop.sqlite").unwrap();
    let mut config = synthetic_config(port);
    config.read_only = false;
    let profile = repository
        .save_database_config(None, None, &config, None)
        .unwrap();
    let manager = test_manager(repository);
    let session = manager
        .open(
            "synthetic-container-stop",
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
    let mut query = capture(
        &manager,
        &session,
        "SELECT g FROM generate_series(1,1000000) g",
    )
    .await;
    let mut acknowledged = 0;
    while acknowledged < 2 {
        let event = tokio::time::timeout(Duration::from_secs(5), query.events.recv())
            .await
            .expect("first batches must arrive promptly")
            .unwrap();
        if let DatabaseQueryEventBody::Batch {
            result_set_id,
            sequence,
            ..
        } = event.body
        {
            manager
                .acknowledge(
                    &query.identity.owner_window,
                    &DatabaseBatchAck {
                        query: query.control(),
                        result_set_id,
                        sequence,
                    },
                )
                .expect("live consumer acknowledgement must be accepted");
            acknowledged += 1;
        }
    }

    let before = process_rss_bytes();
    let status = std::process::Command::new("docker")
        .args(["stop", "-t", "1", &container])
        .status()
        .expect("docker stop must be runnable");
    assert!(status.success(), "docker stop failed for {container}");
    let stopped = Instant::now();

    // Keep an ordinary UI consumer alive: acknowledge every batch while
    // waiting for the terminal event. This isolates a service stop from the
    // separate 12.4 consumer-death scenario, which exercises the 15s window.
    let terminal = query.terminal(&manager, true).await;
    assert!(
        matches!(
            terminal,
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Failed
                    | DatabaseQueryOutcome::Unknown
                    | DatabaseQueryOutcome::Cancelled,
                ..
            }
        ),
        "a stopped server must publish a conservative terminal event"
    );
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let diagnostics = manager.diagnostics("synthetic-container-stop").unwrap();
            if diagnostics.owner_active_queries == 0
                && manager.budget.used_bytes() == 0
                && manager.budget.build_bytes() == 0
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("tasks, subscriptions and credit must be reclaimed within 10s");
    let reclaimed = stopped.elapsed();
    assert!(
        reclaimed < Duration::from_secs(10),
        "reclaim took {reclaimed:?}"
    );

    let diagnostics = manager.diagnostics("synthetic-container-stop").unwrap();
    assert_eq!(diagnostics.owner_active_queries, 0);
    assert_eq!(diagnostics.application_in_flight.used_bytes, 0);
    assert_eq!(diagnostics.application_construction.used_bytes, 0);
    assert!(diagnostics.queries.is_empty());
    assert!(diagnostics.metadata.is_empty());
    assert_eq!(manager.budget.used_bytes(), 0);
    assert_eq!(manager.budget.build_bytes(), 0);
    assert_eq!(
        manager
            .get(
                &session.owner_window,
                &DatabaseQueryTarget {
                    session_id: session.id.clone(),
                    session_generation: session.generation.clone(),
                },
            )
            .unwrap()
            .status,
        DatabaseSessionStatus::Invalidated,
        "the dead connection must surface as invalidated, not silently ready"
    );

    // No helper admin connection remains: a successor on the old generation and
    // an entirely new session both fail while the service is down.
    assert!(
        manager
            .execute(
                session.owner_window.clone(),
                ExecuteDatabaseQueryRequest {
                    target: DatabaseQueryTarget {
                        session_id: session.id.clone(),
                        session_generation: session.generation.clone(),
                    },
                    sql: "SELECT 1".into(),
                },
                Arc::new(|_| Ok(())),
            )
            .await
            .is_err()
    );
    assert!(
        manager
            .open(
                "synthetic-container-stop",
                OpenDatabaseSessionRequest {
                    database: None,
                    source_session: None,
                    profile_id: profile.id,
                    expected_revision: profile.revision,
                    password: Some(Zeroizing::new("dssh_synthetic".into())),
                },
            )
            .await
            .is_err(),
        "opening a new session must fail while the server is stopped"
    );

    tokio::time::sleep(Duration::from_secs(10)).await;
    let after_ten = process_rss_bytes();
    tokio::time::sleep(Duration::from_secs(20)).await;
    let after_thirty = process_rss_bytes();
    eprintln!(
        "container-stop reclaim: elapsed_ms={} rss_before={before:?} rss_10s={after_ten:?} rss_30s={after_thirty:?}",
        reclaimed.as_millis()
    );
    manager.close_owner("synthetic-container-stop");
}

#[tokio::test]
#[ignore = "requires explicit loopback synthetic PostgreSQL and a real slow TCP proxy"]
async fn synthetic_slow_link_keeps_cancel_handoff_and_disconnect_isolated() {
    let port: u16 = std::env::var("DSSH_DATABASE_TEST_PORT")
        .expect("set synthetic PostgreSQL port")
        .parse()
        .unwrap();
    let link = SlowLink::start(port, Duration::from_millis(100), 128 * 1024).await;
    let directory = tempfile::tempdir().unwrap();
    let repository = ProfileRepository::initialize(directory.path(), "slow-link.sqlite").unwrap();
    let mut config = synthetic_config(link.port);
    config.read_only = false;
    let profile = repository
        .save_database_config(None, None, &config, None)
        .unwrap();
    let manager = test_manager(repository);
    let session = manager
        .open(
            "synthetic-slow-window",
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
    let target = DatabaseQueryTarget {
        session_id: session.id.clone(),
        session_generation: session.generation.clone(),
    };

    // A frozen handoff is an ownership decision, not a UI poll: no new query
    // may start on the slow route while the target is deciding.
    let prepared = manager
        .prepare_session_handoff("synthetic-slow-window", &target, "detached-slow-window")
        .unwrap();
    let frozen = manager
        .execute(
            session.owner_window.clone(),
            ExecuteDatabaseQueryRequest {
                target: target.clone(),
                sql: "SELECT 1".into(),
            },
            Arc::new(|_| Ok(())),
        )
        .await
        .unwrap_err();
    assert_eq!(frozen.code, "database_handoff_pending");
    manager
        .abort_session_handoff("synthetic-slow-window", &prepared.id)
        .unwrap();

    // Cancellation over the slow route must reach a real terminal state; a
    // queued cancel or a dropped consumer cannot resurrect the SQL.
    let mut query = capture(
        &manager,
        &session,
        "SELECT g, repeat('x',1024) FROM generate_series(1,1000000) g",
    )
    .await;
    let _ = query.next().await;
    assert!(
        manager
            .cancel_query(&session.owner_window, &query.control())
            .unwrap()
    );
    let terminal = query.terminal(&manager, true).await;
    assert!(
        matches!(
            terminal,
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Cancelled | DatabaseQueryOutcome::Unknown,
                ..
            }
        ),
        "slow-link cancellation must be terminal, never left running"
    );

    // The slow cleanup may have isolated the first generation. A new user
    // session is allowed to connect before the link disappears; it must not
    // inherit the previous task or its result.
    let session = manager
        .open(
            "synthetic-slow-window",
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
    let target = DatabaseQueryTarget {
        session_id: session.id.clone(),
        session_generation: session.generation.clone(),
    };
    let mut lost = capture(
        &manager,
        &session,
        "SELECT g, repeat('y',1024) FROM generate_series(1,1000000) g",
    )
    .await;
    // Removing the link destroys every proxied socket, including the
    // cancellation route; the active task must still report a terminal state.
    link.cut().await;
    let lost_terminal = lost.terminal(&manager, false).await;
    assert!(
        matches!(
            lost_terminal,
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Failed
                    | DatabaseQueryOutcome::Unknown
                    | DatabaseQueryOutcome::Cancelled,
                ..
            }
        ),
        "disconnect must not leave the task active"
    );
    let retry = manager
        .execute(
            session.owner_window.clone(),
            ExecuteDatabaseQueryRequest {
                target: target.clone(),
                sql: "SELECT 2".into(),
            },
            Arc::new(|_| Ok(())),
        )
        .await;
    assert!(
        retry.is_err(),
        "a lost transport cannot accept a successor on the same generation"
    );
    assert_eq!(manager.budget.used_bytes(), 0);
    assert_eq!(manager.budget.build_bytes(), 0);
    manager.close_owner("synthetic-slow-window");
    assert!(manager.list("synthetic-slow-window").unwrap().is_empty());
    assert_eq!(
        manager
            .diagnostics("synthetic-slow-window")
            .unwrap()
            .owner_session_count,
        0
    );
    link.stop().await;
}
