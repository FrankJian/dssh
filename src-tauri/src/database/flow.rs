//! Exact batch-boundary ACKs. Dropping reservations frees local and global capacity.
use crate::{
    error::{AppError, AppResult},
    models::database::{DatabaseBatchAck, DatabaseQuerySubscription},
};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

pub const GLOBAL_IN_FLIGHT_BYTES: usize = 16 * 1024 * 1024;
pub const QUERY_IN_FLIGHT_BYTES: usize = 2 * 1024 * 1024;
pub const QUERY_IN_FLIGHT_BATCHES: usize = 4;

pub const QUERY_BUILD_BYTES: usize = 2 * 1024 * 1024;
pub const GLOBAL_BUILD_BYTES: usize = 16 * 1024 * 1024;
pub struct BuildReservation {
    _permit: OwnedSemaphorePermit,
}
#[derive(Clone)]
pub struct FlowBudget(Arc<Semaphore>, Arc<Semaphore>);
impl FlowBudget {
    pub fn reserve_build(&self) -> AppResult<BuildReservation> {
        let permit = self
            .1
            .clone()
            .try_acquire_many_owned(QUERY_BUILD_BYTES as u32)
            .map_err(|_| {
                AppError::new("database_build_budget", "结果构造额度已满，请稍后重试。")
            })?;
        Ok(BuildReservation { _permit: permit })
    }
    pub fn build_bytes(&self) -> usize {
        GLOBAL_BUILD_BYTES - self.1.available_permits()
    }

    pub(crate) fn used_bytes(&self) -> usize {
        GLOBAL_IN_FLIGHT_BYTES - self.0.available_permits()
    }
}
impl Default for FlowBudget {
    fn default() -> Self {
        Self(
            Arc::new(Semaphore::new(GLOBAL_IN_FLIGHT_BYTES)),
            Arc::new(Semaphore::new(GLOBAL_BUILD_BYTES)),
        )
    }
}

struct SentBatch {
    result_set_id: String,
    sequence: u64,
    bytes: usize,
    _global: OwnedSemaphorePermit,
}
#[derive(Default)]
struct State {
    next: u64,
    sent: VecDeque<SentBatch>,
    bytes: usize,
    closed: bool,
}

pub struct QueryFlow {
    identity: DatabaseQuerySubscription,
    state: Mutex<State>,
    finished: tokio::sync::watch::Sender<bool>,
    finished_rx: tokio::sync::watch::Receiver<bool>,
}

impl QueryFlow {
    pub fn new(identity: DatabaseQuerySubscription) -> Self {
        let (finished, finished_rx) = tokio::sync::watch::channel(false);
        Self {
            identity,
            state: Mutex::new(State::default()),
            finished,
            finished_rx,
        }
    }

    /// A batch wait must abort at the same time as the surrounding query. The
    /// sender is idempotent and keeps working after the flow is closed.
    pub fn finish(&self) {
        self.finished.send_replace(true);
    }
    pub fn finished(&self) -> tokio::sync::watch::Receiver<bool> {
        self.finished_rx.clone()
    }
    pub fn clone_finished_sender(&self) -> tokio::sync::watch::Sender<bool> {
        self.finished.clone()
    }

    /// Call before handing off a batch. A full window returns None; caller waits on its
    /// own cancellation-aware task notification, without holding any shared locks.
    pub fn try_send(
        &self,
        budget: &FlowBudget,
        result_set_id: &str,
        bytes: usize,
    ) -> AppResult<Option<String>> {
        if bytes == 0 || bytes > 1024 * 1024 {
            return Err(invalid());
        }
        let mut state = self.state.lock().map_err(|_| invalid())?;
        if state.closed {
            return Err(AppError::new("database_query_closed", "查询已关闭。"));
        }
        if state.sent.len() >= QUERY_IN_FLIGHT_BATCHES
            || state.bytes + bytes > QUERY_IN_FLIGHT_BYTES
        {
            return Ok(None);
        }
        let Ok(permit) = budget.0.clone().try_acquire_many_owned(bytes as u32) else {
            return Ok(None);
        };
        let sequence = state.next.checked_add(1).ok_or_else(invalid)?;
        state.next = sequence;
        state.bytes += bytes;
        state.sent.push_back(SentBatch {
            result_set_id: result_set_id.into(),
            sequence,
            bytes,
            _global: permit,
        });
        Ok(Some(sequence.to_string()))
    }

