use super::sqlite_tests::{open, setup};
use super::*;
use crate::models::database::{DatabaseUnlockScope, SaveDatabaseProfileRequest};
use std::time::Duration;

fn target(session: &DatabaseSession) -> DatabaseQueryTarget {
    DatabaseQueryTarget {
        session_id: session.id.clone(),
        session_generation: session.generation.clone(),
    }
}

#[tokio::test]
async fn system_suspend_invalidates_every_session_without_replaying_or_touching_profiles() {
    let (_directory, repository, profile, manager) = setup(true);
    let first = open(&manager, &profile, "window-a").await;
    let second = open(&manager, &profile, "window-b").await;
    let third = open(&manager, &profile, "window-c").await;
    let begin =
        super::production_tests::approve(&manager, &first, "BEGIN", DatabaseUnlockScope::Once {})
            .await;
    super::production_tests::execute(&manager, &first, "BEGIN", Some(begin))
        .await
        .unwrap();
    let approval = super::production_tests::approve(
        &manager,
        &second,
        "UPDATE sample SET value='never-replayed'",
        DatabaseUnlockScope::Timed { seconds: 60 },
    )
    .await;
    assert!(!approval.is_empty());
    let pending = manager
        .prepare_session_handoff("window-c", &target(&third), "detached-suspend")
        .unwrap();
    let frozen = manager
        .execute(
            third.owner_window.clone(),
            ExecuteDatabaseQueryRequest {
                target: target(&third),
                sql: "SELECT 1".into(),
                approval_id: None,
            },
            Arc::new(|_| Ok(())),
        )
        .await
        .unwrap_err();
    assert_eq!(frozen.code, "database_handoff_pending");

    assert_eq!(manager.suspend_all(), 3);
    for session in [&first, &second, &third] {
        let info = manager
            .get(&session.owner_window, &target(session))
            .unwrap();
        assert_eq!(info.status, DatabaseSessionStatus::Invalidated);
        assert_eq!(info.transaction_state, DatabaseTransactionState::Unknown);
        assert!(info.production_locked);
        assert!(
            manager
                .execute(
                    session.owner_window.clone(),
                    ExecuteDatabaseQueryRequest {
                        target: target(session),
                        sql: "SELECT 1".into(),
                        approval_id: None,
                    },
                    Arc::new(|_| Ok(())),
                )
                .await
                .is_err(),
            "an invalidated generation must not accept SQL after resume"
        );
    }
    assert!(
        manager
            .claim_session_handoff("detached-suspend", &pending.id)
            .is_err(),
        "a pending handoff cannot be replayed after resume"
    );
    assert!(
        manager
            .confirm_approval(
                "window-b",
                ConfirmDatabaseApprovalRequest {
                    target: target(&second),
                    approval_id: approval,
                    connection_name: profile.config.name.clone(),
                    scope: DatabaseUnlockScope::Once {},
                }
            )
            .await
            .is_err(),
        "an approval prepared before suspend cannot be consumed after resume"
    );
    // Session rows remain visible as invalidated, but no physical connection,
    // active task, catalog password or idle budget remains.
    assert_eq!(
        manager.list("window-a").unwrap()[0].status,
        DatabaseSessionStatus::Invalidated
    );
    assert_eq!(
        manager
            .diagnostics("window-b")
            .unwrap()
            .owner_active_queries,
        0
    );
    assert!(manager.sessions.lock().unwrap().values().all(|entry| {
        entry.connection.is_none() && entry.active.is_none() && entry.catalog_password.is_none()
    }));
    assert_eq!(manager.budget.used_bytes(), 0);
    assert_eq!(manager.budget.build_bytes(), 0);

    // Resuming does not alter saved configurations, credentials or revisions.
    let repository_profiles = repository.list_database_profiles().unwrap();
    assert_eq!(repository_profiles.len(), 1);
    assert_eq!(repository_profiles[0].revision, profile.revision);
    assert!(repository.get_database_profile(&profile.id).is_ok());
    let reopened = manager
        .open(
            "window-a",
            OpenDatabaseSessionRequest {
                profile_id: profile.id.clone(),
                expected_revision: profile.revision.clone(),
                password: None,
            },
        )
        .await
        .unwrap();
    // Admission prunes only the reopened owner's invalidated row. The other
    // windows still expose their invalidated rows, plus the new live session.
    assert_eq!(manager.suspend_all(), 3);
    assert_eq!(
        manager
            .get(&reopened.owner_window, &target(&reopened))
            .unwrap()
            .status,
        DatabaseSessionStatus::Invalidated
    );
    assert_eq!(
        repository.list_database_profiles().unwrap()[0].revision,
        profile.revision
    );
    let duplicate = manager
        .profiles
        .save(SaveDatabaseProfileRequest {
            id: None,
            expected_revision: None,
            config: profile.config.clone(),
            password: crate::models::database::DatabasePasswordUpdate::Clear {},
        })
        .unwrap();
    assert_ne!(duplicate.profile.id, profile.id);
}

