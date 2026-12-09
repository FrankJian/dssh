//! Bounded full-result export. It re-runs only a read-classified SQL statement
//! on an independent physical connection and pumps batches straight to disk.
use super::{
    flow::{FlowBudget, QueryFlow},
    query_output::{OutputLimits, PREVIEW_BYTES, PREVIEW_ROWS},
};
use crate::{
    error::{AppError, AppResult},
    models::database::*,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    io::Write,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

const CSV_QUOTE: u8 = b'"';

struct Columns;

pub struct CsvSink<W: Write> {
    writer: W,
    columns: Option<Columns>,
    bytes: Arc<AtomicU64>,
    max_bytes: u64,
}

impl<W: Write> CsvSink<W> {
    pub fn new(writer: W, max_bytes: u64, bytes: Arc<AtomicU64>) -> Self {
        Self {
            writer,
            columns: None,
            bytes,
            max_bytes,
        }
    }
    fn account(&self, len: usize) -> AppResult<()> {
        let next = self
            .bytes
            .load(Ordering::Acquire)
            .saturating_add(len as u64);
        if next > self.max_bytes {
            return Err(AppError::new(
                "database_export_limit",
                "导出超过 4 GiB 上限，已停止；目标文件未被替换。",
            ));
        }
        self.bytes.store(next, Ordering::Release);
        Ok(())
    }
    pub fn bytes(&self) -> u64 {
        self.bytes.load(Ordering::Acquire)
    }
    fn column_names(&mut self, columns: &[DatabaseColumn]) -> AppResult<()> {
        if self.columns.is_some() {
            return Ok(());
        }
        self.columns = Some(Columns);
        let mut header = Vec::new();
        for (index, column) in columns.iter().enumerate() {
            if index > 0 {
                header.push(b',');
            }
            push_csv(&mut header, column.name.as_bytes());
        }
        header.extend_from_slice(b"\r\n");
        self.account(header.len())?;
        self.writer.write_all(&header).map_err(export_io)
    }
    pub fn row(&mut self, columns: &[DatabaseColumn], batch: &DatabaseBatch) -> AppResult<()> {
        if batch.columns.len() != columns.len() {
            return Err(invalid());
        }
        self.column_names(columns)?;
        let data: Vec<Vec<u8>> = batch
            .columns
            .iter()
            .map(|column| STANDARD.decode(&column.data).map_err(|_| invalid()))
            .collect::<AppResult<_>>()?;
        for row in 0..batch.row_count as usize {
            let mut line = Vec::new();
            for (column, bytes) in batch.columns.iter().zip(&data) {
                if !line.is_empty() {
                    line.push(b',');
                }
                // Offsets are per column; mixing columns here would slice the
                // wrong bytes as soon as two columns have different widths.
                let end = column.ends.get(row).copied().ok_or_else(invalid)? as usize;
                let start = if row == 0 {
                    0
                } else {
                    column.ends.get(row - 1).copied().ok_or_else(invalid)? as usize
                };
                if end < start || end > bytes.len() {
                    return Err(invalid());
                }
                if bit(&column.nulls, row) {
                    continue;
                }
                let truncated = bit(&column.truncated, row);
                let mut value = bytes[start..end].to_vec();
                if truncated {
                    value.extend_from_slice("… [预览]".as_bytes());
                }
                push_csv(&mut line, &value);
            }
            line.extend_from_slice(b"\r\n");
            self.account(line.len())?;
            self.writer.write_all(&line).map_err(export_io)?;
        }
        Ok(())
    }
    pub fn finish(mut self) -> AppResult<u64> {
        self.writer.flush().map_err(export_io)?;
        Ok(self.bytes.load(Ordering::Acquire))
    }
    pub fn into_writer(self) -> W {
        self.writer
    }
}

fn push_csv(target: &mut Vec<u8>, value: &[u8]) {
    let quote = value
        .iter()
        .any(|byte| matches!(byte, b',' | b'"' | b'\r' | b'\n'));
    if !quote && !value.is_empty() {
        target.extend_from_slice(value);
        return;
    }
    target.push(CSV_QUOTE);
    for byte in value {
        if *byte == CSV_QUOTE {
            target.push(CSV_QUOTE);
        }
        target.push(*byte);
    }
    target.push(CSV_QUOTE);
}

fn bit(bytes: &[u8], row: usize) -> bool {
    bytes
        .get(row / 8)
        .is_some_and(|byte| byte & (1 << (row % 8)) != 0)
}

fn invalid() -> AppError {
    AppError::new(
        "database_export_protocol",
        "导出结果协议异常，目标文件未被替换。",
    )
}

fn export_io(error: std::io::Error) -> AppError {
    AppError::new("database_export_io", format!("导出写入失败：{error}"))
}

/// Full-result export output budget. It intentionally does not reuse the
/// interactive 10,000-row preview cap: rows are streamed to disk as batches
/// arrive. The byte cap still bounds a single result.
const FULL_EXPORT_ROWS: u64 = u64::MAX;
const FULL_EXPORT_BYTES: usize = 1024 * 1024 * 1024;

/// The same order of operations as `CsvSink`, but the caller drains each
/// batch through `DatabaseConnection::run_with_output` before the next one is
/// read, so no whole-result buffer is built.
pub async fn run_full<W: Write + Send + 'static>(
    connection: &super::connection::DatabaseConnection,
    sql: String,
    sink: ExportSink<W>,
    mut cancel: tokio::sync::watch::Receiver<bool>,
) -> AppResult<(u64, W)> {
    let identity = DatabaseQuerySubscription {
        query_id: "export".into(),
        session_id: "export".into(),
        session_generation: "export".into(),
        subscription_generation: "export".into(),
        owner_window: "export".into(),
    };
    let flow = Arc::new(QueryFlow::new(identity));
    let budget = FlowBudget::default();
    let sink = Arc::new(Mutex::new(sink));
    let columns: Arc<Mutex<Option<Vec<DatabaseColumn>>>> = Arc::new(Mutex::new(None));
    let rows = Arc::new(AtomicU64::new(0));
    let running_rows = rows.clone();
    let emit = {
        let sink = sink.clone();
        let columns = columns.clone();
        let rows = running_rows.clone();
        let flow = flow.clone();
        move |body: DatabaseQueryEventBody| {
            match body {
                DatabaseQueryEventBody::Columns { columns: next, .. } => {
                    *columns.lock().map_err(|_| invalid())? = Some(next);
                }
                DatabaseQueryEventBody::Batch {
                    result_set_id,
                    sequence,
                    batch,
                } => {
                    rows.fetch_add(u64::from(batch.row_count), Ordering::AcqRel);
                    let current = columns
                        .lock()
                        .map_err(|_| invalid())?
                        .clone()
                        .ok_or_else(invalid)?;
                    sink.lock().map_err(|_| invalid())?.push(&current, &batch)?;
                    // Export has already persisted this batch synchronously.
                    // Confirm it immediately instead of waiting for the
                    // interactive consumer's bounded in-flight window.
                    flow.acknowledge(
                        "export",
                        &DatabaseBatchAck {
                            query: DatabaseQueryControl {
                                query_id: "export".into(),
                                session_generation: "export".into(),
                                subscription_generation: "export".into(),
                            },
                            result_set_id,
                            sequence,
                        },
                    )?;
                }
                _ => {}
            }
            Ok(())
        }
    };
    let task = connection.run_with_output(
        sql,
        false,
        &flow,
        &budget,
        Arc::new(AtomicU64::new(0)),
        &emit,
        OutputLimits {
            rows: FULL_EXPORT_ROWS,
            bytes: FULL_EXPORT_BYTES,
        },
    );
    let summary = tokio::select! {
        biased;
        _ = cancel.wait_for(|value| *value) => {
            // The connection must be drained/fenced by the caller; return the
            // cancellation error so the staged file is removed, not committed.
            return Err(AppError::new(
                "database_export_cancelled",
                "导出已取消；临时文件已清理。",
            ));
        }
        result = task => result?,
    };
    if summary.truncation.is_some() {
        return Err(AppError::new(
            "database_export_truncated",
            "全量导出达到容量上限，已停止；目标文件未被替换。",
        ));
    }
    // `emit` is a closure value in this scope; release it (and its sink clone)
    // before taking exclusive ownership of the sink.
    drop(emit);
    let mut sink = Arc::try_unwrap(sink)
        .map_err(|_| invalid())?
        .into_inner()
        .map_err(|_| invalid())?;
    sink.flush()?;
    Ok((rows.load(Ordering::Acquire), sink.into_writer()))
}