    pub fn acknowledge(&self, caller: &str, ack: &DatabaseBatchAck) -> AppResult<usize> {
        let id = &self.identity;
        if caller != id.owner_window
            || ack.query.query_id != id.query_id
            || ack.query.session_generation != id.session_generation
            || ack.query.subscription_generation != id.subscription_generation
        {
            return Err(invalid());
        }
        let sequence = ack.sequence.parse::<u64>().map_err(|_| invalid())?;
        if sequence.to_string() != ack.sequence {
            return Err(invalid());
        }
        let mut state = self.state.lock().map_err(|_| invalid())?;
        if state.closed {
            return Err(invalid());
        }
        let index = state
            .sent
            .iter()
            .position(|b| b.sequence == sequence && b.result_set_id == ack.result_set_id)
            .ok_or_else(invalid)?;
        let mut freed = 0;
        for _ in 0..=index {
            freed += state.sent.pop_front().ok_or_else(invalid)?.bytes;
        }
        state.bytes -= freed;
        Ok(freed)
    }

    pub fn diagnostics(&self) -> AppResult<crate::models::database::DatabaseQueryDiagnostics> {
        let state = self.state.lock().map_err(|_| invalid())?;
        Ok(crate::models::database::DatabaseQueryDiagnostics {
            query_id: self.identity.query_id.clone(),
            session_id: self.identity.session_id.clone(),
            pending_batches: state.sent.len() as u32,
            pending_bytes: state.bytes as u32,
        })
    }
    pub fn pending(&self) -> AppResult<usize> {
        Ok(self.state.lock().map_err(|_| invalid())?.sent.len())
    }

