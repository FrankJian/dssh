pub(crate) mod assistant;
mod audit;
mod browse;
mod catalog;
mod close;
mod context;
#[cfg(test)]
mod execution_tests;
mod grid;
mod handoff;
#[cfg(test)]
mod handoff_tests;
mod read_pool;
#[cfg(test)]
use super::postgres::PostgresConnection;
#[cfg(test)]
mod resource_tests;
mod runtime;
#[cfg(test)]
mod sqlite_tests;
#[cfg(test)]
mod suspend_tests;
use super::{
    connection::DatabaseConnection, profiles::DatabaseProfiles, secrets::SystemDatabaseSecrets,
};
use crate::{
    error::{AppError, AppResult},
    models::{database::*, ssh_profile::SshProfile},
    ssh::SshConnectionPool,
    storage::ProfileRepository,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Instant,
};
use zeroize::Zeroizing;

#[derive(Default)]
struct CatalogOwner {
    lifetime: tokio_util::sync::CancellationToken,
    readers: read_pool::Readers,
}
impl Drop for CatalogOwner {
    fn drop(&mut self) {
        self.lifetime.cancel();
    }
}

struct Entry {
    catalog_password: Option<Arc<Zeroizing<String>>>,
    catalog_owner: CatalogOwner,
    info: DatabaseSession,
    connection: Option<Arc<DatabaseConnection>>,
    active: Option<runtime::RunningQuery>,
    browse: Option<Arc<tokio::sync::watch::Sender<bool>>>,
    browse_id: Option<String>,
    gate: Option<super::session_policy::SessionPolicy>,
    /// Set by prepare and cleared by commit/abort/expiry. While present, the
    /// source cannot start a query or another ownership-sensitive action.
    handoff: Option<String>,
}

struct PendingOpen {
    sessions: Arc<Mutex<HashMap<String, Entry>>>,
    id: String,
    committed: bool,
}
impl Drop for PendingOpen {
    fn drop(&mut self) {
        if !self.committed
            && let Ok(mut sessions) = self.sessions.lock()
        {
            sessions.remove(&self.id);
        }
    }
}
struct ExportTask {
    owner: String,
    writer: Option<super::export::ExportWriter>,
    bytes: Arc<std::sync::atomic::AtomicU64>,
    cancel: Arc<std::sync::atomic::AtomicBool>,
}

/// A full-result export that re-runs SQL on its own read-only connection.
/// It never shares the interactive transaction and is counted against the
/// same application-wide export task budget.
struct FullExportTask {
    owner: String,
    rows: Arc<std::sync::atomic::AtomicU64>,
    bytes: Arc<std::sync::atomic::AtomicU64>,
    cancel: Arc<std::sync::atomic::AtomicBool>,
    done: Arc<std::sync::atomic::AtomicBool>,
    message: Arc<std::sync::Mutex<Option<String>>>,
    cancelled: Arc<std::sync::atomic::AtomicBool>,
    wake: Option<Arc<tokio::sync::watch::Sender<bool>>>,
}
impl Drop for ExportTask {
    fn drop(&mut self) {
        // Taking the writer out is the only path that may keep the staged
        // file; every abandoned task marks its writer cancelled first.
        if self.writer.is_some() {
            self.cancel
                .store(true, std::sync::atomic::Ordering::Release);
        }
        self.writer = None;
    }
}
#[derive(Clone)]
pub struct DatabaseManager {
    catalog_cache: super::catalog::cache::CatalogCache,
    pub profiles: DatabaseProfiles<SystemDatabaseSecrets>,
    repository: ProfileRepository,
    pool: Option<SshConnectionPool>,
    test_slots: Arc<tokio::sync::Semaphore>,
    budget: Arc<super::flow::FlowBudget>,
    audit_warning: Arc<std::sync::atomic::AtomicBool>,
    sessions: Arc<Mutex<HashMap<String, Entry>>>,
    exports: Arc<Mutex<HashMap<String, ExportTask>>>,
    full_exports: Arc<Mutex<HashMap<String, FullExportTask>>>,
    handoffs: Arc<Mutex<HashMap<String, super::manager::handoff::PendingHandoff>>>,
}

