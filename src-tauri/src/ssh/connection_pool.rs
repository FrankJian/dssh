//! Shared SSH transport contract and diagnostics.
//!
//! Callers describe a transport using [`ConnectionKey`], then own one or more
//! independent SSH channels through a lease. Credentials never become part of
//! a key or a diagnostic record; a saved profile id plus its persisted version
//! keeps changed profiles isolated without copying secrets into
//! frontend-visible state.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex as StdMutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use russh::{Disconnect, client};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::{Mutex, Notify, RwLock};

use crate::{
    error::{AppError, AppResult},
    models::ssh_profile::{AuthMethod, SshProfile},
    ssh::{
        HostKeyVerifier, SshAuthPromptManager,
        session_manager::{
            RemoteForwardTarget, RemoteForwardTargets, SshClient, authenticate,
            connect_ssh_with_client, ssh_error,
        },
    },
};

/// Hard upper bound for concurrently open channels on one shared transport.
/// Servers may enforce a lower `MaxSessions`; consumers must turn a refused
/// channel open into their own scoped error without closing unrelated work.
pub const DEFAULT_MAX_CHANNELS_PER_TRANSPORT: usize = 32;

/// Time a transport is eligible to remain alive after its final lease is
/// returned. The pool periodically reaps eligible transports.
pub const DEFAULT_IDLE_TIMEOUT_SECS: u64 = 90;
const IDLE_REAPER_INTERVAL: Duration = Duration::from_secs(15);
const RECONNECT_GRACE: Duration = Duration::from_secs(30);
const RECONNECT_BACKOFF_BASE: Duration = Duration::from_secs(1);
const RECONNECT_BACKOFF_MAX: Duration = Duration::from_secs(15);
pub const SSH_TRANSPORT_STATUS_EVENT: &str = "ssh://transport-status";

/// Returned to short-lived consumers when their channel ends because the
/// pooled transport is being rebuilt. The caller must not retry a mutating
/// operation automatically; it can safely ask the user to retry instead.
pub fn transport_recovering_error() -> AppError {
    AppError::new(
        "ssh_transport_reconnecting",
        "共享 SSH 连接已中断，正在恢复。请稍后重试该操作。",
    )
}

fn next_reconnect_backoff(backoff: Duration) -> Duration {
    (backoff * 2).min(RECONNECT_BACKOFF_MAX)
}

/// The feature that owns an SSH channel. A consumer only owns its channel: it
/// must never disconnect a shared transport when its own work ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ChannelOwner {
    Terminal,
    Sftp,
    Exec,
    Forward,
    Database,
}

/// Authentication method identity without authentication material.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AuthKind {
    Password,
    PrivateKey,
}

/// A non-secret identity for a reusable SSH transport.
///
/// `profile_id` keeps separately saved profiles isolated even if their visible
/// host details match. `profile_version` changes after every persisted profile
/// update. `credential_version` tracks shared credentials independently so a
/// rotation cannot attach new channels to an older authenticated transport.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct ConnectionKey {
    profile_id: String,
    profile_version: String,
    credential_version: Option<(String, i64)>,
    host: String,
    port: u16,
    username: String,
    auth_kind: AuthKind,
    proxy: Option<ProxyKey>,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct ProxyKey {
    proxy_type: String,
    host: String,
    port: u16,
    username: Option<String>,
}

impl ConnectionKey {
    pub fn from_profile(profile: &SshProfile) -> Self {
        let auth_kind = match &profile.auth_method {
            AuthMethod::Password { .. } => AuthKind::Password,
            AuthMethod::PrivateKey { .. } => AuthKind::PrivateKey,
        };
        let proxy = profile.proxy.as_ref().map(|proxy| ProxyKey {
            proxy_type: proxy.proxy_type.clone(),
            host: proxy.host.clone(),
            port: proxy.port,
            username: proxy.username.clone(),
        });

        Self {
            profile_id: profile.id.clone(),
            profile_version: profile.updated_at.clone(),
            credential_version: profile
                .credential_id
                .clone()
                .zip(profile.credential_revision),
            host: profile.host.clone(),
            port: profile.port,
            username: profile.username.clone(),
            auth_kind,
            proxy,
        }
    }

    /// The profile that owns this configuration. This is intentionally the
    /// only key data exposed outside the SSH backend.
    pub fn profile_id(&self) -> &str {
        &self.profile_id
    }
}

/// Lifecycle states reported internally by the future pool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionState {
    Connecting,
    Ready,
    Reconnecting,
    Failed,
}

/// A transport lifecycle notification. It includes only the saved profile id
/// and a generic status/message; host names and authentication material stay
/// inside the Rust backend.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshTransportStatusEvent {
    pub profile_id: String,
    pub state: ConnectionState,
    pub message: Option<String>,
}