    pub fn close(&self) -> AppResult<()> {
        let mut state = self.state.lock().map_err(|_| invalid())?;
        state.closed = true;
        state.sent.clear();
        state.bytes = 0;
        Ok(())
    }
}
fn invalid() -> AppError {
    AppError::new("database_invalid_ack", "查询确认无效或归属已变化。")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::database::DatabaseQueryControl;
    fn flow() -> QueryFlow {
        QueryFlow::new(DatabaseQuerySubscription {
            query_id: "q".into(),
            session_id: "s".into(),
            session_generation: "1".into(),
            subscription_generation: "2".into(),
            owner_window: "main".into(),
        })
    }
    fn ack(sequence: &str) -> DatabaseBatchAck {
        DatabaseBatchAck {
            query: DatabaseQueryControl {
                query_id: "q".into(),
                session_generation: "1".into(),
                subscription_generation: "2".into(),
            },
            result_set_id: "result".into(),
            sequence: sequence.into(),
        }
    }

    #[test]
    fn slow_consumer_is_bounded_and_bad_acks_never_release_credit() {
        let budget = FlowBudget::default();
        let flow = flow();
        for n in 1..=4 {
            assert_eq!(
                flow.try_send(&budget, "result", 512 * 1024).unwrap(),
                Some(n.to_string())
            );
        }
        assert!(flow.try_send(&budget, "result", 1).unwrap().is_none());
        for (caller, value) in [("other", "4"), ("main", "5"), ("main", "04")] {
            assert!(flow.acknowledge(caller, &ack(value)).is_err());
        }
        let mut old = ack("4");
        old.query.subscription_generation = "1".into();
        assert!(flow.acknowledge("main", &old).is_err());
        for alter in 0..3 {
            let mut forged = ack("4");
            match alter {
                0 => forged.result_set_id = "not-sent".into(),
                1 => forged.query.session_generation = "old".into(),
                _ => forged.query.query_id = "different".into(),
            }
            assert!(flow.acknowledge("main", &forged).is_err());
            assert_eq!(flow.pending().unwrap(), 4);
        }
        assert_eq!(flow.acknowledge("main", &ack("2")).unwrap(), 1024 * 1024);
        assert!(flow.acknowledge("main", &ack("2")).is_err());
        assert!(flow.try_send(&budget, "result", 1).unwrap().is_some());
        flow.close().unwrap();
        assert_eq!(budget.0.available_permits(), GLOBAL_IN_FLIGHT_BYTES);
        assert!(flow.acknowledge("main", &ack("4")).is_err());
    }

    #[test]
    fn global_budget_is_shared_across_queries_and_freed_on_drop() {
        let budget = FlowBudget::default();
        let mut flows = Vec::new();
        for _ in 0..8 {
            let f = flow();
            for _ in 0..2 {
                assert!(
                    f.try_send(&budget, "result", 1024 * 1024)
                        .unwrap()
                        .is_some()
                );
            }
            flows.push(f);
        }
        assert!(flow().try_send(&budget, "result", 1).unwrap().is_none());
        drop(flows);
        assert_eq!(budget.0.available_permits(), GLOBAL_IN_FLIGHT_BYTES);
    }
    #[test]
    fn construction_reserves_before_allocation_and_is_independent_of_delivery() {
        let budget = FlowBudget::default();
        let mut held = Vec::new();
        for _ in 0..8 {
            held.push(budget.reserve_build().unwrap());
        }
        assert_eq!(budget.build_bytes(), GLOBAL_BUILD_BYTES);
        assert!(budget.reserve_build().is_err());
        let delivery = flow();
        assert!(
            delivery
                .try_send(&budget, "result", 512 * 1024)
                .unwrap()
                .is_some()
        );
        held.pop();
        assert_eq!(budget.build_bytes(), GLOBAL_BUILD_BYTES - QUERY_BUILD_BYTES);
        held.push(budget.reserve_build().unwrap());
        drop(held);
        assert_eq!(budget.build_bytes(), 0);
        delivery.close().unwrap();
        assert_eq!(budget.used_bytes(), 0);
    }
    #[test]
    fn sustained_slow_consumer_turnover_keeps_a_fixed_credit_plateau() {
        let budget = FlowBudget::default();
        let flows: Vec<_> = (0..8).map(|_| flow()).collect();
        let mut last = [4u64; 8];
        for flow in &flows {
            for _ in 0..4 {
                flow.try_send(&budget, "result", 512 * 1024)
                    .unwrap()
                    .unwrap();
            }
        }
        assert_eq!(budget.used_bytes(), GLOBAL_IN_FLIGHT_BYTES);
        for round in 0..2000 {
            for (index, flow) in flows.iter().enumerate() {
                let oldest = last[index] - 3;
                flow.acknowledge("main", &ack(&oldest.to_string())).unwrap();
                assert_eq!(budget.used_bytes(), GLOBAL_IN_FLIGHT_BYTES - 512 * 1024);
                last[index] += 1;
                assert_eq!(
                    flow.try_send(&budget, "result", 512 * 1024).unwrap(),
                    Some(last[index].to_string())
                );
                let snapshot = flow.diagnostics().unwrap();
                assert_eq!(snapshot.pending_batches, 4);
                assert_eq!(snapshot.pending_bytes, QUERY_IN_FLIGHT_BYTES as u32);
                if round % 100 == 0 {
                    assert!(
                        flow.acknowledge("main", &ack(&(last[index] + 1).to_string()))
                            .is_err()
                    );
                }
            }
            assert_eq!(budget.used_bytes(), GLOBAL_IN_FLIGHT_BYTES);
        }
        drop(flows);
        assert_eq!(budget.used_bytes(), 0);
    }

    #[tokio::test]
    async fn finishing_a_query_wakes_a_credit_wait_without_the_15s_timeout() {
        let budget = FlowBudget::default();
        let flow = flow();
        for _ in 0..QUERY_IN_FLIGHT_BATCHES {
            flow.try_send(&budget, "result", 512 * 1024)
                .unwrap()
                .unwrap();
        }
        let started = std::time::Instant::now();
        let waiter = tokio::spawn({
            let finished = flow.finished();
            async move {
                let mut finished = finished;
                let _ = finished
                    .wait_for(|done| *done)
                    .await
                    .map_err(|_| "sender dropped");
            }
        });
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        flow.finish();
        tokio::time::timeout(std::time::Duration::from_secs(1), waiter)
            .await
            .expect("finish must wake a credit waiter immediately")
            .unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
    }
}
