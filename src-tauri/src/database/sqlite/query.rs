use super::*;
use crate::database::{
    batch::{BATCH_BYTES, BatchBuilder, RowAdmission, VALUE_MAX_BYTES, VALUE_PREVIEW_BYTES},
    query_output::OutputLimits,
};
use rusqlite::{fallible_iterator::FallibleIterator, types::ValueRef};
use std::borrow::Cow;
pub(super) enum Event {
    Batch {
        id: String,
        builder: BatchBuilder,
        reply: oneshot::Sender<AppResult<bool>>,
    },
    Control {
        body: DatabaseQueryEventBody,
        reply: oneshot::Sender<AppResult<()>>,
    },
}
fn sqlite_params(params: &[Option<String>]) -> Vec<rusqlite::types::Value> {
    params
        .iter()
        .map(|value| {
            value.as_ref().map_or(rusqlite::types::Value::Null, |text| {
                rusqlite::types::Value::Text(text.clone())
            })
        })
        .collect()
}
fn control(send: &mpsc::Sender<Event>, body: DatabaseQueryEventBody) -> AppResult<()> {
    let (reply, receive) = oneshot::channel();
    send.blocking_send(Event::Control { body, reply })
        .map_err(|_| cancelled())?;
    receive.blocking_recv().map_err(|_| cancelled())?
}
fn publish(send: &mpsc::Sender<Event>, id: &str, builder: BatchBuilder) -> AppResult<bool> {
    if builder.rows() == 0 {
        return Ok(true);
    }
    let (reply, receive) = oneshot::channel();
    send.blocking_send(Event::Batch {
        id: id.into(),
        builder,
        reply,
    })
    .map_err(|_| cancelled())?;
    receive.blocking_recv().map_err(|_| cancelled())?
}
type ValuePreview<'a> = (Option<Cow<'a, [u8]>>, DatabaseValueKind, bool);
fn preview(value: ValueRef<'_>) -> AppResult<ValuePreview<'_>> {
    let (data, kind, full) = match value {
        ValueRef::Null => return Ok((None, DatabaseValueKind::Text, false)),
        ValueRef::Integer(value) => {
            let bytes = value.to_string().into_bytes();
            let n = bytes.len();
            (Cow::Owned(bytes), DatabaseValueKind::Integer, n)
        }
        ValueRef::Real(value) => {
            let bytes = value.to_string().into_bytes();
            let n = bytes.len();
            (Cow::Owned(bytes), DatabaseValueKind::Decimal, n)
        }
        ValueRef::Text(bytes) => {
            if bytes.len() > VALUE_MAX_BYTES {
                return Err(AppError::new(
                    "database_result_limit",
                    "SQLite 单值超过读取上限。",
                ));
            }
            let text = std::str::from_utf8(bytes).map_err(|_| {
                AppError::new(
                    "database_encoding",
                    "SQLite 文本不是有效 UTF-8，请显式转换后查询。",
                )
            })?;
            let mut end = text.len().min(VALUE_PREVIEW_BYTES);
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            (
                Cow::Borrowed(&bytes[..end]),
                DatabaseValueKind::Text,
                bytes.len(),
            )
        }
        ValueRef::Blob(bytes) => {
            if bytes.len() > VALUE_MAX_BYTES {
                return Err(AppError::new(
                    "database_result_limit",
                    "SQLite 二进制超过读取上限。",
                ));
            }
            (
                Cow::Borrowed(&bytes[..bytes.len().min(VALUE_PREVIEW_BYTES)]),
                DatabaseValueKind::Binary,
                bytes.len(),
            )
        }
    };
    let truncated = data.len() < full;
    Ok((Some(data), kind, truncated))
}
impl Worker {
    pub(super) fn run_bound(
        &self,
        sql: &str,
        params: &[Option<String>],
        budget: &FlowBudget,
        progress: &AtomicU64,
        send: mpsc::Sender<Event>,
    ) -> AppResult<QuerySummary> {
        self.run_bound_with_limits(sql, params, budget, progress, send, OutputLimits::default())
    }
    pub(super) fn run_bound_with_limits(
        &self,
        sql: &str,
        params: &[Option<String>],
        budget: &FlowBudget,
        progress: &AtomicU64,
        send: mpsc::Sender<Event>,
        limits: OutputLimits,
    ) -> AppResult<QuerySummary> {
        if sql.is_empty() || sql.len() > 2 * 1024 * 1024 {
            return Err(AppError::new(
                "database_sql_limit",
                "SQL 为空或超过 2 MiB 上限。",
            ));
        }
        self.check_heap()?;
        let mut statement = self.connection.prepare(sql).map_err(|e| self.error(e))?;
        let columns: Vec<_> = statement
            .columns()
            .zip(statement.columns_with_metadata())
            .map(|(column, metadata)| DatabaseColumn {
                name: column.name().to_owned(),
                type_name: column.decl_type().unwrap_or("dynamic").to_owned(),
                nullable: None,
                origin: match (
                    metadata.database_name(),
                    metadata.table_name(),
                    metadata.origin_name(),
                ) {
                    (Some(schema), Some(table), Some(column)) => Some(DatabaseColumnOrigin {
                        schema: schema.into(),
                        table: table.into(),
                        column: column.into(),
                    }),
                    _ => None,
                },
            })
            .collect();
        let column_count = statement.column_count();
        if column_count == 0 {
            let values = sqlite_params(params);
            let before = self.connection.total_changes();
            statement
                .execute(rusqlite::params_from_iter(values.iter()))
                .map_err(|e| self.error(e))?;
            // changes() counts the direct row; total_changes() also includes triggers.
            let changed = if self.connection.total_changes() > before {
                self.connection.changes()
            } else {
                0
            };
            control(
                &send,
                DatabaseQueryEventBody::Affected {
                    statement_index: 0,
                    rows_affected: changed.to_string(),
                },
            )?;
            return Ok(QuerySummary {
                rows_read: 0,
                truncation: None,
            });
        }
        control(
            &send,
            DatabaseQueryEventBody::Columns {
                result_set_id: "1".into(),
                columns,
            },
        )?;
        let values = sqlite_params(params);
        let mut rows = statement
            .query(rusqlite::params_from_iter(values.iter()))
            .map_err(|e| self.error(e))?;
        // The bound path renders every value through SQLite's text/binary
        // representation, so all columns use the Text packing rules.
        let kinds: Vec<_> = (0..column_count).map(|_| DatabaseValueKind::Text).collect();
        let mut builder = Some(BatchBuilder::with_budget(&kinds, budget)?);
        let mut read = 0u64;
        let mut truncation = None;
        while let Some(row) = rows.next().map_err(|e| self.error(e))? {
            self.check_heap()?;
            read += 1;
            progress.store(read, Ordering::Release);
            if read > limits.rows {
                truncation.get_or_insert(DatabaseTruncationReason::RowLimit);
                continue;
            }
            let mut values = Vec::with_capacity(kinds.len());
            let mut flags = Vec::with_capacity(kinds.len());
            for column in 0..kinds.len() {
                let (value, _, truncated) =
                    preview(row.get_ref(column).map_err(|e| self.error(e))?)?;
                values.push(value);
                flags.push(truncated);
            }
            let refs: Vec<Option<&[u8]>> = values.iter().map(|value| value.as_deref()).collect();
            if builder
                .as_mut()
                .ok_or_else(cancelled)?
                .push_previews(&refs, &flags)?
                == RowAdmission::Full
            {
                if !publish(&send, "1", builder.take().ok_or_else(cancelled)?)? {
                    truncation.get_or_insert(DatabaseTruncationReason::ByteLimit);
                    continue;
                }
                let mut next = BatchBuilder::with_budget(&kinds, budget)?;
                next.push_previews(&refs, &flags)?;
                builder = Some(next);
            }
        }
        if let Some(current) = builder.take()
            && !publish(&send, "1", current)?
        {
            truncation.get_or_insert(DatabaseTruncationReason::ByteLimit);
        }
        Ok(QuerySummary {
            rows_read: read,
            truncation,
        })
    }

    pub(super) fn run_with_limits(
        &self,
        sql: &str,
        budget: &FlowBudget,
        progress: &AtomicU64,
        send: mpsc::Sender<Event>,
        limits: OutputLimits,
    ) -> AppResult<QuerySummary> {
        if sql.is_empty() || sql.len() > 2 * 1024 * 1024 {
            return Err(AppError::new(
                "database_sql_limit",
                "SQL 为空或超过 2 MiB 上限。",
            ));
        }
        self.check_heap()?;
        let mut batch = rusqlite::Batch::new(&self.connection, sql);
        let mut index = 0;
        let mut set = 0;
        let mut read = 0;
        let mut truncation = None;
        let mut display = true;
        while let Some(mut statement) = batch.next().map_err(|e| self.error(e))? {
            if index >= 1000 {
                return Err(AppError::new(
                    "database_sql_limit",
                    "单次脚本语句过多，请缩小执行范围。",
                ));
            }
            if self.shared.closing.load(Ordering::Acquire)
                || self.shared.epoch.load(Ordering::Acquire)
                    != self.shared.expected.load(Ordering::Acquire)
            {
                return Err(cancelled());
            }
            let columns: Vec<_> = statement
                .columns()
                .zip(statement.columns_with_metadata())
                .map(|(column, metadata)| DatabaseColumn {
                    name: column.name().to_owned(),
                    type_name: column.decl_type().unwrap_or("dynamic").to_owned(),
                    nullable: None,
                    origin: match (
                        metadata.database_name(),
                        metadata.table_name(),
                        metadata.origin_name(),
                    ) {
                        (Some(schema), Some(table), Some(column)) => Some(DatabaseColumnOrigin {
                            schema: schema.into(),
                            table: table.into(),
                            column: column.into(),
                        }),
                        _ => None,
                    },
                })
                .collect();
            let before_changes = self.connection.total_changes();
            let readonly = statement.readonly();
            let column_count = columns.len();
            if column_count == 0 {
                statement.execute([]).map_err(|e| self.error(e))?;
                control(
                    &send,
                    DatabaseQueryEventBody::Affected {
                        statement_index: index,
                        rows_affected: if readonly {
                            "0".into()
                        } else {
                            if self.connection.total_changes() > before_changes {
                                self.connection.changes().to_string()
                            } else {
                                "0".into()
                            }
                        },
                    },
                )?;
            } else {
                set += 1;
                let id = set.to_string();
                control(
                    &send,
                    DatabaseQueryEventBody::Columns {
                        result_set_id: id.clone(),
                        columns,
                    },
                )?;
                let mut rows = statement.query([]).map_err(|e| self.error(e))?;
                let mut builder: Option<BatchBuilder> = None;
                let mut kinds = Vec::new();
                let mut statement_rows = 0u64;
                let mut last = Instant::now();
                while let Some(row) = rows.next().map_err(|e| self.error(e))? {
                    self.check_heap()?;
                    read += 1;
                    statement_rows += 1;
                    progress.store(read, Ordering::Release);
                    if read > limits.rows {
                        if truncation != Some(DatabaseTruncationReason::ByteLimit) {
                            truncation = Some(DatabaseTruncationReason::RowLimit);
                        }
                        continue;
                    }
                    if !display {
                        continue;
                    }
                    let mut values = Vec::with_capacity(column_count);
                    let mut flags = Vec::with_capacity(column_count);
                    let mut row_kinds = Vec::with_capacity(column_count);
                    let mut bytes = 0;
                    for column in 0..column_count {
                        let (value, kind, truncated) =
                            preview(row.get_ref(column).map_err(|e| self.error(e))?)?;
                        bytes += value.as_ref().map_or(0, |v| v.len());
                        if bytes > BATCH_BYTES * 3 / 4 {
                            return Err(AppError::new(
                                "database_result_limit",
                                "单行结果过宽，请选择更少的列。",
                            ));
                        }
                        values.push(value);
                        flags.push(truncated);
                        row_kinds.push(kind);
                    }
                    if truncation.is_none() && flags.iter().any(|flag| *flag) {
                        truncation = Some(DatabaseTruncationReason::ValueLimit);
                    }
                    if kinds != row_kinds {
                        if let Some(current) = builder.take()
                            && !publish(&send, &id, current)?
                        {
                            display = false;
                            truncation = Some(DatabaseTruncationReason::ByteLimit);
                        }
                        kinds = row_kinds;
                    }
                    if !display {
                        continue;
                    }
                    if builder.is_none() {
                        builder = Some(BatchBuilder::with_budget(&kinds, budget)?);
                    }
                    let refs: Vec<_> = values.iter().map(|v| v.as_deref()).collect();
                    if builder.as_mut().unwrap().push_previews(&refs, &flags)? == RowAdmission::Full
                    {
                        if !publish(&send, &id, builder.take().unwrap())? {
                            display = false;
                            truncation = Some(DatabaseTruncationReason::ByteLimit);
                            continue;
                        }
                        let mut next = BatchBuilder::with_budget(&kinds, budget)?;
                        next.push_previews(&refs, &flags)?;
                        builder = Some(next);
                        last = Instant::now();
                    }
                    if last.elapsed() >= Duration::from_millis(50) {
                        if !publish(&send, &id, builder.take().unwrap())? {
                            display = false;
                            truncation = Some(DatabaseTruncationReason::ByteLimit);
                        }
                        last = Instant::now();
                    }
                }
                if let Some(current) = builder.take()
                    && !publish(&send, &id, current)?
                {
                    display = false;
                    truncation = Some(DatabaseTruncationReason::ByteLimit);
                }
                control(
                    &send,
                    DatabaseQueryEventBody::Affected {
                        statement_index: index,
                        rows_affected: if readonly {
                            statement_rows.to_string()
                        } else {
                            if self.connection.total_changes() > before_changes {
                                self.connection.changes().to_string()
                            } else {
                                "0".into()
                            }
                        },
                    },
                )?;
            }
            self.observe_transaction();
            index += 1;
        }
        Ok(QuerySummary {
            rows_read: read,
            truncation,
        })
    }
}