/// Counters used to compare the old independent connections with pool-backed
/// consumers. The snapshot is safe to expose in debug tooling because it never
/// carries endpoint names, profile ids, or credentials.
#[derive(Default)]
pub struct SshConnectionDiagnostics {
    handshake_attempts: AtomicU64,
    transports_opened: AtomicU64,
    transports_closed: AtomicU64,
    channels_opened: AtomicU64,
    channels_closed: AtomicU64,
    channels_by_owner: [AtomicU64; 5],
    handshake_micros: AtomicU64,
    authentication_micros: AtomicU64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshChannelOwnerDiagnostics {
    pub terminal: u64,
    pub sftp: u64,
    pub exec: u64,
    pub forward: u64,
    pub database: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshConnectionDiagnosticsSnapshot {
    pub handshake_attempts: u64,
    pub transports_opened: u64,
    pub transports_closed: u64,
    pub channels_opened: u64,
    pub channels_closed: u64,
    pub last_handshake_micros: u64,
    /// Latest completed authentication attempt; may belong to a different
    /// transport than last_handshake_micros when attempts run concurrently.
    pub last_authentication_micros: u64,
    /// Opened-channel totals by consumer kind; excludes profile, endpoint and
    /// credential fields. Accumulates over the process lifetime.
    pub channels_by_owner: SshChannelOwnerDiagnostics,
}

impl ChannelOwner {
    fn index(self) -> usize {
        match self {
            Self::Terminal => 0,
            Self::Sftp => 1,
            Self::Exec => 2,
            Self::Forward => 3,
            Self::Database => 4,
        }
    }
}

impl SshConnectionDiagnostics {
    pub fn record_handshake_attempt(&self) {
        self.handshake_attempts.fetch_add(1, Ordering::Relaxed);
    }

    pub fn record_transport_opened(&self) {
        self.transports_opened.fetch_add(1, Ordering::Relaxed);
    }

    pub fn record_transport_closed(&self) {
        self.transports_closed.fetch_add(1, Ordering::Relaxed);
    }

    pub fn record_channel_opened(&self, owner: ChannelOwner) {
        self.channels_opened.fetch_add(1, Ordering::Relaxed);
        self.channels_by_owner[owner.index()].fetch_add(1, Ordering::Relaxed);
    }

    pub fn record_channel_closed(&self, _owner: ChannelOwner) {
        self.channels_closed.fetch_add(1, Ordering::Relaxed);
    }

    pub fn snapshot(&self) -> SshConnectionDiagnosticsSnapshot {
        let count =
            |owner: ChannelOwner| self.channels_by_owner[owner.index()].load(Ordering::Relaxed);
        SshConnectionDiagnosticsSnapshot {
            handshake_attempts: self.handshake_attempts.load(Ordering::Relaxed),
            transports_opened: self.transports_opened.load(Ordering::Relaxed),
            transports_closed: self.transports_closed.load(Ordering::Relaxed),
            channels_opened: self.channels_opened.load(Ordering::Relaxed),
            channels_closed: self.channels_closed.load(Ordering::Relaxed),
            last_handshake_micros: self.handshake_micros.load(Ordering::Relaxed),
            last_authentication_micros: self.authentication_micros.load(Ordering::Relaxed),
            channels_by_owner: SshChannelOwnerDiagnostics {
                terminal: count(ChannelOwner::Terminal),
                sftp: count(ChannelOwner::Sftp),
                exec: count(ChannelOwner::Exec),
                forward: count(ChannelOwner::Forward),
                database: count(ChannelOwner::Database),
            },
        }
    }
}

/// A shared transport manager. It is intentionally Rust-only: consumers get a
/// [`ConnectionLease`] and never receive raw credentials or the transport key.
#[derive(Clone)]
pub struct SshConnectionPool {
    inner: Arc<PoolInner>,
}

struct PoolInner {
    entries: Mutex<HashMap<ConnectionKey, Arc<PoolEntry>>>,
    services: Option<PoolServices>,
    diagnostics: Arc<SshConnectionDiagnostics>,
    idle_timeout: Duration,
    max_channels: usize,
}

struct PoolServices {
    host_keys: Arc<HostKeyVerifier>,
    auth_prompts: Arc<SshAuthPromptManager>,
    app_handle: Option<AppHandle>,
}

struct PoolEntry {
    profile: SshProfile,
    state: Mutex<EntryState>,
    // Channel requests share a read guard; only transport replacement/disconnect
    // takes a write guard. A slow channel-open reply must not serialize peers.
    handle: RwLock<Option<client::Handle<SshClient>>>,
    ready: Notify,
    leases: AtomicUsize,
    channels: AtomicUsize,
    transport_closed: AtomicBool,
    reconnect_started: AtomicBool,
    retired: AtomicBool,
    last_released: StdMutex<Instant>,
    remote_forwards: RemoteForwardTargets,
}

#[derive(Clone)]
enum EntryState {
    Connecting,
    Ready,
    Reconnecting,
    Failed(PoolFailure),
}

#[derive(Clone)]
struct PoolFailure {
    code: String,
    message: String,
}

impl PoolFailure {
    fn from_error(error: &AppError) -> Self {
        Self {
            code: error.code.clone(),
            message: error.message.clone(),
        }
    }

    fn into_error(self) -> AppError {
        AppError::new(self.code, self.message)
    }
}

/// One consumer's claim on a shared transport. Dropping it only returns that
/// consumer's reference; it cannot disconnect channels belonging to others.
pub struct ConnectionLease {
    pool: SshConnectionPool,
    key: ConnectionKey,
    entry: Arc<PoolEntry>,
    owner: ChannelOwner,
    diagnostics: Arc<SshConnectionDiagnostics>,
    max_channels: usize,
}

/// A permit coupled to one channel opened through a [`ConnectionLease`]. Keep
/// it alive alongside the raw russh channel; dropping it frees one channel slot
/// without affecting the underlying transport.
pub struct ChannelLease {
    entry: Arc<PoolEntry>,
    owner: ChannelOwner,
    diagnostics: Arc<SshConnectionDiagnostics>,
    opened: AtomicBool,
    released: AtomicBool,
}

impl SshConnectionPool {
    #[cfg(test)]
    pub(crate) fn test_services(
        host_keys: Arc<HostKeyVerifier>,
        auth_prompts: Arc<SshAuthPromptManager>,
        diagnostics: Arc<SshConnectionDiagnostics>,
    ) -> Self {
        Self {
            inner: Arc::new(PoolInner {
                entries: Mutex::new(HashMap::new()),
                services: Some(PoolServices {
                    host_keys,
                    auth_prompts,
                    app_handle: None,
                }),
                diagnostics,
                idle_timeout: Duration::from_secs(DEFAULT_IDLE_TIMEOUT_SECS),
                max_channels: DEFAULT_MAX_CHANNELS_PER_TRANSPORT,
            }),
        }
    }

    pub fn new(
        host_keys: Arc<HostKeyVerifier>,
        auth_prompts: Arc<SshAuthPromptManager>,
        diagnostics: Arc<SshConnectionDiagnostics>,
        app_handle: AppHandle,
    ) -> Self {
        Self {
            inner: Arc::new(PoolInner {
                entries: Mutex::new(HashMap::new()),
                services: Some(PoolServices {
                    host_keys,
                    auth_prompts,
                    app_handle: Some(app_handle),
                }),
                diagnostics,
                idle_timeout: Duration::from_secs(DEFAULT_IDLE_TIMEOUT_SECS),
                max_channels: DEFAULT_MAX_CHANNELS_PER_TRANSPORT,
            }),
        }
    }

    /// Acquire a transport lease, coalescing concurrent handshakes for the
    /// exact same saved profile version. Failed attempts are removed before the
    /// error is returned, so retrying never attaches to a half-initialized
    /// entry.
    pub async fn acquire(
        &self,
        profile: SshProfile,
        owner: ChannelOwner,
    ) -> AppResult<ConnectionLease> {
        if crate::jumpserver::is_target(&profile.id) && owner != ChannelOwner::Terminal {
            return Err(AppError::new(
                "jumpserver_capability",
                "此 JumpServer 来源当前仅支持交互终端。",
            ));
        }
        self.evict_idle().await;
        let key = ConnectionKey::from_profile(&profile);

        let (entry, lease, should_connect) = self.reserve_entry(&key, &profile, owner).await;

        if should_connect {
            let Some(services) = self.inner.services.as_ref() else {
                self.remove_if_same(&key, &entry).await;
                return Err(AppError::new(
                    "ssh_transport_unavailable",
                    "共享 SSH 认证服务不可用。",
                ));
            };
            services.auth_prompts.begin_profile_attempt(&profile.id);
            let mut pending = PendingConnection {
                pool: self.clone(),
                key: key.clone(),
                entry: entry.clone(),
                armed: true,
            };
            let result = self.connect_entry(key, entry, profile, lease).await;
            pending.armed = false;
            return result;
        }

        match entry.wait_until_ready().await {
            Ok(()) => Ok(lease),
            Err(error) => {
                self.remove_if_same(&key, &entry).await;
                Err(error.into_error())
            }
        }
    }

    // Selection and ownership must be atomic with respect to idle eviction.
    // Retain the lease while waiting for authentication or transport recovery.
    async fn reserve_entry(
        &self,
        key: &ConnectionKey,
        profile: &SshProfile,
        owner: ChannelOwner,
    ) -> (Arc<PoolEntry>, ConnectionLease, bool) {
        let mut entries = self.inner.entries.lock().await;
        if entries
            .get(key)
            .is_some_and(|entry| entry.should_evict(Instant::now(), self.inner.idle_timeout))
            && let Some(entry) = entries.remove(key)
        {
            entry.record_transport_closed(&self.inner.diagnostics);
        }
        let (entry, should_connect) = match entries.get(key) {
            Some(entry) => (entry.clone(), false),
            None => {
                let entry = Arc::new(PoolEntry::new(profile.clone()));
                entries.insert(key.clone(), entry.clone());
                self.emit_state(key, ConnectionState::Connecting, None);
                (entry, true)
            }
        };
        let lease = self.lease(key.clone(), entry.clone(), owner);
        (entry, lease, should_connect)
    }

    pub fn diagnostics(&self) -> Arc<SshConnectionDiagnostics> {
        self.inner.diagnostics.clone()
    }

    fn emit_state(&self, key: &ConnectionKey, state: ConnectionState, message: Option<String>) {
        let Some(services) = &self.inner.services else {
            return;
        };
        if let Some(app_handle) = &services.app_handle {
            let _ = app_handle.emit(
                SSH_TRANSPORT_STATUS_EVENT,
                SshTransportStatusEvent {
                    profile_id: key.profile_id().to_string(),
                    state,
                    message,
                },
            );
        }
    }

    /// Start periodic idle eviction once during application initialization.
    /// The task only holds a weak reference, so it cannot keep the pool alive
    /// after application shutdown.
    pub fn start_idle_reaper(&self) {
        let inner = Arc::downgrade(&self.inner);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(IDLE_REAPER_INTERVAL).await;
                let Some(inner) = inner.upgrade() else {
                    return;
                };
                SshConnectionPool { inner }.evict_idle().await;
            }
        });
    }

    async fn connect_entry(
        &self,
        key: ConnectionKey,
        entry: Arc<PoolEntry>,
        profile: SshProfile,
        lease: ConnectionLease,
    ) -> AppResult<ConnectionLease> {
        let result = self.open_authenticated_transport(&entry, &profile).await;

        match result {
            Ok(handle) => {
                *entry.handle.write().await = Some(handle);
                entry.set_state(EntryState::Ready).await;
                self.emit_state(&key, ConnectionState::Ready, None);
                Ok(lease)
            }
            Err(error) => {
                entry
                    .set_state(EntryState::Failed(PoolFailure::from_error(&error)))
                    .await;
                self.remove_if_same(&key, &entry).await;
                // Callers receive the failure from acquire; the broadcast is a lifecycle event.
                self.emit_state(&key, ConnectionState::Failed, None);
                Err(error)
            }
        }
    }

    async fn open_authenticated_transport(
        &self,
        entry: &Arc<PoolEntry>,
        profile: &SshProfile,
    ) -> AppResult<client::Handle<SshClient>> {
        let services = self.inner.services.as_ref().ok_or_else(|| {
            AppError::new("ssh_transport_unavailable", "共享 SSH 认证服务不可用。")
        })?;
        self.inner.diagnostics.record_handshake_attempt();
        let config = Arc::new(client::Config {
            nodelay: true,
            inactivity_timeout: Some(Duration::from_secs(24 * 60 * 60)),
            keepalive_interval: Some(Duration::from_secs(15)),
            keepalive_max: 3,
            ..<_>::default()
        });
        let client = SshClient::with_remote_forwards(
            services.host_keys.clone(),
            profile.host.clone(),
            profile.port,
            entry.remote_forwards.clone(),
        );
        let handshake_start = Instant::now();
        let connected = connect_ssh_with_client(config, profile, client).await;
        self.inner.diagnostics.handshake_micros.store(
            handshake_start.elapsed().as_micros().min(u64::MAX as u128) as u64,
            Ordering::Relaxed,
        );
        let mut handle = connected?;
        entry.transport_closed.store(false, Ordering::Release);
        self.inner.diagnostics.record_transport_opened();
        let authentication_start = Instant::now();
        let authenticated = authenticate(&mut handle, profile, &services.auth_prompts).await;
        self.inner.diagnostics.authentication_micros.store(
            authentication_start
                .elapsed()
                .as_micros()
                .min(u64::MAX as u128) as u64,
            Ordering::Relaxed,
        );
        if let Err(error) = authenticated {
            let _ = handle
                .disconnect(Disconnect::ByApplication, "", "English")
                .await;
            entry.record_transport_closed(&self.inner.diagnostics);
            return Err(error);
        }
        if let Err(error) = entry.restore_remote_forwards(&handle).await {
            let _ = handle
                .disconnect(Disconnect::ByApplication, "", "English")
                .await;
            entry.record_transport_closed(&self.inner.diagnostics);
            return Err(error);
        }
        Ok(handle)
    }

    fn start_reconnect(&self, key: ConnectionKey, entry: Arc<PoolEntry>) {
        let pool = self.clone();
        tauri::async_runtime::spawn(async move {
            let deadline = Instant::now() + RECONNECT_GRACE;
            let mut backoff = RECONNECT_BACKOFF_BASE;
            loop {
                tokio::time::sleep(backoff).await;
                match pool
                    .open_authenticated_transport(&entry, &entry.profile)
                    .await
                {
                    Ok(handle) => {
                        *entry.handle.write().await = Some(handle);
                        entry.reconnect_started.store(false, Ordering::Release);
                        entry.set_state(EntryState::Ready).await;
                        pool.emit_state(&key, ConnectionState::Ready, None);
                        return;
                    }
                    Err(error) => {
                        if error.code == "auth_prompt_cancelled" {
                            entry.reconnect_started.store(false, Ordering::Release);
                            entry
                                .set_state(EntryState::Failed(PoolFailure::from_error(&error)))
                                .await;
                            // Keep the cancelled failure visible to channel
                            // owners already retrying through this entry. If
                            // removed here, their next acquire starts a fresh
                            // handshake and immediately raises another OTP
                            // prompt, defeating the user's cancellation.
                            pool.emit_state(
                                &key,
                                ConnectionState::Failed,
                                Some("SSH 多因子认证已取消。".to_string()),
                            );
                            return;
                        }
                        if Instant::now() >= deadline {
                            entry.reconnect_started.store(false, Ordering::Release);
                            entry
                                .set_state(EntryState::Failed(PoolFailure::from_error(&error)))
                                .await;
                            pool.remove_if_same(&key, &entry).await;
                            pool.emit_state(
                                &key,
                                ConnectionState::Failed,
                                Some("共享 SSH 连接恢复失败，请重试操作。".to_string()),
                            );
                            return;
                        }
                        pool.emit_state(
                            &key,
                            ConnectionState::Reconnecting,
                            Some("共享 SSH 连接已断开，正在恢复…".to_string()),
                        );
                        backoff = next_reconnect_backoff(backoff);
                    }
                }
            }
        });
    }

    fn lease(
        &self,
        key: ConnectionKey,
        entry: Arc<PoolEntry>,
        owner: ChannelOwner,
    ) -> ConnectionLease {
        entry.leases.fetch_add(1, Ordering::AcqRel);
        ConnectionLease {
            pool: self.clone(),
            key,
            entry,
            owner,
            diagnostics: self.inner.diagnostics.clone(),
            max_channels: self.inner.max_channels,
        }
    }

    async fn remove_if_same(&self, key: &ConnectionKey, target: &Arc<PoolEntry>) {
        let mut entries = self.inner.entries.lock().await;
        if entries
            .get(key)
            .is_some_and(|current| Arc::ptr_eq(current, target))
        {
            entries.remove(key);
        }
    }

    async fn evict_idle(&self) {
        let now = Instant::now();
        let mut entries = self.inner.entries.lock().await;
        entries.retain(|_, entry| {
            if entry.should_evict(now, self.inner.idle_timeout) {
                entry.record_transport_closed(&self.inner.diagnostics);
                return false;
            }
            true
        });
    }
}

