use super::sqlite_tests::{open, setup};
use super::*;
use crate::models::database::{DatabasePasswordUpdate, SaveDatabaseProfileRequest};
use std::time::Duration;

fn target(session: &DatabaseSession) -> DatabaseQueryTarget {
    DatabaseQueryTarget {
        session_id: session.id.clone(),
        session_generation: session.generation.clone(),
    }
}

#[tokio::test]
async fn handoff_is_bound_to_target_and_commits_once() {
    let (_dir, _repo, profile, manager) = setup();
    let session = open(&manager, &profile, "window-a").await;
    let query = target(&session);
    let prepared = manager
        .prepare_session_handoff("window-a", &query, "detached-database-1")
        .unwrap();
    assert_eq!(prepared.target_window, "detached-database-1");
    assert!(
        manager
            .claim_session_handoff("other", &prepared.id)
            .is_err()
    );
    manager
        .claim_session_handoff("detached-database-1", &prepared.id)
        .unwrap();
    let moved = manager
        .commit_session_handoff("detached-database-1", &prepared.id)
        .unwrap();
    assert_ne!(moved.generation, session.generation);
    assert_eq!(moved.owner_window, "detached-database-1");
    assert!(manager.get("window-a", &query).is_err());
    assert!(
        manager
            .get(
                "detached-database-1",
                &DatabaseQueryTarget {
                    session_id: moved.id.clone(),
                    session_generation: moved.generation.clone()
                }
            )
            .is_ok()
    );
    // Old-source control identity must be rejected immediately after commit.
    let old_control = super::execution_tests::execute(&manager, &session, "SELECT 1", None)
        .await
        .unwrap_err();
    assert_eq!(old_control.code, "database_session_changed");
    assert!(
        manager
            .commit_session_handoff("detached-database-1", &prepared.id)
            .is_err(),
        "a committed token must not be reusable"
    );
}

#[tokio::test]
async fn handoff_requires_idle_transaction_and_running_query() {
    let (_dir, _repo, profile, manager) = setup();
    let session = open(&manager, &profile, "window-a").await;
    let query = target(&session);
    {
        let mut sessions = manager.sessions.lock().unwrap();
        let entry = sessions.get_mut(&session.id).unwrap();
        entry.info.status = DatabaseSessionStatus::Running;
    }
    let busy = manager
        .prepare_session_handoff("window-a", &query, "detached-database-1")
        .unwrap_err();
    assert_eq!(busy.code, "database_handoff_busy");
    {
        let mut sessions = manager.sessions.lock().unwrap();
        let entry = sessions.get_mut(&session.id).unwrap();
        entry.info.status = DatabaseSessionStatus::Ready;
    }
    let prepared = manager
        .prepare_session_handoff("window-a", &query, "detached-database-1")
        .unwrap();
    manager
        .abort_session_handoff("window-a", &prepared.id)
        .unwrap();
    // Aborted tokens cannot be claimed or committed.
    assert!(
        manager
            .claim_session_handoff("detached-database-1", &prepared.id)
            .is_err()
    );
}

#[tokio::test]
async fn stale_source_generation_cannot_be_revived_after_commit() {
    let (_dir, _repo, profile, manager) = setup();
    let session = open(&manager, &profile, "window-a").await;
    let query = target(&session);
    let prepared = manager
        .prepare_session_handoff("window-a", &query, "detached-database-1")
        .unwrap();
    manager
        .claim_session_handoff("detached-database-1", &prepared.id)
        .unwrap();
    manager
        .commit_session_handoff("detached-database-1", &prepared.id)
        .unwrap();
    assert!(
        manager
            .abort_session_handoff("window-a", &prepared.id)
            .is_err()
    );
    assert!(manager.get("window-a", &query).is_err());
}