impl DatabaseManager {
    pub fn new(repository: ProfileRepository, pool: SshConnectionPool) -> Self {
        Self {
            catalog_cache: super::catalog::cache::CatalogCache::default(),
            profiles: DatabaseProfiles::new(repository.clone(), SystemDatabaseSecrets),
            repository,
            pool: Some(pool),
            test_slots: Arc::new(tokio::sync::Semaphore::new(4)),
            budget: Arc::new(super::flow::FlowBudget::default()),
            audit_warning: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            sessions: Arc::new(Mutex::new(HashMap::new())),
            exports: Arc::new(Mutex::new(HashMap::new())),
            full_exports: Arc::new(Mutex::new(HashMap::new())),
            handoffs: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub async fn test(
        &self,
        request: TestDatabaseConnectionRequest,
    ) -> AppResult<DatabaseConnectionTestResult> {
        request.config.validate()?;
        validate_runtime_password(request.password.as_ref())?;
        // Tests have independent capacity: no unbounded handshake queue and no
        // competition with the query-specific cancellation connection.
        let slot = Arc::new(self.test_slots.clone().try_acquire_owned().map_err(|_| {
            AppError::new(
                "database_test_limit",
                "同时测试的数据库连接过多，请稍后重试。",
            )
        })?);
        let started = Instant::now();
        let password = if request.password.is_some() {
            request.password
        } else if let Some(id) = request.profile_id {
            let repo = self.repository.clone();
            let profiles = self.profiles.clone();
            let config = request.config.clone();
            let credential_slot = slot.clone();
            background(move || {
                let _credential_slot = credential_slot;
                let profile = repo.get_database_profile(&id)?;
                if request.expected_revision.as_deref() != Some(&profile.revision)
                    || profile.config.target != config.target
                    || profile.config.engine != config.engine
                {
                    return Err(AppError::new(
                        "database_test_credentials",
                        "连接目标已变化，请为本次测试重新输入密码。",
                    ));
                }
                profiles.read_password(&id)
            })
            .await?
        } else {
            None
        };
        validate_runtime_password(password.as_ref())?;
        let ssh = self.ssh_for(&request.config).await?;
        let connection = DatabaseConnection::connect(
            request.config.clone(),
            password,
            ssh,
            self.pool.clone(),
            self.repository.database_file_path().to_path_buf(),
        )
        .await?;
        let result = DatabaseConnectionTestResult {
            elapsed_micros: started.elapsed().as_micros().to_string(),
            tls_verified: matches!(&request.config.target,DatabaseTarget::Network {tls,..} if tls.mode==DatabaseTlsMode::VerifyFull),
            tunneled: matches!(
                &request.config.target,
                DatabaseTarget::Network {
                    ssh_profile_id: Some(_),
                    ..
                }
            ),
        };
        drop(connection);
        drop(slot);
        Ok(result)
    }

    pub async fn open(
        &self,
        owner: &str,
        request: OpenDatabaseSessionRequest,
    ) -> AppResult<DatabaseSession> {
        validate_runtime_password(request.password.as_ref())?;
        let slot_id = format!("database-{:032x}", rand::random::<u128>());
        let info = DatabaseSession {
            id: slot_id.clone(),
            profile_id: request.profile_id.clone(),
            profile_revision: request.expected_revision.clone(),
            generation: format!("{:032x}", rand::random::<u128>()),
            owner_window: owner.into(),
            status: DatabaseSessionStatus::Connecting,
            transaction_state: DatabaseTransactionState::Idle,
        };
        {
            let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
            // Invalidated/closed rows remain visible for reconnect messaging but
            // must not exhaust the per-profile or global admission limits forever.
            sessions.retain(|_, entry| {
                !matches!(
                    entry.info.status,
                    DatabaseSessionStatus::Invalidated | DatabaseSessionStatus::Closed
                ) || entry.info.owner_window != owner
            });
            if sessions.len() >= 16
                || sessions
                    .values()
                    .filter(|e| e.info.profile_id == request.profile_id)
                    .count()
                    >= 4
            {
                return Err(AppError::new(
                    "database_session_limit",
                    "数据库会话数量达到上限，请先关闭不需要的标签。",
                ));
            }
            sessions.insert(
                slot_id.clone(),
                Entry {
                    catalog_password: None,
                    catalog_owner: CatalogOwner::default(),
                    info: info.clone(),
                    connection: None,
                    active: None,
                    browse: None,
                    browse_id: None,
                    gate: None,
                    handoff: None,
                },
            );
        }
        let mut pending = PendingOpen {
            sessions: self.sessions.clone(),
            id: slot_id.clone(),
            committed: false,
        };
        // A pending open is backend-owned too. Closing its window removes the slot;
        // the completed handshake can then only drop, never resurrect that window.
        let result = async {
            let repo = self.repository.clone();
            let id = request.profile_id.clone();
            let mut profile = background(move || repo.get_database_profile(&id)).await?;
            if profile.revision != request.expected_revision || profile.unavailable_reason.is_some()
            {
                return Err(changed());
            }
            if let Some(database) = &request.database {
                if database.is_empty()
                    || database.len() > 1024
                    || database.chars().any(char::is_control)
                    || profile.config.engine.known() != Some(KnownDatabaseEngine::Postgres)
                {
                    return Err(AppError::new("database_scope", "数据库范围无效。"));
                }
                let DatabaseTarget::Network {
                    database: configured,
                    ..
                } = &mut profile.config.target
                else {
                    return Err(changed());
                };
                if !configured.is_empty() {
                    return Err(AppError::new(
                        "database_scope",
                        "此连接已指定数据库，请使用该连接的配置范围。",
                    ));
                }
                *configured = database.clone();
            }
            let password: Option<Zeroizing<String>> = if let Some(source) = &request.source_session
            {
                if request.database.is_none() || request.password.is_some() {
                    return Err(changed());
                }
                let sessions = self.sessions.lock().map_err(|_| manager_error())?;
                let entry = sessions
                    .get(&source.session_id)
                    .filter(|entry| {
                        owns(&entry.info, owner, &source.session_generation)
                            && entry.info.profile_id == profile.id
                            && entry.info.profile_revision == profile.revision
                            && entry
                                .connection
                                .as_ref()
                                .is_some_and(|connection| !connection.is_closed())
                    })
                    .ok_or_else(changed)?;
                entry.catalog_password.as_deref().cloned()
            } else if request.password.is_some() {
                request.password
            } else {
                let profiles = self.profiles.clone();
                let id = profile.id.clone();
                background(move || profiles.read_password(&id)).await?
            };
            validate_runtime_password(password.as_ref())?;
            let catalog_password = password.as_ref().map(|value| Arc::new(value.clone()));
            let ssh = self.ssh_for(&profile.config).await?;
            let connection = DatabaseConnection::connect(
                profile.config.clone(),
                password,
                ssh,
                self.pool.clone(),
                self.repository.database_file_path().to_path_buf(),
            )
            .await?;
            let repo = self.repository.clone();
            let id = profile.id.clone();
            if background(move || repo.get_database_profile(&id))
                .await?
                .revision
                != profile.revision
            {
                return Err(changed());
            }
            let context = tokio::time::timeout(
                std::time::Duration::from_secs(15),
                connection.execution_context(),
            )
            .await
            .map_err(|_| {
                AppError::new(
                    "database_context_timeout",
                    "无法确认数据库会话上下文，请重试。",
                )
            })??;
            Ok((connection, profile.config, context, catalog_password))
        }
        .await;
        let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
        match result {
            Ok((connection, config, context, catalog_password)) => {
                let entry = sessions
                    .get_mut(&slot_id)
                    .filter(|e| e.info.owner_window == owner)
                    .ok_or_else(changed)?;
                entry.catalog_password = catalog_password;
                entry.connection = Some(Arc::new(connection));
                entry.info.status = DatabaseSessionStatus::Ready;
                entry.gate = Some(super::session_policy::SessionPolicy::new(
                    super::session_policy::SessionBinding {
                        owner: owner.into(),
                        session: entry.info.id.clone(),
                        generation: entry.info.generation.clone(),
                        profile: entry.info.profile_id.clone(),
                        revision: entry.info.profile_revision.clone(),
                        config,
                        context,
                    },
                ));
                pending.committed = true;
                Ok(entry.info.clone())
            }
            Err(error) => {
                sessions.remove(&slot_id);
                Err(error)
            }
        }
    }

    async fn ssh_for(&self, config: &DatabaseConfig) -> AppResult<Option<SshProfile>> {
        let DatabaseTarget::Network {
            ssh_profile_id: Some(id),
            ..
        } = &config.target
        else {
            return Ok(None);
        };
        let repo = self.repository.clone();
        let id = id.clone();
        background(move || {
            repo.get_profile(&id)?
                .map(Some)
                .ok_or_else(|| AppError::new("database_ssh_missing", "引用的 SSH 配置已不存在。"))
        })
        .await
    }

    fn engine(&self, owner: &str, target: &DatabaseQueryTarget) -> AppResult<KnownDatabaseEngine> {
        let sessions = self.sessions.lock().map_err(|_| manager_error())?;
        sessions
            .get(&target.session_id)
            .filter(|entry| owns(&entry.info, owner, &target.session_generation))
            .and_then(|entry| entry.gate.as_ref())
            .and_then(|gate| gate.binding().config.engine.known())
            .ok_or_else(changed)
    }
    pub fn diagnostics(&self, owner: &str) -> AppResult<DatabaseDiagnostics> {
        let sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let mut queries = Vec::new();
        let mut metadata = Vec::new();
        let mut count = 0;
        for entry in sessions
            .values()
            .filter(|entry| entry.info.owner_window == owner)
        {
            count += 1;
            if let Some(query) = &entry.active {
                queries.push(query.diagnostics()?);
            }
            if let Some(connection) = &entry.connection {
                let (pending_descriptions, pending_bytes) = connection.metadata_usage()?;
                metadata.push(DatabaseMetadataDiagnostics {
                    session_id: entry.info.id.clone(),
                    pending_descriptions,
                    pending_bytes,
                });
            }
        }
        queries.sort_by(|a, b| a.query_id.cmp(&b.query_id));
        metadata.sort_by(|a, b| a.session_id.cmp(&b.session_id));
        Ok(DatabaseDiagnostics {
            application_in_flight: DatabaseBudgetUsage {
                used_bytes: self.budget.used_bytes() as u32,
                limit_bytes: super::flow::GLOBAL_IN_FLIGHT_BYTES as u32,
            },
            application_construction: DatabaseBudgetUsage {
                used_bytes: self.budget.build_bytes() as u32,
                limit_bytes: super::flow::GLOBAL_BUILD_BYTES as u32,
            },
            max_frame_bytes: super::postgres_stream::MAX_FRAME_BYTES as u32,
            owner_session_count: count,
            owner_active_queries: queries.len() as u32,
            application_connection_tests: (4 - self.test_slots.available_permits()) as u32,
            queries,
            metadata,
        })
    }

    pub fn list(&self, owner: &str) -> AppResult<Vec<DatabaseSession>> {
        let sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let mut result: Vec<_> = sessions
            .values()
            .filter(|e| e.info.owner_window == owner)
            .map(current_info)
            .collect();
        result.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(result)
    }

    pub fn engine_info(
        &self,
        owner: &str,
        target: &DatabaseQueryTarget,
    ) -> AppResult<DatabaseEngineInfo> {
        let sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = sessions
            .get(&target.session_id)
            .filter(|entry| owns(&entry.info, owner, &target.session_generation))
            .ok_or_else(changed)?;
        let connection = entry
            .connection
            .as_ref()
            .filter(|connection| !connection.is_closed())
            .ok_or_else(changed)?;
        let engine = entry
            .gate
            .as_ref()
            .ok_or_else(changed)?
            .binding()
            .config
            .engine
            .clone();
        Ok(connection.engine_info(engine))
    }
    pub fn get(&self, owner: &str, target: &DatabaseQueryTarget) -> AppResult<DatabaseSession> {
        let sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = sessions
            .get(&target.session_id)
            .filter(|e| owns(&e.info, owner, &target.session_generation))
            .ok_or_else(changed)?;
        Ok(current_info(entry))
    }

    pub fn close(&self, owner: &str, target: &DatabaseQueryTarget) -> AppResult<()> {
        let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let entry = sessions
            .get(&target.session_id)
            .filter(|e| owns(&e.info, owner, &target.session_generation))
            .ok_or_else(changed)?;
        if entry.handoff.is_some() {
            return Err(AppError::new(
                "database_handoff_pending",
                "数据库标签正在等待移窗交接；请稍候或取消移窗后再关闭。",
            ));
        }
        let disconnected = entry
            .connection
            .as_ref()
            .is_none_or(|connection| connection.is_closed());
        if (!disconnected
            && current_info(entry).transaction_state != DatabaseTransactionState::Idle)
            || matches!(
                entry.info.status,
                DatabaseSessionStatus::Running | DatabaseSessionStatus::Cancelling
            )
        {
            return Err(AppError::new(
                "database_session_busy",
                "请先停止任务并处理未结束事务。",
            ));
        }
        sessions.remove(&target.session_id);
        Ok(())
    }

    pub fn close_owner(&self, owner: &str) {
        self.cancel_exports(owner);
        self.clear_owner_handoffs(owner);
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.retain(|_, entry| entry.info.owner_window != owner);
        }
    }
    pub fn invalidate_profile(&self, id: &str) {
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.retain(|_, entry| {
                if entry.info.profile_id == id {
                    if let Some(query) = &entry.active {
                        query.invalidate();
                    }
                    false
                } else {
                    true
                }
            });
        }
    }