impl PoolEntry {
    fn new(profile: SshProfile) -> Self {
        Self {
            profile,
            state: Mutex::new(EntryState::Connecting),
            handle: RwLock::new(None),
            ready: Notify::new(),
            leases: AtomicUsize::new(0),
            channels: AtomicUsize::new(0),
            transport_closed: AtomicBool::new(true),
            reconnect_started: AtomicBool::new(false),
            retired: AtomicBool::new(false),
            last_released: StdMutex::new(Instant::now()),
            remote_forwards: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    // Called under the pool map lock. Never wait for in-flight authentication
    // or transport replacement, and don't count prompt time as idle time.
    fn should_evict(&self, now: Instant, idle_timeout: Duration) -> bool {
        if self.leases.load(Ordering::Acquire) != 0 || self.channels.load(Ordering::Acquire) != 0 {
            return false;
        }
        let Ok(state) = self.state.try_lock() else {
            return false;
        };
        match &*state {
            EntryState::Connecting | EntryState::Reconnecting => return false,
            EntryState::Ready => {
                let Ok(handle) = self.handle.try_read() else {
                    return false;
                };
                if handle.as_ref().is_none_or(client::Handle::is_closed) {
                    return true;
                }
            }
            EntryState::Failed(_) => {}
        }
        self.last_released
            .lock()
            .is_ok_and(|last| now.duration_since(*last) >= idle_timeout)
    }

    async fn set_state(&self, state: EntryState) {
        *self.state.lock().await = state;
        self.ready.notify_waiters();
    }

    async fn wait_until_ready(&self) -> Result<(), PoolFailure> {
        loop {
            let notified = self.ready.notified();
            let state = self.state.lock().await.clone();
            match state {
                EntryState::Ready => return Ok(()),
                EntryState::Failed(error) => return Err(error),
                EntryState::Connecting | EntryState::Reconnecting => notified.await,
            }
        }
    }

    fn record_retired_if_unused(&self, diagnostics: &SshConnectionDiagnostics) {
        if self.retired.load(Ordering::Acquire)
            && self.leases.load(Ordering::Acquire) == 0
            && self.channels.load(Ordering::Acquire) == 0
        {
            self.record_transport_closed(diagnostics);
        }
    }

    fn record_transport_closed(&self, diagnostics: &SshConnectionDiagnostics) {
        if !self.transport_closed.swap(true, Ordering::AcqRel) {
            diagnostics.record_transport_closed();
        }
    }

    async fn restore_remote_forwards(&self, handle: &client::Handle<SshClient>) -> AppResult<()> {
        let routes = self
            .remote_forwards
            .lock()
            .await
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        for (bind_host, port) in routes {
            handle
                .tcpip_forward(bind_host, port)
                .await
                .map_err(ssh_error)?;
        }
        Ok(())
    }
}

impl ConnectionLease {
    /// Open an independent SSH session channel and reserve one pool channel
    /// slot. The caller must retain the returned [`ChannelLease`] for exactly
    /// as long as the raw `russh::Channel` can still be used.
    pub async fn open_session_channel(
        &self,
    ) -> AppResult<(russh::Channel<client::Msg>, ChannelLease)> {
        let channel_lease = ChannelLease::reserve(
            self.entry.clone(),
            self.owner,
            self.diagnostics.clone(),
            self.max_channels,
        )?;
        let channel = open_session_on_transport(&self.entry.handle).await;
        match channel {
            Ok(channel) => {
                channel_lease.mark_opened();
                Ok((channel, channel_lease))
            }
            Err(error) => {
                drop(channel_lease);
                Err(error)
            }
        }
    }

    /// Retry only a rejected channel open, before any PTY, shell or input.
    /// Keep existing channel owners alive on the saturated transport.
    pub(crate) async fn open_terminal_channel(
        self,
    ) -> AppResult<(Self, russh::Channel<client::Msg>, ChannelLease)> {
        let pool = self.pool.clone();
        let profile = self.entry.profile.clone();
        self.open_terminal_channel_with(|| pool.acquire(profile, ChannelOwner::Terminal))
            .await
    }

    async fn open_terminal_channel_with<F, Fut>(
        self,
        acquire: F,
    ) -> AppResult<(Self, russh::Channel<client::Msg>, ChannelLease)>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = AppResult<Self>>,
    {
        match self.open_session_channel().await {
            Ok((channel, guard)) => Ok((self, channel, guard)),
            Err(error) if self.can_replace_rejected_channel(&error) => {
                self.retire_saturated_transport().await;
                let replacement = acquire().await?;
                let (channel, guard) = replacement.open_session_channel().await?;
                Ok((replacement, channel, guard))
            }
            Err(error) => {
                if self.is_closed().await {
                    self.invalidate_terminal().await;
                }
                Err(error)
            }
        }
    }

    fn can_replace_rejected_channel(&self, error: &AppError) -> bool {
        self.owner == ChannelOwner::Terminal
            && !crate::jumpserver::is_target(&self.entry.profile.id)
            && matches!(
                error.code.as_str(),
                "ssh_channel_open_rejected" | "ssh_channel_limit"
            )
            && self.entry.channels.load(Ordering::Acquire) > 0
    }

    async fn retire_saturated_transport(&self) {
        // Pointer comparison ensures concurrent refusals cannot remove a newer
        // connection already installed for this profile.
        self.entry.retired.store(true, Ordering::Release);
        self.pool.remove_if_same(&self.key, &self.entry).await;
    }

    /// Open a client-initiated `direct-tcpip` channel for local or dynamic
    /// port forwards. Remote forwards register their server callback route on
    /// the same pooled transport separately.
    pub async fn open_direct_tcpip_channel(
        &self,
        remote_host: String,
        remote_port: u32,
        originator_address: String,
        originator_port: u32,
    ) -> AppResult<(russh::Channel<client::Msg>, ChannelLease)> {
        let channel_lease = ChannelLease::reserve(
            self.entry.clone(),
            self.owner,
            self.diagnostics.clone(),
            self.max_channels,
        )?;
        let handle = self.entry.handle.read().await;
        let handle = handle
            .as_ref()
            .ok_or_else(|| AppError::new("ssh_transport_unavailable", "共享 SSH 连接暂不可用。"))?;
        let channel = handle
            .channel_open_direct_tcpip(
                remote_host,
                remote_port,
                originator_address,
                originator_port,
            )
            .await
            .map_err(ssh_error);
        match channel {
            Ok(channel) => {
                channel_lease.mark_opened();
                Ok((channel, channel_lease))
            }
            Err(error) => {
                drop(channel_lease);
                Err(error)
            }
        }
    }

    /// Register a remote (`-R`) forward with the pooled client handler and ask
    /// the SSH server to listen. The lease must outlive the registration.
    pub async fn start_remote_forward(
        &self,
        bind_host: String,
        requested_port: u32,
        local_host: String,
        local_port: u16,
    ) -> AppResult<u32> {
        let key = (bind_host.clone(), requested_port);
        self.entry.remote_forwards.lock().await.insert(
            key.clone(),
            RemoteForwardTarget {
                local_host,
                local_port,
            },
        );

        let handle = self.entry.handle.read().await;
        let Some(handle) = handle.as_ref() else {
            self.entry.remote_forwards.lock().await.remove(&key);
            return Err(AppError::new(
                "ssh_transport_unavailable",
                "共享 SSH 连接暂不可用。",
            ));
        };
        match handle
            .tcpip_forward(bind_host.clone(), requested_port)
            .await
            .map_err(ssh_error)
        {
            Ok(assigned_port) => {
                if assigned_port != requested_port {
                    let mut forwards = self.entry.remote_forwards.lock().await;
                    if let Some(target) = forwards.remove(&key) {
                        forwards.insert((bind_host, assigned_port), target);
                    }
                }
                Ok(assigned_port)
            }
            Err(error) => {
                self.entry.remote_forwards.lock().await.remove(&key);
                Err(error)
            }
        }
    }

    /// Stop one remote listener and remove its callback route only after the
    /// server accepted the cancellation request.
    pub async fn stop_remote_forward(&self, bind_host: String, port: u32) -> AppResult<()> {
        let handle = self.entry.handle.read().await;
        let handle = handle
            .as_ref()
            .ok_or_else(|| AppError::new("ssh_transport_unavailable", "共享 SSH 连接暂不可用。"))?;
        handle
            .cancel_tcpip_forward(bind_host.clone(), port)
            .await
            .map_err(ssh_error)?;
        self.entry
            .remote_forwards
            .lock()
            .await
            .remove(&(bind_host, port));
        Ok(())
    }

    pub async fn state(&self) -> ConnectionState {
        match self.entry.state.lock().await.clone() {
            EntryState::Connecting => ConnectionState::Connecting,
            EntryState::Ready => ConnectionState::Ready,
            EntryState::Reconnecting => ConnectionState::Reconnecting,
            EntryState::Failed(_) => ConnectionState::Failed,
        }
    }

    /// A shell channel may close while this shared SSH transport remains live.
    pub async fn is_closed(&self) -> bool {
        self.entry
            .handle
            .read()
            .await
            .as_ref()
            .is_none_or(client::Handle::is_closed)
    }

    /// Remove a transport that has demonstrably dropped from the pool. Existing
    /// channel owners keep their own failure handling, while the next acquire
    /// creates a fresh authenticated transport instead of reusing this one.
    pub async fn invalidate(&self) {
        self.invalidate_with_recovery(true).await;
    }

    /// A terminal disconnect does not start a new login. Registered remote
    /// forwards still need recovery because they have no local accept loop.
    pub async fn invalidate_terminal(&self) {
        let recover = !self.entry.remote_forwards.lock().await.is_empty();
        self.invalidate_with_recovery(recover).await;
    }

    async fn invalidate_with_recovery(&self, recover: bool) {
        if self
            .entry
            .reconnect_started
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }

        let grant_expired = crate::jumpserver::is_target(&self.entry.profile.id);
        if grant_expired || !recover {
            // A consumed one-time grant must never be reauthenticated by the pool.
            let error = if grant_expired {
                AppError::new(
                    "jumpserver_grant_expired",
                    "JumpServer 连接已中断，需要重新授权。",
                )
            } else {
                AppError::new("ssh_transport_unavailable", "SSH 连接已断开。")
            };
            self.pool.remove_if_same(&self.key, &self.entry).await;
            self.entry
                .set_state(EntryState::Failed(PoolFailure::from_error(&error)))
                .await;
            if let Some(handle) = self.entry.handle.write().await.take() {
                let _ = handle
                    .disconnect(Disconnect::ByApplication, "", "English")
                    .await;
            }
            self.entry.record_transport_closed(&self.diagnostics);
            return;
        }
        self.entry.set_state(EntryState::Reconnecting).await;
        if let Some(handle) = self.entry.handle.write().await.take() {
            let _ = handle
                .disconnect(Disconnect::ByApplication, "", "English")
                .await;
        }
        self.entry.record_transport_closed(&self.diagnostics);
        self.pool.emit_state(
            &self.key,
            ConnectionState::Reconnecting,
            Some("共享 SSH 连接已断开，正在恢复…".to_string()),
        );
        self.pool
            .start_reconnect(self.key.clone(), self.entry.clone());
    }
}

// Cancellation can happen during TOFU, authentication or a socket handshake.
// Dropping a lease does not remove a pending entry or wake its waiters.
struct PendingConnection {
    pool: SshConnectionPool,
    key: ConnectionKey,
    entry: Arc<PoolEntry>,
    armed: bool,
}
impl Drop for PendingConnection {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let pool = self.pool.clone();
        let key = self.key.clone();
        let entry = self.entry.clone();
        tauri::async_runtime::spawn(async move {
            pool.remove_if_same(&key, &entry).await;
            entry
                .set_state(EntryState::Failed(PoolFailure::from_error(&AppError::new(
                    "ssh_connection_cancelled",
                    "SSH 连接已取消。",
                ))))
                .await;
            if let Some(handle) = entry.handle.write().await.take() {
                let _ = handle
                    .disconnect(Disconnect::ByApplication, "", "English")
                    .await;
            }
            entry.record_transport_closed(&pool.inner.diagnostics);
        });
    }
}

