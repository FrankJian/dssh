use crate::{
    database::{
        connection::DatabaseConnection,
        flow::{FlowBudget, QueryFlow},
    },
    error::{AppError, AppResult},
    models::{database::*, database_catalog::*},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::sync::{Mutex, atomic::AtomicU64};
const MAX_BYTES: usize = 1024 * 1024;
#[derive(Default)]
pub(super) struct Collected {
    pub(super) columns: Vec<String>,
    pub(super) rows: Vec<Vec<DatabaseCatalogCell>>,
    bytes: usize,
    pub(super) truncated: bool,
}
fn invalid() -> AppError {
    AppError::new("database_catalog_result", "结构查询结果无效或超过限制。")
}
impl Collected {
    fn push(&mut self, batch: DatabaseBatch, limit: usize) -> AppResult<()> {
        let count = batch.row_count as usize;
        if count > 500 || batch.columns.len() != self.columns.len() {
            return Err(invalid());
        }
        // Decode one bounded driver batch, never a whole table or catalog.
        let mut data = Vec::with_capacity(batch.columns.len());
        for column in &batch.columns {
            if column.data.len() > MAX_BYTES * 2
                || column.ends.len() != count
                || column.nulls.len() != count.div_ceil(8)
                || column.truncated.len() != count.div_ceil(8)
            {
                return Err(invalid());
            }
            let bytes = STANDARD.decode(&column.data).map_err(|_| invalid())?;
            if bytes.len() > MAX_BYTES
                || column.ends.last().copied().unwrap_or(0) as usize != bytes.len()
            {
                return Err(invalid());
            }
            data.push(bytes);
        }
        for row in 0..count {
            if self.rows.len() >= limit {
                self.truncated = true;
                break;
            }
            let mut cells = Vec::with_capacity(batch.columns.len());
            let mut size = 2usize;
            for (index, column) in batch.columns.iter().enumerate() {
                let start = if row == 0 {
                    0
                } else {
                    column.ends[row - 1] as usize
                };
                let end = column.ends[row] as usize;
                let bytes = data[index]
                    .get(start..end)
                    .filter(|b| b.len() <= 4096)
                    .ok_or_else(invalid)?;
                let is_null = column.nulls[row / 8] & (1 << (row % 8)) != 0;
                let truncated = column.truncated[row / 8] & (1 << (row % 8)) != 0;
                if column.value_kind == DatabaseValueKind::Binary && !is_null {
                    return Err(invalid());
                }
                let text = if is_null {
                    None
                } else {
                    Some(
                        std::str::from_utf8(bytes)
                            .map_err(|_| invalid())?
                            .to_owned(),
                    )
                };
                self.truncated |= truncated;
                let cell = DatabaseCatalogCell { text, truncated };
                size += serde_json::to_vec(&cell).map_err(|_| invalid())?.len() + 1;
                cells.push(cell);
            }
            if self.bytes + size > MAX_BYTES {
                self.truncated = true;
                break;
            }
            self.bytes += size;
            self.rows.push(cells);
        }
        Ok(())
    }
}

// The caller owns an isolated connection and validates SQL before dispatch.
pub(super) async fn read_rows(
    connection: &DatabaseConnection,
    sql: String,
    budget: &FlowBudget,
    limit: usize,
    limits: super::query_output::OutputLimits,
) -> AppResult<Collected> {
    let identity = DatabaseQuerySubscription {
        query_id: "bounded-read".into(),
        session_id: "bounded-read".into(),
        session_generation: "bounded-read".into(),
        subscription_generation: "bounded-read".into(),
        owner_window: "bounded-read".into(),
    };
    let flow = QueryFlow::new(identity);
    let collected = Mutex::new(Collected::default());
    let emit = |body| {
        match body {
            DatabaseQueryEventBody::Columns { columns, .. } => {
                let mut c = collected.lock().map_err(|_| invalid())?;
                if !c.columns.is_empty()
                    || columns.is_empty()
                    || columns.len() > 32
                    || columns.iter().any(|column| column.name.len() > 128)
                {
                    return Err(invalid());
                }
                c.columns = columns.into_iter().map(|col| col.name).collect();
                c.bytes = serde_json::to_vec(&c.columns).map_err(|_| invalid())?.len() + 512;
            }
            DatabaseQueryEventBody::Batch {
                result_set_id,
                sequence,
                batch,
            } => {
                collected
                    .lock()
                    .map_err(|_| invalid())?
                    .push(batch, limit)?;
                flow.acknowledge(
                    "bounded-read",
                    &DatabaseBatchAck {
                        query: DatabaseQueryControl {
                            query_id: "bounded-read".into(),
                            session_generation: "bounded-read".into(),
                            subscription_generation: "bounded-read".into(),
                        },
                        result_set_id,
                        sequence,
                    },
                )?;
            }
            _ => {}
        }
        Ok(())
    };
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        connection.run_with_output(
            sql,
            false,
            &flow,
            budget,
            std::sync::Arc::new(AtomicU64::new(0)),
            &emit,
            limits,
        ),
    )
    .await;
    flow.close()?;
    let mut c = collected.into_inner().map_err(|_| invalid())?;
    let summary = result
        .map_err(|_| AppError::new("database_catalog_timeout", "查询超时，请缩小范围。"))??;
    c.truncated |= summary.truncation.is_some();
    Ok(c)
}
