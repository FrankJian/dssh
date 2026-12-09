use super::*;
use crate::{
    database::safety::{SqlIntent, classify},
    storage::database_history::DatabaseAuditAction,
};
use std::{sync::atomic::Ordering, time::Duration};

struct ContextGuard<'a> {
    manager: &'a DatabaseManager,
    owner: &'a str,
    target: DatabaseQueryTarget,
    committed: bool,
}
impl Drop for ContextGuard<'_> {
    fn drop(&mut self) {
        if !self.committed
            && let Ok(mut sessions) = self.manager.sessions.lock()
            && let Some(entry) = sessions
                .get_mut(&self.target.session_id)
                .filter(|entry| owns(&entry.info, self.owner, &self.target.session_generation))
        {
            self.manager.record_revocation(entry);
            sessions.remove(&self.target.session_id);
        }
    }
}
impl DatabaseManager {
    pub async fn prepare_approval(
        &self,
        owner: &str,
        request: PrepareDatabaseApprovalRequest,
    ) -> AppResult<Option<DatabaseProductionApproval>> {
        let engine = self.engine(owner, &request.target)?;
        let sql = request.sql;
        let (sql, classification) = background(move || {
            let c = classify(engine, &sql)?;
            Ok((sql, c))
        })
        .await?;
        let connection = {
            let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
            let entry = idle_entry(&mut sessions, owner, &request.target)?;
            if entry.handoff.is_some() {
                return Err(AppError::new(
                    "database_handoff_pending",
                    "数据库标签正在等待移窗交接；请稍候或取消移窗后再申请审批。",
                ));
            }
            entry.gate.as_mut().ok_or_else(changed)?.clear_pending();
            if classification.intent == SqlIntent::Rollback {
                return Ok(None);
            }
            if entry.connection.as_ref().is_some_and(|connection| {
                connection.transaction_state() == DatabaseTransactionState::Failed
            }) {
                return Err(AppError::new(
                    "database_transaction_failed",
                    "当前事务已失败，请先执行 ROLLBACK。",
                ));
            }
            let connection = entry.connection.as_ref().ok_or_else(changed)?.clone();
            entry.info.status = DatabaseSessionStatus::Running;
            connection
        };
        let mut guard = ContextGuard {
            manager: self,
            owner,
            target: request.target.clone(),
            committed: false,
        };
        let context = tokio::time::timeout(Duration::from_secs(15), connection.execution_context())
            .await
            .map_err(|_| {
                AppError::new(
                    "database_context_timeout",
                    "无法确认实际会话上下文，已隔离连接，请重新连接。",
                )
            })?
            .map_err(|_| {
                AppError::new(
                    "database_context_unverified",
                    "无法确认实际会话上下文，会话已隔离，请重新连接。",
                )
            })?;
        let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = sessions
            .get_mut(&request.target.session_id)
            .filter(|entry| owns(&entry.info, owner, &request.target.session_generation))
            .ok_or_else(changed)?;
        let gate = entry.gate.as_mut().ok_or_else(changed)?;
        if gate.update_context(context) {
            self.record_relock(entry.info.profile_id.clone());
        }
        let result = if gate.requires_approval(&classification) {
            gate.prepare(sql, &classification, Instant::now()).map(Some)
        } else {
            Ok(None)
        };
        entry.info.status = DatabaseSessionStatus::Ready;
        guard.committed = true;
        result
    }

