//! In-memory, bounded production approvals. Digests are keyed and never exposed.
use super::safety::{SqlClassification, SqlIntent};
use crate::{
    error::{AppError, AppResult},
    models::database::*,
};
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use std::time::{Duration, Instant};

pub const APPROVAL_LIFETIME: Duration = Duration::from_secs(60);
pub const MAX_UNLOCK_SECONDS: u32 = 900;
#[derive(Clone, PartialEq, Eq, serde::Serialize)]
pub struct ApprovalBinding {
    pub owner: String,
    pub session: String,
    pub generation: String,
    pub profile: String,
    pub revision: String,
    pub config: DatabaseConfig,
    pub context: DatabaseExecutionContext,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Prepared,
    Confirming,
    Approved,
}
struct Pending {
    id: String,
    digest: [u8; 32],
    deadline: Instant,
    count: u32,
    phase: Phase,
    scope: Option<DatabaseUnlockScope>,
    operation: String,
}
pub struct ProductionGate {
    key: [u8; 32],
    binding: ApprovalBinding,
    pending: Option<Pending>,
    grant_until: Option<Instant>,
    pub write_transaction: bool,
    pub audit_incomplete: bool,
    epoch: u64,
    expiry_event: bool,
}
/// Backend-only proof; cannot be reconstructed from an IPC request.
pub struct ConfirmationTicket {
    id: String,
    epoch: u64,
    pub scope: DatabaseUnlockScope,
    pub unlock: bool,
    pub statement_count: u32,
    pub operation: String,
}
#[derive(Clone)]
pub struct ExecutionPolicy {
    pub production: bool,
    pub context: DatabaseExecutionContext,
    pub rollback: bool,
    pub writable: bool,
    pub statement_count: u32,
    pub scope: Option<DatabaseUnlockScope>,
    pub operation: Option<String>,
}
impl ProductionGate {
    pub fn new(binding: ApprovalBinding) -> Self {
        Self {
            key: rand::random(),
            binding,
            pending: None,
            grant_until: None,
            write_transaction: false,
            audit_incomplete: false,
            epoch: 0,
            expiry_event: false,
        }
    }
    pub fn production(&self) -> bool {
        self.binding.config.environment == DatabaseEnvironment::Production
    }
    pub fn binding(&self) -> &ApprovalBinding {
        &self.binding
    }
    pub fn update_context(&mut self, context: DatabaseExecutionContext) -> bool {
        if self.binding.context == context {
            return false;
        }
        let changed = self.relock();
        self.binding.context = context;
        changed
    }
    pub fn status(&self, now: Instant) -> DatabaseProductionStatus {
        DatabaseProductionStatus {
            production: self.production(),
            locked: self.production() && self.grant_until.is_none_or(|until| now >= until),
            remaining_seconds: self
                .grant_until
                .filter(|until| *until > now)
                .map(|until| ((until - now).as_secs_f64().ceil() as u32).min(MAX_UNLOCK_SECONDS)),
            write_transaction: self.write_transaction,
            audit_incomplete: self.audit_incomplete,
            context: self.binding.context.clone(),
        }
    }
    pub fn requires_approval(&self, classification: &SqlClassification) -> bool {
        self.production()
            && classification.intent != SqlIntent::Rollback
            // `EXPLAIN ANALYZE` classifies by the explained statement, so a
            // SELECT-shaped analysis can still execute functions or data changes
            // inside a CTE. Treat an actual-execution analysis as a write.
            && (classification.intent != SqlIntent::Read
                || self.write_transaction
                || classification
                    .risks
                    .contains(&DatabaseSqlRisk::ExecutesAnalysis))
    }
    fn digest(&self, sql: &str) -> [u8; 32] {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.key).expect("fixed HMAC key");
        let binding = serde_json::to_vec(&self.binding).expect("serializable owned DTO");
        mac.update(&(binding.len() as u64).to_be_bytes());
        mac.update(&binding);
        mac.update(&(sql.len() as u64).to_be_bytes());
        mac.update(sql.as_bytes());
        mac.finalize().into_bytes().into()
    }
    pub fn prepare(
        &mut self,
        sql: String,
        classification: &SqlClassification,
        now: Instant,
    ) -> AppResult<DatabaseProductionApproval> {
        if !self.requires_approval(classification) {
            return Err(AppError::new(
                "database_approval_unnecessary",
                "此操作无需生产写入审批。",
            ));
        }
        self.expire(now);
        let id = format!("approval-{:032x}", rand::random::<u128>());
        self.pending = Some(Pending {
            id: id.clone(),
            digest: self.digest(&sql),
            deadline: now + APPROVAL_LIFETIME,
            count: classification.statement_count as u32,
            phase: Phase::Prepared,
            scope: None,
            operation: format!("operation-{:032x}", rand::random::<u128>()),
        });
        let mut risks = classification.risks.clone();
        if self.write_transaction {
            risks.push(DatabaseSqlRisk::WriteTransaction);
        }
        Ok(DatabaseProductionApproval {
            approval_id: id,
            target: DatabaseQueryTarget {
                session_id: self.binding.session.clone(),
                session_generation: self.binding.generation.clone(),
            },
            profile_id: self.binding.profile.clone(),
            profile_revision: self.binding.revision.clone(),
            config: self.binding.config.clone(),
            sql,
            statement_count: classification.statement_count as u32,
            risks,
            expires_in_seconds: APPROVAL_LIFETIME.as_secs() as u32,
            unlock_required: self.status(now).locked,
            context: self.binding.context.clone(),
        })
    }
    pub fn start_confirmation(
        &mut self,
        id: &str,
        name: &str,
        scope: DatabaseUnlockScope,
        now: Instant,
    ) -> AppResult<ConfirmationTicket> {
        self.expire(now);
        let unlock = self.status(now).locked;
        if ((unlock || matches!(scope, DatabaseUnlockScope::Timed { .. }))
            && name != self.binding.config.name)
            || matches!(scope,DatabaseUnlockScope::Timed {seconds} if seconds==0 || seconds>MAX_UNLOCK_SECONDS)
        {
            return Err(invalid());
        }
        if matches!(scope, DatabaseUnlockScope::Current {}) && unlock {
            return Err(invalid());
        }
        let pending = self
            .pending
            .as_mut()
            .filter(|p| p.id == id && p.phase == Phase::Prepared && now < p.deadline)
            .ok_or_else(invalid)?;
        pending.phase = Phase::Confirming;
        Ok(ConfirmationTicket {
            id: id.into(),
            epoch: self.epoch,
            scope,
            unlock: unlock || matches!(scope, DatabaseUnlockScope::Timed { .. }),
            statement_count: pending.count,
            operation: pending.operation.clone(),
        })
    }
    pub fn finish_confirmation(
        &mut self,
        ticket: ConfirmationTicket,
        now: Instant,
    ) -> AppResult<()> {
        self.expire(now);
        if self.epoch != ticket.epoch {
            return Err(invalid());
        }
        let inherited_deadline = if !ticket.unlock {
            self.grant_until
        } else {
            None
        };
        let pending = self
            .pending
            .as_mut()
            .filter(|p| p.id == ticket.id && p.phase == Phase::Confirming && now < p.deadline)
            .ok_or_else(invalid)?;
        match ticket.scope {
            DatabaseUnlockScope::Once {} => {
                if let Some(deadline) = inherited_deadline {
                    pending.deadline = pending.deadline.min(deadline);
                }
                self.grant_until = None;
            }
            DatabaseUnlockScope::Timed { seconds } => {
                self.grant_until = Some(now + Duration::from_secs(seconds.into()))
            }
            DatabaseUnlockScope::Current {}
                if self.grant_until.is_none_or(|until| now >= until) =>
            {
                return Err(invalid());
            }
            DatabaseUnlockScope::Current {} => {}
        }
        pending.scope = Some(ticket.scope);
        pending.phase = Phase::Approved;
        Ok(())
    }
    pub fn consume(
        &mut self,
        sql: &str,
        classification: &SqlClassification,
        approval: Option<&str>,
        now: Instant,
    ) -> AppResult<ExecutionPolicy> {
        self.expire(now);
        let writable = self.requires_approval(classification);
        let mut scope = None;
        let mut operation = None;
        if writable {
            // Remove before validating: changed content, failed sends and retries all burn the nonce.
            let pending = self.pending.take().ok_or_else(locked)?;
            if approval != Some(pending.id.as_str())
                || pending.phase != Phase::Approved
                || now >= pending.deadline
                || pending.digest != self.digest(sql)
            {
                return Err(invalid());
            }
            scope = pending.scope;
            operation = Some(pending.operation);
        } else {
            self.pending = None;
            if approval.is_some() {
                return Err(invalid());
            }
        }
        if self.production() && classification.intent == SqlIntent::Rollback {
            operation = Some(format!("operation-{:032x}", rand::random::<u128>()));
        }
        Ok(ExecutionPolicy {
            production: self.production(),
            context: self.binding.context.clone(),
            rollback: classification.intent == SqlIntent::Rollback,
            writable,
            statement_count: classification.statement_count as u32,
            scope,
            operation,
        })
    }
    pub fn clear_pending(&mut self) {
        self.pending = None;
    }
    pub fn discard(&mut self, id: &str) {
        if self.pending.as_ref().is_some_and(|p| p.id == id) {
            self.pending = None;
        }
    }
    pub fn relock(&mut self) -> bool {
        let changed = self.grant_until.take().is_some() || self.pending.is_some();
        self.pending = None;
        self.epoch = self.epoch.wrapping_add(1);
        changed
    }
    pub fn expire(&mut self, now: Instant) -> bool {
        let expired = self.grant_until.is_some_and(|until| now >= until);
        if expired {
            self.expiry_event = true;
            self.relock();
        }
        if self.pending.as_ref().is_some_and(|p| now >= p.deadline) {
            self.pending = None;
        }
        expired
    }
    pub fn take_expiry_event(&mut self) -> bool {
        std::mem::take(&mut self.expiry_event)
    }
    pub fn completed(&mut self, policy: &ExecutionPolicy, state: DatabaseTransactionState) {
        if state == DatabaseTransactionState::Idle {
            self.write_transaction = false;
        } else if policy.writable {
            self.write_transaction = true;
        }
    }
}
pub fn invalid() -> AppError {
    AppError::new(
        "database_approval_invalid",
        "审批已失效、内容或目标已变化，请重新确认。",
    )
}
fn locked() -> AppError {
    AppError::new("database_production_locked", "生产操作需要解锁并逐次确认。")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::safety::classify;
    fn gate() -> ProductionGate {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/database-contract.json"
        ))
        .unwrap();
        let profile: DatabaseProfile = serde_json::from_value(fixture["profile"].clone()).unwrap();
        ProductionGate::new(ApprovalBinding {
            owner: "main".into(),
            session: "s".into(),
            generation: "g".into(),
            profile: profile.id,
            revision: profile.revision,
            config: profile.config,
            context: DatabaseExecutionContext {
                database: "fixture".into(),
                current_user: "synthetic".into(),
                current_schema: Some("public".into()),
                search_path: "public".into(),
            },
        })
    }
    fn classification(sql: &str) -> SqlClassification {
        classify(KnownDatabaseEngine::Postgres, sql).unwrap()
    }
    fn approve(
        gate: &mut ProductionGate,
        sql: &str,
        scope: DatabaseUnlockScope,
        now: Instant,
    ) -> String {
        let approval = gate.prepare(sql.into(), &classification(sql), now).unwrap();
        let name = gate.binding.config.name.clone();
        let ticket = gate
            .start_confirmation(&approval.approval_id, &name, scope, now)
            .unwrap();
        gate.finish_confirmation(ticket, now).unwrap();
        approval.approval_id
    }
    #[test]
    fn single_nonce_is_atomic_content_bound_and_cannot_be_reused_after_a_failure() {
        let now = Instant::now();
        let mut gate = gate();
        let sql = "UPDATE orders SET status='synthetic' WHERE id=1";
        assert!(gate.consume(sql, &classification(sql), None, now).is_err());
        let id = approve(&mut gate, sql, DatabaseUnlockScope::Once {}, now);
        assert!(
            gate.consume(
                &(sql.to_owned() + " "),
                &classification(sql),
                Some(&id),
                now
            )
            .is_err()
        );
        assert!(
            gate.consume(sql, &classification(sql), Some(&id), now)
                .is_err()
        );
        let id = approve(&mut gate, sql, DatabaseUnlockScope::Once {}, now);
        assert!(
            gate.consume(sql, &classification(sql), Some(&id), now)
                .unwrap()
                .writable
        );
        assert!(gate.status(now).locked);
        assert!(
            gate.consume(sql, &classification(sql), Some(&id), now)
                .is_err()
        );
    }
    #[test]
    fn timed_unlock_never_skips_per_submission_confirmation_or_extends_on_reuse() {
        let now = Instant::now();
        let mut gate = gate();
        let sql = "DELETE FROM orders";
        let id = approve(
            &mut gate,
            sql,
            DatabaseUnlockScope::Timed { seconds: 900 },
            now,
        );
        gate.consume(sql, &classification(sql), Some(&id), now)
            .unwrap();
        assert!(!gate.status(now).locked);
        assert!(gate.consume(sql, &classification(sql), None, now).is_err());
        let later = now + Duration::from_secs(800);
        let id = approve(&mut gate, sql, DatabaseUnlockScope::Current {}, later);
        gate.consume(sql, &classification(sql), Some(&id), later)
            .unwrap();
        assert!(gate.status(now + Duration::from_secs(900)).locked);
        let approval = gate
            .prepare(
                sql.into(),
                &classification(sql),
                now + Duration::from_secs(901),
            )
            .unwrap();
        assert!(approval.unlock_required);
        assert!(gate.take_expiry_event());
        assert!(!gate.take_expiry_event());
    }
    #[test]
    fn target_owner_generation_config_changes_and_reconnect_destroy_approval() {
        let now = Instant::now();
        let sql = "DELETE FROM orders";
        for change in 0..7 {
            let mut original = gate();
            let id = approve(&mut original, sql, DatabaseUnlockScope::Once {}, now);
            let mut binding = original.binding.clone();
            match change {
                0 => binding.owner = "other".into(),
                1 => binding.session = "other".into(),
                2 => binding.generation = "other".into(),
                3 => binding.revision = "next".into(),
                4 => binding.config.name = "changed".into(),
                5 => binding.context.search_path = "other_schema".into(),
                _ => {
                    if let DatabaseTarget::Network { database, .. } = &mut binding.config.target {
                        *database = "other".into();
                    }
                }
            }
            let mut changed = ProductionGate::new(binding);
            changed.key = original.key;
            changed.pending = original.pending.take();
            assert!(
                changed
                    .consume(sql, &classification(sql), Some(&id), now)
                    .is_err()
            );
        }
    }
    #[test]
    fn confirmation_expiry_repeated_confirmation_name_and_duration_are_checked() {
        let now = Instant::now();
        let mut gate = gate();
        let sql = "DROP TABLE orders";
        let approval = gate.prepare(sql.into(), &classification(sql), now).unwrap();
        let name = gate.binding.config.name.clone();
        assert!(
            gate.start_confirmation(
                &approval.approval_id,
                "wrong",
                DatabaseUnlockScope::Once {},
                now
            )
            .is_err()
        );
        for seconds in [0, 901, u32::MAX] {
            assert!(
                gate.start_confirmation(
                    &approval.approval_id,
                    &name,
                    DatabaseUnlockScope::Timed { seconds },
                    now
                )
                .is_err()
            );
        }
        let ticket = gate
            .start_confirmation(
                &approval.approval_id,
                &name,
                DatabaseUnlockScope::Once {},
                now,
            )
            .unwrap();
        assert!(
            gate.start_confirmation(
                &approval.approval_id,
                &name,
                DatabaseUnlockScope::Once {},
                now
            )
            .is_err()
        );
        gate.relock();
        assert!(gate.finish_confirmation(ticket, now).is_err());
        let approval = gate.prepare(sql.into(), &classification(sql), now).unwrap();
        assert!(
            gate.start_confirmation(
                &approval.approval_id,
                &name,
                DatabaseUnlockScope::Once {},
                now + APPROVAL_LIFETIME
            )
            .is_err()
        );
    }
    #[test]
    fn relocking_never_claims_rollback_and_commit_in_a_write_transaction_requires_approval() {
        let now = Instant::now();
        let mut gate = gate();
        let sql = "BEGIN; UPDATE orders SET status='synthetic'";
        let id = approve(&mut gate, sql, DatabaseUnlockScope::Once {}, now);
        let policy = gate
            .consume(sql, &classification(sql), Some(&id), now)
            .unwrap();
        gate.completed(&policy, DatabaseTransactionState::Open);
        gate.relock();
        assert!(gate.write_transaction);
        assert!(
            gate.consume("COMMIT", &classification("COMMIT"), None, now)
                .is_err()
        );
        assert!(
            gate.consume("SELECT 1", &classification("SELECT 1"), None, now)
                .is_err()
        );
        let rollback = gate
            .consume("ROLLBACK", &classification("ROLLBACK"), None, now)
            .unwrap();
        assert!(rollback.rollback);
        assert!(!rollback.writable);
        assert!(gate.write_transaction);
        gate.completed(&rollback, DatabaseTransactionState::Idle);
        assert!(!gate.write_transaction);
        assert!(
            !gate
                .consume("SELECT 1", &classification("SELECT 1"), None, now)
                .unwrap()
                .writable
        );
    }
    #[test]
    fn dangerous_risks_come_from_ast_including_nested_writes_and_analysis() {
        for sql in [
            "UPDATE orders SET status=1",
            "DELETE FROM orders",
            "WITH gone AS (DELETE FROM orders RETURNING *) SELECT * FROM gone",
        ] {
            assert!(
                classification(sql)
                    .risks
                    .contains(&DatabaseSqlRisk::MissingWhere)
            );
        }
        assert!(
            !classification("DELETE FROM orders WHERE id=1")
                .risks
                .contains(&DatabaseSqlRisk::MissingWhere)
        );
        assert!(
            classification("DROP TABLE orders")
                .risks
                .contains(&DatabaseSqlRisk::DestructiveDdl)
        );
        assert!(
            classification("EXPLAIN ANALYZE UPDATE orders SET status=1")
                .risks
                .contains(&DatabaseSqlRisk::ExecutesAnalysis)
        );
        // A SELECT-shaped actual-execution analysis still runs the query and
        // can call side-effecting functions; production must not treat it as a
        // free read.
        let mut protected = gate();
        let analysis = classification("EXPLAIN ANALYZE SELECT nextval('synthetic_seq')");
        assert!(protected.requires_approval(&analysis));
        assert!(
            protected
                .prepare(
                    "EXPLAIN ANALYZE SELECT nextval('synthetic_seq')".into(),
                    &analysis,
                    Instant::now()
                )
                .is_ok()
        );
        // Plain EXPLAIN (no execution) stays non-writable on a production read.
        assert!(
            !protected
                .requires_approval(&classification("EXPLAIN SELECT * FROM orders WHERE id=1"))
        );
        // The plan-only form must remain option-free so it is not classified as
        // an unknown/actual-execution option by the classifier.
        for engine in [
            KnownDatabaseEngine::Postgres,
            KnownDatabaseEngine::Mysql,
            KnownDatabaseEngine::Mariadb,
            KnownDatabaseEngine::Sqlite,
        ] {
            let sql = match engine {
                KnownDatabaseEngine::Sqlite => "EXPLAIN QUERY PLAN SELECT 1",
                _ => "EXPLAIN SELECT 1",
            };
            let plain = crate::database::safety::classify(engine, sql).unwrap();
            assert_eq!(plain.intent, SqlIntent::Read, "{engine:?}");
            assert!(
                !plain.risks.contains(&DatabaseSqlRisk::ExecutesAnalysis),
                "{engine:?}"
            );
        }
        assert!(
            classification("SELECT '/* DELETE FROM orders */'")
                .risks
                .is_empty()
        );
    }
    #[test]
    fn a_confirmation_in_progress_cannot_outlive_the_timed_grant_it_relies_on() {
        let now = Instant::now();
        let mut gate = gate();
        let sql = "DELETE FROM orders";
        let id = approve(
            &mut gate,
            sql,
            DatabaseUnlockScope::Timed { seconds: 2 },
            now,
        );
        gate.consume(sql, &classification(sql), Some(&id), now)
            .unwrap();
        let pending = gate
            .prepare(
                sql.into(),
                &classification(sql),
                now + Duration::from_secs(1),
            )
            .unwrap();
        let ticket = gate
            .start_confirmation(
                &pending.approval_id,
                "",
                DatabaseUnlockScope::Once {},
                now + Duration::from_secs(1),
            )
            .unwrap();
        assert!(
            gate.finish_confirmation(ticket, now + Duration::from_secs(3))
                .is_err()
        );
        let id = approve(
            &mut gate,
            sql,
            DatabaseUnlockScope::Timed { seconds: 2 },
            now + Duration::from_secs(4),
        );
        gate.consume(
            sql,
            &classification(sql),
            Some(&id),
            now + Duration::from_secs(4),
        )
        .unwrap();
        let pending = gate
            .prepare(
                sql.into(),
                &classification(sql),
                now + Duration::from_secs(5),
            )
            .unwrap();
        let ticket = gate
            .start_confirmation(
                &pending.approval_id,
                "",
                DatabaseUnlockScope::Once {},
                now + Duration::from_secs(5),
            )
            .unwrap();
        gate.finish_confirmation(ticket, now + Duration::from_secs(5))
            .unwrap();
        assert!(
            gate.consume(
                sql,
                &classification(sql),
                Some(&pending.approval_id),
                now + Duration::from_secs(7)
            )
            .is_err()
        );
    }
}