impl Drop for ConnectionLease {
    fn drop(&mut self) {
        let previous = self.entry.leases.fetch_sub(1, Ordering::AcqRel);
        debug_assert!(previous > 0, "connection lease count underflow");
        if previous == 1 && crate::jumpserver::is_target(&self.entry.profile.id) {
            let pool = self.pool.clone();
            let key = self.key.clone();
            let entry = self.entry.clone();
            let diagnostics = self.diagnostics.clone();
            tauri::async_runtime::spawn(async move {
                pool.remove_if_same(&key, &entry).await;
                if let Some(handle) = entry.handle.write().await.take() {
                    let _ = handle
                        .disconnect(Disconnect::ByApplication, "", "English")
                        .await;
                }
                entry.record_transport_closed(&diagnostics);
            });
        }
        if previous == 1
            && let Ok(mut last_released) = self.entry.last_released.lock()
        {
            *last_released = Instant::now();
        }
        self.entry.record_retired_if_unused(&self.diagnostics);
    }
}

impl ChannelLease {
    fn reserve(
        entry: Arc<PoolEntry>,
        owner: ChannelOwner,
        diagnostics: Arc<SshConnectionDiagnostics>,
        max_channels: usize,
    ) -> AppResult<Self> {
        let mut current = entry.channels.load(Ordering::Acquire);
        loop {
            if current >= max_channels {
                return Err(AppError::new(
                    "ssh_channel_limit",
                    "该 SSH 连接已达到并发 channel 上限。",
                ));
            }
            match entry.channels.compare_exchange_weak(
                current,
                current + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => {
                    return Ok(Self {
                        entry,
                        owner,
                        diagnostics,
                        opened: AtomicBool::new(false),
                        released: AtomicBool::new(false),
                    });
                }
                Err(next) => current = next,
            }
        }
    }

