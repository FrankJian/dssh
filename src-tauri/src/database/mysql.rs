//! Native async MySQL I/O remains owned by an actor until protocol completion.
mod control;
mod query;
use super::{
    bridge::DatabaseBridge,
    flow::{FlowBudget, QueryFlow},
    query_output::{Output, QuerySummary},
};
use crate::{
    error::{AppError, AppResult},
    models::{database::*, ssh_profile::SshProfile},
    ssh::SshConnectionPool,
};
use mysql_async::{Conn, Opts, OptsBuilder, SslOpts, consts::StatusFlags, prelude::Queryable};
use std::{
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicU16, Ordering},
    },
    time::Duration,
};
use tokio::io::AsyncReadExt;
use tokio::sync::{Semaphore, mpsc, oneshot};
use tokio_util::sync::CancellationToken;
use zeroize::Zeroizing;

static WORKERS: OnceLock<Arc<Semaphore>> = OnceLock::new();
static CANCELLATIONS: OnceLock<Arc<Semaphore>> = OnceLock::new();
const PACKET_BYTES: usize = 16 * 1024 * 1024;
struct Shared {
    closed: AtomicBool,
    running: AtomicBool,
    status: AtomicU16,
}
struct Closed(Arc<Shared>);
impl Drop for Closed {
    fn drop(&mut self) {
        self.0.closed.store(true, Ordering::Release);
    }
}
enum Job {
    #[cfg(test)]
    TestSql(String, oneshot::Sender<AppResult<()>>),
    Context(oneshot::Sender<AppResult<DatabaseExecutionContext>>),
    Policy(bool, oneshot::Sender<AppResult<DatabaseExecutionContext>>),
    ResetReader(String, oneshot::Sender<AppResult<()>>),
    Fence(oneshot::Sender<AppResult<()>>),
    Rollback(oneshot::Sender<AppResult<()>>),
    Run {
        sql: String,
        params: Vec<Option<String>>,
        rollback: bool,
        budget: FlowBudget,
        progress: Arc<std::sync::atomic::AtomicU64>,
        limits: crate::database::query_output::OutputLimits,
        events: mpsc::Sender<query::Event>,
        reply: oneshot::Sender<AppResult<QuerySummary>>,
    },
}
pub struct MysqlConnection {
    server_version: String,
    cancel_available: bool,
    analyze_available: bool,
    sender: mpsc::Sender<Job>,
    shared: Arc<Shared>,
    closing: CancellationToken,
    control_slot: Arc<Semaphore>,
    opts: Opts,
    id: u32,
    token: String,
    _bridge: Option<DatabaseBridge>,
}
impl Drop for MysqlConnection {
    fn drop(&mut self) {
        self.closing.cancel();
    }
}
impl MysqlConnection {
    pub fn engine_info(&self, engine: DatabaseEngine) -> DatabaseEngineInfo {
        let mut info = super::capabilities::info(engine);
        info.server_version = Some(self.server_version.clone());
        info.capabilities.supports_cancel = self.cancel_available;
        info.capabilities.supports_explain_analyze = self.analyze_available;
        info.cancellation = if self.cancel_available {
            DatabaseCancellationSupport::Available
        } else {
            DatabaseCancellationSupport::PermissionRequired
        };
        info
    }

