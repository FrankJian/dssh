//! Sequential simple-query execution; SQL is sent verbatim and never rewritten.
use super::{
    batch::{BatchBuilder, RowAdmission},
    flow::{FlowBudget, QueryFlow},
    postgres::PostgresConnection,
    postgres_metadata::{PgColumn, decode_bytea_preview},
};
use crate::{
    error::{AppError, AppResult},
    models::database::*,
};
use futures::TryStreamExt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio_postgres::SimpleQueryMessage;

use super::query_output::{Output, QuerySummary};
pub use super::query_output::{OutputLimits, PREVIEW_BYTES, PREVIEW_ROWS};

fn bound_error(error: tokio_postgres::Error) -> AppError {
    pg_error(error)
}

/// Executes one internally generated statement with bound text parameters.
/// The normal user-SQL path remains `simple_query_raw` and is never rewritten.
pub fn run_bound<'a>(
    connection: &'a PostgresConnection,
    sql: &'a str,
    params: &'a [Option<String>],
    flow: &'a QueryFlow,
    budget: &'a FlowBudget,
    progress: &'a AtomicU64,
    emit: &'a (dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
) -> futures::future::BoxFuture<'a, AppResult<QuerySummary>> {
    Box::pin(async move {
        connection.metadata().clear()?;
        let refs: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = params
            .iter()
            .map(|value| value as &(dyn tokio_postgres::types::ToSql + Sync))
            .collect();
        let stream = connection
            .client
            .query_raw(sql, refs)
            .await
            .map_err(bound_error)?;
        futures::pin_mut!(stream);
        let mut output = Output {
            flow,
            budget,
            emit,
            bytes: 0,
            limits: Default::default(),
        };
        let mut columns: Vec<PgColumn> = Vec::new();
        let mut builder: Option<BatchBuilder> = None;
        let mut rows = 0u64;
        let mut shown = 0u64;
        let mut set = 0u32;
        let mut truncation = None;
        loop {
            let next =
                match tokio::time::timeout(Duration::from_millis(50), stream.try_next()).await {
                    Ok(next) => next.map_err(bound_error)?,
                    Err(_) => {
                        if let Some(current) = builder.take() {
                            if !output.batch(&set.to_string(), current).await? {
                                truncation = Some(DatabaseTruncationReason::ByteLimit);
                            }
                            builder = Some(BatchBuilder::with_budget(
                                &columns.iter().map(PgColumn::kind).collect::<Vec<_>>(),
                                budget,
                            )?);
                        }
                        continue;
                    }
                };
            let Some(row) = next else { break };
            if columns.is_empty() {
                set += 1;
                columns = row
                    .columns()
                    .iter()
                    .map(|column| PgColumn {
                        name: column.name().to_owned(),
                        table_oid: 0,
                        attribute: 0,
                        type_oid: column.type_().oid(),
                    })
                    .collect();
                emit(DatabaseQueryEventBody::Columns {
                    result_set_id: set.to_string(),
                    columns: columns.iter().map(PgColumn::public).collect(),
                })?;
                builder = Some(BatchBuilder::with_budget(
                    &columns.iter().map(PgColumn::kind).collect::<Vec<_>>(),
                    budget,
                )?);
            }
            rows = rows.checked_add(1).ok_or_else(failed)?;
            progress.store(rows, Ordering::Release);
            if shown >= PREVIEW_ROWS {
                if truncation != Some(DatabaseTruncationReason::ByteLimit) {
                    truncation = Some(DatabaseTruncationReason::RowLimit);
                }
                continue;
            }
            if truncation == Some(DatabaseTruncationReason::ByteLimit) {
                continue;
            }
            // Parameter binding still uses text output; decode via the same
            // lossless text representation as simple-query rows.
            let mut cells = Vec::with_capacity(columns.len());
            let mut flags = Vec::with_capacity(columns.len());
            for (index, column) in columns.iter().enumerate() {
                let text: Option<String> =
                    row.try_get::<_, Option<String>>(index).map_err(pg_error)?;
                let (cell, truncated_flag) = if let Some(text) = text {
                    if column.kind() == DatabaseValueKind::Binary {
                        let decoded = decode_bytea_preview(&text)?;
                        (Some(decoded.bytes), decoded.truncated)
                    } else {
                        if text.len() > super::batch::VALUE_MAX_BYTES {
                            return Err(AppError::new(
                                "database_result_limit",
                                "单个值超过可读取上限，请缩小查询。",
                            ));
                        }
                        let mut end = text.len().min(super::batch::VALUE_PREVIEW_BYTES);
                        while !text.is_char_boundary(end) {
                            end -= 1;
                        }
                        (Some(text.as_bytes()[..end].to_vec()), text.len() > end)
                    }
                } else {
                    (None, false)
                };
                cells.push(cell);
                flags.push(truncated_flag);
            }
            if truncation.is_none() && flags.iter().any(|flag| *flag) {
                truncation = Some(DatabaseTruncationReason::ValueLimit);
            }
            let refs: Vec<Option<&[u8]>> = cells.iter().map(|cell| cell.as_deref()).collect();
            let current = builder.as_mut().ok_or_else(failed)?;
            if current.push_previews(&refs, &flags)? == RowAdmission::Full {
                let full = builder.take().ok_or_else(failed)?;
                if !output.batch(&set.to_string(), full).await? {
                    truncation = Some(DatabaseTruncationReason::ByteLimit);
                }
                builder = Some(BatchBuilder::with_budget(
                    &columns.iter().map(PgColumn::kind).collect::<Vec<_>>(),
                    budget,
                )?);
                if truncation != Some(DatabaseTruncationReason::ByteLimit) {
                    builder
                        .as_mut()
                        .ok_or_else(failed)?
                        .push_previews(&refs, &flags)?;
                }
            }
            shown += 1;
        }
        if let Some(current) = builder.take()
            && !output.batch(&set.to_string(), current).await?
        {
            truncation = Some(DatabaseTruncationReason::ByteLimit);
        }
        if let Some(count) = stream.as_ref().get_ref().rows_affected() {
            emit(DatabaseQueryEventBody::Affected {
                statement_index: 0,
                rows_affected: count.to_string(),
            })?;
        }
        // Extended queries derive columns from Row, not the simple-query
        // description queue. Drain its side channel only after stream EOF.
        connection.metadata().clear()?;
        Ok(QuerySummary {
            rows_read: rows,
            truncation,
        })
    })
}
/// The caller owns cancellation and must fence protocol completion after any error
/// before reusing the connection. Dropping this future alone does not cancel SQL.
pub fn run<'a>(
    connection: &'a PostgresConnection,
    sql: &'a str,
    flow: &'a QueryFlow,
    budget: &'a FlowBudget,
    progress: &'a AtomicU64,
    emit: &'a (dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
) -> futures::future::BoxFuture<'a, AppResult<QuerySummary>> {
    run_with_limits(
        connection,
        sql,
        flow,
        budget,
        progress,
        emit,
        OutputLimits::default(),
    )
}