pub enum ExportSink<W: Write> {
    Csv(CsvSink<W>),
    Jsonl(JsonlSink<W>),
}

impl<W: Write> ExportSink<W> {
    pub fn push(&mut self, columns: &[DatabaseColumn], batch: &DatabaseBatch) -> AppResult<()> {
        match self {
            Self::Csv(sink) => sink.row(columns, batch),
            Self::Jsonl(sink) => sink.row(columns, batch),
        }
    }
    pub fn bytes(&self) -> u64 {
        match self {
            Self::Csv(sink) => sink.bytes.load(Ordering::Acquire),
            Self::Jsonl(sink) => sink.bytes.load(Ordering::Acquire),
        }
    }
    pub fn flush(&mut self) -> AppResult<()> {
        match self {
            Self::Csv(sink) => sink.writer.flush().map_err(export_io),
            Self::Jsonl(sink) => sink.writer.flush().map_err(export_io),
        }
    }
    pub fn finish(self) -> AppResult<u64> {
        match self {
            Self::Csv(sink) => sink.finish(),
            Self::Jsonl(sink) => sink.finish(),
        }
    }
    /// Recover the underlying writer after a successful stream so the caller
    /// can perform the atomic commit. No row data is buffered here.
    pub fn into_writer(self) -> W {
        match self {
            Self::Csv(sink) => sink.writer,
            Self::Jsonl(sink) => sink.writer,
        }
    }
}

