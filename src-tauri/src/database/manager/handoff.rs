use super::*;
use std::time::{Duration, Instant};

/// Only the original source may prepare and cancel, and only the named target
/// may claim or commit. Expiry and a single commit prevent replay.
pub(super) struct PendingHandoff {
    id: String,
    source: String,
    target: String,
    session_id: String,
    old_generation: String,
    profile_revision: String,
    expires: Instant,
    claimed: bool,
    committed: bool,
    snapshot: Option<String>,
    snapshot_read: bool,
}

const HANDOFF_TTL: Duration = Duration::from_secs(60);

impl DatabaseManager {
    pub fn prepare_session_handoff(
        &self,
        owner: &str,
        target: &DatabaseQueryTarget,
        target_window: &str,
    ) -> AppResult<DatabaseSessionHandoff> {
        if target_window.trim().is_empty() || target_window.len() > 128 {
            return Err(AppError::new(
                "database_handoff_target",
                "目标窗口标识无效。",
            ));
        }
        let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = sessions
            .get(&target.session_id)
            .filter(|entry| owns(&entry.info, owner, &target.session_generation))
            .ok_or_else(changed)?;
        let info = current_info(entry);
        if matches!(
            info.status,
            DatabaseSessionStatus::Running
                | DatabaseSessionStatus::Cancelling
                | DatabaseSessionStatus::Invalidated
                | DatabaseSessionStatus::Closed
        ) || entry.active.is_some()
            || entry.browse.is_some()
        {
            return Err(AppError::new(
                "database_handoff_busy",
                "数据库会话仍在运行或已失效；请先取消任务并处理结束状态。",
            ));
        }
        if info.transaction_state != DatabaseTransactionState::Idle {
            return Err(AppError::new(
                "database_handoff_transaction",
                "数据库会话仍有未结束事务；请先提交或回滚后再移窗。",
            ));
        }
        if entry.connection.as_ref().is_none_or(|c| c.is_closed()) {
            return Err(changed());
        }
        if entry.handoff.is_some() {
            return Err(AppError::new(
                "database_handoff_pending",
                "该数据库标签已有待完成的移窗交接。",
            ));
        }
        let id = format!("handoff-{:032x}", rand::random::<u128>());
        let entry = sessions
            .get_mut(&target.session_id)
            .filter(|entry| owns(&entry.info, owner, &target.session_generation))
            .ok_or_else(changed)?;
        entry.handoff = Some(id.clone());
        let info = current_info(entry);
        let pending = PendingHandoff {
            id: id.clone(),
            source: owner.into(),
            target: target_window.into(),
            session_id: target.session_id.clone(),
            old_generation: target.session_generation.clone(),
            profile_revision: entry.info.profile_revision.clone(),
            expires: Instant::now() + HANDOFF_TTL,
            claimed: false,
            committed: false,
            snapshot: None,
            snapshot_read: false,
        };
        drop(sessions);
        self.handoffs
            .lock()
            .map_err(|_| manager_error())?
            .insert(id.clone(), pending);
        Ok(DatabaseSessionHandoff {
            id,
            source_window: owner.into(),
            target_window: target_window.into(),
            session: info,
            expires_in_seconds: HANDOFF_TTL.as_secs() as u32,
        })
    }

    /// Opaque, versioned frontend state. Memory only: never part of workspace
    /// descriptors, logs, credentials or production authorization.
    pub fn prepare_session_handoff_snapshot(
        &self,
        owner: &str,
        target: &DatabaseQueryTarget,
        target_window: &str,
        snapshot: String,
    ) -> AppResult<DatabaseSessionHandoff> {
        if snapshot.len() > 6 * 1024 * 1024 || snapshot.is_empty() {
            return Err(AppError::new(
                "database_handoff_snapshot",
                "移窗快照超过容量上限，原标签保留。",
            ));
        }
        let prepared = self.prepare_session_handoff(owner, target, target_window)?;
        let mut handoffs = self.handoffs.lock().map_err(|_| manager_error())?;
        // Expired payloads no longer need to consume the global snapshot budget.
        for pending in handoffs
            .values_mut()
            .filter(|p| p.expires <= Instant::now())
        {
            pending.snapshot = None;
        }
        let used: usize = handoffs
            .values()
            .filter_map(|p| p.snapshot.as_ref())
            .map(String::len)
            .sum();
        if used + snapshot.len() > 16 * 1024 * 1024 {
            drop(handoffs);
            self.abort_session_handoff(owner, &prepared.id)?;
            return Err(AppError::new(
                "database_handoff_snapshot",
                "移窗快照缓存已满，请稍后重试，原标签保留。",
            ));
        }
        handoffs
            .get_mut(&prepared.id)
            .ok_or_else(handoff_changed)?
            .snapshot = Some(snapshot);
        Ok(prepared)
    }

    pub fn session_handoff_snapshot(&self, owner: &str, handoff: &str) -> AppResult<String> {
        let mut handoffs = self.handoffs.lock().map_err(|_| manager_error())?;
        let pending = handoffs.get_mut(handoff).ok_or_else(handoff_changed)?;
        if pending.target != owner
            || !pending.claimed
            || pending.committed
            || pending.expires <= Instant::now()
        {
            return Err(handoff_changed());
        }
        let snapshot = pending.snapshot.clone().ok_or_else(handoff_changed)?;
        pending.snapshot_read = true;
        Ok(snapshot)
    }

    /// Drop pending tokens when either window is destroyed; a later target
    /// cannot claim a token after its source or itself has gone away.
    pub fn clear_owner_handoffs(&self, owner: &str) {
        if let Ok(mut handoffs) = self.handoffs.lock() {
            handoffs.retain(|_, pending| {
                let keep = pending.source != owner && pending.target != owner;
                if !keep
                    && let Ok(mut sessions) = self.sessions.lock()
                    && let Some(entry) = sessions.get_mut(&pending.session_id)
                    && entry.handoff.as_deref() == Some(&pending.id)
                {
                    entry.handoff = None;
                }
                keep
            });
        }
    }