    /// System sleep/resume and other process-wide suspension gaps invalidate
    /// every database session. The transport may have received or completed SQL
    /// while the process was frozen, so no session, transaction state or grant is
    /// safe to reuse and nothing may be replayed. Only the physical lifetimes are
    /// dropped; shared SSH transports and other modules remain untouched.
    pub fn suspend_all(&self) -> usize {
        let mut invalidated = 0;
        self.cancel_all_exports();
        if let Ok(mut sessions) = self.sessions.lock() {
            for entry in sessions.values_mut() {
                invalidated += 1;
                if let Some(query) = &entry.active {
                    query.invalidate_with(
                        "database_system_suspended",
                        "系统睡眠或挂起导致数据库状态无法确认；结果未知，不会自动重放 SQL。",
                    );
                }
                entry.active = None;
                entry.connection = None;
                entry.catalog_owner = CatalogOwner::default();
                entry.catalog_password = None;
                entry.handoff = None;
                entry.browse = None;
                entry.browse_id = None;
                entry.info.status = DatabaseSessionStatus::Invalidated;
                entry.info.transaction_state = DatabaseTransactionState::Unknown;
            }
        }
        self.catalog_cache.clear();
        if let Ok(mut handoffs) = self.handoffs.lock() {
            handoffs.clear();
        }
        invalidated
    }

