use super::{
    batch::BatchBuilder,
    flow::{FlowBudget, QueryFlow},
};
use crate::{
    error::{AppError, AppResult},
    models::database::*,
};
use std::time::{Duration, Instant};
fn failed() -> AppError {
    AppError::new(
        "database_result_protocol",
        "数据库结果协议异常，已停止读取。",
    )
}
pub const PREVIEW_ROWS: u64 = 10_000;
pub const PREVIEW_BYTES: usize = 32 * 1024 * 1024;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OutputLimits {
    pub rows: u64,
    pub bytes: usize,
}
impl Default for OutputLimits {
    fn default() -> Self {
        Self {
            rows: PREVIEW_ROWS,
            bytes: PREVIEW_BYTES,
        }
    }
}
pub struct QuerySummary {
    pub rows_read: u64,
    pub truncation: Option<DatabaseTruncationReason>,
}
pub(super) struct Output<'a> {
    pub(super) flow: &'a QueryFlow,
    pub(super) budget: &'a FlowBudget,
    pub(super) emit: &'a (dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
    pub(super) bytes: usize,
    pub(super) limits: OutputLimits,
}
impl Output<'_> {
    pub(super) async fn batch(&mut self, id: &str, mut builder: BatchBuilder) -> AppResult<bool> {
        if builder.rows() == 0 {
            return Ok(true);
        }
        let _construction = builder.take_reservation();
        let batch = builder.finish();
        let bytes = serde_json::to_vec(&batch).map_err(|_| failed())?.len();
        if self.bytes + bytes > self.limits.bytes {
            return Ok(false);
        }
        let sequence = self.wait_for_credit(id, bytes).await?;
        (self.emit)(DatabaseQueryEventBody::Batch {
            result_set_id: id.into(),
            sequence,
            batch,
        })?;
        self.bytes += bytes;
        Ok(true)
    }

    /// Waiting for a consumer is part of reading, not an independent sleep.
    /// A canceled query or a lost transport must release the worker and its
    /// construction credit immediately instead of waiting out the 15s window.
    async fn wait_for_credit(&self, id: &str, bytes: usize) -> AppResult<String> {
        let started = Instant::now();
        let mut finished = self.flow.finished();
        loop {
            if let Some(sequence) = self.flow.try_send(self.budget, id, bytes)? {
                return Ok(sequence);
            }
            if started.elapsed() >= Duration::from_secs(15) {
                return Err(AppError::new(
                    "database_consumer_timeout",
                    "结果页面未及时确认，已停止继续读取。",
                ));
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(20)) => {}
                result = finished.changed() => {
                    // `changed()` resolves only on a transition, so this branch
                    // always exits the loop rather than spinning.
                    if result.is_err() || *finished.borrow() {
                        return Err(AppError::new(
                            "database_query_closed",
                            "查询已结束，停止继续读取结果。",
                        ));
                    }
                }
            }
        }
    }
}