    pub fn handoff_target(&self, handoff: &str) -> Option<String> {
        let handoffs = self.handoffs.lock().ok()?;
        handoffs.get(handoff).map(|pending| pending.target.clone())
    }

    /// Source-side observation only. The handoff remains frozen until the
    /// target commits, cancels, or the window is destroyed.
    pub fn handoff_status(&self, owner: &str, handoff: &str) -> AppResult<DatabaseHandoffStatus> {
        let handoffs = self.handoffs.lock().map_err(|_| manager_error())?;
        let Some(pending) = handoffs.get(handoff) else {
            return Ok(DatabaseHandoffStatus {
                state: DatabaseHandoffState::Missing,
            });
        };
        if pending.source != owner && pending.target != owner {
            return Err(handoff_changed());
        }
        if pending.committed {
            return Ok(DatabaseHandoffStatus {
                state: DatabaseHandoffState::Committed,
            });
        }
        if pending.expires <= Instant::now() {
            // An expired token still freezes the source until an explicit
            // abort; report it so the caller can recover the tab.
            return Ok(DatabaseHandoffStatus {
                state: DatabaseHandoffState::Expired,
            });
        }
        Ok(DatabaseHandoffStatus {
            state: if pending.claimed {
                DatabaseHandoffState::Claimed
            } else {
                DatabaseHandoffState::Prepared
            },
        })
    }

    /// Claim verifies the target, expiry and unchanged source state, then locks
    /// the handoff to that target. It does not move ownership; commit does.
    pub fn claim_session_handoff(
        &self,
        owner: &str,
        handoff: &str,
    ) -> AppResult<DatabaseSessionHandoff> {
        let mut handoffs = self.handoffs.lock().map_err(|_| manager_error())?;
        let pending = handoffs.get_mut(handoff).ok_or_else(handoff_changed)?;
        if pending.target != owner || pending.expires <= Instant::now() || pending.claimed {
            return Err(handoff_changed());
        }
        let sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = sessions
            .get(&pending.session_id)
            .filter(|entry| {
                entry.info.owner_window == pending.source
                    && entry.info.generation == pending.old_generation
                    && entry.info.profile_revision == pending.profile_revision
            })
            .ok_or_else(handoff_changed)?;
        if entry.handoff.as_deref() != Some(&pending.id) {
            return Err(handoff_changed());
        }
        let info = current_info(entry);
        if info.transaction_state != DatabaseTransactionState::Idle || entry.active.is_some() {
            return Err(handoff_changed());
        }
        pending.claimed = true;
        let info = current_info(entry);
        Ok(DatabaseSessionHandoff {
            id: pending.id.clone(),
            source_window: pending.source.clone(),
            target_window: pending.target.clone(),
            session: info,
            expires_in_seconds: 0,
        })
    }

    /// Commit transfers the logical owner and assigns a fresh generation. The
    /// physical connection stays backend-owned. The source generation stops
    /// matching immediately, so old ACK/cancel requests are rejected.
    pub fn commit_session_handoff(&self, owner: &str, handoff: &str) -> AppResult<DatabaseSession> {
        let mut handoffs = self.handoffs.lock().map_err(|_| manager_error())?;
        let pending = handoffs.get_mut(handoff).ok_or_else(handoff_changed)?;
        if pending.target != owner
            || pending.expires <= Instant::now()
            || !pending.claimed
            || pending.committed
            || (pending.snapshot.is_some() && !pending.snapshot_read)
        {
            return Err(handoff_changed());
        }
        let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = sessions
            .get_mut(&pending.session_id)
            .filter(|entry| {
                entry.info.owner_window == pending.source
                    && entry.info.generation == pending.old_generation
            })
            .ok_or_else(handoff_changed)?;
        if entry.active.is_some()
            || entry.browse.is_some()
            || current_info(entry).transaction_state != DatabaseTransactionState::Idle
            || entry.info.profile_revision != pending.profile_revision
            || entry.handoff.as_deref() != Some(&pending.id)
        {
            return Err(handoff_changed());
        }

        entry.info.owner_window = owner.into();
        entry.info.generation = format!("{:032x}", rand::random::<u128>());
        if let Some(gate) = &mut entry.gate {
            gate.rebind_owner(owner, &entry.info.generation);
        }
        entry.catalog_owner = CatalogOwner::default();
        let info = current_info(entry);
        pending.snapshot = None;
        pending.committed = true;
        entry.handoff = None;
        Ok(info)
    }

    /// Abort is valid before commit. After a successful commit the source must
    /// treat the handoff as final and cannot recover its old generation.
    pub fn abort_session_handoff(&self, owner: &str, handoff: &str) -> AppResult<()> {
        let mut handoffs = self.handoffs.lock().map_err(|_| manager_error())?;
        let Some(pending) = handoffs.get(handoff) else {
            return Ok(());
        };
        if pending.committed || (pending.source != owner && pending.target != owner) {
            return Err(handoff_changed());
        }
        if let Some(pending) = handoffs.remove(handoff)
            && let Ok(mut sessions) = self.sessions.lock()
            && let Some(entry) = sessions.get_mut(&pending.session_id)
            && entry.handoff.as_deref() == Some(&pending.id)
        {
            entry.handoff = None;
        }
        Ok(())
    }
}

fn handoff_changed() -> AppError {
    AppError::new(
        "database_handoff_changed",
        "数据库移窗交接已失效；原窗口保留会话，请重新尝试。",
    )
}