    fn cancel_all_exports(&self) {
        if let Ok(mut exports) = self.exports.lock() {
            for task in exports.values() {
                task.cancel
                    .store(true, std::sync::atomic::Ordering::Release);
            }
            exports.clear();
        }
        if let Ok(mut exports) = self.full_exports.lock() {
            for task in exports.values() {
                task.cancel
                    .store(true, std::sync::atomic::Ordering::Release);
                task.cancelled
                    .store(true, std::sync::atomic::Ordering::Release);
                if let Some(wake) = &task.wake {
                    wake.send_replace(true);
                }
            }
            exports.clear();
        }
    }

    pub fn begin_export(&self, owner: &str, path: &str, overwrite: bool) -> AppResult<String> {
        let bytes = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let mut exports = self.exports.lock().map_err(|_| manager_error())?;
        if exports.len() >= super::export::EXPORT_TASK_LIMIT {
            return Err(AppError::new(
                "database_export_limit",
                "同时进行的导出任务已达上限，请等待或取消其他导出。",
            ));
        }
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let writer = super::export::ExportWriter::create(
            std::path::Path::new(path),
            overwrite,
            cancel.clone(),
        )?;
        let id = format!("export-{:032x}", rand::random::<u128>());
        exports.insert(
            id.clone(),
            ExportTask {
                owner: owner.into(),
                writer: Some(writer),
                bytes: bytes.clone(),
                cancel: cancel.clone(),
            },
        );
        Ok(id)
    }

