use super::*;
use std::sync::atomic::Ordering;
impl DatabaseManager {
    pub async fn current_context(
        &self,
        owner: &str,
        target: &DatabaseQueryTarget,
    ) -> AppResult<DatabaseExecutionContext> {
        // Cached context changes only after completed queries; no competing statements
        // are introduced on an active session by a resource-tree read.
        let sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = sessions
            .get(&target.session_id)
            .filter(|entry| owns(&entry.info, owner, &target.session_generation))
            .ok_or_else(changed)?;

        if current_info(entry).status == DatabaseSessionStatus::Invalidated {
            return Err(changed());
        }
        Ok(entry
            .gate
            .as_ref()
            .ok_or_else(changed)?
            .binding()
            .context
            .clone())
    }
    pub(super) fn mark_audit_incomplete(&self, _session: &str) {
        self.audit_warning.store(true, Ordering::Release);
    }
}
