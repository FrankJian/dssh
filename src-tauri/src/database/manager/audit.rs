use super::*;
use crate::{database::approvals::ExecutionPolicy, storage::database_history::DatabaseAuditAction};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

/// If a window/configuration aborts the worker, persist a conservative terminal
/// record without keeping its session, SQL, channel or transport alive.
pub(super) struct ProductionAudit {
    repository: ProfileRepository,
    profile: String,
    policy: ExecutionPolicy,
    recorded: AtomicBool,
    warning: Arc<AtomicBool>,
    outcome: AtomicU8,
}
impl ProductionAudit {
    pub(super) fn new(
        repository: ProfileRepository,
        profile: String,
        policy: ExecutionPolicy,
        warning: Arc<AtomicBool>,
    ) -> Self {
        Self {
            repository,
            profile,
            policy,
            recorded: AtomicBool::new(false),
            warning,
            outcome: AtomicU8::new(0),
        }
    }
    pub(super) async fn sent(&self) -> AppResult<()> {
        let repo = self.repository.clone();
        let profile = self.profile.clone();
        let policy = self.policy.clone();
        background(move || {
            repo.record_database_operation(
                &profile,
                DatabaseAuditAction::Sent,
                DatabaseQueryOutcome::Unknown,
                policy.statement_count,
                policy.scope,
                policy.operation.as_deref(),
            )
        })
        .await
    }
    pub(super) async fn finish(&self, outcome: DatabaseQueryOutcome) -> AppResult<()> {
        self.outcome.store(
            match outcome {
                DatabaseQueryOutcome::Unknown => 0,
                DatabaseQueryOutcome::Done => 1,
                DatabaseQueryOutcome::Failed => 2,
                DatabaseQueryOutcome::Cancelled => 3,
            },
            Ordering::Release,
        );
        let repo = self.repository.clone();
        let profile = self.profile.clone();
        let policy = self.policy.clone();
        let result = background(move || {
            repo.record_database_operation(
                &profile,
                if policy.rollback {
                    DatabaseAuditAction::Rollback
                } else {
                    DatabaseAuditAction::Finished
                },
                outcome,
                policy.statement_count,
                policy.scope,
                policy.operation.as_deref(),
            )
        })
        .await;
        self.recorded.store(true, Ordering::Release);
        result
    }
}
impl Drop for ProductionAudit {
    fn drop(&mut self) {
        if self.recorded.load(Ordering::Acquire) {
            return;
        }
        let repo = self.repository.clone();
        let profile = self.profile.clone();
        let policy = self.policy.clone();
        let warning = self.warning.clone();
        let outcome = match self.outcome.load(Ordering::Acquire) {
            1 => DatabaseQueryOutcome::Done,
            2 => DatabaseQueryOutcome::Failed,
            3 => DatabaseQueryOutcome::Cancelled,
            _ => DatabaseQueryOutcome::Unknown,
        };
        tauri::async_runtime::spawn_blocking(move || {
            if repo
                .record_database_operation(
                    &profile,
                    if policy.rollback {
                        DatabaseAuditAction::Rollback
                    } else {
                        DatabaseAuditAction::Finished
                    },
                    outcome,
                    policy.statement_count,
                    policy.scope,
                    policy.operation.as_deref(),
                )
                .is_err()
            {
                warning.store(true, Ordering::Release);
            }
        });
    }
}