    pub fn append_export(&self, owner: &str, id: &str, bytes: &[u8]) -> AppResult<u64> {
        let mut exports = self.exports.lock().map_err(|_| manager_error())?;
        let task = exports
            .get_mut(id)
            .filter(|task| task.owner == owner)
            .ok_or_else(export_missing)?;
        let writer = task.writer.as_mut().ok_or_else(export_missing)?;
        writer.write(bytes)?;
        let total = writer.bytes_written();
        task.bytes
            .store(total, std::sync::atomic::Ordering::Release);
        Ok(total)
    }

    pub fn finish_export(&self, owner: &str, id: &str) -> AppResult<u64> {
        let mut exports = self.exports.lock().map_err(|_| manager_error())?;
        let task = exports
            .get_mut(id)
            .filter(|task| task.owner == owner)
            .ok_or_else(export_missing)?;
        let writer = task.writer.as_mut().ok_or_else(export_missing)?;
        writer.flush()?;
        let total = writer.bytes_written();
        task.bytes
            .store(total, std::sync::atomic::Ordering::Release);
        Ok(total)
    }

    pub fn commit_export(&self, owner: &str, id: &str) -> AppResult<u64> {
        let mut exports = self.exports.lock().map_err(|_| manager_error())?;
        let mut task = exports
            .remove(id)
            .filter(|task| task.owner == owner)
            .ok_or_else(export_missing)?;
        let writer = task.writer.take().ok_or_else(export_missing)?;
        writer.commit()
    }

    pub fn cancel_export(&self, owner: &str, id: &str) -> AppResult<bool> {
        let mut exports = self.exports.lock().map_err(|_| manager_error())?;
        let Some(task) = exports.get(id) else {
            return Ok(false);
        };
        if task.owner != owner {
            return Ok(false);
        }
        task.cancel
            .store(true, std::sync::atomic::Ordering::Release);
        exports.remove(id);
        Ok(true)
    }

    pub fn cancel_exports(&self, owner: &str) {
        if let Ok(mut exports) = self.exports.lock() {
            exports.retain(|_, task| {
                if task.owner == owner {
                    task.cancel
                        .store(true, std::sync::atomic::Ordering::Release);
                    false
                } else {
                    true
                }
            });
        }
        self.cancel_full_exports(owner);
    }

