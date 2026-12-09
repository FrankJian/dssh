//! A physical SQLite session lives on one bounded background worker, never the UI thread.
mod policy;
mod query;
use super::{
    flow::{FlowBudget, QueryFlow},
    query_output::{Output, QuerySummary},
};
use crate::{
    error::{AppError, AppResult},
    models::database::*,
};
use rusqlite::{Connection, InterruptHandle, OpenFlags};
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering},
        mpsc::{SyncSender, sync_channel},
    },
    time::{Duration, Instant},
};
use tokio::sync::{Semaphore, mpsc, oneshot};

const MAX_WORKERS: usize = 20;
const HEAP_GUARD_BYTES: i64 = 128 * 1024 * 1024;
static WORKERS: OnceLock<Arc<Semaphore>> = OnceLock::new();
struct Shared {
    closing: AtomicBool,
    closed: AtomicBool,
    epoch: AtomicU64,
    expected: AtomicU64,
    transaction: AtomicU8,
    heap_exceeded: AtomicBool,
    heap_limit: AtomicU64,
    work_units: AtomicU64,
    readonly: AtomicBool,
    internal: AtomicBool,
}
impl Default for Shared {
    fn default() -> Self {
        Self {
            closing: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            epoch: AtomicU64::new(0),
            expected: AtomicU64::new(0),
            transaction: AtomicU8::new(0),
            heap_exceeded: AtomicBool::new(false),
            heap_limit: AtomicU64::new(HEAP_GUARD_BYTES as u64),
            work_units: AtomicU64::new(0),
            readonly: AtomicBool::new(true),
            internal: AtomicBool::new(false),
        }
    }
}
struct Closed(Arc<Shared>);
impl Drop for Closed {
    fn drop(&mut self) {
        self.0.closed.store(true, Ordering::Release);
    }
}
type Job = Box<dyn FnOnce(&mut Worker) + Send>;
struct Worker {
    connection: Connection,
    path: PathBuf,
    protected: PathBuf,
    shared: Arc<Shared>,
    interrupt: Arc<Mutex<Option<InterruptHandle>>>,
}
pub struct SqliteConnection {
    sender: SyncSender<Job>,
    shared: Arc<Shared>,
    interrupt: Arc<Mutex<Option<InterruptHandle>>>,
}
impl Drop for SqliteConnection {
    fn drop(&mut self) {
        self.shared.closing.store(true, Ordering::Release);
        self.shared.epoch.fetch_add(1, Ordering::AcqRel);
        if let Ok(handle) = self.interrupt.lock()
            && let Some(handle) = &*handle
        {
            handle.interrupt();
        }
    }
}
impl SqliteConnection {
    pub async fn connect(config: DatabaseConfig, protected: PathBuf) -> AppResult<Self> {
        config.validate()?;
        let DatabaseTarget::File { path } = config.target else {
            return Err(unavailable());
        };
        let permit = WORKERS
            .get_or_init(|| Arc::new(Semaphore::new(MAX_WORKERS)))
            .clone()
            .try_acquire_owned()
            .map_err(|_| {
                AppError::new("database_session_limit", "SQLite 后台会话数量达到上限。")
            })?;
        let shared = Arc::new(Shared::default());
        let interrupt = Arc::new(Mutex::new(None));
        let (sender, receiver) = sync_channel::<Job>(2);
        let (ready, opened) = oneshot::channel();
        let session = Self {
            sender,
            shared: shared.clone(),
            interrupt: interrupt.clone(),
        };
        std::thread::Builder::new()
            .name("duo-sqlite-session".into())
            .spawn(move || {
                let _permit = permit;
                let _closed = Closed(shared.clone());
                let opened = Worker::open(
                    path.into(),
                    protected,
                    shared,
                    interrupt,
                    config.environment == DatabaseEnvironment::Production,
                );
                let mut worker = match opened {
                    Ok(worker) => worker,
                    Err(error) => {
                        let _ = ready.send(Err(error));
                        return;
                    }
                };
                if ready.send(Ok(())).is_err() {
                    return;
                }
                while let Ok(job) = receiver.recv() {
                    if worker.shared.closing.load(Ordering::Acquire) {
                        break;
                    }
                    job(&mut worker);
                }
            })
            .map_err(|_| unavailable())?;
        opened.await.map_err(|_| unavailable())??;
        Ok(session)
    }
    fn queue<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Worker) -> AppResult<T> + Send + 'static,
    ) -> AppResult<oneshot::Receiver<AppResult<T>>> {
        if self.is_closed() {
            return Err(unavailable());
        }
        let expected = self.shared.epoch.load(Ordering::Acquire);
        let (send, receive) = oneshot::channel();
        self.sender
            .try_send(Box::new(move |worker| {
                worker.shared.expected.store(expected, Ordering::Release);
                worker.shared.heap_exceeded.store(false, Ordering::Release);
                worker.shared.work_units.store(0, Ordering::Release);
                let result = if worker.shared.epoch.load(Ordering::Acquire) != expected
                    || worker.shared.closing.load(Ordering::Acquire)
                {
                    Err(cancelled())
                } else {
                    f(worker)
                };
                worker.observe_transaction();
                let _ = send.send(result);
            }))
            .map_err(|_| {
                AppError::new("database_session_busy", "SQLite 会话仍在处理上一项操作。")
            })?;
        Ok(receive)
    }
    async fn request<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Worker) -> AppResult<T> + Send + 'static,
    ) -> AppResult<T> {
        self.queue(f)?.await.map_err(|_| unavailable())?
    }
    #[cfg(test)]
    pub async fn inject_io_failure(&self) -> AppResult<()> {
        self.request(|worker| {
            Err(worker.error(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_IOERR),
                None,
            )))
        })
        .await
    }
    #[cfg(test)]
    pub fn work_units(&self) -> u64 {
        self.shared.work_units.load(Ordering::Acquire)
    }
    #[cfg(test)]
    pub fn set_heap_limit(&self, bytes: u64) {
        self.shared.heap_limit.store(bytes, Ordering::Release);
    }
    pub fn is_closed(&self) -> bool {
        self.shared.closed.load(Ordering::Acquire) || self.shared.closing.load(Ordering::Acquire)
    }
    pub fn transaction_state(&self) -> DatabaseTransactionState {
        if self.is_closed() {
            DatabaseTransactionState::Unknown
        } else {
            match self.shared.transaction.load(Ordering::Acquire) {
                1 => DatabaseTransactionState::Open,
                _ => DatabaseTransactionState::Idle,
            }
        }
    }
    pub async fn cancel(&self) -> AppResult<()> {
        if self.is_closed() {
            return Err(unavailable());
        }
        self.shared.epoch.fetch_add(1, Ordering::AcqRel);
        let handle = self.interrupt.lock().map_err(|_| unavailable())?;
        handle.as_ref().ok_or_else(unavailable)?.interrupt();
        Ok(())
    }
    pub async fn fence(&self) -> AppResult<()> {
        // The queued barrier runs only after the previous native job and all its
        // statements have been dropped; no extra file lock is needed to prove this.
        self.request(|_| Ok(())).await
    }
    pub async fn rollback(&self) -> AppResult<()> {
        self.request(|worker| {
            if worker.connection.is_autocommit() {
                Ok(())
            } else {
                worker
                    .connection
                    .execute_batch("ROLLBACK")
                    .map_err(|e| worker.error(e))
            }
        })
        .await
    }
    pub async fn execution_context(&self) -> AppResult<DatabaseExecutionContext> {
        self.request(|worker| worker.context()).await
    }
    pub async fn production_policy(&self, writable: bool) -> AppResult<DatabaseExecutionContext> {
        self.request(move |worker| worker.policy(writable)).await
    }
    pub async fn run(
        &self,
        sql: String,
        flow: &QueryFlow,
        budget: &FlowBudget,
        progress: Arc<AtomicU64>,
        emit: &(dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
    ) -> AppResult<QuerySummary> {
        self.run_with_limits(
            sql,
            flow,
            budget,
            progress,
            emit,
            crate::database::query_output::OutputLimits::default(),
        )
        .await
    }
    pub async fn run_with_limits(
        &self,
        sql: String,
        flow: &QueryFlow,
        budget: &FlowBudget,
        progress: Arc<AtomicU64>,
        emit: &(dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
        limits: crate::database::query_output::OutputLimits,
    ) -> AppResult<QuerySummary> {
        let budget_owned = budget.clone();
        let (send, mut events) = mpsc::channel(1);
        let mut done = self.queue(move |worker| {
            worker.run_with_limits(&sql, &budget_owned, &progress, send, limits)
        })?;
        let mut output = Output {
            flow,
            budget,
            emit,
            bytes: 0,
            limits,
        };
        loop {
            tokio::select! {biased;result=&mut done=>return result.map_err(|_|unavailable())?,event=events.recv()=>match event{
             Some(query::Event::Batch{id,builder,reply})=>{let result=output.batch(&id,builder).await;let _=reply.send(result);},
             Some(query::Event::Control{body,reply})=>{let _=reply.send(emit(body));},None=>return done.await.map_err(|_|unavailable())?,
            }}
        }
    }

    /// One internally generated statement with text parameters. Values are
    /// passed through rusqlite's binder and never interpolated into SQL.
    pub async fn run_bound(
        &self,
        sql: String,
        params: Vec<Option<String>>,
        flow: &QueryFlow,
        budget: &FlowBudget,
        progress: Arc<AtomicU64>,
        emit: &(dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
    ) -> AppResult<QuerySummary> {
        let budget_owned = budget.clone();
        let (send, mut events) = mpsc::channel(1);
        let mut done = self
            .queue(move |worker| worker.run_bound(&sql, &params, &budget_owned, &progress, send))?;
        let mut output = Output {
            flow,
            budget,
            emit,
            bytes: 0,
            limits: Default::default(),
        };
        loop {
            tokio::select! {biased;result=&mut done=>return result.map_err(|_|unavailable())?,event=events.recv()=>match event{
             Some(query::Event::Batch{id,builder,reply})=>{let result=output.batch(&id,builder).await;let _=reply.send(result);},
             Some(query::Event::Control{body,reply})=>{let _=reply.send(emit(body));},None=>return done.await.map_err(|_|unavailable())?,
            }}
        }
    }
}
impl Worker {
    fn open(
        path: PathBuf,
        protected: PathBuf,
        shared: Arc<Shared>,
        interrupt: Arc<Mutex<Option<InterruptHandle>>>,
        production: bool,
    ) -> AppResult<Self> {
        let path = policy::allowed_path(&path, &protected)?;
        shared.readonly.store(production, Ordering::Release);
        let connection = policy::open_connection(&path, &protected, &shared, production)?;
        *interrupt.lock().map_err(|_| unavailable())? = Some(connection.get_interrupt_handle());
        Ok(Self {
            connection,
            path,
            protected,
            shared,
            interrupt,
        })
    }
    fn observe_transaction(&self) {
        self.shared.transaction.store(
            u8::from(!self.connection.is_autocommit()),
            Ordering::Release,
        );
    }
    fn check_heap(&self) -> AppResult<()> {
        let used = heap_used();
        if used <= 0 || used as u64 > self.shared.heap_limit.load(Ordering::Acquire) {
            self.shared.heap_exceeded.store(true, Ordering::Release);
            return Err(AppError::new(
                "database_result_limit",
                "SQLite 本机执行内存超过保护预算，已停止本次操作。",
            ));
        }
        Ok(())
    }
    fn error(&self, error: rusqlite::Error) -> AppError {
        if matches!(
            error.sqlite_error_code(),
            Some(
                rusqlite::ErrorCode::SystemIoFailure
                    | rusqlite::ErrorCode::DiskFull
                    | rusqlite::ErrorCode::DatabaseCorrupt
                    | rusqlite::ErrorCode::NotADatabase
            )
        ) {
            self.shared.closing.store(true, Ordering::Release);
            return AppError::new(
                "database_query_unknown",
                "SQLite 文件 I/O 或完整性异常，本次结果未知，会话已隔离；不会自动重试。",
            );
        }
        if self.shared.heap_exceeded.load(Ordering::Acquire) {
            AppError::new(
                "database_result_limit",
                "SQLite 本机执行内存超过保护预算，已停止本次操作。",
            )
        } else {
            sqlite_error(error)
        }
    }
    fn context(&self) -> AppResult<DatabaseExecutionContext> {
        let mut stmt = self
            .connection
            .prepare("PRAGMA database_list")
            .map_err(|e| self.error(e))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(1)?, row.get::<_, String>(2)?))
            })
            .map_err(|e| self.error(e))?;
        let mut actual = Vec::new();
        for row in rows {
            actual.push(row.map_err(|e| self.error(e))?);
            if actual.len() > 10 {
                return Err(unavailable());
            }
        }
        let search_path = serde_json::to_string(&actual).map_err(|_| unavailable())?;
        if search_path.len() > 8192 {
            return Err(AppError::new(
                "database_context_limit",
                "SQLite 实际目标列表超过预算。",
            ));
        }
        Ok(DatabaseExecutionContext {
            database: self.path.to_string_lossy().into_owned(),
            current_user: "local".into(),
            current_schema: Some("main".into()),
            search_path,
        })
    }
    fn policy(&mut self, writable: bool) -> AppResult<DatabaseExecutionContext> {
        if writable
            && self
                .connection
                .is_readonly(rusqlite::MAIN_DB)
                .map_err(sqlite_error)?
        {
            if !self.connection.is_autocommit() {
                return Err(AppError::new(
                    "database_read_only",
                    "SQLite 文件只读，当前事务不能切换写入。",
                ));
            }
            let connection =
                policy::open_connection(&self.path, &self.protected, &self.shared, false)?;
            if connection
                .is_readonly(rusqlite::MAIN_DB)
                .map_err(sqlite_error)?
            {
                return Err(AppError::new(
                    "database_read_only",
                    "SQLite 文件没有写入权限。",
                ));
            }
            *self.interrupt.lock().map_err(|_| unavailable())? =
                Some(connection.get_interrupt_handle());
            self.connection = connection;
        }
        self.shared.internal.store(true, Ordering::Release);
        let result = self.connection.pragma_update(None, "query_only", !writable);
        self.shared.internal.store(false, Ordering::Release);
        result.map_err(|e| self.error(e))?;
        let on: bool = self
            .connection
            .pragma_query_value(None, "query_only", |row| row.get(0))
            .map_err(|e| self.error(e))?;
        if on == writable {
            return Err(AppError::new(
                "database_read_only_unverified",
                "无法确认 SQLite 只读约束。",
            ));
        }
        self.shared.readonly.store(!writable, Ordering::Release);
        self.context()
    }
}
fn sqlite_error(error: rusqlite::Error) -> AppError {
    use rusqlite::ErrorCode;
    let (code, message) = match error.sqlite_error_code() {
        Some(ErrorCode::OperationInterrupted) => {
            ("database_query_cancelled", "SQLite 已停止本次语句。")
        }
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => {
            ("database_busy", "SQLite 文件被其他连接占用，请稍后重试。")
        }
        Some(ErrorCode::ReadOnly) => ("database_read_only", "SQLite 只读约束拒绝了本次写入。"),
        Some(ErrorCode::AuthorizationForStatementDenied) => (
            "database_sqlite_policy",
            "SQLite 文件访问或会话设置不符合当前保护策略。",
        ),
        Some(ErrorCode::TooBig) => ("database_result_limit", "SQLite 单值或语句超过容量上限。"),
        _ => (
            "database_query_failed",
            "SQLite 拒绝了本次语句，请检查语法、对象、约束或文件状态。",
        ),
    };
    AppError::new(code, message)
}
fn unavailable() -> AppError {
    AppError::new(
        "database_sqlite_unavailable",
        "SQLite 会话或文件不可用，请检查文件后重新连接。",
    )
}
fn cancelled() -> AppError {
    AppError::new("database_query_cancelled", "SQLite 操作已取消。")
}
// SAFETY: SQLite exposes this thread-safe global counter without caller pointers;
// it is observed only. No process-wide allocator limits or app storage settings change.
fn heap_used() -> i64 {
    unsafe { rusqlite::ffi::sqlite3_memory_used() }
}