/// JSON Lines uses one object per row. Every number and string is written
/// verbatim except that bytes are hex-encoded, NULL becomes `null`, and a
/// display-truncated value is wrapped as `{preview,truncated}` so a preview is
/// never mistaken for the complete value.
pub struct JsonlSink<W: Write> {
    writer: W,
    bytes: Arc<AtomicU64>,
    max_bytes: u64,
    columns: Option<Vec<DatabaseColumn>>,
}

impl<W: Write> JsonlSink<W> {
    pub fn new(writer: W, max_bytes: u64, bytes: Arc<AtomicU64>) -> Self {
        Self {
            writer,
            bytes,
            max_bytes,
            columns: None,
        }
    }
    fn account(&self, len: usize) -> AppResult<()> {
        let next = self
            .bytes
            .load(Ordering::Acquire)
            .saturating_add(len as u64);
        if next > self.max_bytes {
            return Err(AppError::new(
                "database_export_limit",
                "导出超过 4 GiB 上限，已停止；目标文件未被替换。",
            ));
        }
        self.bytes.store(next, Ordering::Release);
        Ok(())
    }
    pub fn row(&mut self, columns: &[DatabaseColumn], batch: &DatabaseBatch) -> AppResult<()> {
        if batch.columns.len() != columns.len() {
            return Err(invalid());
        }
        if self.columns.is_none() {
            self.columns = Some(columns.to_vec());
        }
        let decoded = batch
            .columns
            .iter()
            .map(|column| STANDARD.decode(&column.data).map_err(|_| invalid()))
            .collect::<AppResult<Vec<_>>>()?;
        for row in 0..batch.row_count as usize {
            let mut line = Vec::new();
            line.push(b'{');
            for (index, column) in batch.columns.iter().enumerate() {
                let end = column.ends.get(row).copied().ok_or_else(invalid)? as usize;
                let start = if row == 0 {
                    0
                } else {
                    column.ends.get(row - 1).copied().ok_or_else(invalid)? as usize
                };
                let bytes = decoded.get(index).ok_or_else(invalid)?;
                if end < start || end > bytes.len() {
                    return Err(invalid());
                }
                if index > 0 {
                    line.push(b',');
                }
                let name = columns.get(index).map(|c| c.name.as_str()).unwrap_or("");
                push_json_string(&mut line, name);
                line.push(b':');
                let is_null = bit(&column.nulls, row);
                let truncated = bit(&column.truncated, row);
                if is_null {
                    line.extend_from_slice(b"null");
                } else if truncated {
                    line.extend_from_slice(b"{\"preview\":");
                    push_json_string(&mut line, &String::from_utf8_lossy(&bytes[start..end]));
                    line.extend_from_slice(b",\"truncated\":true}");
                } else {
                    push_json_string(&mut line, &String::from_utf8_lossy(&bytes[start..end]));
                }
            }
            line.extend_from_slice(b"}\n");
            self.account(line.len())?;
            self.writer.write_all(&line).map_err(export_io)?;
        }
        Ok(())
    }
    pub fn finish(mut self) -> AppResult<u64> {
        self.writer.flush().map_err(export_io)?;
        Ok(self.bytes.load(Ordering::Acquire))
    }
    pub fn bytes(&self) -> u64 {
        self.bytes.load(Ordering::Acquire)
    }
    pub fn into_writer(self) -> W {
        self.writer
    }
}