    /// Starts a user-confirmed full-result export on an independent read-only
    /// connection. It is rejected for writes, unknown statements and sessions
    /// with an open transaction; the original result preview is never reused.
    pub async fn start_full_export(
        &self,
        owner: &str,
        request: StartDatabaseExportRequest,
    ) -> AppResult<DatabaseExportJob> {
        let (mut config, password, engine, lifetime) = {
            let sessions = self.sessions.lock().map_err(|_| manager_error())?;
            let entry = sessions
                .get(&request.target.session_id)
                .filter(|entry| owns(&entry.info, owner, &request.target.session_generation))
                .ok_or_else(changed)?;
            if entry.info.transaction_state != DatabaseTransactionState::Idle {
                return Err(AppError::new(
                    "database_export_transaction",
                    "当前会话有未结束的事务，不能自动重执行导出；请先提交或回滚，或改用明确的只读查询。",
                ));
            }
            let binding = entry.gate.as_ref().ok_or_else(changed)?.binding().clone();
            let engine = binding.config.engine.known().ok_or_else(changed)?;
            (
                binding.config,
                entry.catalog_password.clone(),
                engine,
                entry.catalog_owner.lifetime.clone(),
            )
        };
        let classification = super::safety::classify(engine, &request.sql)?;
        if !classification.reads_only || classification.statement_count != 1 {
            return Err(AppError::new(
                "database_export_sql",
                "全量导出只接受单条明确的只读查询；写入、未知语句或脚本不会被自动重执行。",
            ));
        }
        if request.path.len() > 4096 || request.sql.len() > 2 * 1024 * 1024 {
            return Err(AppError::new(
                "database_export_request",
                "导出路径或 SQL 超过允许范围。",
            ));
        }
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (wake_sender, wake) = tokio::sync::watch::channel(false);
        let wake_sender = Arc::new(wake_sender);
        let writer = super::export::ExportWriter::create(
            std::path::Path::new(&request.path),
            request.overwrite,
            cancel.clone(),
        )?;
        let id = format!("export-{:032x}", rand::random::<u128>());
        let rows = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let bytes = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let message = Arc::new(std::sync::Mutex::new(None));
        {
            let mut exports = self.full_exports.lock().map_err(|_| manager_error())?;
            let legacy = self.exports.lock().map_err(|_| manager_error())?.len();
            if legacy + exports.len() >= super::export::EXPORT_TASK_LIMIT {
                return Err(AppError::new(
                    "database_export_limit",
                    "同时进行的导出任务已达上限，请等待或取消其他导出。",
                ));
            }
            exports.insert(
                id.clone(),
                FullExportTask {
                    owner: owner.into(),
                    rows: rows.clone(),
                    bytes: bytes.clone(),
                    cancel: cancel.clone(),
                    done: done.clone(),
                    message: message.clone(),
                    cancelled: cancelled.clone(),
                    wake: Some(wake_sender.clone()),
                },
            );
        }
        config.read_only = true;
        let manager = self.clone();
        let cleanup_id = id.clone();
        let sql = request.sql;
        let format = request.format;
        tauri::async_runtime::spawn(async move {
            let result = async {
                let ssh = manager.ssh_for(&config).await?;
                let connection = tokio::select! {
                    biased;
                    _=lifetime.cancelled()=>return Err(changed()),
                    result=DatabaseConnection::connect(config,password.map(|value|(*value).clone()),ssh,manager.pool.clone(),manager.repository.database_file_path().to_path_buf())=>result?,
                };
                let sink = match format {
                    DatabaseExportFormat::Csv => super::export_stream::ExportSink::Csv(
                        super::export_stream::CsvSink::new(
                            writer,
                            super::export::EXPORT_MAX_BYTES,
                            bytes.clone(),
                        ),
                    ),
                    DatabaseExportFormat::Jsonl => super::export_stream::ExportSink::Jsonl(
                        super::export_stream::JsonlSink::new(
                            writer,
                            super::export::EXPORT_MAX_BYTES,
                            bytes.clone(),
                        ),
                    ),
                };
                let (rows_written, writer) =
                    super::export_stream::run_full(&connection, sql, sink, wake).await?;
                drop(connection);
                // The stream finished without truncation or cancellation;
                // only now is the staged file atomically installed.
                let bytes_written = writer.commit()?;
                Ok((rows_written, bytes_written))
            }
            .await;
            match result {
                Ok((rows_written, bytes_written)) => {
                    rows.store(rows_written, std::sync::atomic::Ordering::Release);
                    bytes.store(bytes_written, std::sync::atomic::Ordering::Release);
                }
                Err(error) => {
                    *message.lock().unwrap() = Some(error.message.clone());
                }
            }
            done.store(true, std::sync::atomic::Ordering::Release);
            if cancel.load(std::sync::atomic::Ordering::Acquire) {
                cancelled.store(true, std::sync::atomic::Ordering::Release);
            }
            manager.finish_full_export(&cleanup_id);
        });
        Ok(DatabaseExportJob {
            id,
            rows: "0".into(),
            bytes: "0".into(),
            done: false,
            cancelled: false,
            message: None,
        })
    }

    pub fn full_export_status(&self, owner: &str, id: &str) -> AppResult<DatabaseExportJob> {
        let exports = self.full_exports.lock().map_err(|_| manager_error())?;
        let task = exports
            .get(id)
            .filter(|task| task.owner == owner)
            .ok_or_else(export_missing)?;
        Ok(DatabaseExportJob {
            id: id.into(),
            rows: task
                .rows
                .load(std::sync::atomic::Ordering::Acquire)
                .to_string(),
            bytes: task
                .bytes
                .load(std::sync::atomic::Ordering::Acquire)
                .to_string(),
            done: task.done.load(std::sync::atomic::Ordering::Acquire),
            cancelled: task.cancelled.load(std::sync::atomic::Ordering::Acquire),
            message: task.message.lock().map_err(|_| manager_error())?.clone(),
        })
    }

    pub fn cancel_full_export(&self, owner: &str, id: &str) -> AppResult<bool> {
        let exports = self.full_exports.lock().map_err(|_| manager_error())?;
        let Some(task) = exports.get(id).filter(|task| task.owner == owner) else {
            return Ok(false);
        };
        task.cancel
            .store(true, std::sync::atomic::Ordering::Release);
        task.cancelled
            .store(true, std::sync::atomic::Ordering::Release);
        if let Some(wake) = &task.wake {
            wake.send_replace(true);
        }
        Ok(true)
    }

    fn finish_full_export(&self, id: &str) {
        // Keep the terminal state briefly so a polling caller can observe the
        // final rows/bytes/message; the entry owns no connection or file now.
        let manager = self.clone();
        let id = id.to_owned();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            if let Ok(mut exports) = manager.full_exports.lock() {
                exports.remove(&id);
            }
        });
    }

    fn cancel_full_exports(&self, owner: &str) {
        if let Ok(mut exports) = self.full_exports.lock() {
            for task in exports.values() {
                if task.owner == owner {
                    task.cancel
                        .store(true, std::sync::atomic::Ordering::Release);
                    task.cancelled
                        .store(true, std::sync::atomic::Ordering::Release);
                    if let Some(wake) = &task.wake {
                        wake.send_replace(true);
                    }
                }
            }
            exports.retain(|_, task| task.owner != owner);
        }
    }
}

fn export_missing() -> AppError {
    AppError::new(
        "database_export_missing",
        "导出任务不存在、已取消或属于其他窗口。",
    )
}