#[tokio::test]
async fn a_prepared_handoff_freezes_new_queries_and_abort_releases_them() {
    let (_dir, _repo, profile, manager) = setup();
    let session = open(&manager, &profile, "window-a").await;
    let query = target(&session);
    let prepared = manager
        .prepare_session_handoff("window-a", &query, "detached-database-1")
        .unwrap();
    let busy = manager.close("window-a", &query).unwrap_err();
    assert_eq!(busy.code, "database_handoff_pending");
    let rejected = super::execution_tests::execute(&manager, &session, "SELECT 1", None)
        .await
        .unwrap_err();
    assert_eq!(rejected.code, "database_handoff_pending");
    // Recovery is explicit: aborting the token restores the source generation.
    manager
        .abort_session_handoff("window-a", &prepared.id)
        .unwrap();
    manager.close("window-a", &query).unwrap();
}

#[tokio::test]
async fn handoff_target_is_single_use_and_source_close_clears_the_pending_freeze() {
    let (_dir, _repo, profile, manager) = setup();
    let session = open(&manager, &profile, "window-a").await;
    let query = target(&session);
    let prepared = manager
        .prepare_session_handoff("window-a", &query, "detached-database-1")
        .unwrap();
    assert!(
        manager
            .prepare_session_handoff("window-a", &query, "detached-database-2")
            .is_err()
    );
    manager.clear_owner_handoffs("detached-database-1");
    assert!(
        manager
            .claim_session_handoff("detached-database-1", &prepared.id)
            .is_err()
    );
    // The source did not lose ownership when a target disappeared.
    assert!(manager.get("window-a", &query).is_ok());
}

#[tokio::test]
async fn running_task_and_open_transaction_block_handoff_and_close_keeps_other_windows() {
    let (_dir, repository, profile, manager) = setup();
    let session = open(&manager, &profile, "window-a").await;
    let query = target(&session);

    // A running query owns the session; handoff must not freeze or steal it.
    let running = tokio::spawn({
        let manager = manager.clone();
        let session = session.clone();
        async move { super::execution_tests::execute(&manager, &session, "SELECT 42", None).await }
    });
    tokio::time::sleep(Duration::from_millis(1)).await;

    // Set Running deterministically to assert the rejection; the synthetic
    // query itself may finish before this check without changing the contract.
    {
        let mut sessions = manager.sessions.lock().unwrap();
        sessions.get_mut(&session.id).unwrap().info.status = DatabaseSessionStatus::Running;
    }
    let handoff = manager
        .prepare_session_handoff("window-a", &query, "detached-database-1")
        .unwrap_err();
    assert_eq!(handoff.code, "database_handoff_busy");
    let busy = manager.close("window-a", &query).unwrap_err();
    assert_eq!(busy.code, "database_session_busy");
    let _ = running.await.unwrap();
    {
        let mut sessions = manager.sessions.lock().unwrap();
        sessions.get_mut(&session.id).unwrap().info.status = DatabaseSessionStatus::Ready;
    }

    super::execution_tests::execute(&manager, &session, "BEGIN", None)
        .await
        .unwrap();
    let blocked = manager
        .prepare_session_handoff("window-a", &query, "detached-database-1")
        .unwrap_err();
    assert_eq!(blocked.code, "database_handoff_transaction");
    let busy = manager.close("window-a", &query).unwrap_err();
    assert_eq!(busy.code, "database_session_busy");
    super::execution_tests::execute(&manager, &session, "ROLLBACK", None)
        .await
        .unwrap();

    // A second window owns an independent session. Destroying window-a must
    // release only its own session; window-b keeps working and its connection
    // is not recycled into window-a's identity.
    let other = open(&manager, &profile, "window-b").await;
    manager.close_owner("window-a");
    assert!(manager.get("window-a", &query).is_err());
    assert!(manager.get("window-b", &target(&other)).is_ok());
    super::execution_tests::execute(&manager, &other, "SELECT 7", None)
        .await
        .unwrap();

    // Handoff tokens belonging to the destroyed window are dropped and the
    // target can never claim them afterwards.
    let third = open(&manager, &profile, "window-c").await;
    let pending = manager
        .prepare_session_handoff(
            "window-c",
            &DatabaseQueryTarget {
                session_id: third.id.clone(),
                session_generation: third.generation.clone(),
            },
            "detached-database-2",
        )
        .unwrap();
    manager.close_owner("detached-database-2");
    assert!(
        manager
            .claim_session_handoff("detached-database-2", &pending.id)
            .is_err()
    );
    assert!(manager.get("window-c", &target(&third)).is_ok());

    // Saved connections are untouched by window destruction.
    let profiles = repository.list_database_profiles().unwrap();
    assert!(profiles.iter().any(|item| item.id == profile.id));
    let duplicate = manager
        .profiles
        .save(SaveDatabaseProfileRequest {
            id: None,
            expected_revision: None,
            config: profile.config.clone(),
            password: DatabasePasswordUpdate::Clear {},
        })
        .unwrap();
    assert_ne!(duplicate.profile.id, profile.id);
}