pub fn run_with_limits<'a>(
    connection: &'a PostgresConnection,
    sql: &'a str,
    flow: &'a QueryFlow,
    budget: &'a FlowBudget,
    progress: &'a AtomicU64,
    emit: &'a (dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
    limits: OutputLimits,
) -> futures::future::BoxFuture<'a, AppResult<QuerySummary>> {
    Box::pin(async move {
        let origins = super::postgres_origins::resolve(connection, sql).await;
        connection.metadata().clear()?;
        let stream = connection
            .client
            .simple_query_raw(sql)
            .await
            .map_err(pg_error)?;
        futures::pin_mut!(stream);
        let mut output = Output {
            flow,
            budget,
            emit,
            bytes: 0,
            limits,
        };
        let mut columns: Vec<PgColumn> = Vec::new();
        let mut builder: Option<BatchBuilder> = None;
        let mut rows = 0u64;
        let mut shown = 0u64;
        let mut set = 0u32;
        let mut statement = 0u32;
        let mut truncation = None;
        loop {
            // `timeout` would only fire when the stream returns Pending. A
            // driver that yields a row every few milliseconds never reaches
            // that state, so race an explicit timer instead: a small result
            // must be published instead of buffered until it fills a batch.
            let message = tokio::select! {
                biased;
                message = stream.try_next() => message.map_err(pg_error)?,
                () = tokio::time::sleep(Duration::from_millis(50)) => {
                    if let Some(current) = builder.take() {
                        if !output.batch(&set.to_string(), current).await? {
                            truncation = Some(DatabaseTruncationReason::ByteLimit);
                        }
                        builder = Some(BatchBuilder::with_budget(
                            &columns.iter().map(PgColumn::kind).collect::<Vec<_>>(),
                            budget,
                        )?);
                    }
                    continue;
                }
            };
            let Some(message) = message else {
                break;
            };
            match message {
                SimpleQueryMessage::RowDescription(names) => {
                    set += 1;
                    if set > 1000 {
                        return Err(AppError::new(
                            "database_result_limit",
                            "脚本结果集数量超过上限。",
                        ));
                    }
                    columns = connection.metadata().pop()?;
                    if columns.len() != names.len()
                        || columns
                            .iter()
                            .zip(names.iter())
                            .any(|(a, b)| a.name != b.name())
                    {
                        return Err(failed());
                    }
                    emit(DatabaseQueryEventBody::Columns {
                        result_set_id: set.to_string(),
                        columns: columns
                            .iter()
                            .map(|column| super::postgres_origins::public(column, &origins))
                            .collect(),
                    })?;
                    builder = Some(BatchBuilder::with_budget(
                        &columns.iter().map(PgColumn::kind).collect::<Vec<_>>(),
                        budget,
                    )?);
                }
                SimpleQueryMessage::Row(row) => {
                    rows = rows.checked_add(1).ok_or_else(failed)?;
                    progress.store(rows, Ordering::Release);
                    if shown >= limits.rows {
                        if truncation != Some(DatabaseTruncationReason::ByteLimit) {
                            truncation = Some(DatabaseTruncationReason::RowLimit);
                        }
                        continue;
                    }
                    if truncation == Some(DatabaseTruncationReason::ByteLimit) {
                        continue;
                    }
                    let (cells, flags) =
                        row_previews(&columns, |index| row.try_get(index).map_err(pg_error))?;
                    if truncation.is_none() && flags.iter().any(|flag| *flag) {
                        truncation = Some(DatabaseTruncationReason::ValueLimit);
                    }
                    let refs: Vec<_> = cells.iter().map(|cell| cell.as_deref()).collect();
                    let current = builder.as_mut().ok_or_else(failed)?;
                    if current.push_previews(&refs, &flags)? == RowAdmission::Full {
                        let full = builder.take().ok_or_else(failed)?;
                        if !output.batch(&set.to_string(), full).await? {
                            truncation = Some(DatabaseTruncationReason::ByteLimit);
                        }
                        builder = Some(BatchBuilder::with_budget(
                            &columns.iter().map(PgColumn::kind).collect::<Vec<_>>(),
                            budget,
                        )?);
                        if truncation != Some(DatabaseTruncationReason::ByteLimit) {
                            builder
                                .as_mut()
                                .ok_or_else(failed)?
                                .push_previews(&refs, &flags)?;
                        }
                    }
                    shown += 1;
                }
                SimpleQueryMessage::CommandComplete(count) => {
                    if let Some(current) = builder.take()
                        && !output.batch(&set.to_string(), current).await?
                    {
                        truncation = Some(DatabaseTruncationReason::ByteLimit);
                    }
                    emit(DatabaseQueryEventBody::Affected {
                        statement_index: statement,
                        rows_affected: count.to_string(),
                    })?;
                    statement += 1;
                }
                _ => return Err(failed()),
            }
        }
        Ok(QuerySummary {
            rows_read: rows,
            truncation,
        })
    })
}
type PreviewCells<'a> = Vec<Option<std::borrow::Cow<'a, [u8]>>>;
fn row_previews<'a>(
    columns: &[PgColumn],
    read: impl Fn(usize) -> AppResult<Option<&'a str>>,
) -> AppResult<(PreviewCells<'a>, Vec<bool>)> {
    let mut cells = Vec::with_capacity(columns.len());
    let mut flags = Vec::with_capacity(columns.len());
    let mut preview_bytes = 0usize;
    for (index, column) in columns.iter().enumerate() {
        let value = read(index)?;
        let (cell, truncated) = if let Some(text) = value {
            if column.kind() == DatabaseValueKind::Binary {
                let decoded = decode_bytea_preview(text)?;
                (
                    Some(std::borrow::Cow::Owned(decoded.bytes)),
                    decoded.truncated,
                )
            } else {
                if text.len() > super::batch::VALUE_MAX_BYTES {
                    return Err(AppError::new(
                        "database_result_limit",
                        "单个值超过可读取上限，请缩小查询。",
                    ));
                }
                {
                    let mut end = text.len().min(super::batch::VALUE_PREVIEW_BYTES);
                    while !text.is_char_boundary(end) {
                        end -= 1;
                    }
                    (
                        Some(std::borrow::Cow::Borrowed(&text.as_bytes()[..end])),
                        text.len() > end,
                    )
                }
            }
        } else {
            (None, false)
        };
        preview_bytes += cell
            .as_ref()
            .map_or(0, |v| v.len().min(super::batch::VALUE_PREVIEW_BYTES));
        if preview_bytes > super::batch::BATCH_BYTES * 3 / 4 {
            return Err(AppError::new(
                "database_result_limit",
                "单行结果过宽，请选择更少的列。",
            ));
        }
        cells.push(cell);
        flags.push(truncated);
    }
    Ok((cells, flags))
}
pub fn pg_error(error: tokio_postgres::Error) -> AppError {
    let (code, message) = match error.code().map(|code| code.code()) {
        Some("57014") => (
            "database_query_cancelled",
            "数据库已停止本次语句（取消或超时）。",
        ),
        Some("25006") => ("database_read_only", "数据库只读策略拒绝了本次写入。"),
        Some("42501") => (
            "database_permission",
            "当前数据库账号没有执行本次操作的权限。",
        ),
        Some("42601") => ("database_sql_syntax", "SQL 语法错误，请检查编辑器内容。"),
        Some(_) => (
            "database_query_failed",
            "数据库拒绝本次语句，请检查语句、对象和约束。",
        ),
        None => (
            "database_query_unknown",
            "连接中断或协议异常，本次结果未知，请重新连接。",
        ),
    };
    let position = error
        .as_db_error()
        .and_then(|error| match error.position() {
            Some(tokio_postgres::error::ErrorPosition::Original(position)) => Some(*position),
            _ => None,
        });
    AppError::new(
        code,
        position
            .map(|position| format!("{message}（SQL 第 {position} 个字符）"))
            .unwrap_or_else(|| message.into()),
    )
}
fn failed() -> AppError {
    AppError::new(
        "database_result_protocol",
        "数据库结果协议异常，已停止读取。",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::postgres::tests::synthetic_config;
    use std::sync::{Arc, Mutex};
    #[tokio::test]
    #[ignore = "requires explicitly configured synthetic PostgreSQL"]
    async fn synthetic_streaming_preserves_types_multisets_and_exact_preview_boundary() {
        let connection = PostgresConnection::connect(
            synthetic_config(
                std::env::var("DSSH_DATABASE_TEST_PORT")
                    .expect("set synthetic loopback PostgreSQL port")
                    .parse()
                    .unwrap(),
            ),
            Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
            None,
            None,
        )
        .await
        .unwrap();
        let identity = DatabaseQuerySubscription {
            query_id: "query".into(),
            session_id: "session".into(),
            session_generation: "generation".into(),
            subscription_generation: "subscription".into(),
            owner_window: "test".into(),
        };
        let flow = Arc::new(QueryFlow::new(identity));
        let budget = FlowBudget::default();
        let events = Mutex::new(Vec::new());
        let emit = |body| {
            if let DatabaseQueryEventBody::Batch {
                ref result_set_id,
                ref sequence,
                ..
            } = body
            {
                flow.acknowledge(
                    "test",
                    &DatabaseBatchAck {
                        query: DatabaseQueryControl {
                            query_id: "query".into(),
                            session_generation: "generation".into(),
                            subscription_generation: "subscription".into(),
                        },
                        result_set_id: result_set_id.clone(),
                        sequence: sequence.clone(),
                    },
                )?;
            }
            events.lock().unwrap().push(body);
            Ok(())
        };
        let progress = AtomicU64::new(0);
        let summary=run(&connection,"SELECT 9007199254740993::bigint AS big, 1.234567890123456789::numeric AS precise, decode('00ff','hex') AS bytes, NULL::text AS absent, ''::text AS empty, TIMESTAMPTZ '2026-12-07T01:02:03.123456+00' AS moment, '中🙂'::text AS unicode; SELECT 1",&flow,&budget,&progress,&emit).await.unwrap();
        assert_eq!(summary.rows_read, 2);
        assert!(summary.truncation.is_none());
        {
            let events = events.lock().unwrap();
            let DatabaseQueryEventBody::Columns { columns, .. } = &events[0] else {
                panic!("missing columns")
            };
            assert_eq!(columns[0].type_name, "int8");
            assert_eq!(columns[1].type_name, "numeric");
            let DatabaseQueryEventBody::Batch { batch, .. } = &events[1] else {
                panic!("missing batch")
            };
            use base64::Engine;
            assert_eq!(
                base64::engine::general_purpose::STANDARD
                    .decode(&batch.columns[0].data)
                    .unwrap(),
                b"9007199254740993"
            );
            assert_eq!(
                base64::engine::general_purpose::STANDARD
                    .decode(&batch.columns[1].data)
                    .unwrap(),
                b"1.234567890123456789"
            );
            assert_eq!(
                base64::engine::general_purpose::STANDARD
                    .decode(&batch.columns[2].data)
                    .unwrap(),
                [0, 255]
            );
            assert_eq!(batch.columns[3].nulls, [1]);
            assert_eq!(batch.columns[4].nulls, [0]);
            assert_eq!(batch.columns[5].value_kind, DatabaseValueKind::DateTime);
            assert_eq!(
                base64::engine::general_purpose::STANDARD
                    .decode(&batch.columns[5].data)
                    .unwrap(),
                b"2026-12-07 01:02:03.123456+00"
            );
            assert_eq!(
                base64::engine::general_purpose::STANDARD
                    .decode(&batch.columns[6].data)
                    .unwrap(),
                "中🙂".as_bytes()
            );
        }
        let before = events.lock().unwrap().len();
        let progress = AtomicU64::new(0);
        assert!(
            run(
                &connection,
                "SELECT 1; SELECT 1/0; SELECT 3",
                &flow,
                &budget,
                &progress,
                &emit
            )
            .await
            .is_err()
        );
        connection.client.batch_execute("").await.unwrap();
        assert_eq!(progress.load(Ordering::Acquire), 1);
        assert_eq!(
            events.lock().unwrap()[before..]
                .iter()
                .filter(|event| matches!(event, DatabaseQueryEventBody::Affected { .. }))
                .count(),
            1
        );
        for (count, truncated) in [(PREVIEW_ROWS, false), (PREVIEW_ROWS + 1, true)] {
            let sql = format!("SELECT generate_series(1,{count})");
            let progress = AtomicU64::new(0);
            let summary = run(&connection, &sql, &flow, &budget, &progress, &emit)
                .await
                .unwrap();
            assert_eq!(summary.rows_read, count);
            assert_eq!(summary.truncation.is_some(), truncated);
        }
        // Raw scripts preserve semicolons inside quoted bodies. Sequence advancement
        // survives a statement error, making accidental execution/replay observable.
        connection.access_policy(true).await.unwrap();
        connection
            .client
            .batch_execute("CREATE TEMPORARY SEQUENCE dssh_statement_scope_seq")
            .await
            .unwrap();
        let before = events.lock().unwrap().len();
        let progress = AtomicU64::new(0);
        assert!(run(&connection,
            "DO $body$ BEGIN PERFORM 'a;b'; PERFORM 1; END $body$; SELECT nextval('dssh_statement_scope_seq'); SELECT 1/0; SELECT nextval('dssh_statement_scope_seq')",
            &flow, &budget, &progress, &emit).await.is_err());
        connection.client.batch_execute("").await.unwrap();
        assert_eq!(progress.load(Ordering::Acquire), 1);
        assert_eq!(
            events.lock().unwrap()[before..]
                .iter()
                .filter(|event| matches!(event, DatabaseQueryEventBody::Affected { .. }))
                .count(),
            2
        );
        let values = connection
            .client
            .simple_query("SELECT last_value::text FROM dssh_statement_scope_seq")
            .await
            .unwrap();
        assert!(values.iter().any(
            |message| matches!(message,SimpleQueryMessage::Row(row) if row.get(0)==Some("1"))
        ));
    }
    #[tokio::test]
    async fn exact_preview_byte_boundary_admits_the_last_batch_without_spending_credit_for_rejection()
     {
        fn builder() -> BatchBuilder {
            let mut builder = BatchBuilder::new(&[DatabaseValueKind::Text]).unwrap();
            builder.push_row(&[Some(b"exact-boundary")]).unwrap();
            builder
        }
        let bytes = serde_json::to_vec(&builder().finish()).unwrap().len();
        let flow = QueryFlow::new(DatabaseQuerySubscription {
            query_id: "boundary".into(),
            session_id: "session".into(),
            session_generation: "generation".into(),
            subscription_generation: "subscription".into(),
            owner_window: "synthetic".into(),
        });
        let budget = FlowBudget::default();
        let emitted = std::sync::atomic::AtomicUsize::new(0);
        let emit = |_| {
            emitted.fetch_add(1, Ordering::Relaxed);
            Ok(())
        };
        let mut output = Output {
            flow: &flow,
            budget: &budget,
            emit: &emit,
            bytes: PREVIEW_BYTES - bytes,
            limits: Default::default(),
        };
        assert!(output.batch("1", builder()).await.unwrap());
        assert_eq!(output.bytes, PREVIEW_BYTES);
        assert_eq!(flow.pending().unwrap(), 1);
        assert!(!output.batch("1", builder()).await.unwrap());
        assert_eq!(output.bytes, PREVIEW_BYTES);
        assert_eq!(flow.pending().unwrap(), 1);
        assert_eq!(emitted.load(Ordering::Relaxed), 1);
        flow.close().unwrap();
        assert_eq!(budget.used_bytes(), 0);
    }

    #[tokio::test]
    #[ignore = "requires explicit loopback synthetic PostgreSQL"]
    async fn synthetic_returning_finishes_all_writes_after_row_byte_and_value_preview_limits() {
        use crate::database::batch::{BATCH_BYTES, VALUE_PREVIEW_BYTES};
        let port = std::env::var("DSSH_DATABASE_TEST_PORT")
            .expect("set synthetic PostgreSQL port")
            .parse()
            .unwrap();
        let mut config = synthetic_config(port);
        config.read_only = false;
        let connection = PostgresConnection::connect(
            config,
            Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
            None,
            None,
        )
        .await
        .unwrap();
        connection
            .client
            .batch_execute("CREATE TEMP TABLE dssh_returning_preview (id integer, payload text)")
            .await
            .unwrap();
        let identity = DatabaseQuerySubscription {
            query_id: "returning".into(),
            session_id: "session".into(),
            session_generation: "generation".into(),
            subscription_generation: "subscription".into(),
            owner_window: "synthetic".into(),
        };
        let flow = QueryFlow::new(identity.clone());
        let budget = FlowBudget::default();
        #[derive(Default)]
        struct Observed {
            rows: u64,
            bytes: usize,
            affected: u64,
            value_preview: bool,
            suffix_completed: bool,
        }
        let observed = Mutex::new(Observed::default());
        let emit = |event| {
            match event {
                DatabaseQueryEventBody::Batch {
                    result_set_id,
                    sequence,
                    batch,
                } => {
                    let bytes = serde_json::to_vec(&batch).unwrap().len();
                    assert!(bytes <= BATCH_BYTES);
                    {
                        let mut observed = observed.lock().unwrap();
                        observed.rows += u64::from(batch.row_count);
                        observed.bytes += bytes;
                        for column in &batch.columns {
                            assert!(
                                column
                                    .ends
                                    .windows(2)
                                    .all(|w| w[1] - w[0] <= VALUE_PREVIEW_BYTES as u32)
                            );
                            observed.value_preview |=
                                column.truncated.iter().any(|&bits| bits != 0);
                        }
                    }
                    flow.acknowledge(
                        "synthetic",
                        &DatabaseBatchAck {
                            query: DatabaseQueryControl {
                                query_id: identity.query_id.clone(),
                                session_generation: identity.session_generation.clone(),
                                subscription_generation: identity.subscription_generation.clone(),
                            },
                            result_set_id,
                            sequence,
                        },
                    )?;
                }
                DatabaseQueryEventBody::Affected {
                    statement_index,
                    rows_affected,
                } => {
                    let mut observed = observed.lock().unwrap();
                    if statement_index == 0 {
                        observed.affected = rows_affected.parse().unwrap();
                    }
                    if statement_index == 1 {
                        observed.suffix_completed = true;
                    }
                }
                _ => {}
            }
            Ok(())
        };
        let cases = [
            (10_000, 1, None),
            (10_001, 1, Some(DatabaseTruncationReason::RowLimit)),
            (1, 4096, None),
            (1, 4097, Some(DatabaseTruncationReason::ValueLimit)),
            (10_001, 0, Some(DatabaseTruncationReason::RowLimit)),
            (10_001, 5000, Some(DatabaseTruncationReason::ByteLimit)),
        ];
        for (count, width, reason) in cases {
            connection
                .client
                .batch_execute("TRUNCATE dssh_returning_preview")
                .await
                .unwrap();
            *observed.lock().unwrap() = Observed::default();
            let payload = if width == 0 {
                "CASE WHEN g=1 THEN repeat('x',5000) ELSE 'x' END".into()
            } else {
                format!("repeat('x',{width})")
            };
            let sql = format!(
                "INSERT INTO dssh_returning_preview SELECT g,{payload} FROM generate_series(1,{count}) g RETURNING id,payload; DO $tail$ BEGIN PERFORM pg_sleep(0.01); END $tail$"
            );
            let progress = AtomicU64::new(0);
            let summary = run(&connection, &sql, &flow, &budget, &progress, &emit)
                .await
                .unwrap();
            assert_eq!(summary.rows_read, count);
            assert_eq!(summary.truncation, reason);
            assert_eq!(progress.load(Ordering::Acquire), count);
            {
                let observed = observed.lock().unwrap();
                assert_eq!(observed.affected, count);
                assert!(observed.suffix_completed);
                assert!(observed.rows <= PREVIEW_ROWS);
                assert!(observed.bytes <= PREVIEW_BYTES);
                if reason == Some(DatabaseTruncationReason::ByteLimit) {
                    assert!(observed.rows < PREVIEW_ROWS);
                    assert!(observed.bytes > PREVIEW_BYTES - BATCH_BYTES);
                }
                assert_eq!(
                    observed.value_preview,
                    width == 0 || width > VALUE_PREVIEW_BYTES
                );
            }
            let counts = connection
                .client
                .simple_query("SELECT count(*)::text FROM dssh_returning_preview")
                .await
                .unwrap();
            assert!(counts.iter().any(|row|matches!(row,SimpleQueryMessage::Row(row) if row.get(0)==Some(count.to_string().as_str()))));
            assert_eq!(budget.used_bytes(), 0);
        }
        connection
            .client
            .batch_execute("TRUNCATE dssh_returning_preview")
            .await
            .unwrap();
        *observed.lock().unwrap() = Observed::default();
        let progress = AtomicU64::new(0);
        let failed=run(&connection,"INSERT INTO dssh_returning_preview SELECT g,'x' FROM generate_series(1,10001) g RETURNING id,payload; SELECT 1/0",&flow,&budget,&progress,&emit).await;
        assert!(failed.is_err());
        connection.client.batch_execute("").await.unwrap();
        let observed = observed.lock().unwrap();
        assert_eq!(observed.rows, PREVIEW_ROWS);
        assert_eq!(observed.affected, 10001);
        assert!(!observed.suffix_completed);
        assert_eq!(progress.load(Ordering::Acquire), 10001);
        assert_eq!(budget.used_bytes(), 0);
    }
    #[test]
    fn text_preview_borrows_only_the_prefix_and_rejects_oversized_or_wide_rows() {
        let text = "x".repeat(super::super::batch::VALUE_MAX_BYTES);
        let column = PgColumn {
            name: "value".into(),
            table_oid: 0,
            attribute: 0,
            type_oid: 25,
        };
        let (cells, flags) =
            row_previews(std::slice::from_ref(&column), |_| Ok(Some(&text))).unwrap();
        assert!(matches!(&cells[0], Some(std::borrow::Cow::Borrowed(_))));
        assert_eq!(cells[0].as_ref().unwrap().as_ptr(), text.as_ptr());
        assert_eq!(cells[0].as_ref().unwrap().len(), 4096);
        assert_eq!(flags, [true]);
        let too_large = format!("{text}x");
        assert!(row_previews(std::slice::from_ref(&column), |_| Ok(Some(&too_large))).is_err());
        let binary = PgColumn {
            type_oid: 17,
            ..column
        };
        let columns = vec![binary; 100];
        let hex = format!("\\x{}", "ab".repeat(5000));
        assert!(row_previews(&columns, |_| Ok(Some(&hex))).is_err());
    }
    #[tokio::test]
    #[ignore = "requires explicit loopback synthetic PostgreSQL"]
    async fn synthetic_large_values_keep_bounded_text_and_binary_previews() {
        use base64::Engine;
        let port = std::env::var("DSSH_DATABASE_TEST_PORT")
            .expect("set synthetic PostgreSQL port")
            .parse()
            .unwrap();
        let mut config = synthetic_config(port);
        config.read_only = false;
        let connection = PostgresConnection::connect(
            config,
            Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
            None,
            None,
        )
        .await
        .unwrap();
        let flow = QueryFlow::new(DatabaseQuerySubscription {
            query_id: "large".into(),
            session_id: "session".into(),
            session_generation: "g".into(),
            subscription_generation: "v".into(),
            owner_window: "synthetic".into(),
        });
        let budget = FlowBudget::default();
        let received = std::sync::atomic::AtomicUsize::new(0);
        let emit = |body| {
            if let DatabaseQueryEventBody::Batch {
                result_set_id,
                sequence,
                batch,
            } = body
            {
                assert_eq!(batch.row_count, 1);
                assert_eq!(batch.columns.len(), 2);
                for column in &batch.columns {
                    assert_eq!(column.truncated, [1]);
                    assert!(column.ends[0] <= 4096);
                }
                let text = base64::engine::general_purpose::STANDARD
                    .decode(&batch.columns[0].data)
                    .unwrap();
                assert!(
                    std::str::from_utf8(&text)
                        .unwrap()
                        .chars()
                        .all(|c| c == '中')
                );
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(&batch.columns[1].data)
                    .unwrap();
                assert_eq!(bytes, vec![0xab; 4096]);
                received.fetch_add(1, Ordering::Relaxed);
                flow.acknowledge(
                    "synthetic",
                    &DatabaseBatchAck {
                        query: DatabaseQueryControl {
                            query_id: "large".into(),
                            session_generation: "g".into(),
                            subscription_generation: "v".into(),
                        },
                        result_set_id,
                        sequence,
                    },
                )?;
            }
            Ok(())
        };
        for mode in ["hex", "escape"] {
            connection
                .client
                .batch_execute(&format!("SET bytea_output='{mode}'"))
                .await
                .unwrap();
            let progress = AtomicU64::new(0);
            let result = run(
                &connection,
                "SELECT repeat('中',1000000),decode(repeat('ab',1000000),'hex')",
                &flow,
                &budget,
                &progress,
                &emit,
            )
            .await
            .unwrap();
            assert_eq!(result.rows_read, 1);
            assert_eq!(
                result.truncation,
                Some(DatabaseTruncationReason::ValueLimit)
            );
            assert_eq!(budget.build_bytes(), 0);
            assert_eq!(budget.used_bytes(), 0);
        }
        assert_eq!(received.load(Ordering::Relaxed), 2);
        let progress = AtomicU64::new(0);
        assert!(
            run(
                &connection,
                "SELECT repeat('x',8388609)",
                &flow,
                &budget,
                &progress,
                &emit
            )
            .await
            .is_err()
        );
        connection.client.batch_execute("").await.unwrap();
        assert_eq!(budget.build_bytes(), 0);
        assert_eq!(budget.used_bytes(), 0);
    }
}