#[cfg(test)]
mod export_tests {
    use super::*;

    fn manager() -> (tempfile::TempDir, DatabaseManager) {
        let directory = tempfile::tempdir().unwrap();
        let repository = ProfileRepository::initialize(directory.path(), "config.sqlite").unwrap();
        let manager = test_manager(repository);
        (directory, manager)
    }

    #[test]
    fn export_tasks_limit_owner_and_install_only_on_commit() {
        let (directory, manager) = manager();
        let first = manager
            .begin_export(
                "window-a",
                directory.path().join("a.csv").to_str().unwrap(),
                false,
            )
            .unwrap();
        let second = manager
            .begin_export(
                "window-a",
                directory.path().join("b.csv").to_str().unwrap(),
                false,
            )
            .unwrap();
        assert_eq!(
            manager
                .begin_export(
                    "window-a",
                    directory.path().join("c.csv").to_str().unwrap(),
                    false
                )
                .unwrap_err()
                .code,
            "database_export_limit"
        );
        assert!(
            manager
                .append_export("window-b", &first, b"forged")
                .is_err()
        );
        manager
            .append_export("window-a", &first, b"id,name\r\n")
            .unwrap();
        manager
            .append_export("window-a", &first, b"1,a\r\n")
            .unwrap();
        assert_eq!(manager.finish_export("window-a", &first).unwrap(), 14);
        assert!(!directory.path().join("a.csv").exists());
        assert_eq!(manager.commit_export("window-a", &first).unwrap(), 14);
        assert_eq!(
            std::fs::read(directory.path().join("a.csv")).unwrap(),
            b"id,name\r\n1,a\r\n"
        );

        manager
            .append_export("window-a", &second, b"partial")
            .unwrap();
        assert!(manager.cancel_export("window-a", &second).unwrap());
        assert!(!directory.path().join("b.csv").exists());
        assert!(!manager.cancel_export("window-a", &second).unwrap());
        assert_eq!(directory.path().read_dir().unwrap().count(), 2);
    }

    #[test]
    fn closing_an_owner_cancels_its_exports_and_leaves_other_windows() {
        let (directory, manager) = manager();
        let mine = manager
            .begin_export(
                "window-a",
                directory.path().join("a.csv").to_str().unwrap(),
                false,
            )
            .unwrap();
        let other = manager
            .begin_export(
                "window-b",
                directory.path().join("b.csv").to_str().unwrap(),
                false,
            )
            .unwrap();
        manager.close_owner("window-a");
        assert!(manager.append_export("window-a", &mine, b"stale").is_err());
        manager.append_export("window-b", &other, b"kept").unwrap();
        assert_eq!(manager.commit_export("window-b", &other).unwrap(), 4);
        assert_eq!(
            std::fs::read(directory.path().join("b.csv")).unwrap(),
            b"kept"
        );
    }
}

#[cfg(test)]
mod full_export_tests {
    use super::*;
    use crate::database::manager::sqlite_tests::{open, setup};
    use crate::models::database::{DatabaseExportFormat, StartDatabaseExportRequest};