#[tokio::test]
async fn system_suspend_cancels_active_queries_and_exports_and_reports_unknown_results() {
    let (_directory, _repository, profile, manager) = setup(false);
    let session = open(&manager, &profile, "sleep-owner").await;
    let connection = manager.sessions.lock().unwrap()[&session.id]
        .connection
        .as_ref()
        .unwrap()
        .clone();
    let events = Arc::new(Mutex::new(Vec::new()));
    let captured = events.clone();
    let finished = Arc::new(tokio::sync::Notify::new());
    let notified = finished.clone();
    let query = manager
        .execute(
            session.owner_window.clone(),
            ExecuteDatabaseQueryRequest {
                target: target(&session),
                sql: "WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM seq WHERE x<1000000000) SELECT sum(x) FROM seq".into(),
                approval_id: None,
            },
            Arc::new(move |event| {
                if matches!(event.body, DatabaseQueryEventBody::Finished { .. }) {
                    notified.notify_one();
                }
                captured.lock().unwrap().push(event);
                Ok(())
            }),
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        while connection.as_sqlite().work_units() == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();

    let export_path = _directory.path().join("suspended.jsonl");
    let export = manager
        .begin_export("sleep-owner", export_path.to_str().unwrap(), false)
        .unwrap();
    manager
        .append_export("sleep-owner", &export, b"partial")
        .unwrap();
    let full = manager
        .start_full_export(
            "sleep-owner",
            StartDatabaseExportRequest {
                target: target(&session),
                sql: "SELECT 1".into(),
                format: DatabaseExportFormat::Csv,
                path: _directory
                    .path()
                    .join("suspended-full.csv")
                    .to_string_lossy()
                    .into_owned(),
                overwrite: false,
            },
        )
        .await
        .unwrap();

    assert_eq!(manager.suspend_all(), 1);
    assert!(
        tokio::time::timeout(Duration::from_secs(5), finished.notified())
            .await
            .is_ok(),
        "active query must publish a terminal event on resume"
    );
    assert!(
        events.lock().unwrap().iter().any(|event| matches!(
            &event.body,
            DatabaseQueryEventBody::Finished {
                outcome: DatabaseQueryOutcome::Unknown,
                transaction_state: DatabaseTransactionState::Unknown,
                failure: Some(failure),
                ..
            } if failure.code == "database_system_suspended"
        )),
        "resume must report unknown, never success or automatic replay"
    );
    assert!(
        manager
            .append_export("sleep-owner", &export, b"late")
            .is_err()
    );
    assert!(!export_path.exists());
    assert_eq!(
        manager
            .full_export_status("sleep-owner", &full.id)
            .unwrap_err()
            .code,
        "database_export_missing"
    );
    assert_eq!(manager.budget.used_bytes(), 0);
    assert_eq!(manager.budget.build_bytes(), 0);
    assert!(
        manager
            .sessions
            .lock()
            .unwrap()
            .get(&session.id)
            .unwrap()
            .connection
            .is_none()
    );
    let info = manager
        .get(&session.owner_window, &target(&session))
        .unwrap();
    assert_eq!(info.status, DatabaseSessionStatus::Invalidated);
    assert_eq!(info.transaction_state, DatabaseTransactionState::Unknown);
    assert!(query.session_generation == session.generation);
}