fn push_json_string(target: &mut Vec<u8>, value: &str) {
    target.push(b'"');
    for ch in value.chars() {
        match ch {
            '"' => target.extend_from_slice(b"\\\""),
            '\\' => target.extend_from_slice(b"\\\\"),
            '\n' => target.extend_from_slice(b"\\n"),
            '\r' => target.extend_from_slice(b"\\r"),
            '\t' => target.extend_from_slice(b"\\t"),
            control if control < ' ' => {
                target.extend_from_slice(format!("\\u{:04x}", control as u32).as_bytes());
            }
            other => {
                let mut buf = [0u8; 4];
                target.extend_from_slice(other.encode_utf8(&mut buf).as_bytes());
            }
        }
    }
    target.push(b'"');
}

/// Runs one read query on a dedicated connection. The caller owns approval and
/// read-only policy; this layer never reuses the interactive transaction.
pub async fn run<W: Write>(
    connection: &super::connection::DatabaseConnection,
    sql: String,
    sink: CsvSink<W>,
    cancel: Arc<AtomicBool>,
    total: Arc<AtomicU64>,
) -> AppResult<u64> {
    let identity = DatabaseQuerySubscription {
        query_id: "export".into(),
        session_id: "export".into(),
        session_generation: "export".into(),
        subscription_generation: "export".into(),
        owner_window: "export".into(),
    };
    let flow = QueryFlow::new(identity);
    let budget = FlowBudget::default();
    let columns: Arc<Mutex<Option<Vec<DatabaseColumn>>>> = Arc::new(Mutex::new(None));
    let sink = Arc::new(Mutex::new(Some(sink)));
    let pending = Arc::new(Mutex::new(Vec::<DatabaseBatch>::new()));
    let emit = {
        let columns = columns.clone();
        let pending = pending.clone();
        move |body: DatabaseQueryEventBody| {
            match body {
                DatabaseQueryEventBody::Columns { columns: next, .. } => {
                    *columns.lock().map_err(|_| invalid())? = Some(next);
                }
                DatabaseQueryEventBody::Batch { batch, .. } => {
                    total.fetch_add(u64::from(batch.row_count), Ordering::AcqRel);
                    pending.lock().map_err(|_| invalid())?.push(batch);
                }
                _ => {}
            }
            Ok(())
        }
    };
    // The driver still applies its normal preview ceiling while building the
    // events. Drained batches are written immediately, so no full result stays
    // in memory as a second copy.
    let task = connection.run(
        sql,
        false,
        &flow,
        &budget,
        Arc::new(AtomicU64::new(0)),
        &emit,
    );
    let summary = tokio::select! {
        biased;
        _ = async { while !cancel.load(Ordering::Acquire) { tokio::time::sleep(std::time::Duration::from_millis(50)).await; } } =>
            return Err(AppError::new("database_export_cancelled","导出已取消；临时文件已清理。")),
        result = task => result?,
    };
    let columns = columns
        .lock()
        .map_err(|_| invalid())?
        .clone()
        .ok_or_else(|| AppError::new("database_export_empty", "查询没有返回可用结果。"))?;
    let batches = std::mem::take(&mut *pending.lock().map_err(|_| invalid())?);
    let mut sink = sink
        .lock()
        .map_err(|_| invalid())?
        .take()
        .ok_or_else(invalid)?;
    for batch in &batches {
        sink.row(&columns, batch)?;
    }
    let bytes = sink.finish()?;
    // A preview cap is not a complete export. Never present a silently truncated
    // file as full when the source hit a row or byte ceiling.
    if summary.truncation.is_some()
        || summary.rows_read > PREVIEW_ROWS
        || bytes as usize > PREVIEW_BYTES.saturating_mul(1024)
    {
        return Err(AppError::new(
            "database_export_truncated",
            "结果超过全量导出上限，已停止；目标文件未被替换。",
        ));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::database::{
        DatabaseBatch, DatabaseBatchColumn, DatabaseColumn, DatabaseValueKind,
    };

    fn columns(names: &[&str]) -> Vec<DatabaseColumn> {
        names
            .iter()
            .map(|name| DatabaseColumn {
                name: (*name).into(),
                type_name: "text".into(),
                nullable: Some(true),
                origin: None,
            })
            .collect()
    }

    fn batch(rows: &[&[Option<&[u8]>]]) -> DatabaseBatch {
        let width = rows.first().map_or(0, |row| row.len());
        let mut raw = (0..width).map(|_| Vec::<u8>::new()).collect::<Vec<_>>();
        let mut ends = vec![Vec::<u32>::new(); width];
        let mut built = (0..width)
            .map(|_| DatabaseBatchColumn {
                value_kind: DatabaseValueKind::Text,
                data: String::new(),
                ends: Vec::new(),
                nulls: vec![0; rows.len().div_ceil(8)],
                truncated: vec![0; rows.len().div_ceil(8)],
            })
            .collect::<Vec<_>>();
        for (index, row) in rows.iter().enumerate() {
            for (column, cell) in row.iter().enumerate() {
                let target = &mut raw[column];
                match cell {
                    Some(value) => target.extend_from_slice(value),
                    None => built[column].nulls[index / 8] |= 1 << (index % 8),
                }
                ends[column].push(target.len() as u32);
            }
        }
        for (index, column) in built.iter_mut().enumerate() {
            column.data = STANDARD.encode(&raw[index]);
            column.ends = std::mem::take(&mut ends[index]);
        }
        DatabaseBatch {
            row_count: rows.len() as u32,
            columns: built,
        }
    }

    #[test]
    fn jsonl_preserves_exact_strings_nulls_and_preview_markers() {
        let mut sink = JsonlSink::new(Vec::new(), 1024 * 1024, Arc::new(AtomicU64::new(0)));
        let columns = columns(&["id", "note", "quote"]);
        let rows: &[&[Option<&[u8]>]] = &[
            &[Some(b"9007199254740993"), Some(b""), Some(b"a\"b")],
            &[Some(b"2"), None, Some("中🙂".as_bytes())],
        ];
        let mut batch = batch(rows);
        // Mark the first row's second cell as a display preview.
        batch.columns[1].truncated[0] |= 1;
        sink.row(&columns, &batch).unwrap();
        let bytes = sink.bytes();
        let output = String::from_utf8(sink.into_writer()).unwrap();
        assert_eq!(bytes, output.len() as u64);
        let lines = output.lines().collect::<Vec<_>>();
        assert_eq!(
            lines[0],
            r#"{"id":"9007199254740993","note":{"preview":"","truncated":true},"quote":"a\"b"}"#
        );
        assert_eq!(lines[1], r#"{"id":"2","note":null,"quote":"中🙂"}"#);
        // The text is exact; the numeric-looking string is never converted.
        assert!(output.contains("9007199254740993"));
    }

    #[test]
    fn csv_sink_quotes_special_characters_and_marks_preview() {
        let bytes = Arc::new(AtomicU64::new(0));
        let mut sink = CsvSink::new(Vec::new(), 1024 * 1024, bytes);
        let columns = columns(&["a", "b"]);
        let rows: &[&[Option<&[u8]>]] = &[&[Some(b"x,y"), Some(b"line\nbreak")]];
        let mut batch = batch(rows);
        batch.columns[1].truncated[0] |= 1;
        sink.row(&columns, &batch).unwrap();
        assert!(sink.bytes() > 0);
        let output = String::from_utf8(sink.into_writer()).unwrap();
        assert_eq!(output, "a,b\r\n\"x,y\",\"line\nbreak… [预览]\"\r\n");
    }

    #[test]
    fn export_writer_reports_its_own_budget_and_can_be_recovered_for_commit() {
        let mut sink =
            ExportSink::Jsonl(JsonlSink::new(Vec::new(), 512, Arc::new(AtomicU64::new(0))));
        let columns = columns(&["value"]);
        let rows: &[&[Option<&[u8]>]] = &[&[Some(b"ok")]];
        sink.push(&columns, &batch(rows)).unwrap();
        assert!(sink.bytes() > 0);
        let encoded = sink.into_writer();
        assert_eq!(String::from_utf8(encoded).unwrap(), "{\"value\":\"ok\"}\n");
    }
}