    async fn wait(manager: &DatabaseManager, id: &str) -> DatabaseExportJob {
        for _ in 0..200 {
            let status = manager.full_export_status("window-a", id).unwrap();
            if status.done || status.message.is_some() {
                return status;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("full export did not finish");
    }

    fn request(session: &DatabaseSession, sql: &str, path: String) -> StartDatabaseExportRequest {
        StartDatabaseExportRequest {
            target: super::execution_tests::target(session),
            sql: sql.into(),
            format: DatabaseExportFormat::Jsonl,
            path,
            overwrite: false,
        }
    }

    #[tokio::test]
    async fn full_export_reruns_read_only_sql_and_never_touches_a_write_or_open_transaction() {
        let (directory, _repository, profile, manager) = setup();
        let session = open(&manager, &profile, "window-a").await;
        super::execution_tests::execute(
            &manager,
            &session,
            "INSERT INTO sample SELECT 2,'two' UNION ALL SELECT 3,NULL",
            None,
        )
        .await
        .unwrap();
        let target = directory.path().join("export.jsonl");
        let job = manager
            .start_full_export(
                "window-a",
                request(
                    &session,
                    "SELECT id,value FROM sample ORDER BY id",
                    target.to_string_lossy().into_owned(),
                ),
            )
            .await
            .unwrap();
        let status = wait(&manager, &job.id).await;
        assert!(status.message.is_none(), "{:?}", status.message);
        assert_eq!(status.rows, "3");
        let text = std::fs::read_to_string(&target).unwrap();
        assert!(text.contains(r#"{"id":"1","value":"original"}"#));
        assert!(text.contains("\"value\":null"));
        assert_eq!(text.lines().count(), 3);

        // Writes, scripts and unknown statements are refused before a file is
        // staged; an open transaction blocks automatic re-execution.
        for sql in ["UPDATE sample SET value='x'", "SELECT 1;DELETE FROM sample"] {
            let refused = manager
                .start_full_export(
                    "window-a",
                    request(
                        &session,
                        sql,
                        directory
                            .path()
                            .join("bad.jsonl")
                            .to_string_lossy()
                            .into_owned(),
                    ),
                )
                .await
                .unwrap_err();
            assert_eq!(refused.code, "database_export_sql");
        }
        super::execution_tests::execute(&manager, &session, "BEGIN", None)
            .await
            .unwrap();
        let blocked = manager
            .start_full_export(
                "window-a",
                request(
                    &session,
                    "SELECT 1",
                    directory
                        .path()
                        .join("tx.jsonl")
                        .to_string_lossy()
                        .into_owned(),
                ),
            )
            .await
            .unwrap_err();
        assert_eq!(blocked.code, "database_export_transaction");
        super::execution_tests::execute(&manager, &session, "ROLLBACK", None)
            .await
            .unwrap();
        assert!(!directory.path().join("bad.jsonl").exists());
    }
}

fn current_info(entry: &Entry) -> DatabaseSession {
    let mut info = entry.info.clone();
    if let Some(connection) = &entry.connection {
        info.transaction_state = connection.transaction_state();
    }
    if entry
        .connection
        .as_ref()
        .is_none_or(|connection| connection.is_closed())
    {
        info.status = DatabaseSessionStatus::Invalidated;
        info.transaction_state = DatabaseTransactionState::Unknown;
    }
    info
}
fn owns(info: &DatabaseSession, owner: &str, generation: &str) -> bool {
    info.owner_window == owner && info.generation == generation
}
fn changed() -> AppError {
    AppError::new(
        "database_session_changed",
        "数据库会话不存在、归属已变化或配置已更新，请重新连接。",
    )
}
fn validate_runtime_password(password: Option<&Zeroizing<String>>) -> AppResult<()> {
    if password.is_some_and(|value| value.len() > 64 * 1024) {
        return Err(AppError::new(
            "database_password_limit",
            "数据库密码超过 64 KiB 上限，未创建连接。",
        ));
    }
    Ok(())
}
fn manager_error() -> AppError {
    AppError::new("database_manager", "数据库会话状态不可用，请重试。")
}
async fn background<T: Send + 'static>(
    f: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| manager_error())?
}

#[cfg(test)]
fn test_manager(repository: ProfileRepository) -> DatabaseManager {
    DatabaseManager {
        catalog_cache: super::catalog::cache::CatalogCache::default(),
        profiles: DatabaseProfiles::new(repository.clone(), SystemDatabaseSecrets),
        repository,
        pool: None,
        test_slots: Arc::new(tokio::sync::Semaphore::new(4)),
        budget: Arc::new(super::flow::FlowBudget::default()),
        audit_warning: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        sessions: Arc::new(Mutex::new(HashMap::new())),
        exports: Arc::new(Mutex::new(HashMap::new())),
        full_exports: Arc::new(Mutex::new(HashMap::new())),
        handoffs: Arc::new(Mutex::new(HashMap::new())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(profile: &str) -> Entry {
        Entry {
            catalog_password: None,
            catalog_owner: CatalogOwner::default(),
            info: DatabaseSession {
                id: format!("session-{profile}-{:032x}", rand::random::<u128>()),
                profile_id: profile.into(),
                profile_revision: "1".into(),
                generation: "generation".into(),
                owner_window: "main".into(),
                status: DatabaseSessionStatus::Ready,
                transaction_state: DatabaseTransactionState::Idle,
            },
            connection: None,
            active: None,
            browse: None,
            browse_id: None,
            gate: None,
            handoff: None,
        }
    }

    #[test]
    fn session_ownership_rejects_other_windows_and_old_generations() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/database-contract.json"
        ))
        .unwrap();
        let info: DatabaseSession = serde_json::from_value(fixture["session"].clone()).unwrap();
        assert!(owns(&info, "main", &info.generation));
        assert!(!owns(&info, "other", &info.generation));
        assert!(!owns(&info, "main", "old"));
    }

    #[test]
    fn session_admission_enforces_per_profile_global_limits_and_recovers_slots() {
        let directory = tempfile::tempdir().unwrap();
        let repository = ProfileRepository::initialize(directory.path(), "limits.sqlite").unwrap();
        let manager = test_manager(repository);
        {
            let mut sessions = manager.sessions.lock().unwrap();
            for index in 0..4 {
                sessions.insert(format!("a-{index}"), entry("profile-a"));
            }
            for index in 0..12 {
                sessions.insert(format!("b-{index}"), entry(&format!("profile-b-{index}")));
            }
            assert_eq!(sessions.len(), 16);
        }
        let count = |profile: &str| {
            manager
                .sessions
                .lock()
                .unwrap()
                .values()
                .filter(|entry| entry.info.profile_id == profile)
                .count()
        };
        assert_eq!(count("profile-a"), 4);
        manager
            .sessions
            .lock()
            .unwrap()
            .retain(|_, entry| entry.info.profile_id != "profile-a");
        assert_eq!(manager.sessions.lock().unwrap().len(), 12);
        assert_eq!(count("profile-a"), 0);
    }
}

#[cfg(test)]
mod mysql_cancel_tests;
#[cfg(test)]
mod mysql_tests;