    pub fn release(&self) {
        if !self.released.swap(true, Ordering::AcqRel) {
            let previous = self.entry.channels.fetch_sub(1, Ordering::AcqRel);
            debug_assert!(previous > 0, "channel lease count underflow");
            if self.opened.swap(false, Ordering::AcqRel) {
                self.diagnostics.record_channel_closed(self.owner);
            }
            self.entry.record_retired_if_unused(&self.diagnostics);
        }
    }

    fn mark_opened(&self) {
        if !self.opened.swap(true, Ordering::AcqRel) {
            self.diagnostics.record_channel_opened(self.owner);
        }
    }
}

impl Drop for ChannelLease {
    fn drop(&mut self) {
        self.release();
    }
}

async fn open_session_on_transport<H: client::Handler>(
    transport: &RwLock<Option<client::Handle<H>>>,
) -> AppResult<russh::Channel<client::Msg>> {
    let handle = transport.read().await;
    let handle = handle
        .as_ref()
        .ok_or_else(|| AppError::new("ssh_transport_unavailable", "共享 SSH 连接暂不可用。"))?;
    handle
        .channel_open_session()
        .await
        .map_err(|error| match error {
            russh::Error::ChannelOpenFailure(_) => AppError::new(
                "ssh_channel_open_rejected",
                "服务器拒绝新的 SSH 会话通道（可能达到 MaxSessions 限制）。",
            ),
            other => ssh_error(other),
        })
}