    pub async fn connect(
        config: DatabaseConfig,
        password: Option<Zeroizing<String>>,
        ssh: Option<SshProfile>,
        pool: Option<SshConnectionPool>,
    ) -> AppResult<Self> {
        config.validate()?;
        let control_slot = control::slot(&config)?;
        let _ = rustls::crypto::ring::default_provider().install_default();
        let engine = config
            .engine
            .known()
            .filter(|e| matches!(e, KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb))
            .ok_or_else(unavailable)?;
        let DatabaseTarget::Network {
            host,
            port,
            username,
            database,
            tls,
            ssh_profile_id,
            ..
        } = &config.target
        else {
            return Err(unavailable());
        };
        let permit = WORKERS
            .get_or_init(|| Arc::new(Semaphore::new(20)))
            .clone()
            .try_acquire_owned()
            .map_err(|_| AppError::new("database_session_limit", "数据库后台会话数量达到上限。"))?;
        let bridge = if let Some(id) = ssh_profile_id {
            let profile = ssh
                .filter(|s| &s.id == id)
                .ok_or_else(|| AppError::new("database_ssh_missing", "引用的 SSH 配置已失效。"))?;
            Some(
                DatabaseBridge::open(pool.ok_or_else(unavailable)?, profile, host.clone(), *port)
                    .await?,
            )
        } else {
            None
        };
        let token = format!("{:032x}", rand::random::<u128>());
        let mut builder = OptsBuilder::default()
            .ip_or_hostname(host.clone())
            .tcp_port(bridge.as_ref().map_or(*port, |b| b.port))
            .user(Some(username.clone()))
            .pass(password.as_ref().map(|p| p.to_string()))
            .db_name((!database.is_empty()).then(|| database.clone()))
            .prefer_socket(false)
            .stmt_cache_size(0)
            .max_allowed_packet(Some(PACKET_BYTES))
            .connect_attribute("_duo_session", token.clone());
        if bridge.is_some() {
            builder = builder.resolved_ips(Some(vec![std::net::IpAddr::V4(
                std::net::Ipv4Addr::LOCALHOST,
            )]));
        }
        if tls.mode != DatabaseTlsMode::Disabled {
            let mut ssl = SslOpts::default();
            if let Some(path) = &tls.ca_file {
                if tokio::fs::metadata(path)
                    .await
                    .map_err(|_| AppError::new("database_ca_file", "无法读取数据库 CA 文件。"))?
                    .len()
                    > 1024 * 1024
                {
                    return Err(AppError::new(
                        "database_ca_file",
                        "数据库 CA 文件超过上限。",
                    ));
                }
                let file = tokio::fs::File::open(path)
                    .await
                    .map_err(|_| AppError::new("database_ca_file", "无法读取数据库 CA 文件。"))?;
                let mut bytes = Vec::new();
                file.take(1024 * 1024 + 1)
                    .read_to_end(&mut bytes)
                    .await
                    .map_err(|_| AppError::new("database_ca_file", "无法读取数据库 CA 文件。"))?;
                if bytes.len() > 1024 * 1024 {
                    return Err(AppError::new(
                        "database_ca_file",
                        "数据库 CA 文件超过上限。",
                    ));
                }
                ssl = ssl.with_root_certs(vec![bytes.into()]);
            }
            if tls.mode == DatabaseTlsMode::EncryptedUnverified {
                ssl = ssl
                    .with_danger_accept_invalid_certs(true)
                    .with_danger_skip_domain_validation(true);
            }
            builder = builder.ssl_opts(Some(ssl));
        }
        let opts: Opts = builder.into();
        let connection = tokio::time::timeout(Duration::from_secs(15), Conn::new(opts.clone()))
            .await
            .map_err(|_| unavailable())?
            .map_err(mysql_connect_error)?;
        let shared = Arc::new(Shared {
            closed: AtomicBool::new(false),
            running: AtomicBool::new(false),
            status: AtomicU16::new(0),
        });
        let mut worker = Worker {
            connection,
            shared: shared.clone(),
            mariadb: engine == KnownDatabaseEngine::Mariadb,
        };
        let initialized = tokio::time::timeout(Duration::from_secs(15), async {
            let actual: String = worker
                .connection
                .query_first("SELECT VERSION()")
                .await
                .map_err(mysql_error)?
                .ok_or_else(unavailable)?;
            if actual.len() > 256
                || actual.to_ascii_lowercase().contains("mariadb")
                    != (engine == KnownDatabaseEngine::Mariadb)
            {
                return Err(AppError::new(
                    "database_engine_mismatch",
                    "服务端引擎与所选 MySQL/MariaDB 类型不一致，请修改连接配置。",
                ));
            }
            let minimum = if worker.mariadb {
                (10, 6, 0)
            } else {
                (8, 0, 0)
            };
            if worker.connection.server_version() < minimum {
                return Err(AppError::new(
                    "database_engine_version",
                    "此服务端版本不具备当前适配所需的会话能力。",
                ));
            }
            worker
                .connection
                .query_drop("SET NAMES utf8mb4; SET time_zone='+00:00'")
                .await
                .map_err(mysql_error)?;
            worker
                .connection
                .query_drop(if worker.mariadb {
                    "SET SESSION max_statement_time=30"
                } else {
                    "SET SESSION max_execution_time=30000"
                })
                .await
                .map_err(mysql_error)?;
            // Verify the read boundary for every session, including development.
            worker.policy(false).await?;
            let own_nonce:Result<Option<String>,mysql_async::Error>=worker.connection.exec_first("SELECT ATTR_VALUE FROM performance_schema.session_connect_attrs WHERE PROCESSLIST_ID=? AND ATTR_NAME='_duo_session'",(worker.connection.id(),)).await;
            let cancel_available=match own_nonce {Ok(value)=>value.as_deref()==Some(token.as_str()),Err(error) if !error.is_fatal()=>false,Err(error)=>return Err(mysql_error(error))};
            worker.observe().await?;
            if !config.read_only {worker.policy(true).await?;}
            let analyze_available=worker.mariadb||worker.connection.server_version()>=(8,0,18);
            Ok((actual,cancel_available,analyze_available))
        })
        .await
        .map_err(|_| unavailable())
        .and_then(|result| result);
        let (server_version, cancel_available, analyze_available) = match initialized {
            Ok(info) => info,
            Err(error) => {
                let _ =
                    tokio::time::timeout(Duration::from_secs(1), worker.connection.disconnect())
                        .await;
                return Err(error);
            }
        };
        let id = worker.connection.id();
        let (sender, mut receiver) = mpsc::channel(2);
        let closing = CancellationToken::new();
        let stop = closing.clone();
        let state = shared.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let _closed = Closed(state);
            loop {
                let job = tokio::select! {biased;_=stop.cancelled()=>break,job=receiver.recv()=>match job{Some(job)=>job,None=>break}};
                tokio::select! {biased;_=stop.cancelled()=>break,_=worker.handle(job)=>{}}
                if worker.connection.is_disconnected() {
                    break;
                }
            }
            // Explicit disconnect avoids the driver's implicit, potentially unbounded drain-on-Drop.
            let _ =
                tokio::time::timeout(Duration::from_secs(1), worker.connection.disconnect()).await;
        });
        Ok(Self {
            server_version,
            cancel_available,
            analyze_available,
            sender,
            shared,
            closing,
            control_slot,
            opts,
            id,
            token,
            _bridge: bridge,
        })
    }
    fn queue(&self, job: Job) -> AppResult<()> {
        if self.is_closed() {
            return Err(unavailable());
        }
        self.sender
            .try_send(job)
            .map_err(|_| AppError::new("database_session_busy", "数据库仍在处理上一项操作。"))
    }
    pub fn is_closed(&self) -> bool {
        self.closing.is_cancelled() || self.shared.closed.load(Ordering::Acquire)
    }
    pub fn transaction_state(&self) -> DatabaseTransactionState {
        if self.is_closed() {
            DatabaseTransactionState::Unknown
        } else if self.shared.status.load(Ordering::Acquire)
            & StatusFlags::SERVER_STATUS_IN_TRANS.bits()
            != 0
        {
            DatabaseTransactionState::Open
        } else {
            DatabaseTransactionState::Idle
        }
    }
    pub async fn execution_context(&self) -> AppResult<DatabaseExecutionContext> {
        let (s, r) = oneshot::channel();
        self.queue(Job::Context(s))?;
        r.await.map_err(|_| unavailable())?
    }
    pub async fn access_policy(&self, writable: bool) -> AppResult<DatabaseExecutionContext> {
        let (s, r) = oneshot::channel();
        self.queue(Job::Policy(writable, s))?;
        r.await.map_err(|_| unavailable())?
    }
    pub async fn rollback(&self) -> AppResult<()> {
        let (s, r) = oneshot::channel();
        self.queue(Job::Rollback(s))?;
        r.await.map_err(|_| unavailable())?
    }
    // Avoid parking workers under pressure. Leave room for the four foreground
    // browse jobs and one background count within the existing worker budget.
    pub(super) fn has_idle_capacity(&self) -> bool {
        WORKERS
            .get()
            .is_some_and(|workers| workers.available_permits() >= 5)
    }

    pub(super) async fn reset_reader(&self, database: &str) -> AppResult<()> {
        let (s, r) = oneshot::channel();
        self.queue(Job::ResetReader(database.to_owned(), s))?;
        r.await.map_err(|_| unavailable())?
    }

    pub async fn fence(&self) -> AppResult<()> {
        let (s, r) = oneshot::channel();
        self.queue(Job::Fence(s))?;
        r.await.map_err(|_| unavailable())?
    }
    pub async fn cancel(&self) -> AppResult<()> {
        self.cancel_target(self.id).await
    }
    async fn cancel_target(&self, target: u32) -> AppResult<()> {
        if self.is_closed() {
            return Err(unavailable());
        }
        if !self.shared.running.load(Ordering::Acquire) {
            return Ok(());
        }
        tokio::time::timeout(Duration::from_secs(5), async {
            let mut control=control::ControlConnection::open(self.opts.clone(),self.control_slot.clone()).await?;
            let connection=control.connection();
            // Verify the actual server session nonce, then keep all successors
            // fenced until this KILL acknowledgement and the data barrier finish.
            let token:Option<String>=connection.exec_first(
                "SELECT ATTR_VALUE FROM performance_schema.session_connect_attrs WHERE PROCESSLIST_ID=? AND ATTR_NAME='_duo_session'",
                (target,),
            ).await.map_err(|_|AppError::new("database_cancel_permission","无法核对取消目标身份，请授予读取本会话连接属性的权限；会话将隔离。"))?;
            if token.as_deref()!=Some(self.token.as_str()){return Err(AppError::new("database_cancel_identity","取消目标身份已变化，会话将隔离。"));}
            if !self.shared.running.load(Ordering::Acquire){return Ok(());}
            connection.query_drop(format!("KILL QUERY {target}")).await.map_err(mysql_error)
        }).await.map_err(|_|AppError::new("database_cancel_timeout","无法确认服务端取消，会话将隔离。"))?
    }

    pub async fn run(
        &self,
        sql: String,
        rollback: bool,
        flow: &QueryFlow,
        budget: &FlowBudget,
        progress: Arc<std::sync::atomic::AtomicU64>,
        emit: &(dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
    ) -> AppResult<QuerySummary> {
        self.run_inner(
            sql,
            Vec::new(),
            rollback,
            flow,
            budget,
            progress,
            emit,
            crate::database::query_output::OutputLimits::default(),
        )
        .await
    }

    /// One internally generated statement with text parameters. The driver's
    /// `exec_iter` binder performs quoting; values never enter the SQL string.
    pub async fn run_bound(
        &self,
        sql: String,
        params: Vec<Option<String>>,
        flow: &QueryFlow,
        budget: &FlowBudget,
        progress: Arc<std::sync::atomic::AtomicU64>,
        emit: &(dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
    ) -> AppResult<QuerySummary> {
        self.run_inner(
            sql,
            params,
            false,
            flow,
            budget,
            progress,
            emit,
            crate::database::query_output::OutputLimits::default(),
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn run_with_limits(
        &self,
        sql: String,
        rollback: bool,
        flow: &QueryFlow,
        budget: &FlowBudget,
        progress: Arc<std::sync::atomic::AtomicU64>,
        emit: &(dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
        limits: crate::database::query_output::OutputLimits,
    ) -> AppResult<QuerySummary> {
        self.run_inner(
            sql,
            Vec::new(),
            rollback,
            flow,
            budget,
            progress,
            emit,
            limits,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_inner(
        &self,
        sql: String,
        params: Vec<Option<String>>,
        rollback: bool,
        flow: &QueryFlow,
        budget: &FlowBudget,
        progress: Arc<std::sync::atomic::AtomicU64>,
        emit: &(dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
        limits: crate::database::query_output::OutputLimits,
    ) -> AppResult<QuerySummary> {
        let (send, mut events) = mpsc::channel(1);
        let (reply, mut done) = oneshot::channel();
        self.queue(Job::Run {
            sql,
            params,
            rollback,
            budget: budget.clone(),
            progress,
            limits,
            events: send,
            reply,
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
                Some(query::Event::Control{body,reply})=>{let _=reply.send(emit(body));},
                Some(query::Event::Batch{id,builder,reply})=>{let _=reply.send(output.batch(&id,builder).await);},
                None=>return done.await.map_err(|_|unavailable())?,
            }}
        }
    }
}
struct Worker {
    connection: Conn,
    shared: Arc<Shared>,
    mariadb: bool,
}
impl Worker {
    async fn reset_reader(&mut self, database: &str) -> AppResult<()> {
        // COM_RESET_CONNECTION keeps the authenticated transport and connection ID.
        if !self.connection.reset().await.map_err(mysql_error)? {
            return Err(unavailable());
        }
        let (timeout, verify) = if self.mariadb {
            (
                "SET SESSION max_statement_time=30",
                "SELECT DATABASE(), @@SESSION.tx_read_only",
            )
        } else {
            (
                "SET SESSION max_execution_time=30000",
                "SELECT DATABASE(), @@SESSION.transaction_read_only",
            )
        };
        self.connection.query_drop(format!(
            "SET NAMES utf8mb4; SET time_zone='+00:00'; {timeout}; SET SESSION TRANSACTION READ ONLY"
        )).await.map_err(mysql_error)?;
        let row: Option<(Option<String>, u8)> = self
            .connection
            .query_first(verify)
            .await
            .map_err(mysql_error)?;
        match row {
            Some((actual, 1)) if actual.as_deref().unwrap_or_default() == database => Ok(()),
            _ => Err(unavailable()),
        }
    }

    async fn observe(&mut self) -> AppResult<()> {
        // A dropped QueryResult can leave one already-received server error pending
        // (notably MariaDB 1317). Consume that error, then require a fresh PING OK.
        // Only this fixed no-op is repeated; the submitted SQL is never replayed.
        match self.connection.ping().await {
            Err(mysql_async::Error::Server(_)) => {
                self.connection.ping().await.map_err(mysql_error)?
            }
            result => result.map_err(mysql_error)?,
        }
        let flags = self
            .connection
            .last_ok_packet()
            .ok_or_else(unavailable)?
            .status_flags();
        self.shared.status.store(flags.bits(), Ordering::Release);
        Ok(())
    }
    async fn context(&mut self) -> AppResult<DatabaseExecutionContext> {
        let row: Option<(Option<String>, String, Option<String>, String)> = self
            .connection
            .query_first("SELECT DATABASE(),CURRENT_USER(),CURRENT_ROLE(),@@SESSION.sql_mode")
            .await
            .map_err(mysql_error)?;
        let (database, user, roles, mode) = row.ok_or_else(unavailable)?;
        if database.as_ref().is_some_and(|s| s.len() > 1024)
            || user.len() > 1024
            || roles.as_ref().is_some_and(|s| s.len() > 4096)
            || mode.len() > 4096
        {
            return Err(AppError::new(
                "database_context_limit",
                "数据库实际上下文超过预算。",
            ));
        }
        Ok(DatabaseExecutionContext {
            database: database.clone().unwrap_or_default(),
            current_user: user,
            current_schema: database,
            search_path: serde_json::to_string(&(roles, mode)).map_err(|_| unavailable())?,
        })
    }
    async fn policy(&mut self, writable: bool) -> AppResult<DatabaseExecutionContext> {
        self.observe().await?;
        let flags = StatusFlags::from_bits_truncate(self.shared.status.load(Ordering::Acquire));
        if !flags.contains(StatusFlags::SERVER_STATUS_IN_TRANS) {
            self.connection
                .query_drop(if writable {
                    "SET SESSION TRANSACTION READ WRITE"
                } else {
                    "SET SESSION TRANSACTION READ ONLY"
                })
                .await
                .map_err(mysql_error)?;
        }
        if !writable {
            let value: Option<u8> = self
                .connection
                .query_first(if self.mariadb {
                    "SELECT @@SESSION.tx_read_only"
                } else {
                    "SELECT @@SESSION.transaction_read_only"
                })
                .await
                .map_err(mysql_error)?;
            let verified = if flags.contains(StatusFlags::SERVER_STATUS_IN_TRANS) {
                flags.contains(StatusFlags::SERVER_STATUS_IN_TRANS_READONLY)
            } else {
                value == Some(1)
            };
            if !verified {
                return Err(AppError::new(
                    "database_read_only_unverified",
                    "无法确认当前事务只读，请先回滚现有事务。",
                ));
            }
        }
        self.context().await
    }
    async fn handle(&mut self, job: Job) {
        match job {
            #[cfg(test)]
            Job::TestSql(sql, reply) => {
                let result = self.connection.query_drop(sql).await.map_err(mysql_error);
                let observed = self.observe().await;
                let _ = reply.send(result.and(observed));
            }
            Job::Context(reply) => {
                let result = self.context().await;
                let _ = reply.send(result);
            }
            Job::Policy(writable, reply) => {
                let result = self.policy(writable).await;
                let _ = reply.send(result);
            }
            Job::ResetReader(database, reply) => {
                let _ = reply.send(self.reset_reader(&database).await);
            }
            Job::Fence(reply) => {
                let result = self.observe().await;
                self.shared.running.store(false, Ordering::Release);
                let _ = reply.send(result);
            }
            Job::Rollback(reply) => {
                let result = async {
                    self.connection
                        .query_drop("ROLLBACK")
                        .await
                        .map_err(mysql_error)?;
                    if self.connection.get_warnings() > 0 {
                        return Err(rollback_incomplete());
                    }
                    self.observe().await
                }
                .await;
                let _ = reply.send(result);
            }
            Job::Run {
                sql,
                params,
                rollback,
                budget,
                progress,
                limits,
                events,
                reply,
            } => {
                self.shared.running.store(true, Ordering::Release);
                let mut result = if params.is_empty() {
                    query::run_with_limits(
                        &mut self.connection,
                        &sql,
                        &budget,
                        &progress,
                        limits,
                        events,
                    )
                    .await
                } else {
                    query::run_bound(
                        &mut self.connection,
                        &sql,
                        &params,
                        &budget,
                        &progress,
                        events,
                    )
                    .await
                };
                // Even a normal server error clears its OK packet. Ping observes the true transaction flags afterwards.
                if rollback && result.is_ok() && self.connection.get_warnings() > 0 {
                    result = Err(rollback_incomplete());
                }
                if result.is_ok() {
                    if let Err(error) = self.observe().await {
                        result = Err(error);
                    } else {
                        self.shared.running.store(false, Ordering::Release);
                    }
                }
                let _ = reply.send(result);
            }
        }
    }
}
fn mysql_connect_error(error: mysql_async::Error) -> AppError {
    match error {
        mysql_async::Error::Driver(mysql_async::DriverError::NoClientSslFlagFromServer) => {
            AppError::new(
                "database_tls_unsupported",
                "服务器未启用 SSL/TLS。请启用服务端 TLS，或在连接设置的 SSH/SSL 中明确选择不加密。",
            )
        }
        mysql_async::Error::Io(mysql_async::IoError::Tls(_)) => AppError::new(
            "database_tls_handshake",
            "SSL/TLS 握手失败，请检查 CA 证书、数据库主机名与服务端 TLS 配置。",
        ),
        mysql_async::Error::Server(error) if error.code == 1045 => AppError::new(
            "database_authentication",
            "数据库身份验证失败，请检查用户名、密码及账号允许连接的来源。",
        ),
        mysql_async::Error::Server(error) => mysql_error(mysql_async::Error::Server(error)),
        _ => AppError::new(
            "database_connect_failed",
            "未能建立数据库连接，请检查主机、端口及网络设置；尚未执行用户 SQL。",
        ),
    }
}

pub(super) fn mysql_error(error: mysql_async::Error) -> AppError {
    let (code, message) = match error {
        mysql_async::Error::Server(error) => match error.code {
            1317 | 1969 | 3024 => ("database_query_cancelled", "数据库已停止本次语句。"),
            1792 => ("database_read_only", "数据库只读事务拒绝了本次写入。"),
            1044 | 1045 | 1142 | 1227 => ("database_permission", "当前账号没有所需的数据库权限。"),
            1064 => ("database_sql_syntax", "SQL 语法错误，请检查编辑器内容。"),
            1205 | 1213 => ("database_busy", "数据库锁等待超时或发生死锁，请检查事务。"),
            _ => (
                "database_query_failed",
                "数据库拒绝本次语句，请检查对象、约束和权限。",
            ),
        },
        _ => (
            "database_query_unknown",
            "数据库连接或协议中断，本次结果未知；不会自动重试。",
        ),
    };
    AppError::new(code, message)
}
fn unavailable() -> AppError {
    AppError::new(
        "database_mysql_unavailable",
        "MySQL/MariaDB 会话不可用，请检查目标、TLS 与认证配置。",
    )
}

#[cfg(test)]
mod tls_tests;

#[cfg(test)]
impl MysqlConnection {
    pub fn test_bridge_addr(&self) -> Option<std::net::SocketAddr> {
        self._bridge.as_ref().map(DatabaseBridge::test_local_addr)
    }
    pub fn test_connection_id(&self) -> u32 {
        self.id
    }
    pub async fn test_sql(&self, sql: &str) -> AppResult<()> {
        let (send, receive) = oneshot::channel();
        self.queue(Job::TestSql(sql.into(), send))?;
        receive.await.map_err(|_| unavailable())?
    }
    pub async fn test_cancel_other_thread(&self, target: u32) -> AppResult<()> {
        self.cancel_target(target).await
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handshake_errors_never_claim_an_unknown_user_query_result() {
        let unsupported = mysql_connect_error(mysql_async::Error::Driver(
            mysql_async::DriverError::NoClientSslFlagFromServer,
        ));
        assert_eq!(unsupported.code, "database_tls_unsupported");
        assert!(unsupported.message.contains("SSH/SSL"));
        let io = mysql_connect_error(mysql_async::Error::Io(mysql_async::IoError::Io(
            std::io::Error::new(
                std::io::ErrorKind::ConnectionReset,
                "synthetic-sensitive-marker",
            ),
        )));
        assert_eq!(io.code, "database_connect_failed");
        assert!(!io.message.contains("结果未知"));
        assert!(!io.message.contains("synthetic-sensitive"));
        let auth = mysql_connect_error(mysql_async::Error::Server(mysql_async::ServerError {
            code: 1045,
            state: "28000".into(),
            message: "synthetic-sensitive".into(),
        }));
        assert_eq!(auth.code, "database_authentication");
    }
    #[test]
    fn mysql_errors_preserve_categories_without_server_echoes() {
        for (code, expected) in [
            (1064, "database_sql_syntax"),
            (1317, "database_query_cancelled"),
            (1792, "database_read_only"),
            (1142, "database_permission"),
            (1213, "database_busy"),
            (9999, "database_query_failed"),
        ] {
            let error = mysql_error(mysql_async::Error::Server(mysql_async::ServerError {
                code,
                state: "HY000".into(),
                message: "synthetic-sensitive-query-and-password-marker".into(),
            }));
            assert_eq!(error.code, expected);
            assert!(!error.message.contains("synthetic-sensitive"));
            assert!(error.details.is_none());
        }
    }
}

fn rollback_incomplete() -> AppError {
    AppError::new(
        "database_rollback_incomplete",
        "数据库对回滚返回警告，无法确认所有修改已撤销；非事务表和已提交 DDL 不受回滚保护。",
    )
}
#[cfg(test)]
mod ssh_tests;