    pub async fn confirm_approval(
        &self,
        owner: &str,
        request: ConfirmDatabaseApprovalRequest,
    ) -> AppResult<()> {
        let (ticket, profile, revision) = {
            let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
            let entry = idle_entry(&mut sessions, owner, &request.target)?;
            if entry.handoff.is_some() {
                return Err(AppError::new(
                    "database_handoff_pending",
                    "数据库标签正在等待移窗交接；请稍候或取消移窗后再确认审批。",
                ));
            }
            let gate = entry.gate.as_mut().ok_or_else(changed)?;
            let ticket = gate.start_confirmation(
                &request.approval_id,
                &request.connection_name,
                request.scope,
                Instant::now(),
            )?;
            (
                ticket,
                gate.binding().profile.clone(),
                gate.binding().revision.clone(),
            )
        };
        let repo = self.repository.clone();
        let audit_profile = profile.clone();
        let scope = ticket.scope;
        let count = ticket.statement_count;
        let operation = ticket.operation.clone();
        let unlock = ticket.unlock;
        let recorded = background(move || {
            if repo.get_database_profile(&audit_profile)?.revision != revision {
                return Err(changed());
            }
            repo.record_database_authorization(&audit_profile, scope, count, &operation, unlock)
        })
        .await;
        let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = idle_entry(&mut sessions, owner, &request.target)?;
        if entry.handoff.is_some() {
            return Err(AppError::new(
                "database_handoff_pending",
                "数据库标签正在等待移窗交接；请稍候或取消移窗后再确认审批。",
            ));
        }
        let gate = entry.gate.as_mut().ok_or_else(changed)?;
        if recorded.is_err() {
            gate.relock();
            gate.audit_incomplete = true;
            return recorded;
        }
        gate.finish_confirmation(ticket, Instant::now())
    }
    pub fn discard_approval(
        &self,
        owner: &str,
        target: &DatabaseQueryTarget,
        id: &str,
    ) -> AppResult<()> {
        let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = sessions
            .get_mut(&target.session_id)
            .filter(|e| owns(&e.info, owner, &target.session_generation))
            .ok_or_else(changed)?;
        entry.gate.as_mut().ok_or_else(changed)?.discard(id);
        Ok(())
    }
    pub fn production_status(
        &self,
        owner: &str,
        target: &DatabaseQueryTarget,
    ) -> AppResult<DatabaseProductionStatus> {
        let sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = sessions
            .get(&target.session_id)
            .filter(|e| owns(&e.info, owner, &target.session_generation))
            .ok_or_else(changed)?;
        let mut status = entry
            .gate
            .as_ref()
            .ok_or_else(changed)?
            .status(Instant::now());
        if entry.connection.as_ref().is_none_or(|c| c.is_closed()) {
            status.locked = status.production;
            status.remaining_seconds = None;
        }
        status.audit_incomplete |= self.audit_warning.load(Ordering::Acquire);
        Ok(status)
    }
    pub async fn relock(&self, owner: &str, target: &DatabaseQueryTarget) -> AppResult<()> {
        let profile = {
            let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
            let entry = sessions
                .get_mut(&target.session_id)
                .filter(|e| owns(&e.info, owner, &target.session_generation))
                .ok_or_else(changed)?;
            entry.gate.as_mut().ok_or_else(changed)?.relock();
            entry.info.production_locked = true;
            entry.info.profile_id.clone()
        };
        let repo = self.repository.clone();
        let result = background(move || {
            repo.record_database_audit(
                &profile,
                DatabaseAuditAction::Relocked,
                DatabaseQueryOutcome::Done,
                0,
            )
        })
        .await;
        if result.is_err() {
            self.mark_audit_incomplete(&target.session_id);
        }
        result
    }
    pub fn relock_all(&self) {
        let profiles = if let Ok(mut sessions) = self.sessions.lock() {
            sessions
                .values_mut()
                .filter_map(|entry| {
                    let gate = entry.gate.as_mut()?;
                    if !gate.production() {
                        return None;
                    }
                    let changed = gate.relock();
                    entry.info.production_locked = true;
                    changed.then(|| (entry.info.id.clone(), entry.info.profile_id.clone()))
                })
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        let repo = self.repository.clone();
        let warning = self.audit_warning.clone();
        let weak = Arc::downgrade(&self.sessions);
        tauri::async_runtime::spawn_blocking(move || {
            for (session, profile) in profiles {
                if repo
                    .record_database_audit(
                        &profile,
                        DatabaseAuditAction::Relocked,
                        DatabaseQueryOutcome::Done,
                        0,
                    )
                    .is_err()
                {
                    warning.store(true, Ordering::Release);
                    if let Some(sessions) = weak.upgrade()
                        && let Ok(mut sessions) = sessions.lock()
                        && let Some(gate) = sessions
                            .get_mut(&session)
                            .and_then(|entry| entry.gate.as_mut())
                    {
                        gate.audit_incomplete = true;
                    }
                }
            }
        });
    }
    pub(super) fn record_revocation(&self, entry: &mut Entry) {
        if !entry
            .gate
            .as_mut()
            .is_some_and(|gate| gate.production() && gate.relock())
        {
            return;
        }
        self.record_relock(entry.info.profile_id.clone());
    }
    pub(super) fn record_relock(&self, profile: String) {
        let repo = self.repository.clone();
        let warning = self.audit_warning.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if repo
                .record_database_audit(
                    &profile,
                    DatabaseAuditAction::Relocked,
                    DatabaseQueryOutcome::Done,
                    0,
                )
                .is_err()
            {
                warning.store(true, Ordering::Release);
            }
        });
    }

    pub(super) fn mark_audit_incomplete(&self, session: &str) {
        self.audit_warning.store(true, Ordering::Release);
        if let Ok(mut sessions) = self.sessions.lock()
            && let Some(entry) = sessions.get_mut(session)
            && let Some(gate) = entry.gate.as_mut()
        {
            gate.audit_incomplete = true;
        }
    }
    pub(super) fn start_production_expiry(&self) {
        let weak = Arc::downgrade(&self.sessions);
        let repository = self.repository.clone();
        let warning = self.audit_warning.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                let Some(sessions) = weak.upgrade() else {
                    return;
                };
                let expired = if let Ok(mut sessions) = sessions.lock() {
                    sessions
                        .values_mut()
                        .filter_map(|entry| {
                            if entry
                                .connection
                                .as_ref()
                                .is_some_and(|connection| connection.is_closed())
                            {
                                if let Some(query) = &entry.active {
                                    query.invalidate_with(
                                        "database_connection_lost",
                                        "数据库连接已断开，运行结果未知；不会自动重放 SQL。",
                                    );
                                }
                                entry.active = None;
                                entry.connection = None;
                                entry.info.status = DatabaseSessionStatus::Invalidated;
                                entry.info.transaction_state = DatabaseTransactionState::Unknown;
                                if let Some(gate) = entry.gate.as_mut()
                                    && gate.relock()
                                {
                                    return Some((
                                        entry.info.id.clone(),
                                        entry.info.profile_id.clone(),
                                    ));
                                }
                            }
                            let gate = entry.gate.as_mut()?;
                            gate.expire(Instant::now());
                            if gate.take_expiry_event() {
                                Some((entry.info.id.clone(), entry.info.profile_id.clone()))
                            } else {
                                None
                            }
                        })
                        .collect::<Vec<_>>()
                } else {
                    return;
                };
                if expired.is_empty() {
                    continue;
                }
                let repo = repository.clone();
                let failures = background(move || {
                    Ok(expired
                        .into_iter()
                        .filter_map(|(session, profile)| {
                            repo.record_database_audit(
                                &profile,
                                DatabaseAuditAction::Relocked,
                                DatabaseQueryOutcome::Done,
                                0,
                            )
                            .err()
                            .map(|_| session)
                        })
                        .collect::<Vec<_>>())
                })
                .await
                .unwrap_or_default();
                if !failures.is_empty() {
                    warning.store(true, Ordering::Release);
                }
                if let Ok(mut sessions) = sessions.lock() {
                    for session in failures {
                        if let Some(gate) = sessions.get_mut(&session).and_then(|e| e.gate.as_mut())
                        {
                            gate.audit_incomplete = true;
                        }
                    }
                }
            }
        });
    }
}
fn idle_entry<'a>(
    sessions: &'a mut HashMap<String, Entry>,
    owner: &str,
    target: &DatabaseQueryTarget,
) -> AppResult<&'a mut Entry> {
    let entry = sessions
        .get_mut(&target.session_id)
        .filter(|e| owns(&e.info, owner, &target.session_generation))
        .ok_or_else(changed)?;
    if entry.active.is_some()
        || entry.info.status != DatabaseSessionStatus::Ready
        || entry.connection.as_ref().is_none_or(|c| c.is_closed())
    {
        return Err(AppError::new(
            "database_session_busy",
            "会话尚未就绪，请等待任务完成或重新连接。",
        ));
    }
    Ok(entry)
}