#[cfg(test)]
#[path = "connection_pool_concurrency_tests.rs"]
mod concurrency_tests;

/// Headless integration fixtures provide an already authenticated, pinned wire
/// transport. Production construction always installs interactive services.
#[cfg(test)]
impl SshConnectionPool {
    pub(crate) fn test_authenticated(
        profile: SshProfile,
        handle: client::Handle<SshClient>,
    ) -> Self {
        let key = ConnectionKey::from_profile(&profile);
        let mut entry = PoolEntry::new(profile);
        entry.handle = RwLock::new(Some(handle));
        entry.state = Mutex::new(EntryState::Ready);
        entry.transport_closed.store(false, Ordering::Release);
        let diagnostics = Arc::new(SshConnectionDiagnostics::default());
        diagnostics.record_transport_opened();
        Self {
            inner: Arc::new(PoolInner {
                entries: Mutex::new(HashMap::from([(key, Arc::new(entry))])),
                services: None,
                diagnostics,
                idle_timeout: Duration::from_secs(DEFAULT_IDLE_TIMEOUT_SECS),
                max_channels: DEFAULT_MAX_CHANNELS_PER_TRANSPORT,
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        ChannelLease, ChannelOwner, ConnectionKey, DEFAULT_IDLE_TIMEOUT_SECS,
        DEFAULT_MAX_CHANNELS_PER_TRANSPORT, PoolEntry, SshConnectionDiagnostics,
    };
    use crate::models::ssh_profile::{AuthMethod, SshProfile, SshProxy};
    use std::sync::{Arc, atomic::Ordering};

    pub(super) fn profile() -> SshProfile {
        SshProfile {
            credential_id: None,
            credential_revision: None,
            connection_type: Default::default(),
            id: "profile-1".to_string(),
            name: "example".to_string(),
            folder: String::new(),
            host: "example.test".to_string(),
            port: 22,
            username: "root".to_string(),
            auth_method: AuthMethod::Password {
                secret_ref: Some("not-used-by-key".to_string()),
            },
            proxy: None,
            description: None,
            favorite: false,
            icon: "ssh".to_string(),
            tags: Vec::new(),
            created_at: "1".to_string(),
            updated_at: "1".to_string(),
        }
    }

    #[tokio::test]
    async fn idle_cleanup_protects_pending_and_in_use_transports() {
        use super::{Duration, EntryState, Instant};
        let entry = PoolEntry::new(profile());
        let limit = Duration::from_secs(DEFAULT_IDLE_TIMEOUT_SECS);
        let now = Instant::now();
        assert!(!entry.should_evict(now + limit, limit));
        entry.set_state(EntryState::Reconnecting).await;
        assert!(!entry.should_evict(now + limit, limit));
        entry.set_state(EntryState::Ready).await;
        let replacing = entry.handle.write().await;
        assert!(!entry.should_evict(now + limit, limit));
        drop(replacing);
        entry.leases.store(1, Ordering::Release);
        assert!(!entry.should_evict(now, limit));
        entry.leases.store(0, Ordering::Release);
        entry.channels.store(1, Ordering::Release);
        assert!(!entry.should_evict(now, limit));
        entry.channels.store(0, Ordering::Release);
        assert!(entry.should_evict(now, limit));
    }

    #[test]
    fn connection_key_changes_when_profile_version_or_route_changes() {
        let original = profile();
        let mut changed_version = original.clone();
        changed_version.updated_at = "2".to_string();
        let mut changed_proxy = original.clone();
        changed_proxy.proxy = Some(SshProxy {
            proxy_type: "http".to_string(),
            host: "proxy.example.test".to_string(),
            port: 8080,
            username: None,
            password: Some("not-used-by-key".to_string()),
        });

        assert!(
            ConnectionKey::from_profile(&original) != ConnectionKey::from_profile(&changed_version)
        );
        assert!(
            ConnectionKey::from_profile(&original) != ConnectionKey::from_profile(&changed_proxy)
        );
        assert_eq!(DEFAULT_MAX_CHANNELS_PER_TRANSPORT, 32);
        assert_eq!(DEFAULT_IDLE_TIMEOUT_SECS, 90);
    }

    #[test]
    fn diagnostics_count_transport_and_channel_lifecycle_without_metadata() {
        let diagnostics = SshConnectionDiagnostics::default();
        diagnostics.record_handshake_attempt();
        diagnostics.record_transport_opened();
        diagnostics.record_channel_opened(ChannelOwner::Exec);
        diagnostics.record_channel_closed(ChannelOwner::Exec);
        diagnostics.record_transport_closed();

        let snapshot = diagnostics.snapshot();
        assert_eq!(snapshot.handshake_attempts, 1);
        assert_eq!(snapshot.transports_opened, 1);
        assert_eq!(snapshot.transports_closed, 1);
        assert_eq!(snapshot.channels_opened, 1);
        assert_eq!(snapshot.channels_closed, 1);
        assert_eq!(snapshot.channels_by_owner.exec, 1);
        assert_eq!(snapshot.channels_by_owner.database, 0);
    }

    #[test]
    fn channel_diagnostics_attribute_opens_to_each_consumer_without_endpoints() {
        let diagnostics = SshConnectionDiagnostics::default();
        for owner in [
            ChannelOwner::Terminal,
            ChannelOwner::Sftp,
            ChannelOwner::Exec,
            ChannelOwner::Forward,
            ChannelOwner::Database,
            ChannelOwner::Database,
        ] {
            diagnostics.record_channel_opened(owner);
        }
        let snapshot = diagnostics.snapshot();
        assert_eq!(snapshot.channels_opened, 6);
        assert_eq!(snapshot.channels_by_owner.terminal, 1);
        assert_eq!(snapshot.channels_by_owner.sftp, 1);
        assert_eq!(snapshot.channels_by_owner.exec, 1);
        assert_eq!(snapshot.channels_by_owner.forward, 1);
        assert_eq!(snapshot.channels_by_owner.database, 2);
        let json = serde_json::to_value(&snapshot).unwrap();
        for forbidden in ["profileId", "host", "username", "password", "sql"] {
            assert!(!json.to_string().contains(forbidden));
        }
    }

    #[test]
    fn channel_limit_is_scoped_to_one_transport_and_released_on_drop() {
        let entry = Arc::new(PoolEntry::new(profile()));
        let diagnostics = Arc::new(SshConnectionDiagnostics::default());
        let first = ChannelLease::reserve(
            entry.clone(),
            ChannelOwner::Terminal,
            diagnostics.clone(),
            1,
        )
        .expect("first channel slot should be available");

        let error = match ChannelLease::reserve(
            entry.clone(),
            ChannelOwner::Sftp,
            diagnostics.clone(),
            1,
        ) {
            Ok(_) => panic!("a second channel must respect the configured limit"),
            Err(error) => error,
        };
        assert_eq!(error.code, "ssh_channel_limit");

        drop(first);
        let second = ChannelLease::reserve(entry, ChannelOwner::Sftp, diagnostics, 1)
            .expect("dropping the first permit must free the slot");
        drop(second);
    }

    #[test]
    fn database_lease_is_independent_of_terminal_and_sftp_channels() {
        let entry = Arc::new(PoolEntry::new(profile()));
        let diagnostics = Arc::new(SshConnectionDiagnostics::default());
        let terminal = ChannelLease::reserve(
            entry.clone(),
            ChannelOwner::Terminal,
            diagnostics.clone(),
            3,
        )
        .unwrap();
        let sftp = ChannelLease::reserve(entry.clone(), ChannelOwner::Sftp, diagnostics.clone(), 3)
            .unwrap();
        terminal.mark_opened();
        sftp.mark_opened();
        let database = ChannelLease::reserve(
            entry.clone(),
            ChannelOwner::Database,
            diagnostics.clone(),
            3,
        )
        .unwrap();
        assert_eq!(entry.channels.load(Ordering::Acquire), 3);
        drop(database);
        assert_eq!(entry.channels.load(Ordering::Acquire), 2);
        let snapshot = diagnostics.snapshot();
        assert_eq!(snapshot.channels_by_owner.database, 0);
        assert_eq!(snapshot.channels_by_owner.terminal, 1);
        assert_eq!(snapshot.channels_by_owner.sftp, 1);
        drop(terminal);
        drop(sftp);
        assert_eq!(entry.channels.load(Ordering::Acquire), 0);
    }

    #[test]
    fn channel_diagnostics_only_count_channels_that_opened() {
        let entry = Arc::new(PoolEntry::new(profile()));
        let diagnostics = Arc::new(SshConnectionDiagnostics::default());
        let lease = ChannelLease::reserve(entry, ChannelOwner::Forward, diagnostics.clone(), 1)
            .expect("channel slot should be available");

        assert_eq!(diagnostics.snapshot().channels_opened, 0);
        lease.mark_opened();
        drop(lease);

        let snapshot = diagnostics.snapshot();
        assert_eq!(snapshot.channels_opened, 1);
        assert_eq!(snapshot.channels_closed, 1);
    }

    #[test]
    fn reconnect_backoff_is_exponential_and_capped() {
        assert_eq!(
            super::next_reconnect_backoff(std::time::Duration::from_secs(1)),
            std::time::Duration::from_secs(2)
        );
        assert_eq!(
            super::next_reconnect_backoff(std::time::Duration::from_secs(8)),
            std::time::Duration::from_secs(15)
        );
        assert_eq!(
            super::next_reconnect_backoff(std::time::Duration::from_secs(15)),
            std::time::Duration::from_secs(15)
        );
    }
    #[test]
    fn jumpserver_targets_and_authorization_generations_never_share_a_key() {
        let mut a = profile();
        a.id = "jms:asset-a".into();
        a.updated_at = "grant-a".into();
        let mut b = a.clone();
        b.id = "jms:asset-b".into();
        let mut refreshed = a.clone();
        refreshed.updated_at = "grant-b".into();
        assert!(ConnectionKey::from_profile(&a) != ConnectionKey::from_profile(&b));
        assert!(ConnectionKey::from_profile(&a) != ConnectionKey::from_profile(&refreshed));
    }
}