#[tokio::test]
async fn snapshot_is_target_only_and_required_before_commit() {
    let (_dir, _repo, profile, manager) = setup();
    let session = open(&manager, &profile, "window-a").await;
    assert!(
        manager
            .prepare_session_handoff_snapshot(
                "window-a",
                &target(&session),
                "target",
                "x".repeat(6 * 1024 * 1024 + 1)
            )
            .is_err()
    );
    let prepared = manager
        .prepare_session_handoff_snapshot(
            "window-a",
            &target(&session),
            "target",
            "synthetic draft and packed result".into(),
        )
        .unwrap();
    assert!(
        manager
            .session_handoff_snapshot("target", &prepared.id)
            .is_err()
    );
    manager
        .claim_session_handoff("target", &prepared.id)
        .unwrap();
    assert!(
        manager
            .session_handoff_snapshot("window-a", &prepared.id)
            .is_err()
    );
    assert!(
        manager
            .commit_session_handoff("target", &prepared.id)
            .is_err()
    );
    assert_eq!(
        manager
            .session_handoff_snapshot("target", &prepared.id)
            .unwrap(),
        "synthetic draft and packed result"
    );
    manager
        .commit_session_handoff("target", &prepared.id)
        .unwrap();
    assert!(
        manager
            .session_handoff_snapshot("target", &prepared.id)
            .is_err()
    );
}

#[tokio::test]
async fn snapshot_global_budget_rejects_without_freezing_the_failed_source() {
    let (_dir, _repo, profile, manager) = setup();
    let first = open(&manager, &profile, "window-a").await;
    let second = open(&manager, &profile, "window-b").await;
    let third = open(&manager, &profile, "window-c").await;
    let a = manager
        .prepare_session_handoff_snapshot(
            "window-a",
            &target(&first),
            "target-a",
            "x".repeat(6 * 1024 * 1024),
        )
        .unwrap();
    let b = manager
        .prepare_session_handoff_snapshot(
            "window-b",
            &target(&second),
            "target-b",
            "x".repeat(6 * 1024 * 1024),
        )
        .unwrap();
    let rejected = manager
        .prepare_session_handoff_snapshot(
            "window-c",
            &target(&third),
            "target-c",
            "x".repeat(6 * 1024 * 1024),
        )
        .unwrap_err();
    assert_eq!(rejected.code, "database_handoff_snapshot");
    super::execution_tests::execute(&manager, &third, "SELECT 1", None)
        .await
        .unwrap();
    manager.abort_session_handoff("window-a", &a.id).unwrap();
    manager.abort_session_handoff("window-b", &b.id).unwrap();
    let retry = manager
        .prepare_session_handoff_snapshot("window-c", &target(&third), "target-c", "small".into())
        .unwrap();
    manager
        .abort_session_handoff("window-c", &retry.id)
        .unwrap();
}
