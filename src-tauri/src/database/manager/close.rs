use super::*;
use crate::storage::database_history::DatabaseAuditAction;
use std::time::Duration;

/// A dropped IPC future cannot strand a physical session in a reusable state.
struct ClosingGuard {
    sessions: Arc<Mutex<HashMap<String, Entry>>>,
    target: DatabaseQueryTarget,
    owner: String,
    committed: bool,
}
impl Drop for ClosingGuard {
    fn drop(&mut self) {
        if !self.committed
            && let Ok(mut sessions) = self.sessions.lock()
            && sessions.get(&self.target.session_id).is_some_and(|entry| {
                owns(&entry.info, &self.owner, &self.target.session_generation)
            })
        {
            sessions.remove(&self.target.session_id);
        }
    }
}

impl DatabaseManager {
    pub async fn rollback_and_close(
        &self,
        owner: &str,
        target: DatabaseQueryTarget,
    ) -> AppResult<DatabaseRollbackCloseResult> {
        let (connection, profile, production) = {
            let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
            let entry = sessions
                .get_mut(&target.session_id)
                .filter(|entry| owns(&entry.info, owner, &target.session_generation))
                .ok_or_else(changed)?;
            if entry.handoff.is_some() {
                return Err(AppError::new(
                    "database_handoff_pending",
                    "数据库标签正在等待移窗交接；请稍候或取消移窗后再处理事务。",
                ));
            }
            if entry.active.is_some() || entry.info.status != DatabaseSessionStatus::Ready {
                return Err(AppError::new(
                    "database_session_busy",
                    "请先停止当前任务，再处理事务。",
                ));
            }
            let connection = entry
                .connection
                .as_ref()
                .filter(|connection| !connection.is_closed())
                .ok_or_else(changed)?
                .clone();
            entry.info.status = DatabaseSessionStatus::Running;
            let production = entry.gate.as_mut().is_some_and(|gate| {
                let production = gate.production();
                gate.relock();
                production
            });
            (connection, entry.info.profile_id.clone(), production)
        };
        let mut guard = ClosingGuard {
            sessions: self.sessions.clone(),
            target: target.clone(),
            owner: owner.into(),
            committed: false,
        };
        // This literal ROLLBACK is the cleanup-only path: no caller SQL, COMMIT,
        // reconnect or replay can enter it. Audit availability cannot block rollback.
        let rollback_confirmed = matches!(
            tokio::time::timeout(Duration::from_secs(15), connection.rollback()).await,
            Ok(Ok(()))
        ) && connection.transaction_state()
            == DatabaseTransactionState::Idle;
        {
            let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
            if sessions
                .get(&target.session_id)
                .is_some_and(|entry| owns(&entry.info, owner, &target.session_generation))
            {
                sessions.remove(&target.session_id);
            }
        }
        guard.committed = true;
        drop(connection);
        let audit_incomplete = if production {
            let repo = self.repository.clone();
            background(move || {
                repo.record_database_audit(
                    &profile,
                    DatabaseAuditAction::Rollback,
                    if rollback_confirmed {
                        DatabaseQueryOutcome::Done
                    } else {
                        DatabaseQueryOutcome::Unknown
                    },
                    1,
                )
            })
            .await
            .is_err()
        } else {
            false
        };
        if audit_incomplete {
            self.audit_warning
                .store(true, std::sync::atomic::Ordering::Release);
        }
        Ok(DatabaseRollbackCloseResult {
            rollback_confirmed,
            audit_incomplete,
        })
    }
}
