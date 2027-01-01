mod foreground;
#[cfg(windows)]
mod windows_job;

type WorkerCompletion = Option<Result<(), String>>;

use std::{
    collections::{HashMap, VecDeque},
    env,
    io::{Read, Write},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use russh::{
    ChannelMsg, MethodKind, Pty, Sig,
    client::{self, AuthResult, Handler, KeyboardInteractiveAuthResponse},
    keys::{PrivateKeyWithHashAlg, decode_secret_key},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::{
    fs::{File, OpenOptions},
    io::{AsyncReadExt, AsyncWriteExt, BufWriter},
    net::TcpStream,
    sync::{Mutex as AsyncMutex, Notify, mpsc, watch},
};

use super::{
    output_delivery::OutputDelivery,
    retained_output::RetainedOutput,
    zmodem_io::{self, UploadReader, WireBuffer},
};
use crate::{
    error::{AppError, AppResult},
    models::{
        ssh_profile::{AuthMethod, SshProfile, SshProxy},
        terminal::{
            SessionStatus, SshSessionFailure, SshSessionFailureCode, TerminalOutputSubscription,
            TerminalSession, TerminalSessionKind, TerminalSize, TerminalStatusEvent,
            TerminalStreamEvent, TerminalTransferConflictEvent, TerminalTransferPromptEvent,
            TerminalTransferStatusEvent,
        },
    },
    ssh::auth_prompts::{SshAuthPrompt, SshAuthPromptManager},
    ssh::host_keys::HostKeyVerifier,
    ssh::zmodem::{
        ZMODEM_ABORT_SEQUENCE, ZmodemDetection, ZmodemDownloadDetection, ZmodemDownloadProbe,
        ZmodemFinishFilter, ZmodemProbe, flush_receiver_output, flush_sender_output,
    },
    ssh::{ChannelOwner, SshConnectionPool},
};

use zmodem2::{
    Action as ZmodemAction, Event as ZmodemEvent, FileInfo as ZmodemFileInfo, Position,
    Receiver as ZmodemReceiver, Sender as ZmodemSender,
};

const TERMINAL_STATUS_EVENT: &str = "terminal-status";
/// How long output may sit buffered before it must be emitted. Kept well under
/// one frame so coalescing is not perceptible.
const OUTPUT_FLUSH_INTERVAL: Duration = Duration::from_millis(4);
/// Emit early once a burst reaches this size rather than growing the buffer.
const OUTPUT_FLUSH_BYTES: usize = 16 * 1024;
/// A local shell starts much faster than an SSH shell, so it can print its first
/// prompt before xterm reports the real pane geometry. Give the renderer a
/// short window to replace the request's fallback size before spawning it.
const LOCAL_INITIAL_RESIZE_WAIT: Duration = Duration::from_millis(250);
const LOCAL_INITIAL_RESIZE_POLL: Duration = Duration::from_millis(2);
const INITIAL_PTY_FIT_TIMEOUT: Duration = Duration::from_millis(750);
const ZMODEM_PROMPT_TIMEOUT: Duration = Duration::from_secs(120);
const ZMODEM_IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const ZMODEM_DOWNLOAD_HANDSHAKE_RETRY: Duration = Duration::from_secs(3);
const ZMODEM_SHELL_RETURN_TIMEOUT: Duration = Duration::from_secs(5);
const ZMODEM_SHELL_SETTLE: Duration = Duration::from_millis(300);
const MAX_POST_TRANSFER_INPUT_BYTES: usize = 64 * 1024;
const MAX_ZMODEM_BUFFERED_BYTES: usize = 1024 * 1024;
const MAX_ZMODEM_FILES: usize = 64;
const ZMODEM_PROMPT_EVENT: &str = "terminal://zmodem-prompt";
const ZMODEM_CONFLICT_EVENT: &str = "terminal://zmodem-conflict";
static ZMODEM_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);
const ZMODEM_STATUS_EVENT: &str = "terminal://zmodem-status";
const MAX_KEYBOARD_INTERACTIVE_CHALLENGE_ROUNDS: usize = 8;
const MAX_OTP_ATTEMPTS: usize = 3;

#[derive(Clone)]
pub struct SessionManager {
    sessions: Arc<Mutex<HashMap<String, SessionHandle>>>,
    pool: SshConnectionPool,
}

impl SessionManager {
    pub fn new(pool: SshConnectionPool) -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            pool,
        }
    }
}

#[derive(Clone)]
struct SessionHandle {
    kind: TerminalSessionKind,
    profile_id: String,
    title: String,
    tx: mpsc::Sender<SessionCommand>,
    closed: watch::Receiver<WorkerCompletion>,
    closing: bool,
    /// Accumulated terminal output (with ANSI sequences), capped in size, used
    /// to answer AI `read_terminal` requests about the visible session.
    output: Arc<Mutex<RetainedOutput>>,
    output_changed: Arc<Notify>,
    output_delivery: Arc<Mutex<OutputDelivery>>,
    input_revision: u64,
    status: SessionStatus,
    failure: Option<SshSessionFailure>,
    background: Option<BackgroundOwner>,
}

#[derive(Debug, Clone)]
struct BackgroundOwner {
    conversation: String,
    taken_over: bool,
    closing: bool,
    touched: Instant,
}

impl SessionHandle {
    fn subscribe_output(
        &self,
        session_id: &str,
        window: &str,
        subscription: &str,
        on_output: tauri::ipc::Channel<TerminalStreamEvent>,
        after_offset: Option<u64>,
    ) -> AppResult<TerminalOutputSubscription> {
        if self.hidden() {
            return Err(AppError::new(
                "session_not_found",
                "终端会话不存在或已关闭。",
            ));
        }
        if subscription.is_empty() || subscription.len() > 128 {
            return Err(AppError::new("terminal_subscription", "终端订阅标识无效。"));
        }
        let output = self.output.lock().map_err(lock_error)?;
        let mut delivery = self.output_delivery.lock().map_err(lock_error)?;
        let end_offset = delivery.end_offset();
        let data = match after_offset {
            Some(offset) => output.snapshot_after(end_offset, offset).ok_or_else(|| {
                AppError::new(
                    "terminal_output_gap",
                    "终端恢复检查点已失效，无法完整接续输出。请保留原终端。",
                )
            })?,
            None => output.snapshot(),
        };
        // Validate before replacing the old subscriber, so a failed resume
        // leaves the original window's ordered output stream intact.
        delivery.subscribe(window, subscription, on_output);
        Ok(TerminalOutputSubscription {
            session: self.descriptor(session_id),
            start_offset: end_offset - data.len() as u64,
            data,
            end_offset,
        })
    }

    fn hidden(&self) -> bool {
        self.background
            .as_ref()
            .is_some_and(|owner| !owner.taken_over)
    }

    fn visible_to_ai(&self, conversation: &str) -> bool {
        !self.hidden()
            || self
                .background
                .as_ref()
                .is_some_and(|owner| owner.conversation == conversation)
    }

    fn begin_background_close(&mut self, conversation: &str) -> AppResult<()> {
        let owner = self
            .background
            .as_mut()
            .filter(|owner| owner.conversation == conversation && !owner.taken_over)
            .ok_or_else(|| {
                AppError::new("ai_session_owner", "不能关闭用户已接管或其他对话的会话。")
            })?;
        owner.closing = true;
        self.status = SessionStatus::Disconnecting;
        self.input_revision = self.input_revision.wrapping_add(1);
        Ok(())
    }

    fn begin_idle_close(&mut self) -> bool {
        let Some(owner) = &self.background else {
            return false;
        };
        if owner.taken_over || owner.touched.elapsed() < Duration::from_secs(15 * 60) {
            return false;
        }
        let conversation = owner.conversation.clone();
        self.begin_background_close(&conversation).is_ok()
    }

    fn descriptor(&self, id: &str) -> TerminalSession {
        TerminalSession {
            id: id.into(),
            kind: self.kind.clone(),
            profile_id: self.profile_id.clone(),
            title: self.title.clone(),
            status: self.status.clone(),
            failure: self.failure.clone(),
        }
    }

    fn ai_access(&mut self, conversation: &str, write: bool) -> AppResult<()> {
        if let Some(owner) = &mut self.background {
            if owner.conversation != conversation {
                return Err(AppError::new(
                    "ai_session_owner",
                    "不能操作其他对话的后台会话。",
                ));
            }
            if owner.closing || (write && owner.taken_over) {
                return Err(AppError::new(
                    "ai_session_taken_over",
                    "会话已被接管或正在关闭，AI 已停止输入；需要继续时请新建后台会话。",
                ));
            }
            owner.touched = Instant::now();
        }
        Ok(())
    }

    fn take_over(&mut self, conversation: &str) -> AppResult<()> {
        let owner = self
            .background
            .as_mut()
            .filter(|b| b.conversation == conversation)
            .ok_or_else(|| AppError::new("ai_session_owner", "后台会话不属于此对话。"))?;
        if owner.closing {
            return Err(AppError::new(
                "ai_session_closing",
                "后台会话正在关闭，无法接管。",
            ));
        }
        owner.taken_over = true;
        self.input_revision = self.input_revision.wrapping_add(1);
        Ok(())
    }
}

/// Binds an AI approval to both the output and user input observed before it.
pub(crate) struct TerminalInputSnapshot {
    pub output: String,
    output_revision: u64,
    input_revision: u64,
}

#[derive(Debug)]
enum SessionCommand {
    Input {
        data: String,
        interactive: bool,
    },
    ZmodemResponse {
        detection_id: String,
        paths: Option<Vec<String>>,
    },
    ZmodemConflictResponse {
        detection_id: String,
        overwrite: bool,
    },
    CancelZmodem {
        detection_id: String,
    },
    Resize(TerminalSize),
    Close {
        cleanup_foreground: bool,
    },
    /// Cancel a user-requested reconnect that is still opening.
    CancelReconnect,
}

struct SshStartup {
    size: TerminalSize,
    wait_for_initial_resize: bool,
    received_resize: bool,
    input: String,
    exit_intent: ShellExitIntent,
}

impl SshStartup {
    fn new(size: TerminalSize, wait_for_initial_resize: bool) -> Self {
        Self {
            size,
            wait_for_initial_resize,
            received_resize: false,
            input: String::new(),
            exit_intent: ShellExitIntent::default(),
        }
    }

    fn handle_command(
        &mut self,
        command: Option<SessionCommand>,
        accept_input: bool,
    ) -> AppResult<bool> {
        match command {
            Some(SessionCommand::Resize(size)) => {
                self.size = size;
                self.received_resize = true;
            }
            Some(SessionCommand::Input { data, interactive }) if accept_input => {
                if self.input.len().saturating_add(data.len()) > MAX_POST_TRANSFER_INPUT_BYTES {
                    return Err(AppError::new(
                        "session_input_limit",
                        "连接期间输入过多，请等待连接完成。",
                    ));
                }
                self.input.push_str(&data);
                self.exit_intent.observe(&data, interactive);
            }
            Some(SessionCommand::Close { .. } | SessionCommand::CancelReconnect) | None => {
                return Ok(false);
            }
            _ => {}
        }
        Ok(true)
    }

    async fn prepare_pty(
        &mut self,
        rx: &mut mpsc::Receiver<SessionCommand>,
        accept_input: bool,
    ) -> AppResult<bool> {
        if !self.wait_for_initial_resize {
            return Ok(true);
        }
        // A reused transport may be ready before the terminal view has even
        // mounted. Set the measured size before the shell paints its prompt.
        let wait = tokio::time::timeout(INITIAL_PTY_FIT_TIMEOUT, async {
            while !self.received_resize {
                if !self.handle_command(rx.recv().await, accept_input)? {
                    return Ok(false);
                }
            }
            Ok::<_, AppError>(true)
        })
        .await;
        if let Ok(result) = wait
            && !result?
        {
            return Ok(false);
        }
        while let Ok(command) = rx.try_recv() {
            if !self.handle_command(Some(command), accept_input)? {
                return Ok(false);
            }
        }
        Ok(!rx.is_closed())
    }
}

/// Outcome of one connect-and-run attempt for an SSH session.
enum ConnOutcome {
    CloseUnconfirmed,
    /// The user explicitly closed the session.
    Closed,
    /// The shell exited after an explicit terminal input.
    ShellExited,
    /// The transport dropped unexpectedly.
    Dropped,
}

#[derive(Clone, Copy)]
enum ShellChannelEnd {
    ExitStatus,
    ExitSignal,
    Close,
    TransportLost,
}

fn classify_channel_end(
    end: ShellChannelEnd,
    user_requested_exit: bool,
    transport_closed: bool,
) -> ConnOutcome {
    if user_requested_exit
        && (matches!(end, ShellChannelEnd::ExitStatus)
            || matches!(end, ShellChannelEnd::Close) && !transport_closed)
    {
        ConnOutcome::ShellExited
    } else {
        ConnOutcome::Dropped
    }
}

#[derive(Clone)]
enum SshIdentity {
    Interactive(Arc<HostKeyVerifier>),
    #[cfg(test)]
    Pinned(russh::keys::PublicKey),
}
#[derive(Clone)]
pub struct SshClient {
    verifier: SshIdentity,
    host: String,
    port: u16,
    remote_forwards: Option<RemoteForwardTargets>,
}

#[derive(Clone)]
pub(crate) struct RemoteForwardTarget {
    pub local_host: String,
    pub local_port: u16,
}

pub(crate) type RemoteForwardTargets = Arc<AsyncMutex<HashMap<(String, u32), RemoteForwardTarget>>>;

impl SshClient {
    pub fn new(verifier: Arc<HostKeyVerifier>, host: impl Into<String>, port: u16) -> Self {
        Self {
            verifier: SshIdentity::Interactive(verifier),
            host: host.into(),
            port,
            remote_forwards: None,
        }
    }

    pub(crate) fn with_remote_forwards(
        verifier: Arc<HostKeyVerifier>,
        host: impl Into<String>,
        port: u16,
        remote_forwards: RemoteForwardTargets,
    ) -> Self {
        Self {
            verifier: SshIdentity::Interactive(verifier),
            host: host.into(),
            port,
            remote_forwards: Some(remote_forwards),
        }
    }
}

impl Handler for SshClient {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        match &self.verifier {
            SshIdentity::Interactive(verifier) => {
                // Pin the exact host key even when carried by a certificate.
                let fingerprint = server_public_key
                    .public_key()
                    .fingerprint(russh::keys::ssh_key::HashAlg::Sha256)
                    .to_string();
                Ok(verifier.verify(&self.host, self.port, &fingerprint).await)
            }
            #[cfg(test)]
            SshIdentity::Pinned(expected) => Ok(server_public_key.public_key() == *expected),
        }
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<client::Msg>,
        connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        handle: russh::ChannelOpenHandleInner<client::Msg>,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let target = match &self.remote_forwards {
            Some(forwards) => {
                let forwards = forwards.lock().await;
                resolve_remote_forward_target(&forwards, connected_address, connected_port)
            }
            None => None,
        };

        if let Some(target) = target {
            handle.accept().await;
            tokio::spawn(async move {
                let _ = pipe_forwarded_channel(channel, target).await;
            });
        }
        Ok(())
    }
}

fn resolve_remote_forward_target(
    forwards: &HashMap<(String, u32), RemoteForwardTarget>,
    connected_address: &str,
    connected_port: u32,
) -> Option<RemoteForwardTarget> {
    forwards
        .get(&(connected_address.to_string(), connected_port))
        .cloned()
        .or_else(|| {
            let mut matches = forwards
                .iter()
                .filter(|((_, port), _)| *port == connected_port)
                .map(|(_, target)| target.clone());
            let target = matches.next()?;
            matches.next().is_none().then_some(target)
        })
}

impl SessionManager {
    pub fn start_session(
        &self,
        app_handle: AppHandle,
        profile: SshProfile,
        size: TerminalSize,
    ) -> AppResult<TerminalSession> {
        self.start_session_with_initial_fit(app_handle, profile, size, false)
    }

    pub fn start_session_with_initial_fit(
        &self,
        app_handle: AppHandle,
        profile: SshProfile,
        size: TerminalSize,
        wait_for_initial_resize: bool,
    ) -> AppResult<TerminalSession> {
        self.start_owned_session(
            app_handle,
            profile,
            SshStartup::new(size, wait_for_initial_resize),
            None,
            None,
        )
    }

    pub fn start_background_session(
        &self,
        app: AppHandle,
        profile: SshProfile,
        conversation: &str,
    ) -> AppResult<TerminalSession> {
        self.start_owned_session(
            app,
            profile,
            SshStartup::new(
                TerminalSize {
                    cols: 120,
                    rows: 40,
                },
                false,
            ),
            Some(conversation.to_string()),
            None,
        )
    }

    fn start_owned_session(
        &self,
        app_handle: AppHandle,
        profile: SshProfile,
        startup: SshStartup,
        conversation: Option<String>,
        restart: Option<(&str, &watch::Receiver<WorkerCompletion>)>,
    ) -> AppResult<TerminalSession> {
        let status = if restart.is_some() {
            SessionStatus::Reconnecting
        } else {
            SessionStatus::Connecting
        };
        let session_id = restart.map_or_else(create_session_id, |(id, _)| id.to_owned());
        let profile_id = profile.id.clone();
        let title = profile.name.clone();
        let (tx, rx) = mpsc::channel(256);
        let (closed_tx, closed) = watch::channel(None);
        let mut registry = self.sessions.lock().map_err(lock_error)?;
        if let Some(owner) = &conversation {
            let hidden = registry.values().filter(|session| session.hidden());
            if hidden.clone().count() >= 8
                || hidden
                    .filter(|session| {
                        session
                            .background
                            .as_ref()
                            .is_some_and(|b| &b.conversation == owner)
                    })
                    .count()
                    >= 4
            {
                return Err(AppError::new(
                    "ai_session_limit",
                    "后台会话数量已达上限，请先关闭不再使用的会话。",
                ));
            }
        }
        let background = conversation.map(|conversation| BackgroundOwner {
            conversation,
            taken_over: false,
            closing: false,
            touched: Instant::now(),
        });
        let hidden = background.is_some();
        let output = register_session_worker(
            &mut registry,
            &session_id,
            restart,
            SessionHandle {
                kind: TerminalSessionKind::Ssh,
                profile_id: profile.id.clone(),
                title: title.clone(),
                tx,
                closed,
                closing: false,
                output: Arc::default(),
                output_changed: Arc::new(Notify::new()),
                output_delivery: Arc::default(),
                input_revision: 0,
                status: status.clone(),
                failure: None,
                background,
            },
        )?;
        drop(registry);

        if hidden {
            let manager = self.clone();
            let id = session_id.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                    let expired = {
                        let Ok(mut sessions) = manager.sessions.lock() else {
                            return;
                        };
                        let Some(session) = sessions.get_mut(&id) else {
                            return;
                        };
                        let Some(owner) = &session.background else {
                            return;
                        };
                        if owner.taken_over {
                            return;
                        }
                        session.begin_idle_close()
                    };
                    if expired && manager.close_session(&id).await.is_ok() {
                        return;
                    }
                }
            });
        }

        let sessions = self.sessions.clone();
        let pool = self.pool.clone();
        let task_session_id = session_id.clone();
        let worker_status = status.clone();
        tauri::async_runtime::spawn(async move {
            emit_status(&app_handle, &task_session_id, worker_status, None);

            let result = run_ssh_session(
                app_handle.clone(),
                task_session_id.clone(),
                profile,
                startup,
                rx,
                output,
                pool,
            )
            .await;

            let cleanup = cleanup_result(&result);
            if let Err(error) = result {
                let failure = ssh_session_failure(&error);
                publish_status(
                    &app_handle,
                    TerminalStatusEvent {
                        session_id: task_session_id.clone(),
                        status: SessionStatus::Failed,
                        message: Some(failure.summary.clone()),
                        failure: Some(failure),
                    },
                );
            }

            finish_session_worker(&sessions, &task_session_id, closed_tx, cleanup);
        });

        Ok(TerminalSession {
            id: session_id,
            kind: TerminalSessionKind::Ssh,
            profile_id,
            title,
            status,
            failure: None,
        })
    }

    pub fn start_local_session(
        &self,
        app_handle: AppHandle,
        size: TerminalSize,
    ) -> AppResult<TerminalSession> {
        self.spawn_local_session(app_handle, size, None)
    }

    fn spawn_local_session(
        &self,
        app_handle: AppHandle,
        size: TerminalSize,
        restart: Option<(&str, &watch::Receiver<WorkerCompletion>)>,
    ) -> AppResult<TerminalSession> {
        let status = if restart.is_some() {
            SessionStatus::Reconnecting
        } else {
            SessionStatus::Connecting
        };
        let session_id = restart.map_or_else(create_session_id, |(id, _)| id.to_owned());
        let title = local_shell_title();
        let (tx, rx) = mpsc::channel(256);
        let (closed_tx, closed) = watch::channel(None);
        let mut registry = self.sessions.lock().map_err(lock_error)?;
        let output = register_session_worker(
            &mut registry,
            &session_id,
            restart,
            SessionHandle {
                kind: TerminalSessionKind::Local,
                profile_id: "local".to_string(),
                title: title.clone(),
                tx,
                closed,
                closing: false,
                output: Arc::default(),
                output_changed: Arc::new(Notify::new()),
                output_delivery: Arc::default(),
                input_revision: 0,
                status: status.clone(),
                failure: None,
                background: None,
            },
        )?;

        drop(registry);
        let sessions = self.sessions.clone();
        let task_session_id = session_id.clone();
        let worker_status = status.clone();
        thread::spawn(move || {
            emit_status(&app_handle, &task_session_id, worker_status, None);

            let result = run_local_session(
                app_handle.clone(),
                task_session_id.clone(),
                size,
                rx,
                output,
            );

            let cleanup = cleanup_result(&result);
            if let Err(error) = result {
                emit_status(
                    &app_handle,
                    &task_session_id,
                    SessionStatus::Failed,
                    Some(error.message),
                );
            }

            finish_session_worker(&sessions, &task_session_id, closed_tx, cleanup);
        });

        Ok(TerminalSession {
            id: session_id,
            kind: TerminalSessionKind::Local,
            profile_id: "local".to_string(),
            title,
            status,
            failure: None,
        })
    }

    pub fn write_session(&self, session_id: &str, data: String) -> AppResult<()> {
        let mut sessions = self.sessions.lock().map_err(lock_error)?;
        let handle = sessions
            .get_mut(session_id)
            .ok_or_else(|| AppError::new("session_not_found", "终端会话不存在或已关闭。"))?;
        queue_session_input(handle, data, true)
    }

    pub(crate) fn read_input_snapshot(&self, session_id: &str) -> AppResult<TerminalInputSnapshot> {
        let sessions = self.sessions.lock().map_err(lock_error)?;
        let handle = sessions
            .get(session_id)
            .ok_or_else(|| AppError::new("session_not_found", "终端会话不存在或已关闭。"))?;
        let output = handle.output.lock().map_err(lock_error)?;
        Ok(TerminalInputSnapshot {
            output: output.snapshot(),
            output_revision: output.revision(),
            input_revision: handle.input_revision,
        })
    }

    pub(crate) fn prepare_shell_integration(
        &self,
        id: &str,
        window: &str,
    ) -> AppResult<crate::models::terminal::ShellIntegrationApproval> {
        let sessions = self.sessions.lock().map_err(lock_error)?;
        let handle = sessions
            .get(id)
            .ok_or_else(|| AppError::new("session_not_found", "终端已关闭。"))?;
        check_shell_integration_handle(handle)?;
        let output = handle.output.lock().map_err(lock_error)?;
        super::shell_integration::validate_prompt(&output.snapshot())?;
        Ok(crate::models::terminal::ShellIntegrationApproval {
            window_label: window.into(),
            session_id: id.into(),
            label: handle.title.clone(),
            input_revision: handle.input_revision,
            output_revision: output.revision(),
        })
    }

    pub(crate) fn enable_shell_integration(
        &self,
        request: &crate::models::terminal::EnableShellIntegrationRequest,
        on_queued: impl FnOnce(String),
    ) -> AppResult<()> {
        let approval = &request.approval;
        let mut sessions = self.sessions.lock().map_err(lock_error)?;
        let handle = sessions
            .get_mut(&approval.session_id)
            .ok_or_else(|| AppError::new("session_not_found", "终端已关闭。"))?;
        check_shell_integration_handle(handle)?;
        let output = handle.output.lock().map_err(lock_error)?.snapshot();
        super::shell_integration::validate_prompt(&output)?;
        let snapshot = TerminalInputSnapshot {
            output,
            input_revision: approval.input_revision,
            output_revision: approval.output_revision,
        };
        let input = super::shell_integration::command(&request.shell);
        queue_approved_input(handle, &snapshot, input.clone(), || on_queued(input))
    }

    pub(crate) fn write_approved_input(
        &self,
        session_id: &str,
        conversation: &str,
        snapshot: &TerminalInputSnapshot,
        data: String,
        on_queued: impl FnOnce(),
    ) -> AppResult<()> {
        let mut sessions = self.sessions.lock().map_err(lock_error)?;
        let handle = sessions
            .get_mut(session_id)
            .ok_or_else(|| AppError::new("session_not_found", "终端会话不存在或已关闭。"))?;
        handle.ai_access(conversation, true)?;
        queue_approved_input(handle, snapshot, data, on_queued)
    }

    pub fn respond_zmodem_prompt(
        &self,
        session_id: &str,
        detection_id: String,
        paths: Option<Vec<String>>,
    ) -> AppResult<()> {
        let tx = self.session_tx(session_id)?;
        tx.try_send(SessionCommand::ZmodemResponse {
            detection_id,
            paths,
        })
        .map_err(|error| AppError::new("terminal_transfer_error", error.to_string()))
    }

    pub fn cancel_zmodem_transfer(&self, session_id: &str, detection_id: String) -> AppResult<()> {
        let tx = self.session_tx(session_id)?;
        tx.try_send(SessionCommand::CancelZmodem { detection_id })
            .map_err(|error| AppError::new("terminal_transfer_error", error.to_string()))
    }

    pub fn respond_zmodem_conflict(
        &self,
        session_id: &str,
        detection_id: String,
        overwrite: bool,
    ) -> AppResult<()> {
        let tx = self.session_tx(session_id)?;
        tx.try_send(SessionCommand::ZmodemConflictResponse {
            detection_id,
            overwrite,
        })
        .map_err(|error| AppError::new("terminal_transfer_error", error.to_string()))
    }

    pub fn resize_session(&self, session_id: &str, size: TerminalSize) -> AppResult<()> {
        let tx = self.session_tx(session_id)?;
        if tx.is_closed() {
            return Ok(());
        }
        tx.try_send(SessionCommand::Resize(size))
            .map_err(|error| AppError::new("session_send_error", error.to_string()))
    }

    /// Remove the visible SSH session before returning control to the tab.
    /// The cleanup future owns only this generation, never a replacement shell.
    pub(crate) fn detach_ssh_tab(
        &self,
        session_id: &str,
        cleanup_foreground: bool,
    ) -> AppResult<Option<impl Future<Output = ()> + Send + 'static + use<>>> {
        let mut sessions = self.sessions.lock().map_err(lock_error)?;
        Ok(take_ssh_tab(&mut sessions, session_id, cleanup_foreground))
    }

    pub async fn close_session(&self, session_id: &str) -> AppResult<()> {
        let handle = {
            let mut sessions = self.sessions.lock().map_err(lock_error)?;
            let Some(handle) = sessions.get_mut(session_id) else {
                return Ok(());
            };
            handle.closing = true;
            handle.clone()
        };
        let result = stop_session_worker(&handle, false).await;
        let mut sessions = self.sessions.lock().map_err(lock_error)?;
        if let Some(current) = sessions.get_mut(session_id)
            && current.closed.same_channel(&handle.closed)
        {
            if result.is_ok() {
                sessions.remove(session_id);
            } else {
                current.closing = false;
            }
        }
        result
    }

    pub fn reconnect_target(&self, session_id: &str) -> AppResult<TerminalSession> {
        let sessions = self.sessions.lock().map_err(lock_error)?;
        let handle = sessions
            .get(session_id)
            .filter(|handle| !handle.hidden() && !handle.closing)
            .ok_or_else(|| AppError::new("session_not_found", "终端会话不存在或已关闭。"))?;
        Ok(handle.descriptor(session_id))
    }

    pub async fn reconnect_session(
        &self,
        app_handle: AppHandle,
        session_id: &str,
        profile: Option<SshProfile>,
        size: TerminalSize,
    ) -> AppResult<()> {
        let handle = {
            let sessions = self.sessions.lock().map_err(lock_error)?;
            let handle = sessions
                .get(session_id)
                .filter(|handle| !handle.hidden() && !handle.closing)
                .ok_or_else(|| AppError::new("session_not_found", "终端会话不存在或已关闭。"))?;
            if matches!(
                handle.status,
                SessionStatus::Connecting
                    | SessionStatus::Reconnecting
                    | SessionStatus::Disconnecting
            ) {
                return Ok(());
            }
            handle.clone()
        };
        stop_session_worker(&handle, false).await?;
        let restart = Some((session_id, &handle.closed));
        match profile {
            Some(profile) => self.start_owned_session(
                app_handle,
                profile,
                SshStartup::new(size, false),
                None,
                restart,
            )?,
            None => self.spawn_local_session(app_handle, size, restart)?,
        };
        Ok(())
    }

    pub fn cancel_reconnect(&self, session_id: &str) -> AppResult<()> {
        if !matches!(
            self.reconnect_target(session_id)?.status,
            SessionStatus::Reconnecting
        ) {
            return Ok(());
        }
        let tx = self.session_tx(session_id)?;
        tx.try_send(SessionCommand::CancelReconnect)
            .map_err(|error| AppError::new("session_send_error", error.to_string()))
    }

    pub fn list_sessions(&self) -> AppResult<Vec<TerminalSession>> {
        let sessions = self.sessions.lock().map_err(lock_error)?;
        Ok(sessions
            .iter()
            .filter(|(_, handle)| !handle.hidden())
            .map(|(id, handle)| handle.descriptor(id))
            .collect())
    }

    pub(crate) fn session_ids_for_profiles(
        &self,
        profile_ids: &[String],
    ) -> AppResult<Vec<String>> {
        let sessions = self.sessions.lock().map_err(lock_error)?;
        Ok(sessions
            .iter()
            .filter(|(_, handle)| profile_ids.contains(&handle.profile_id))
            .map(|(id, _)| id.clone())
            .collect())
    }

    pub fn is_background(&self, id: &str) -> bool {
        self.sessions
            .lock()
            .ok()
            .and_then(|sessions| sessions.get(id).map(SessionHandle::hidden))
            .unwrap_or(false)
    }

    /// Visible user terminals plus this conversation's private terminals.
    pub fn list_ai_sessions(&self, conversation: &str) -> AppResult<Vec<TerminalSession>> {
        let sessions = self.sessions.lock().map_err(lock_error)?;
        Ok(sessions
            .iter()
            .filter(|(_, session)| session.visible_to_ai(conversation))
            .map(|(id, session)| session.descriptor(id))
            .collect())
    }

    pub fn background_sessions(&self, conversation: &str) -> AppResult<Vec<TerminalSession>> {
        let sessions = self.sessions.lock().map_err(lock_error)?;
        Ok(sessions
            .iter()
            .filter(|(_, session)| {
                session.hidden()
                    && session
                        .background
                        .as_ref()
                        .is_some_and(|b| b.conversation == conversation)
            })
            .map(|(id, session)| session.descriptor(id))
            .collect())
    }

    pub fn check_ai_access(&self, id: &str, conversation: &str, write: bool) -> AppResult<()> {
        let mut sessions = self.sessions.lock().map_err(lock_error)?;
        let session = sessions.get_mut(id).ok_or_else(|| {
            AppError::new("session_not_found", "终端会话不存在或已关闭，请重新连接。")
        })?;
        session.ai_access(conversation, write)
    }

    /// Ownership transition invalidates every input approval prepared before it.
    pub fn take_over_background(&self, id: &str, conversation: &str) -> AppResult<TerminalSession> {
        let mut sessions = self.sessions.lock().map_err(lock_error)?;
        let session = sessions
            .get_mut(id)
            .ok_or_else(|| AppError::new("session_not_found", "后台会话已关闭。"))?;
        session.take_over(conversation)?;
        Ok(session.descriptor(id))
    }

    pub async fn close_background(&self, id: &str, conversation: &str) -> AppResult<()> {
        {
            let mut sessions = self.sessions.lock().map_err(lock_error)?;
            let Some(session) = sessions.get_mut(id) else {
                return Ok(());
            };
            session.begin_background_close(conversation)?;
        }
        self.close_session(id).await
    }

    pub async fn close_conversation(&self, conversation: &str) -> AppResult<()> {
        let mut first_error = None;
        for session in self.background_sessions(conversation)? {
            if let Err(error) = self.close_background(&session.id, conversation).await {
                first_error.get_or_insert(error);
            }
        }
        first_error.map_or(Ok(()), Err)
    }

    fn update_status(&self, event: &TerminalStatusEvent) -> bool {
        let Ok(mut sessions) = self.sessions.lock() else {
            return false;
        };
        let Some(session) = sessions.get_mut(&event.session_id) else {
            return false;
        };
        session.status = event.status.clone();
        session.failure.clone_from(&event.failure);
        session.output_changed.notify_waiters();
        if !session.hidden()
            && let Ok(mut delivery) = session.output_delivery.lock()
        {
            delivery.send_status(event);
        }
        session.hidden()
    }

    pub(crate) fn output_signal(&self, id: &str) -> AppResult<Arc<Notify>> {
        self.sessions
            .lock()
            .map_err(lock_error)?
            .get(id)
            .map(|session| session.output_changed.clone())
            .ok_or_else(|| AppError::new("session_not_found", "终端会话不存在或已关闭。"))
    }

    /// Return the accumulated terminal output (including ANSI sequences) for a
    /// session, so the AI agent can inspect what is currently on screen.
    pub fn read_session_output(&self, session_id: &str) -> AppResult<String> {
        let sessions = self.sessions.lock().map_err(lock_error)?;
        let handle = sessions.get(session_id).ok_or_else(|| {
            AppError::new(
                "session_not_found",
                format!("终端会话 '{session_id}' 不存在或已关闭。"),
            )
        })?;
        let buffer = handle.output.lock().map_err(lock_error)?;
        Ok(buffer.snapshot())
    }

    /// Lock order is output -> delivery, exactly as in OutputSink. No stream
    /// can slip between the snapshot and registration or be duplicated on join.
    pub fn subscribe_output(
        &self,
        session_id: &str,
        window: &str,
        subscription: &str,
        on_output: tauri::ipc::Channel<TerminalStreamEvent>,
        after_offset: Option<u64>,
    ) -> AppResult<TerminalOutputSubscription> {
        let sessions = self.sessions.lock().map_err(lock_error)?;
        let handle = sessions
            .get(session_id)
            .ok_or_else(|| AppError::new("session_not_found", "终端会话不存在或已关闭。"))?;
        handle.subscribe_output(session_id, window, subscription, on_output, after_offset)
    }

    pub fn unsubscribe_output(
        &self,
        session_id: &str,
        window: &str,
        subscription: &str,
    ) -> AppResult<()> {
        let handle = self
            .sessions
            .lock()
            .map_err(lock_error)?
            .get(session_id)
            .cloned();
        if let Some(handle) = handle {
            handle
                .output_delivery
                .lock()
                .map_err(lock_error)?
                .unsubscribe(window, subscription);
        }
        Ok(())
    }

    pub fn acknowledge_output(
        &self,
        session_id: &str,
        window: &str,
        token: &str,
        end: u64,
    ) -> AppResult<()> {
        let delivery = self
            .sessions
            .lock()
            .map_err(lock_error)?
            .get(session_id)
            .map(|s| s.output_delivery.clone());
        if let Some(delivery) = delivery {
            delivery
                .lock()
                .map_err(lock_error)?
                .acknowledge(session_id, window, token, end)?;
        }
        Ok(())
    }

    pub fn remove_output_window(&self, window: &str) {
        // Copy handles before locking any delivery state; output workers never
        // need the session registry while holding the output/delivery locks.
        let deliveries: Vec<_> = match self.sessions.lock() {
            Ok(sessions) => sessions
                .values()
                .map(|session| session.output_delivery.clone())
                .collect(),
            Err(_) => return,
        };
        for delivery in deliveries {
            if let Ok(mut delivery) = delivery.lock() {
                delivery.remove_window(window);
            }
        }
    }

    fn output_delivery(&self, session_id: &str) -> Option<Arc<Mutex<OutputDelivery>>> {
        self.sessions
            .lock()
            .ok()?
            .get(session_id)
            .map(|handle| handle.output_delivery.clone())
    }

    fn session_tx(&self, session_id: &str) -> AppResult<mpsc::Sender<SessionCommand>> {
        self.sessions
            .lock()
            .map_err(lock_error)?
            .get(session_id)
            .map(|handle| handle.tx.clone())
            .ok_or_else(|| {
                AppError::new(
                    "session_not_found",
                    format!("SSH session '{session_id}' does not exist."),
                )
            })
    }
}

fn register_session_worker(
    sessions: &mut HashMap<String, SessionHandle>,
    id: &str,
    restart: Option<(&str, &watch::Receiver<WorkerCompletion>)>,
    mut handle: SessionHandle,
) -> AppResult<Arc<Mutex<RetainedOutput>>> {
    if let Some((_, worker)) = restart {
        let previous = sessions
            .get(id)
            .filter(|previous| {
                !previous.closing
                    && previous.closed.same_channel(worker)
                    && previous.closed.borrow().is_some()
            })
            .ok_or_else(|| AppError::new("session_changed", "终端已关闭或正在重新连接。"))?;
        handle.output = previous.output.clone();
        handle.output_changed = previous.output_changed.clone();
        handle.output_delivery = previous.output_delivery.clone();
        // A command approved for the previous shell cannot run in a new PTY.
        handle.input_revision = previous.input_revision.wrapping_add(1);
    }
    let output = handle.output.clone();
    sessions.insert(id.to_owned(), handle);
    Ok(output)
}

fn cleanup_result(result: &AppResult<()>) -> Result<(), String> {
    match result {
        Err(error) if error.code == "session_cleanup_failed" => Err(error.message.clone()),
        _ => Ok(()),
    }
}

fn finish_session_worker(
    sessions: &Mutex<HashMap<String, SessionHandle>>,
    id: &str,
    closed: watch::Sender<WorkerCompletion>,
    cleanup: Result<(), String>,
) {
    if let Ok(mut sessions) = sessions.lock()
        && let Some(session) = sessions.get(id)
    {
        session.output_changed.notify_waiters();
        if session.hidden() {
            sessions.remove(id);
        }
    }
    closed.send_replace(Some(cleanup));
}

fn take_ssh_tab(
    sessions: &mut HashMap<String, SessionHandle>,
    id: &str,
    cleanup_foreground: bool,
) -> Option<impl Future<Output = ()> + Send + 'static + use<>> {
    let handle = sessions.get(id)?;
    if handle.hidden() || !matches!(handle.kind, TerminalSessionKind::Ssh) {
        return None;
    }
    let handle = sessions.remove(id)?;
    handle.output_changed.notify_waiters();
    Some(async move {
        // The worker still has a bounded opportunity to interrupt its own PTY.
        // Missing acknowledgements cannot resurrect an explicitly closed tab.
        let _ = stop_session_worker(&handle, cleanup_foreground).await;
    })
}

async fn stop_session_worker(handle: &SessionHandle, cleanup_foreground: bool) -> AppResult<()> {
    let mut closed = handle.closed.clone();
    // Do not lose Close when the input queue is full. Wait for the worker to
    // release its PTY before removing or restarting the retained session.
    tokio::time::timeout(Duration::from_secs(10), async {
        if closed.borrow().is_none() {
            let _ = handle
                .tx
                .send(SessionCommand::Close { cleanup_foreground })
                .await;
            let completion = closed
                .wait_for(Option::is_some)
                .await
                .map_err(|_| AppError::new("session_close_error", "终端清理失败，请重试关闭。"))?;
            if let Some(Err(message)) = &*completion {
                return Err(AppError::new("session_cleanup_failed", message.clone()));
            }
        }
        Ok(())
    })
    .await
    .map_err(|_| AppError::new("session_close_timeout", "终端尚未完成关闭，请稍后重试。"))?
}

async fn run_ssh_session(
    app_handle: AppHandle,
    session_id: String,
    profile: SshProfile,
    startup: SshStartup,
    mut rx: mpsc::Receiver<SessionCommand>,
    output: Arc<Mutex<RetainedOutput>>,
    pool: SshConnectionPool,
) -> AppResult<()> {
    let (status, message) = match connect_and_run(
        &app_handle,
        &session_id,
        &profile,
        startup,
        &mut rx,
        &output,
        &pool,
    )
    .await
    {
        Ok(ConnOutcome::CloseUnconfirmed) => {
            return Err(AppError::new(
                "session_cleanup_failed",
                "未能核实 SSH 终端清理结果，远端任务可能仍在运行。",
            ));
        }
        Ok(ConnOutcome::Closed) => (SessionStatus::Disconnected, None),
        Ok(ConnOutcome::ShellExited) => (SessionStatus::Exited, None),
        Ok(ConnOutcome::Dropped) => (SessionStatus::Disconnected, Some("SSH 连接已断开。".into())),
        Err(error) if error.code == "auth_prompt_cancelled" => (
            SessionStatus::Disconnected,
            Some("SSH 多因子认证已取消。".into()),
        ),
        Err(error) => return Err(error),
    };
    emit_status(&app_handle, &session_id, status, message);
    Ok(())
}

enum SshReadEvent {
    Data(Vec<u8>),
    ExtendedData(Vec<u8>),
    End(ShellChannelEnd),
}

async fn wait_for_peer_end(events: &mut mpsc::Receiver<SshReadEvent>) -> bool {
    while let Some(event) = events.recv().await {
        if let SshReadEvent::End(end) = event {
            return !matches!(end, ShellChannelEnd::TransportLost);
        }
    }
    false
}

async fn close_shell_channel(
    writer: &russh::ChannelWriteHalf<client::Msg>,
    events: &mut mpsc::Receiver<SshReadEvent>,
    verified: bool,
) -> ConnOutcome {
    // Drain output concurrently so a full queue cannot hide the peer response.
    let send = async {
        let limit = Duration::from_millis(500);
        let interrupted = verified
            || matches!(
                tokio::time::timeout(limit, writer.data(&b"\x03"[..])).await,
                Ok(Ok(()))
            );
        // Give the PTY time to dispatch Ctrl+C before hanging up the shell.
        if interrupted && !verified {
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        let hung_up = verified
            || matches!(
                tokio::time::timeout(limit, writer.signal(Sig::HUP)).await,
                Ok(Ok(()))
            );
        let eof = matches!(tokio::time::timeout(limit, writer.eof()).await, Ok(Ok(())));
        let closed = matches!(
            tokio::time::timeout(limit, writer.close()).await,
            Ok(Ok(()))
        );
        interrupted && hung_up && eof && closed
    };
    let (sent, ack) = tokio::join!(
        send,
        tokio::time::timeout(Duration::from_secs(4), wait_for_peer_end(events))
    );
    if sent && matches!(ack, Ok(true)) {
        ConnOutcome::Closed
    } else {
        ConnOutcome::CloseUnconfirmed
    }
}

struct ZmodemFile {
    name: String,
    size: u64,
    modified: Option<SystemTime>,
    file: UploadReader,
    transferred: u64,
}

struct ActiveZmodem {
    detection_id: String,
    sender: ZmodemSender,
    awaiting_selection: bool,
    buffered_wire: Vec<u8>,
    files: VecDeque<ZmodemFile>,
    current: Option<ZmodemFile>,
    file_count: u32,
    completed_files: u32,
    files_without_sent_data: u32,
    total: u64,
    completed_bytes: u64,
    last_activity: Instant,
    selection_deadline: Instant,
    cancel_requested: bool,
    last_progress_event: Instant,
}

impl ActiveZmodem {
    fn pending(detection: ZmodemDetection) -> Self {
        let now = Instant::now();
        Self {
            detection_id: create_session_id(),
            sender: detection.sender,
            awaiting_selection: true,
            buffered_wire: detection.trailing,
            files: VecDeque::new(),
            current: None,
            file_count: 0,
            completed_files: 0,
            files_without_sent_data: 0,
            total: 0,
            completed_bytes: 0,
            last_activity: now,
            selection_deadline: now + ZMODEM_PROMPT_TIMEOUT,
            cancel_requested: false,
            last_progress_event: Instant::now(),
        }
    }
}

struct ZmodemDownloadFile {
    name: String,
    size: u64,
    file: BufWriter<File>,
    transferred: u64,
    staged: Option<StagedZmodemOverwrite>,
}

impl ZmodemDownloadFile {
    async fn write_chunk(&mut self, bytes: &[u8]) -> AppResult<()> {
        let next = self
            .transferred
            .checked_add(bytes.len() as u64)
            .ok_or_else(|| {
                AppError::new("zmodem_file_size_unsupported", "下载文件大小超出支持范围。")
            })?;
        if next > self.size {
            return Err(AppError::new(
                "zmodem_protocol_error",
                "远端发送的数据超过声明的文件大小。",
            ));
        }
        self.file
            .write_all(bytes)
            .await
            .map_err(|error| AppError::new("zmodem_file_write_error", error.to_string()))?;
        self.transferred = next;
        Ok(())
    }

    async fn finish(mut self) -> AppResult<u64> {
        if self.transferred != self.size {
            return Err(AppError::new(
                "zmodem_protocol_error",
                format!("下载文件大小不完整：{}", self.name),
            ));
        }
        self.file
            .flush()
            .await
            .map_err(|error| AppError::new("zmodem_file_write_error", error.to_string()))?;
        self.file
            .get_ref()
            .sync_all()
            .await
            .map_err(|error| AppError::new("zmodem_file_write_error", error.to_string()))?;
        drop(self.file);
        if let Some(mut staged) = self.staged.take() {
            finish_staged_zmodem_overwrite(&mut staged).await?;
        }
        Ok(self.transferred)
    }
}

struct StagedZmodemOverwrite {
    path: Option<PathBuf>,
    destination: PathBuf,
    original_size: u64,
    original_modified: Option<SystemTime>,
    original_permissions: std::fs::Permissions,
}

impl Drop for StagedZmodemOverwrite {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

struct ZmodemPendingConflict {
    name: String,
    size: u64,
    destination: PathBuf,
    original_size: u64,
    original_modified: Option<SystemTime>,
    original_permissions: std::fs::Permissions,
}

struct ActiveZmodemDownload {
    detection_id: String,
    receiver: Option<ZmodemReceiver>,
    awaiting_selection: bool,
    destination_dir: Option<PathBuf>,
    pending_conflict: Option<ZmodemPendingConflict>,
    buffered_wire: WireBuffer,
    current: Option<ZmodemDownloadFile>,
    file_count: u32,
    completed_files: u32,
    skipped_files: u32,
    total: u64,
    completed_bytes: u64,
    last_activity: Instant,
    selection_deadline: Instant,
    handshake_retry_at: Option<Instant>,
    timeout_message: Option<&'static str>,
    cancel_requested: bool,
    last_progress_event: Instant,
}

impl ActiveZmodemDownload {
    fn pending(detection: ZmodemDownloadDetection) -> Self {
        let now = Instant::now();
        Self {
            detection_id: create_session_id(),
            receiver: None,
            awaiting_selection: true,
            destination_dir: None,
            pending_conflict: None,
            buffered_wire: detection.trailing.into(),
            current: None,
            file_count: 0,
            completed_files: 0,
            skipped_files: 0,
            total: 0,
            completed_bytes: 0,
            last_activity: now,
            selection_deadline: now + ZMODEM_PROMPT_TIMEOUT,
            handshake_retry_at: None,
            timeout_message: None,
            cancel_requested: false,
            last_progress_event: now,
        }
    }
}

enum TransferPump {
    Idle,
    Completed,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ZmodemFinishKind {
    Upload,
    Download,
}

struct ZmodemInputGate {
    kind: ZmodemFinishKind,
    deadline: Instant,
    release_at: Option<Instant>,
    recovery_sent: bool,
    queued_input: VecDeque<(String, bool)>,
    queued_bytes: usize,
}

impl ZmodemInputGate {
    fn new(kind: ZmodemFinishKind) -> Self {
        Self {
            kind,
            deadline: Instant::now() + ZMODEM_SHELL_RETURN_TIMEOUT,
            release_at: None,
            recovery_sent: false,
            queued_input: VecDeque::new(),
            queued_bytes: 0,
        }
    }

    fn observe_output(&mut self, visible: &[u8], filter: &ZmodemFinishFilter) {
        let peer_finished = self.kind == ZmodemFinishKind::Upload || !filter.awaiting_sender_oo();
        if !peer_finished {
            return;
        }
        if visible.iter().any(|byte| !byte.is_ascii_control()) && self.release_at.is_none() {
            // `sz` writes OO just before restoring its PTY; `rz` can also
            // print its final line before exiting. Give the shell a brief
            // chance to regain the channel before replaying typed input.
            self.release_at = Some(Instant::now() + ZMODEM_SHELL_SETTLE);
        }
    }

    fn next_wait(&self) -> Duration {
        self.release_at
            .unwrap_or(self.deadline)
            .saturating_duration_since(Instant::now())
    }

    fn ready(&self) -> bool {
        self.release_at
            .is_some_and(|instant| instant <= Instant::now())
    }

    fn queue(&mut self, data: String, interactive: bool) -> bool {
        if self.queued_bytes.saturating_add(data.len()) > MAX_POST_TRANSFER_INPUT_BYTES {
            return false;
        }
        self.queued_bytes += data.len();
        self.queued_input.push_back((data, interactive));
        true
    }
}

async fn abort_unconfirmed_zmodem(writer: &russh::ChannelWriteHalf<client::Msg>) -> AppResult<()> {
    writer
        .data_bytes(ZMODEM_ABORT_SEQUENCE.to_vec())
        .await
        .map_err(ssh_error)
}

fn rearm_zmodem_probes_for_input(
    input: &str,
    upload_probe: &mut ZmodemProbe,
    download_probe: &mut ZmodemDownloadProbe,
) {
    if !input.is_empty() {
        // A cancelled transfer may leave late protocol bytes on the PTY. The
        // next deliberate keystroke starts a new interaction, so allow its
        // rz/sz handshake to be detected without requiring an extra Ctrl+C.
        upload_probe.rearm();
        download_probe.rearm();
    }
}

/// Establish one SSH connection, attach a PTY + shell, and pump I/O until the
/// user closes it, the remote shell exits cleanly, or the transport drops.
/// The read side runs in its own task (keeping the decode loop intact); the
/// write side is driven from a select loop so it can react to a drop.
async fn connect_and_run(
    app_handle: &AppHandle,
    session_id: &str,
    profile: &SshProfile,
    mut startup: SshStartup,
    rx: &mut mpsc::Receiver<SessionCommand>,
    output: &Arc<Mutex<RetainedOutput>>,
    pool: &SshConnectionPool,
) -> AppResult<ConnOutcome> {
    // Resolve a fresh, asset-bound grant for every attempt. The retained source
    // profile contains no credentials and cannot be used for SFTP or exec.
    let acquire = async {
        let transport = async {
            if crate::jumpserver::is_target(&profile.id) {
                let state = app_handle.state::<crate::app::AppState>();
                if state.app_lock.status()?.locked {
                    return Err(AppError::new("jumpserver_locked", "请先解锁 Duo SSH。"));
                }
                let grant = state.jumpserver.prepare(&profile.id).await?;
                let transport = pool.acquire(grant, ChannelOwner::Terminal).await?;
                state.jumpserver.source(&profile.id)?;
                if state.app_lock.status()?.locked {
                    return Err(AppError::new(
                        "jumpserver_locked",
                        "应用已锁定，资产连接已取消。",
                    ));
                }
                Ok(transport)
            } else {
                pool.acquire(profile.clone(), ChannelOwner::Terminal).await
            }
        }
        .await?;
        transport.open_terminal_channel().await
    };
    tokio::pin!(acquire);
    let accept_early_input = !crate::jumpserver::is_target(&profile.id);
    let (transport, channel, _channel_lease) = loop {
        tokio::select! {
            result = &mut acquire => break result?,
            command = rx.recv() => {
                if !startup.handle_command(command, accept_early_input)? {
                    return Ok(ConnOutcome::Closed);
                }
            }
        }
    };
    if !startup.prepare_pty(rx, accept_early_input).await? {
        // An acquired channel still belongs to the pooled transport even if
        // the tab was closed before the first resize. No shell exists yet.
        if !matches!(
            tokio::time::timeout(Duration::from_secs(2), channel.close()).await,
            Ok(Ok(()))
        ) {
            return Ok(ConnOutcome::CloseUnconfirmed);
        }
        return Ok(ConnOutcome::Closed);
    }
    let SshStartup {
        mut size,
        input: early_input,
        mut exit_intent,
        ..
    } = startup;
    channel
        .request_pty(
            true,
            "xterm-256color",
            size.cols.into(),
            size.rows.into(),
            0,
            0,
            terminal_modes(),
        )
        .await
        .map_err(ssh_error)?;
    channel.request_shell(true).await.map_err(ssh_error)?;
    if !early_input.is_empty() {
        channel
            .data(early_input.as_bytes())
            .await
            .map_err(ssh_error)?;
    }
    // Retain this boundary in the sequenced stream so snapshots and live
    // renderers enter the new PTY with the same screen and parser state.
    let sink = OutputSink::new(app_handle.clone(), session_id.to_string(), output.clone());
    sink.push(TERMINAL_CONNECTION_SCREEN);
    sink.flush();
    emit_status(app_handle, session_id, SessionStatus::Connected, None);
    let (mut reader, mut writer) = channel.split();
    let (read_tx, mut read_rx) = mpsc::channel::<SshReadEvent>(16);
    let read_task = tauri::async_runtime::spawn(async move {
        let mut end = ShellChannelEnd::TransportLost;
        let mut saw_eof = false;
        while let Some(message) = reader.wait().await {
            match message {
                ChannelMsg::Data { data } => {
                    if read_tx
                        .send(SshReadEvent::Data(data.to_vec()))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                ChannelMsg::ExtendedData { data, .. } => {
                    if read_tx
                        .send(SshReadEvent::ExtendedData(data.to_vec()))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                ChannelMsg::ExitStatus { .. } => end = ShellChannelEnd::ExitStatus,
                ChannelMsg::ExitSignal { .. } => end = ShellChannelEnd::ExitSignal,
                ChannelMsg::Eof => saw_eof = true,
                ChannelMsg::Close => {
                    if matches!(end, ShellChannelEnd::TransportLost) {
                        end = ShellChannelEnd::Close;
                    }
                    break;
                }
                _ => {}
            }
            if saw_eof
                && matches!(
                    end,
                    ShellChannelEnd::ExitStatus | ShellChannelEnd::ExitSignal
                )
            {
                break;
            }
        }
        let _ = read_tx.send(SshReadEvent::End(end)).await;
    });

    let mut utf8_carry = Vec::new();
    let mut probe = ZmodemProbe::default();
    let mut download_probe = ZmodemDownloadProbe::default();
    let mut finish_filter = ZmodemFinishFilter::default();
    let mut transfer: Option<ActiveZmodem> = None;
    let mut download: Option<ActiveZmodemDownload> = None;
    let mut input_gate: Option<ZmodemInputGate> = None;
    let mut channel_end = ShellChannelEnd::TransportLost;
    let outcome = 'connection: loop {
        if input_gate.as_ref().is_some_and(ZmodemInputGate::ready) {
            let mut gate = input_gate.take().expect("ready input gate exists");
            while let Some((data, interactive)) = gate.queued_input.pop_front() {
                rearm_zmodem_probes_for_input(&data, &mut probe, &mut download_probe);
                if writer.data_bytes(normalize_input(&data)).await.is_err() {
                    break 'connection ConnOutcome::Dropped;
                }
                exit_intent.observe(&data, interactive);
            }
        }
        if transfer
            .as_ref()
            .is_some_and(|active| !active.awaiting_selection)
        {
            let result = pump_zmodem_transfer(
                app_handle,
                session_id,
                transfer.as_mut().expect("active transfer was checked"),
                &mut writer,
            )
            .await;
            match result {
                Ok(TransferPump::Idle) => {}
                Ok(TransferPump::Completed) => {
                    let completed = transfer.take().expect("completed transfer exists");
                    finish_filter.finish_transfer();
                    input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                    if completed.cancel_requested {
                        probe.suppress_until_cancel();
                        download_probe.suppress_until_cancel();
                    }
                    if !completed.cancel_requested && !completed.buffered_wire.is_empty() {
                        let filtered = finish_filter.feed(&completed.buffered_wire);
                        if let Some(gate) = input_gate.as_mut() {
                            gate.observe_output(&filtered, &finish_filter);
                        }
                        let tail = decode_with_carry(&mut utf8_carry, &filtered);
                        sink.push(&tail);
                    }
                }
                Err(error) => {
                    if error.code != "ssh_error" && abort_unconfirmed_zmodem(&writer).await.is_err()
                    {
                        break ConnOutcome::Dropped;
                    }
                    let detection_id = transfer
                        .as_ref()
                        .map(|active| active.detection_id.clone())
                        .unwrap_or_default();
                    emit_zmodem_status(
                        app_handle,
                        session_id,
                        detection_id,
                        "failed",
                        None,
                        None,
                        None,
                        0,
                        None,
                        Some(error.message),
                    );
                    finish_filter.finish_transfer();
                    transfer = None;
                    input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                    probe.suppress_until_cancel();
                    download_probe.suppress_until_cancel();
                    if error.code == "ssh_error" {
                        break ConnOutcome::Dropped;
                    }
                }
            }
        }

        if download
            .as_ref()
            .is_some_and(|active| !active.awaiting_selection && active.pending_conflict.is_none())
        {
            let result = pump_zmodem_download(
                app_handle,
                session_id,
                download.as_mut().expect("active download was checked"),
                &mut writer,
            )
            .await;
            match result {
                Ok(TransferPump::Idle) => {}
                Ok(TransferPump::Completed) => {
                    let completed = download.take().expect("completed download exists");
                    if completed.cancel_requested {
                        finish_filter.finish_transfer();
                        input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                    } else {
                        finish_filter.finish_download_transfer();
                        input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Download));
                    }
                    if completed.cancel_requested {
                        probe.suppress_until_cancel();
                        download_probe.suppress_until_cancel();
                    }
                    if !completed.cancel_requested && !completed.buffered_wire.is_empty() {
                        let filtered = finish_filter.feed(completed.buffered_wire.as_slice());
                        if let Some(gate) = input_gate.as_mut() {
                            gate.observe_output(&filtered, &finish_filter);
                        }
                        let tail = decode_with_carry(&mut utf8_carry, &filtered);
                        sink.push(&tail);
                    }
                }
                Err(error) => {
                    if error.code != "ssh_error" && abort_unconfirmed_zmodem(&writer).await.is_err()
                    {
                        break ConnOutcome::Dropped;
                    }
                    let detection_id = download
                        .as_ref()
                        .map(|active| active.detection_id.clone())
                        .unwrap_or_default();
                    emit_zmodem_download_status(
                        app_handle,
                        session_id,
                        detection_id,
                        "failed",
                        None,
                        None,
                        None,
                        0,
                        None,
                        Some(error.message),
                    );
                    finish_filter.finish_transfer();
                    download = None;
                    input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                    probe.suppress_until_cancel();
                    download_probe.suppress_until_cancel();
                    if error.code == "ssh_error" {
                        break ConnOutcome::Dropped;
                    }
                }
            }
        }

        let flush_wait = sink.flush_wait().unwrap_or(Duration::from_secs(3600));
        if flush_wait.is_zero() {
            sink.flush();
            continue;
        }
        let timer_wait = transfer
            .as_ref()
            .map(|active| {
                if active.awaiting_selection {
                    active
                        .selection_deadline
                        .saturating_duration_since(Instant::now())
                } else {
                    ZMODEM_IDLE_TIMEOUT.saturating_sub(active.last_activity.elapsed())
                }
            })
            .or_else(|| {
                download.as_ref().map(|active| {
                    if active.awaiting_selection || active.pending_conflict.is_some() {
                        active
                            .selection_deadline
                            .saturating_duration_since(Instant::now())
                    } else {
                        let idle_wait =
                            ZMODEM_IDLE_TIMEOUT.saturating_sub(active.last_activity.elapsed());
                        active.handshake_retry_at.map_or(idle_wait, |retry_at| {
                            idle_wait.min(retry_at.saturating_duration_since(Instant::now()))
                        })
                    }
                })
            })
            .or_else(|| input_gate.as_ref().map(ZmodemInputGate::next_wait))
            .or_else(|| {
                [
                    download_probe.trigger_flush_wait(),
                    download_probe.star_flush_wait(),
                    probe.star_flush_wait(),
                ]
                .into_iter()
                .flatten()
                .min()
            });

        tokio::select! {
            command = rx.recv() => match command {
                Some(SessionCommand::Input { data, interactive }) => {
                    if let Some(active) = transfer.as_mut() {
                        if active.awaiting_selection && data.contains('\u{3}') {
                            let detection_id = active.detection_id.clone();
                            if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                break ConnOutcome::Dropped;
                            }
                            emit_zmodem_status(
                                app_handle, session_id, detection_id, "cancelled", None, None,
                                None, 0, None, Some("已终止远端 rz。".to_string()),
                            );
                            transfer = None;
                            input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                            probe.suppress_until_cancel();
                            download_probe.suppress_until_cancel();
                            continue;
                        }
                        if !active.awaiting_selection && data.contains('\u{3}') {
                            active.cancel_requested = true;
                            active.sender.abort();
                        }
                        // The remote file protocol owns the channel until it
                        // reaches a terminal state; do not interleave keystrokes.
                        continue;
                    }
                    if let Some(active) = download.as_mut() {
                        if active.awaiting_selection && data.contains('\u{3}') {
                            let detection_id = active.detection_id.clone();
                            if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                break ConnOutcome::Dropped;
                            }
                            emit_zmodem_download_status(
                                app_handle, session_id, detection_id, "cancelled", None, None,
                                None, 0, None, Some("已终止远端 sz。".to_string()),
                            );
                            download = None;
                            input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                            probe.suppress_until_cancel();
                            download_probe.suppress_until_cancel();
                            continue;
                        }
                        if !active.awaiting_selection && data.contains('\u{3}') {
                            active.cancel_requested = true;
                            active.pending_conflict = None;
                            if let Some(receiver) = active.receiver.as_mut() {
                                let _ = receiver.abort();
                            }
                        }
                        // The remote file protocol owns the channel until it
                        // reaches a terminal state; do not interleave keystrokes.
                        continue;
                    }
                    if let Some(gate) = input_gate.as_mut() {
                        if data.contains('\u{3}') {
                            gate.queued_input.clear();
                            gate.queued_bytes = 0;
                            if writer.data_bytes(vec![0x03]).await.is_err() {
                                break ConnOutcome::Dropped;
                            }
                            gate.release_at = Some(Instant::now() + ZMODEM_SHELL_SETTLE);
                        } else if !gate.queue(data, interactive) {
                            sink.push("\r\n输入过长，文件传输结束后待发送的内容已达到上限。\r\n");
                        }
                        continue;
                    }
                    rearm_zmodem_probes_for_input(&data, &mut probe, &mut download_probe);
                    if writer.data_bytes(normalize_input(&data)).await.is_err() {
                        break ConnOutcome::Dropped;
                    }
                    exit_intent.observe(&data, interactive);
                }
                Some(SessionCommand::ZmodemResponse { detection_id, paths }) => {
                    if let Some(active) = download.as_mut().filter(|active| {
                        active.awaiting_selection && active.detection_id == detection_id
                    }) {
                        let Some(paths) = paths.filter(|paths| paths.len() == 1) else {
                            if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                break ConnOutcome::Dropped;
                            }
                            emit_zmodem_download_status(
                                app_handle, session_id, detection_id, "cancelled", None, None, None,
                                0, None, Some("已取消保存位置选择，并终止远端 sz。".to_string()),
                            );
                            download = None;
                            input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                            probe.suppress_until_cancel();
                            download_probe.suppress_until_cancel();
                            continue;
                        };
                        match prepare_zmodem_download_directory(paths).await {
                            Ok(destination_dir) => match ZmodemReceiver::with_flow_control(0, true) {
                                Ok(mut receiver) => {
                                    receiver.set_manual_file_accept(true);
                                    active.receiver = Some(receiver);
                                    active.destination_dir = Some(destination_dir);
                                    active.awaiting_selection = false;
                                    active.last_activity = Instant::now();
                                    active.handshake_retry_at =
                                        Some(active.last_activity + ZMODEM_DOWNLOAD_HANDSHAKE_RETRY);
                                    finish_filter.begin_transfer();
                                    emit_zmodem_download_status(
                                        app_handle, session_id, detection_id, "transferring", None,
                                        None, None, 0, None, None,
                                    );
                                }
                                Err(error) => {
                                    if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                        break ConnOutcome::Dropped;
                                    }
                                    emit_zmodem_download_status(
                                        app_handle, session_id, detection_id, "failed", None, None,
                                        None, 0, None, Some(error.to_string()),
                                    );
                                    download = None;
                                    input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                                    probe.suppress_until_cancel();
                                    download_probe.suppress_until_cancel();
                                }
                            },
                            Err(error) => {
                                if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                    break ConnOutcome::Dropped;
                                }
                                emit_zmodem_download_status(
                                    app_handle, session_id, detection_id, "failed", None, None,
                                    None, 0, None, Some(error.message),
                                );
                                download = None;
                                input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                                probe.suppress_until_cancel();
                                download_probe.suppress_until_cancel();
                            }
                        }
                        continue;
                    }
                    let Some(active) = transfer.as_mut().filter(|active| {
                        active.awaiting_selection && active.detection_id == detection_id
                    }) else {
                        continue;
                    };
                    let Some(paths) = paths.filter(|paths| !paths.is_empty()) else {
                        if abort_unconfirmed_zmodem(&writer).await.is_err() {
                            break ConnOutcome::Dropped;
                        }
                        emit_zmodem_status(
                            app_handle, session_id, detection_id, "cancelled", None, None, None,
                            0, None, Some("已取消文件选择，并终止远端 rz。".to_string()),
                        );
                        transfer = None;
                        input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                        probe.suppress_until_cancel();
                        download_probe.suppress_until_cancel();
                        continue;
                    };
                    match prepare_zmodem_files(paths).await {
                        Ok((files, total)) => {
                            active.file_count = files.len() as u32;
                            active.total = total;
                            active.files = files;
                            active.awaiting_selection = false;
                            active.last_activity = Instant::now();
                            finish_filter.begin_transfer();
                            if let Err(error) = start_next_zmodem_file(active) {
                                if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                    break ConnOutcome::Dropped;
                                }
                                emit_zmodem_status(
                                    app_handle, session_id, detection_id, "failed", None, None,
                                    Some(active.file_count), 0, Some(total), Some(error.message),
                                );
                                finish_filter.finish_transfer();
                                transfer = None;
                                input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                                probe.suppress_until_cancel();
                                download_probe.suppress_until_cancel();
                                continue;
                            }
                            emit_zmodem_status(
                                app_handle, session_id, detection_id.clone(), "transferring",
                                active.current.as_ref().map(|file| file.name.clone()),
                                Some(1), Some(active.file_count), 0, Some(total), None,
                            );
                        }
                        Err(error) => {
                            if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                break ConnOutcome::Dropped;
                            }
                            emit_zmodem_status(
                                app_handle, session_id, detection_id, "failed", None, None,
                                None, 0, None, Some(error.message),
                            );
                            transfer = None;
                            input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                            probe.suppress_until_cancel();
                            download_probe.suppress_until_cancel();
                        }
                    }
                }
                Some(SessionCommand::ZmodemConflictResponse { detection_id, overwrite }) => {
                    let Some(active) = download.as_mut().filter(|active| {
                        active.detection_id == detection_id && active.pending_conflict.is_some()
                    }) else {
                        continue;
                    };
                    if let Err(error) = resolve_zmodem_download_conflict(
                        app_handle, session_id, active, overwrite,
                    ).await {
                        if abort_unconfirmed_zmodem(&writer).await.is_err() {
                            break ConnOutcome::Dropped;
                        }
                        emit_zmodem_download_status(
                            app_handle, session_id, detection_id, "failed", None, None, None,
                            active.completed_bytes, Some(active.total), Some(error.message),
                        );
                        finish_filter.finish_transfer();
                        download = None;
                        input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                        probe.suppress_until_cancel();
                        download_probe.suppress_until_cancel();
                    }
                }
                Some(SessionCommand::CancelZmodem { detection_id }) => {
                    if let Some(active) = download.as_mut().filter(|active| active.detection_id == detection_id) {
                        if active.awaiting_selection {
                            if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                break ConnOutcome::Dropped;
                            }
                            emit_zmodem_download_status(
                                app_handle, session_id, detection_id, "cancelled", None, None, None,
                                0, None, Some("已取消保存位置选择，并终止远端 sz。".to_string()),
                            );
                            download = None;
                            input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                            probe.suppress_until_cancel();
                            download_probe.suppress_until_cancel();
                        } else {
                            active.cancel_requested = true;
                            active.pending_conflict = None;
                            if let Some(receiver) = active.receiver.as_mut() {
                                let _ = receiver.abort();
                            }
                        }
                        continue;
                    }
                    let Some(active) = transfer.as_mut().filter(|active| active.detection_id == detection_id) else {
                        continue;
                    };
                    if active.awaiting_selection {
                        if abort_unconfirmed_zmodem(&writer).await.is_err() {
                            break ConnOutcome::Dropped;
                        }
                        emit_zmodem_status(
                            app_handle, session_id, detection_id, "cancelled", None, None, None,
                            0, None, Some("已取消文件选择，并终止远端 rz。".to_string()),
                        );
                        transfer = None;
                        input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                        probe.suppress_until_cancel();
                        download_probe.suppress_until_cancel();
                    } else {
                        active.cancel_requested = true;
                        active.sender.abort();
                    }
                }
                Some(SessionCommand::Resize(new_size)) => {
                    if size.cols != new_size.cols || size.rows != new_size.rows {
                        let _ = writer.window_change(new_size.cols.into(), new_size.rows.into(), 0, 0).await;
                        size = new_size;
                    }
                }
                Some(SessionCommand::Close { .. } | SessionCommand::CancelReconnect) | None => {
                    if let Some(mut active) = transfer.take() {
                        if active.awaiting_selection {
                            emit_zmodem_status(
                                app_handle,
                                session_id,
                                active.detection_id,
                                "cancelled",
                                None,
                                None,
                                None,
                                0,
                                None,
                                Some("SSH 终端已关闭，文件选择请求已取消。".to_string()),
                            );
                        } else {
                            active.cancel_requested = true;
                            active.sender.abort();
                            let _ = pump_zmodem_transfer(
                                app_handle,
                                session_id,
                                &mut active,
                                &mut writer,
                            )
                            .await;
                        }
                    }
                    if let Some(mut active) = download.take() {
                        if active.awaiting_selection {
                            emit_zmodem_download_status(
                                app_handle,
                                session_id,
                                active.detection_id,
                                "cancelled",
                                None,
                                None,
                                None,
                                0,
                                None,
                                Some("SSH 终端已关闭，保存位置选择已取消。".to_string()),
                            );
                        } else {
                            active.cancel_requested = true;
                            if let Some(receiver) = active.receiver.as_mut() {
                                let _ = receiver.abort();
                            }
                            let _ = pump_zmodem_download(
                                app_handle,
                                session_id,
                                &mut active,
                                &mut writer,
                            )
                            .await;
                        }
                    }
                    let mut verified = false;
                    if let Some(SessionCommand::Close { cleanup_foreground: true }) = command
                        && !crate::jumpserver::is_target(&profile.id)
                    {
                        let cleanup = foreground::terminate(&transport, &writer, &size);
                        tokio::pin!(cleanup);
                        let mut ended = false;
                        verified = loop {
                            tokio::select! {
                                result = &mut cleanup => break result,
                                event = read_rx.recv(), if !ended => match event {
                                    Some(SshReadEvent::Data(data) | SshReadEvent::ExtendedData(data)) =>
                                        sink.push(&decode_with_carry(&mut utf8_carry, &data)),
                                    Some(SshReadEvent::End(end)) => {
                                        ended = true;
                                        channel_end = end;
                                    }
                                    None => ended = true,
                                }
                            }
                        };
                        if ended {
                            break if verified && !matches!(channel_end, ShellChannelEnd::TransportLost) {
                                ConnOutcome::Closed
                            } else {
                                ConnOutcome::CloseUnconfirmed
                            };
                        }
                    }
                    // Unsupported helper or uncertain ownership: fall back to
                    // the normal interrupt/hangup of this channel only.
                    break close_shell_channel(&writer, &mut read_rx, verified).await;
                }
            },
            event = read_rx.recv() => match event {
                Some(SshReadEvent::ExtendedData(data)) => {
                    let filtered = finish_filter.feed(&data);
                    if let Some(gate) = input_gate.as_mut() {
                        gate.observe_output(&filtered, &finish_filter);
                    }
                    let text = decode_with_carry(&mut utf8_carry, &filtered);
                    sink.push(&text);
                }
                Some(SshReadEvent::Data(data)) => {
                    if let Some(active) = transfer.as_mut() {
                        active.last_activity = Instant::now();
                        if active.awaiting_selection {
                            if active.buffered_wire.len().saturating_add(data.len()) <= MAX_ZMODEM_BUFFERED_BYTES {
                                active.buffered_wire.extend_from_slice(&data);
                            } else {
                                if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                    break ConnOutcome::Dropped;
                                }
                                let detection_id = active.detection_id.clone();
                                emit_zmodem_status(
                                    app_handle, session_id, detection_id, "failed", None, None,
                                    None, 0, None,
                                    Some("远端响应过多，已终止 rz 传输，请重试。".to_string()),
                                );
                                finish_filter.finish_transfer();
                                transfer = None;
                                input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                                probe.suppress_until_cancel();
                                download_probe.suppress_until_cancel();
                            }
                        } else if active.buffered_wire.len().saturating_add(data.len())
                            <= MAX_ZMODEM_BUFFERED_BYTES
                        {
                            // `submit_wire` can stop mid-packet when the
                            // sender needs to write a response or read a file.
                            // Keep raw bytes queued until the state machine is
                            // ready to consume them; never discard the suffix.
                            active.buffered_wire.extend_from_slice(&data);
                        } else {
                            if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                break ConnOutcome::Dropped;
                            }
                            let detection_id = active.detection_id.clone();
                            emit_zmodem_status(
                                app_handle,
                                session_id,
                                detection_id,
                                "failed",
                                None,
                                None,
                                Some(active.file_count),
                                active.completed_bytes,
                                Some(active.total),
                                Some("远端协议数据积压过多，已停止传输。".to_string()),
                            );
                            finish_filter.finish_transfer();
                            transfer = None;
                            input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                            probe.suppress_until_cancel();
                            download_probe.suppress_until_cancel();
                        }
                    } else if let Some(active) = download.as_mut() {
                        active.last_activity = Instant::now();
                        if active.buffered_wire.len().saturating_add(data.len()) <= MAX_ZMODEM_BUFFERED_BYTES {
                            active.buffered_wire.extend_from_slice(&data);
                        } else {
                            if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                break ConnOutcome::Dropped;
                            }
                            let detection_id = active.detection_id.clone();
                            emit_zmodem_download_status(
                                app_handle,
                                session_id,
                                detection_id,
                                "failed",
                                active.current.as_ref().map(|file| file.name.clone()),
                                active.current.as_ref().map(|_| active.completed_files + 1),
                                (active.file_count > 0).then_some(active.file_count),
                                active.completed_bytes.saturating_add(
                                    active.current.as_ref().map_or(0, |file| file.transferred),
                                ),
                                (active.file_count > 0).then_some(active.total),
                                Some("远端协议数据积压过多，已停止传输。".to_string()),
                            );
                            finish_filter.finish_transfer();
                            download = None;
                            input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                            probe.suppress_until_cancel();
                            download_probe.suppress_until_cancel();
                        }
                    } else {
                        let filtered = finish_filter.feed(&data);
                        if let Some(gate) = input_gate.as_mut() {
                            gate.observe_output(&filtered, &finish_filter);
                        }
                        if is_background(app_handle.clone(), session_id) {
                            // No file selectors or protocol handshakes in an AI-only PTY.
                            let text = decode_with_carry(&mut utf8_carry, &filtered);
                            sink.push(&text);
                            continue;
                        }
                        let download_probed = download_probe.feed(&filtered);
                        let probed = probe.feed(&download_probed.text);
                        if !probed.text.is_empty() {
                            let text = decode_with_carry(&mut utf8_carry, &probed.text);
                            sink.push(&text);
                        }
                        if let Some(detection) = probed.detection {
                            if !utf8_carry.is_empty() {
                                let invalid_tail = String::from_utf8_lossy(&utf8_carry).into_owned();
                                utf8_carry.clear();
                                sink.push(&invalid_tail);
                            }
                            let active = ActiveZmodem::pending(detection);
                            let detection_id = active.detection_id.clone();
                            emit_zmodem_status(
                                app_handle, session_id, detection_id.clone(), "awaitingSelection",
                                None, None, None, 0, None, None,
                            );
                            let _ = app_handle.emit(
                                ZMODEM_PROMPT_EVENT,
                                TerminalTransferPromptEvent {
                                    session_id: session_id.to_string(),
                                    detection_id,
                                    direction: "upload".to_string(),
                                },
                            );
                            transfer = Some(active);
                        } else if let Some(detection) = download_probed.detection {
                            if !utf8_carry.is_empty() {
                                let invalid_tail = String::from_utf8_lossy(&utf8_carry).into_owned();
                                utf8_carry.clear();
                                sink.push(&invalid_tail);
                            }
                            let active = ActiveZmodemDownload::pending(detection);
                            let detection_id = active.detection_id.clone();
                            emit_zmodem_download_status(
                                app_handle, session_id, detection_id.clone(), "awaitingSelection",
                                None, None, None, 0, None, None,
                            );
                            let _ = app_handle.emit(
                                ZMODEM_PROMPT_EVENT,
                                TerminalTransferPromptEvent {
                                    session_id: session_id.to_string(),
                                    detection_id,
                                    direction: "download".to_string(),
                                },
                            );
                            download = Some(active);
                        }
                    }
                }
                Some(SshReadEvent::End(end)) => {
                    channel_end = end;
                    break ConnOutcome::Dropped;
                }
                None => break ConnOutcome::Dropped,
            },
            _ = tokio::time::sleep(flush_wait) => {
                sink.flush();
            }
            _ = async {
                if let Some(wait) = timer_wait {
                    tokio::time::sleep(wait).await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {
                if let Some(active) = transfer.as_mut() {
                    let detection_id = active.detection_id.clone();
                    let message = if active.awaiting_selection {
                        "文件选择超时，已取消本次请求。"
                    } else {
                        active.cancel_requested = true;
                        active.sender.abort();
                        "传输无响应，已取消本次传输。"
                    };
                    if active.awaiting_selection {
                        if abort_unconfirmed_zmodem(&writer).await.is_err() {
                            break ConnOutcome::Dropped;
                        }
                        emit_zmodem_status(
                            app_handle, session_id, detection_id, "cancelled", None, None,
                            None, 0, None, Some(message.to_string()),
                        );
                        transfer = None;
                        input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                        probe.suppress_until_cancel();
                        download_probe.suppress_until_cancel();
                    } else {
                        // The next loop iteration writes the protocol cancel
                        // sequence and receives the sender's Aborted event.
                        active.last_activity = Instant::now();
                    }
                } else if let Some(active) = download.as_mut() {
                    if active.pending_conflict.is_some() {
                        let detection_id = active.detection_id.clone();
                        if let Err(error) = resolve_zmodem_download_conflict(
                            app_handle, session_id, active, false,
                        ).await {
                            if abort_unconfirmed_zmodem(&writer).await.is_err() {
                                break ConnOutcome::Dropped;
                            }
                            emit_zmodem_download_status(
                                app_handle, session_id, detection_id, "failed", None, None,
                                None, active.completed_bytes, Some(active.total),
                                Some(error.message),
                            );
                            finish_filter.finish_transfer();
                            download = None;
                            input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                            probe.suppress_until_cancel();
                            download_probe.suppress_until_cancel();
                        }
                        continue;
                    }
                    if let Some(retry_at) = active.handshake_retry_at.take()
                        && Instant::now() >= retry_at
                        && let Some(receiver) = active.receiver.as_mut()
                        && receiver.timeout().is_ok()
                    {
                        // The engine only re-sends ZRINIT while waiting for a header.
                        continue;
                    }
                    let detection_id = active.detection_id.clone();
                    if active.awaiting_selection {
                        if abort_unconfirmed_zmodem(&writer).await.is_err() {
                            break ConnOutcome::Dropped;
                        }
                        emit_zmodem_download_status(
                            app_handle, session_id, detection_id, "cancelled", None, None,
                            None, 0, None, Some("保存位置选择超时，已取消本次请求。".to_string()),
                        );
                        download = None;
                        input_gate = Some(ZmodemInputGate::new(ZmodemFinishKind::Upload));
                        probe.suppress_until_cancel();
                        download_probe.suppress_until_cancel();
                    } else {
                        active.cancel_requested = true;
                        active.timeout_message = Some(if active.file_count == 0 {
                            "等待远端发送文件信息超时，下载未开始。"
                        } else {
                            "远端文件传输无响应，下载已停止。"
                        });
                        if let Some(receiver) = active.receiver.as_mut() {
                            let _ = receiver.abort();
                        }
                    }
                } else if let Some(gate) = input_gate.as_mut()
                    && !gate.ready()
                {
                    if gate.kind == ZmodemFinishKind::Download
                        && finish_filter.awaiting_sender_oo()
                        && !gate.recovery_sent
                    {
                        if abort_unconfirmed_zmodem(&writer).await.is_err() {
                            break ConnOutcome::Dropped;
                        }
                        gate.recovery_sent = true;
                        gate.release_at = Some(Instant::now() + ZMODEM_SHELL_SETTLE);
                    } else {
                        gate.release_at = Some(Instant::now());
                    }
                } else {
                    let mut text = download_probe.flush_stale_trigger();
                    text.extend(download_probe.flush_stale_stars());
                    let mut visible = probe.feed(&text).text;
                    visible.extend(probe.flush_stale_stars());
                    let visible = decode_with_carry(&mut utf8_carry, &visible);
                    sink.push(&visible);
                }
            }
        }
    };

    if let Some(active) = transfer.as_ref() {
        let cancelled = active.cancel_requested;
        emit_zmodem_status(
            app_handle,
            session_id,
            active.detection_id.clone(),
            if cancelled { "cancelled" } else { "failed" },
            active.current.as_ref().map(|file| file.name.clone()),
            active.current.as_ref().map(|_| active.completed_files + 1),
            (active.file_count > 0).then_some(active.file_count),
            active
                .completed_bytes
                .saturating_add(active.current.as_ref().map_or(0, |file| file.transferred)),
            (active.file_count > 0).then_some(active.total),
            Some(if cancelled {
                "SSH 终端已关闭，文件传输未完成。".to_string()
            } else {
                "SSH 连接中断，文件传输未完成。".to_string()
            }),
        );
    }
    if let Some(active) = download.as_ref() {
        let cancelled = active.cancel_requested;
        emit_zmodem_download_status(
            app_handle,
            session_id,
            active.detection_id.clone(),
            if cancelled { "cancelled" } else { "failed" },
            active.current.as_ref().map(|file| file.name.clone()),
            active.current.as_ref().map(|_| active.completed_files + 1),
            (active.file_count > 0).then_some(active.file_count),
            active
                .completed_bytes
                .saturating_add(active.current.as_ref().map_or(0, |file| file.transferred)),
            (active.file_count > 0).then_some(active.total),
            Some(if cancelled {
                "SSH 终端已关闭，文件下载未完成。".to_string()
            } else {
                "SSH 连接中断，文件下载未完成。".to_string()
            }),
        );
    }

    // Restore any held, incomplete probe bytes before flushing the final text
    // burst. A valid transfer header is never included in this buffer.
    let tail = probe.finish();
    if !tail.is_empty() {
        sink.push(&decode_with_carry(&mut utf8_carry, &tail));
    }
    let tail = download_probe.finish();
    if !tail.is_empty() {
        sink.push(&decode_with_carry(&mut utf8_carry, &tail));
    }
    let tail = finish_filter.finish();
    if !tail.is_empty() {
        sink.push(&decode_with_carry(&mut utf8_carry, &tail));
    }
    read_task.abort();
    sink.flush();
    let transport_closed = transport.is_closed().await;
    let outcome = match outcome {
        ConnOutcome::Dropped => {
            classify_channel_end(channel_end, exit_intent.is_recent(), transport_closed)
        }
        other => other,
    };
    if transport_closed {
        transport.invalidate_terminal().await;
    }
    Ok(outcome)
}

async fn prepare_zmodem_files(paths: Vec<String>) -> AppResult<(VecDeque<ZmodemFile>, u64)> {
    if paths.is_empty() || paths.len() > MAX_ZMODEM_FILES {
        return Err(AppError::new(
            "zmodem_file_selection_invalid",
            "请选择 1 到 64 个文件。",
        ));
    }

    let mut files = VecDeque::with_capacity(paths.len());
    let mut total = 0_u64;
    for path in paths {
        let path = PathBuf::from(path);
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| {
                !name.is_empty()
                    && name.len() <= 256
                    && !name.contains(['/', '\\', '\0'])
                    && !name.chars().any(char::is_control)
                    && !matches!(*name, "." | "..")
            })
            .ok_or_else(|| {
                AppError::new("zmodem_file_name_invalid", "文件名无法用于 ZMODEM 传输。")
            })?
            .to_string();
        let file = File::open(&path)
            .await
            .map_err(|error| AppError::new("zmodem_file_open_error", error.to_string()))?;
        let metadata = file
            .metadata()
            .await
            .map_err(|error| AppError::new("zmodem_file_open_error", error.to_string()))?;
        if !metadata.is_file() {
            return Err(AppError::new(
                "zmodem_file_size_unsupported",
                "ZMODEM 只支持普通文件。",
            ));
        }
        zmodem_io::protocol_size(metadata.len())?;
        total = total.checked_add(metadata.len()).ok_or_else(|| {
            AppError::new(
                "zmodem_file_size_unsupported",
                "所选文件总大小超出支持范围。",
            )
        })?;
        files.push_back(ZmodemFile {
            name,
            size: metadata.len(),
            modified: metadata.modified().ok(),
            file: UploadReader::new(file, metadata.len(), metadata.modified().ok()),
            transferred: 0,
        });
    }
    Ok((files, total))
}

async fn prepare_zmodem_download_directory(paths: Vec<String>) -> AppResult<PathBuf> {
    let [path]: [String; 1] = paths.try_into().map_err(|_| {
        AppError::new(
            "zmodem_download_directory_invalid",
            "请选择一个用于保存 sz 文件的目录。",
        )
    })?;
    let path = PathBuf::from(path);
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|error| AppError::new("zmodem_download_directory_invalid", error.to_string()))?;
    if !metadata.is_dir() {
        return Err(AppError::new(
            "zmodem_download_directory_invalid",
            "请选择一个用于保存 sz 文件的目录。",
        ));
    }
    Ok(path)
}

fn zmodem_stage_path(directory: &std::path::Path) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let sequence = ZMODEM_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    directory.join(format!(
        ".dssh-zmodem-{}-{nanos}-{sequence}.part",
        std::process::id()
    ))
}

async fn stage_zmodem_overwrite(
    conflict: &ZmodemPendingConflict,
) -> AppResult<(File, StagedZmodemOverwrite)> {
    let directory = conflict
        .destination
        .parent()
        .ok_or_else(|| AppError::new("zmodem_file_write_error", "无法确定下载文件所在目录。"))?;
    for _ in 0..8 {
        let path = zmodem_stage_path(directory);
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .await
        {
            Ok(file) => {
                return Ok((
                    file,
                    StagedZmodemOverwrite {
                        path: Some(path),
                        destination: conflict.destination.clone(),
                        original_size: conflict.original_size,
                        original_modified: conflict.original_modified,
                        original_permissions: conflict.original_permissions.clone(),
                    },
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(AppError::new("zmodem_file_write_error", error.to_string())),
        }
    }
    Err(AppError::new(
        "zmodem_file_write_error",
        "无法创建下载临时文件，请重试。",
    ))
}

async fn finish_staged_zmodem_overwrite(staged: &mut StagedZmodemOverwrite) -> AppResult<()> {
    let metadata = tokio::fs::symlink_metadata(&staged.destination)
        .await
        .map_err(|error| AppError::new("zmodem_file_write_error", error.to_string()))?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() != staged.original_size
        || metadata.modified().ok() != staged.original_modified
    {
        return Err(AppError::new(
            "zmodem_file_changed",
            "同名本地文件在下载过程中发生变化，已保留原文件。",
        ));
    }
    let source = staged.path.as_ref().expect("staged download has a path");
    tokio::fs::set_permissions(source, staged.original_permissions.clone())
        .await
        .map_err(|error| AppError::new("zmodem_file_write_error", error.to_string()))?;
    tokio::fs::rename(source, &staged.destination)
        .await
        .map_err(|error| AppError::new("zmodem_file_write_error", error.to_string()))?;
    staged.path = None;
    Ok(())
}

fn zmodem_download_file_name(name: &[u8]) -> AppResult<String> {
    let name = std::str::from_utf8(name).map_err(|_| {
        AppError::new(
            "zmodem_download_file_name_invalid",
            "远端文件名不是有效的 UTF-8。",
        )
    })?;
    let base_name = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let reserved_windows_name = matches!(
        base_name.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    if name.is_empty()
        || name.len() > 256
        || name.contains(['/', '\\', ':', '\0'])
        || name.chars().any(char::is_control)
        || matches!(name, "." | "..")
        || name.ends_with(['.', ' '])
        || reserved_windows_name
    {
        return Err(AppError::new(
            "zmodem_download_file_name_invalid",
            "远端文件名不安全，已拒绝保存。",
        ));
    }
    Ok(name.to_string())
}

fn start_next_zmodem_file(transfer: &mut ActiveZmodem) -> AppResult<()> {
    let Some(file) = transfer.files.pop_front() else {
        transfer
            .sender
            .finish()
            .map_err(|error| AppError::new("zmodem_protocol_error", error.to_string()))?;
        transfer.current = None;
        return Ok(());
    };
    let size = zmodem_io::protocol_size(file.size)?;
    let mut info = ZmodemFileInfo::new(file.name.as_bytes(), Some(Position::new(size)));
    if let Some(modified) = file.modified
        && let Ok(seconds) = modified.duration_since(UNIX_EPOCH)
        && let Ok(seconds) = u32::try_from(seconds.as_secs())
    {
        info = info.with_modified(seconds);
    }
    transfer
        .sender
        .start_file(info)
        .map_err(|error| AppError::new("zmodem_protocol_error", error.to_string()))?;
    transfer.current = Some(file);
    Ok(())
}

async fn pump_zmodem_transfer(
    app_handle: &AppHandle,
    session_id: &str,
    transfer: &mut ActiveZmodem,
    writer: &mut russh::ChannelWriteHalf<client::Msg>,
) -> AppResult<TransferPump> {
    loop {
        match transfer.sender.poll() {
            ZmodemAction::WriteWire(bytes) => {
                let bytes = bytes.to_vec();
                let written = bytes.len();
                writer.data_bytes(bytes).await.map_err(ssh_error)?;
                transfer.sender.wire_written(written);
                transfer.last_activity = Instant::now();
            }
            ZmodemAction::ReadFile { offset, max_len } => {
                let file = transfer.current.as_mut().ok_or_else(|| {
                    AppError::new("zmodem_protocol_error", "ZMODEM 请求了未选择的文件。")
                })?;
                let offset = u64::from(offset.get());
                let bytes = file.file.read_at(offset, max_len).await?;
                let read = bytes.len();
                if read > 0 {
                    transfer.sender.submit_file(&bytes).map_err(|error| {
                        AppError::new("zmodem_protocol_error", error.to_string())
                    })?;
                    file.transferred = file.transferred.max(offset.saturating_add(read as u64));
                    transfer.last_activity = Instant::now();
                    if transfer.last_progress_event.elapsed() >= Duration::from_millis(100)
                        || file.transferred == file.size
                    {
                        transfer.last_progress_event = Instant::now();
                        emit_zmodem_status(
                            app_handle,
                            session_id,
                            transfer.detection_id.clone(),
                            "transferring",
                            Some(file.name.clone()),
                            Some(transfer.completed_files + 1),
                            Some(transfer.file_count),
                            transfer.completed_bytes.saturating_add(file.transferred),
                            Some(transfer.total),
                            None,
                        );
                    }
                }
            }
            ZmodemAction::Event(ZmodemEvent::FileCompleted) => {
                if let Some(mut file) = transfer.current.take() {
                    file.file.validate().await?;
                    if file.transferred < file.size {
                        transfer.files_without_sent_data += 1;
                    }
                    transfer.completed_bytes =
                        transfer.completed_bytes.saturating_add(file.transferred);
                }
                transfer.completed_files += 1;
                start_next_zmodem_file(transfer)?;
            }
            ZmodemAction::Event(ZmodemEvent::SessionCompleted) => {
                let writer = &*writer;
                flush_sender_output(&mut transfer.sender, |bytes| async move {
                    writer.data_bytes(bytes).await.map_err(ssh_error)
                })
                .await?;
                emit_zmodem_status(
                    app_handle,
                    session_id,
                    transfer.detection_id.clone(),
                    "completed",
                    None,
                    Some(transfer.file_count),
                    Some(transfer.file_count),
                    transfer.completed_bytes,
                    Some(transfer.total),
                    (transfer.files_without_sent_data > 0).then(|| {
                        format!(
                            "有 {} 个文件没有发送数据；远端可能跳过了文件，或目标已完整存在。",
                            transfer.files_without_sent_data
                        )
                    }),
                );
                return Ok(TransferPump::Completed);
            }
            ZmodemAction::Event(ZmodemEvent::Aborted) => {
                transfer.cancel_requested = true;
                emit_zmodem_status(
                    app_handle,
                    session_id,
                    transfer.detection_id.clone(),
                    "cancelled",
                    None,
                    Some(transfer.completed_files),
                    Some(transfer.file_count),
                    transfer.completed_bytes.saturating_add(
                        transfer.current.as_ref().map_or(0, |file| file.transferred),
                    ),
                    Some(transfer.total),
                    Some("文件传输已取消；远端可能保留部分文件。".to_string()),
                );
                return Ok(TransferPump::Completed);
            }
            ZmodemAction::Event(_) => {}
            ZmodemAction::Idle => {
                if !transfer.buffered_wire.is_empty() {
                    let consumed = transfer
                        .sender
                        .submit_wire(&transfer.buffered_wire)
                        .map_err(|error| {
                            AppError::new("zmodem_protocol_error", error.to_string())
                        })?;
                    if consumed > 0 {
                        transfer.buffered_wire.drain(..consumed);
                        transfer.last_activity = Instant::now();
                        continue;
                    }
                }
                return Ok(TransferPump::Idle);
            }
            ZmodemAction::WriteFile(_) => {
                return Err(AppError::new(
                    "zmodem_protocol_error",
                    "ZMODEM 上传状态机返回了接收文件操作。",
                ));
            }
            _ => {
                return Err(AppError::new(
                    "zmodem_protocol_error",
                    "ZMODEM 返回了不支持的操作。",
                ));
            }
        }
    }
}

enum ZmodemDownloadAction {
    WriteWire(Vec<u8>),
    FileWritten,
    FileStarted { name: Vec<u8>, size: Option<u32> },
    FileCompleted,
    SessionCompleted,
    Aborted,
    Idle,
    Unsupported,
}

async fn resolve_zmodem_download_conflict(
    app_handle: &AppHandle,
    session_id: &str,
    transfer: &mut ActiveZmodemDownload,
    overwrite: bool,
) -> AppResult<()> {
    let conflict = transfer
        .pending_conflict
        .take()
        .ok_or_else(|| AppError::new("zmodem_protocol_error", "没有等待处理的同名下载文件。"))?;
    let receiver = transfer
        .receiver
        .as_mut()
        .expect("receiver exists while resolving a download conflict");
    if overwrite {
        let (file, staged) = stage_zmodem_overwrite(&conflict).await?;
        if let Err(error) = receiver.accept_file_at(0) {
            drop(file);
            return Err(AppError::new("zmodem_protocol_error", error.to_string()));
        }
        transfer.current = Some(ZmodemDownloadFile {
            name: conflict.name.clone(),
            size: conflict.size,
            file: BufWriter::with_capacity(zmodem_io::BUFFER_BYTES, file),
            transferred: 0,
            staged: Some(staged),
        });
    } else {
        receiver
            .skip_file()
            .map_err(|error| AppError::new("zmodem_protocol_error", error.to_string()))?;
        transfer.skipped_files += 1;
    }
    transfer.last_activity = Instant::now();
    emit_zmodem_download_status(
        app_handle,
        session_id,
        transfer.detection_id.clone(),
        "transferring",
        Some(conflict.name),
        Some(transfer.completed_files + 1),
        Some(transfer.file_count),
        transfer.completed_bytes,
        Some(transfer.total),
        (!overwrite).then(|| "本地已有同名文件，已跳过。".to_string()),
    );
    Ok(())
}

async fn pump_zmodem_download(
    app_handle: &AppHandle,
    session_id: &str,
    transfer: &mut ActiveZmodemDownload,
    writer: &mut russh::ChannelWriteHalf<client::Msg>,
) -> AppResult<TransferPump> {
    loop {
        let action = {
            let receiver = transfer.receiver.as_mut().ok_or_else(|| {
                AppError::new("zmodem_protocol_error", "ZMODEM 下载接收器尚未初始化。")
            })?;
            match receiver.poll() {
                ZmodemAction::WriteWire(bytes) => ZmodemDownloadAction::WriteWire(bytes.to_vec()),
                ZmodemAction::WriteFile(bytes) => {
                    let len = bytes.len();
                    let file = transfer.current.as_mut().ok_or_else(|| {
                        AppError::new("zmodem_protocol_error", "ZMODEM 未声明当前下载文件。")
                    })?;
                    file.write_chunk(bytes).await?;
                    receiver.file_written(len).map_err(|error| {
                        AppError::new("zmodem_protocol_error", error.to_string())
                    })?;
                    ZmodemDownloadAction::FileWritten
                }
                ZmodemAction::Event(ZmodemEvent::FileStarted(info)) => {
                    ZmodemDownloadAction::FileStarted {
                        name: info.name.to_vec(),
                        size: info.size.map(Position::get),
                    }
                }
                ZmodemAction::Event(ZmodemEvent::FileCompleted) => {
                    ZmodemDownloadAction::FileCompleted
                }
                ZmodemAction::Event(ZmodemEvent::SessionCompleted) => {
                    ZmodemDownloadAction::SessionCompleted
                }
                ZmodemAction::Event(ZmodemEvent::Aborted) => ZmodemDownloadAction::Aborted,
                ZmodemAction::Event(_) => ZmodemDownloadAction::Unsupported,
                ZmodemAction::Idle => ZmodemDownloadAction::Idle,
                _ => ZmodemDownloadAction::Unsupported,
            }
        };

        match action {
            ZmodemDownloadAction::WriteWire(bytes) => {
                let written = bytes.len();
                writer.data_bytes(bytes).await.map_err(ssh_error)?;
                transfer
                    .receiver
                    .as_mut()
                    .expect("receiver exists while downloading")
                    .wire_written(written);
                transfer.last_activity = Instant::now();
            }
            ZmodemDownloadAction::FileWritten => {
                let file = transfer
                    .current
                    .as_ref()
                    .expect("download file was written");
                let now = Instant::now();
                transfer.last_activity = now;
                if now.duration_since(transfer.last_progress_event) >= Duration::from_millis(100)
                    || file.transferred == file.size
                {
                    transfer.last_progress_event = now;
                    emit_zmodem_download_status(
                        app_handle,
                        session_id,
                        transfer.detection_id.clone(),
                        "transferring",
                        Some(file.name.clone()),
                        Some(transfer.completed_files + 1),
                        Some(transfer.file_count),
                        transfer.completed_bytes.saturating_add(file.transferred),
                        Some(transfer.total),
                        None,
                    );
                }
            }
            ZmodemDownloadAction::FileStarted { name, size } => {
                transfer.handshake_retry_at = None;
                let name = zmodem_download_file_name(&name)?;
                let size = u64::from(size.ok_or_else(|| {
                    AppError::new(
                        "zmodem_file_size_unsupported",
                        "远端未提供下载文件大小，无法安全保存。",
                    )
                })?);
                let destination_dir = transfer.destination_dir.as_ref().ok_or_else(|| {
                    AppError::new("zmodem_protocol_error", "未选择 sz 文件保存目录。")
                })?;
                transfer.file_count += 1;
                transfer.total = transfer.total.checked_add(size).ok_or_else(|| {
                    AppError::new(
                        "zmodem_file_size_unsupported",
                        "下载文件总大小超出支持范围。",
                    )
                })?;
                let destination = destination_dir.join(&name);
                match OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&destination)
                    .await
                {
                    Ok(file) => {
                        transfer
                            .receiver
                            .as_mut()
                            .expect("receiver exists while downloading")
                            .accept_file_at(0)
                            .map_err(|error| {
                                AppError::new("zmodem_protocol_error", error.to_string())
                            })?;
                        transfer.current = Some(ZmodemDownloadFile {
                            name: name.clone(),
                            size,
                            file: BufWriter::with_capacity(zmodem_io::BUFFER_BYTES, file),
                            transferred: 0,
                            staged: None,
                        });
                        emit_zmodem_download_status(
                            app_handle,
                            session_id,
                            transfer.detection_id.clone(),
                            "transferring",
                            Some(name),
                            Some(transfer.completed_files + 1),
                            Some(transfer.file_count),
                            transfer.completed_bytes,
                            Some(transfer.total),
                            None,
                        );
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                        let metadata =
                            tokio::fs::symlink_metadata(&destination)
                                .await
                                .map_err(|error| {
                                    AppError::new("zmodem_file_write_error", error.to_string())
                                })?;
                        if !metadata.is_file() || metadata.file_type().is_symlink() {
                            transfer
                                .receiver
                                .as_mut()
                                .expect("receiver exists while downloading")
                                .skip_file()
                                .map_err(|error| {
                                    AppError::new("zmodem_protocol_error", error.to_string())
                                })?;
                            transfer.skipped_files += 1;
                            emit_zmodem_download_status(
                                app_handle,
                                session_id,
                                transfer.detection_id.clone(),
                                "transferring",
                                Some(name),
                                Some(transfer.completed_files + 1),
                                Some(transfer.file_count),
                                transfer.completed_bytes,
                                Some(transfer.total),
                                Some("本地同名路径不是普通文件，已安全跳过。".to_string()),
                            );
                            transfer.last_activity = Instant::now();
                            continue;
                        }
                        transfer.pending_conflict = Some(ZmodemPendingConflict {
                            name: name.clone(),
                            size,
                            destination,
                            original_size: metadata.len(),
                            original_modified: metadata.modified().ok(),
                            original_permissions: metadata.permissions(),
                        });
                        transfer.selection_deadline = Instant::now() + ZMODEM_PROMPT_TIMEOUT;
                        emit_zmodem_download_status(
                            app_handle,
                            session_id,
                            transfer.detection_id.clone(),
                            "awaitingConflict",
                            Some(name.clone()),
                            Some(transfer.completed_files + 1),
                            Some(transfer.file_count),
                            transfer.completed_bytes,
                            Some(transfer.total),
                            Some("本地已有同名文件，请选择覆盖或跳过。".to_string()),
                        );
                        let _ = app_handle.emit(
                            ZMODEM_CONFLICT_EVENT,
                            TerminalTransferConflictEvent {
                                session_id: session_id.to_string(),
                                detection_id: transfer.detection_id.clone(),
                                file_name: name,
                                file_size: size,
                                file_index: transfer.file_count,
                            },
                        );
                        return Ok(TransferPump::Idle);
                    }
                    Err(error) => {
                        return Err(AppError::new("zmodem_file_write_error", error.to_string()));
                    }
                }
                transfer.last_activity = Instant::now();
            }
            ZmodemDownloadAction::FileCompleted => {
                if let Some(file) = transfer.current.take() {
                    transfer.completed_bytes = transfer
                        .completed_bytes
                        .saturating_add(file.finish().await?);
                }
                transfer.completed_files += 1;
                transfer.last_activity = Instant::now();
            }
            ZmodemDownloadAction::SessionCompleted => {
                let receiver = transfer
                    .receiver
                    .as_mut()
                    .expect("receiver exists while downloading");
                let writer = &*writer;
                flush_receiver_output(receiver, |bytes| async move {
                    writer.data_bytes(bytes).await.map_err(ssh_error)
                })
                .await?;
                emit_zmodem_download_status(
                    app_handle,
                    session_id,
                    transfer.detection_id.clone(),
                    "completed",
                    None,
                    Some(transfer.completed_files),
                    Some(transfer.file_count),
                    transfer.completed_bytes,
                    Some(transfer.total),
                    (transfer.skipped_files > 0)
                        .then(|| format!("有 {} 个同名本地文件未覆盖。", transfer.skipped_files)),
                );
                return Ok(TransferPump::Completed);
            }
            ZmodemDownloadAction::Aborted => {
                let (state, message) = if let Some(message) = transfer.timeout_message {
                    ("failed", message)
                } else if transfer.cancel_requested {
                    ("cancelled", "已取消下载。本地可能保留部分文件。")
                } else if transfer.file_count == 0 {
                    ("cancelled", "远端在发送文件信息前取消了下载。")
                } else {
                    ("cancelled", "远端中止了下载。本地可能保留部分文件。")
                };
                transfer.cancel_requested = true;
                emit_zmodem_download_status(
                    app_handle,
                    session_id,
                    transfer.detection_id.clone(),
                    state,
                    transfer.current.as_ref().map(|file| file.name.clone()),
                    transfer
                        .current
                        .as_ref()
                        .map(|_| transfer.completed_files + 1),
                    Some(transfer.file_count),
                    transfer.completed_bytes.saturating_add(
                        transfer.current.as_ref().map_or(0, |file| file.transferred),
                    ),
                    (transfer.file_count > 0).then_some(transfer.total),
                    Some(message.to_string()),
                );
                return Ok(TransferPump::Completed);
            }
            ZmodemDownloadAction::Idle => {
                if !transfer.buffered_wire.is_empty() {
                    let consumed = transfer
                        .receiver
                        .as_mut()
                        .expect("receiver exists while downloading")
                        .submit_wire(transfer.buffered_wire.as_slice())
                        .map_err(|error| {
                            if matches!(error, zmodem2::Error::MalformedFileSize) {
                                AppError::new(
                                    "zmodem_file_size_unsupported",
                                    "远端文件大小无效或超出 ZMODEM 的 4 GiB 范围，请使用 SFTP。",
                                )
                            } else {
                                AppError::new("zmodem_protocol_error", error.to_string())
                            }
                        })?;
                    if consumed > 0 {
                        transfer.buffered_wire.consume(consumed);
                        transfer.last_activity = Instant::now();
                        continue;
                    }
                }
                return Ok(TransferPump::Idle);
            }
            ZmodemDownloadAction::Unsupported => {
                return Err(AppError::new(
                    "zmodem_protocol_error",
                    "ZMODEM 下载返回了不支持的操作。",
                ));
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn emit_zmodem_status(
    app_handle: &AppHandle,
    session_id: &str,
    detection_id: String,
    state: &str,
    file_name: Option<String>,
    file_index: Option<u32>,
    file_count: Option<u32>,
    transferred: u64,
    total: Option<u64>,
    message: Option<String>,
) {
    emit_zmodem_status_with_direction(
        app_handle,
        session_id,
        detection_id,
        "upload",
        state,
        file_name,
        file_index,
        file_count,
        transferred,
        total,
        message,
    );
}

#[allow(clippy::too_many_arguments)]
fn emit_zmodem_download_status(
    app_handle: &AppHandle,
    session_id: &str,
    detection_id: String,
    state: &str,
    file_name: Option<String>,
    file_index: Option<u32>,
    file_count: Option<u32>,
    transferred: u64,
    total: Option<u64>,
    message: Option<String>,
) {
    emit_zmodem_status_with_direction(
        app_handle,
        session_id,
        detection_id,
        "download",
        state,
        file_name,
        file_index,
        file_count,
        transferred,
        total,
        message,
    );
}

#[allow(clippy::too_many_arguments)]
fn emit_zmodem_status_with_direction(
    app_handle: &AppHandle,
    session_id: &str,
    detection_id: String,
    direction: &str,
    state: &str,
    file_name: Option<String>,
    file_index: Option<u32>,
    file_count: Option<u32>,
    transferred: u64,
    total: Option<u64>,
    message: Option<String>,
) {
    let _ = app_handle.emit(
        ZMODEM_STATUS_EVENT,
        TerminalTransferStatusEvent {
            session_id: session_id.to_string(),
            detection_id,
            direction: direction.to_string(),
            state: state.to_string(),
            file_name,
            file_index,
            file_count,
            transferred,
            total,
            message,
        },
    );
}

fn run_local_session(
    app_handle: AppHandle,
    session_id: String,
    size: TerminalSize,
    mut rx: mpsc::Receiver<SessionCommand>,
    output: Arc<Mutex<RetainedOutput>>,
) -> AppResult<()> {
    let Some((size, pending_input)) = wait_for_initial_local_resize(size, &mut rx) else {
        emit_status(&app_handle, &session_id, SessionStatus::Disconnected, None);
        return Ok(());
    };

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(pty_size(&size))
        .map_err(local_terminal_error)?;
    let shell = default_shell();
    let mut command = CommandBuilder::new(shell.program);
    command.args(shell.args);
    #[cfg(target_os = "macos")]
    configure_macos_local_environment(&mut command);
    let mut child = pair
        .slave
        .spawn_command(command)
        .map_err(local_terminal_error)?;
    #[cfg(windows)]
    let job = windows_job::ShellJob::attach(&*child);
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(local_terminal_error)?;
    let mut writer = pair.master.take_writer().map_err(local_terminal_error)?;
    let sink = OutputSink::new(app_handle.clone(), session_id.clone(), output.clone());
    // A blocking PTY reader cannot flush the last bytes of a burst itself.
    // An unpark token survives the race between checking the queue and parking.
    let flushing = Arc::new(AtomicBool::new(true));
    let flusher_running = flushing.clone();
    let flusher_sink = sink.clone();
    let flusher_thread = thread::spawn(move || {
        flusher_sink.run_local_flusher(&flusher_running);
    });
    let flusher = flusher_thread.thread().clone();
    let read_sink = sink.clone();
    let reader_thread = thread::spawn(move || {
        let mut buffer = [0_u8; 8192];
        let mut utf8_carry: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(size) => {
                    let text = decode_with_carry(&mut utf8_carry, &buffer[..size]);
                    read_sink.push_with_waker(&text, Some(&flusher));
                }
                Err(_) => break,
            }
        }
        read_sink.flush();
    });

    emit_status(&app_handle, &session_id, SessionStatus::Connected, None);

    let mut shell_exited = false;
    let mut user_requested_exit = false;
    let mut exit_intent = ShellExitIntent::default();
    let io_result = (|| -> AppResult<()> {
        for (data, interactive) in pending_input {
            writer
                .write_all(data.as_bytes())
                .and_then(|_| writer.flush())
                .map_err(local_terminal_error)?;
            exit_intent.observe(&data, interactive);
        }

        loop {
            // A local `exit` closes the child without sending a session command.
            // Wake periodically to notice it while still receiving typed input
            // immediately when a command arrives.
            let command = tauri::async_runtime::block_on(async {
                tokio::time::timeout(Duration::from_millis(100), rx.recv()).await
            });
            let command = match command {
                Ok(Some(command)) => command,
                Ok(None) => break,
                Err(_) => {
                    if let Some(status) = child.try_wait().map_err(local_terminal_error)? {
                        shell_exited = true;
                        user_requested_exit = status.signal().is_none() && exit_intent.is_recent();
                        break;
                    }
                    continue;
                }
            };
            match command {
                SessionCommand::Input { data, interactive } => {
                    writer
                        .write_all(data.as_bytes())
                        .and_then(|_| writer.flush())
                        .map_err(local_terminal_error)?;
                    exit_intent.observe(&data, interactive);
                }
                SessionCommand::ZmodemResponse { .. }
                | SessionCommand::ZmodemConflictResponse { .. }
                | SessionCommand::CancelZmodem { .. } => {}
                SessionCommand::Resize(size) => {
                    pair.master
                        .resize(pty_size(&size))
                        .map_err(local_terminal_error)?;
                }
                SessionCommand::Close { .. } | SessionCommand::CancelReconnect => {
                    emit_status(&app_handle, &session_id, SessionStatus::Disconnecting, None);
                    break;
                }
            }
        }
        Ok(())
    })();

    #[cfg(windows)]
    let cleaned = shell_exited || windows_job::terminate(job.as_ref(), &mut *child);
    #[cfg(unix)]
    if !shell_exited {
        terminate_local_processes(&*pair.master, &mut *child);
    }
    // Release our PTY handles after terminating the foreground process group.
    // A descendant holding a slave must not block the close acknowledgment.
    drop(writer);
    drop(pair.master);
    let _ = child.wait();
    // Some detached jobs can retain a slave descriptor. A reader owns only
    // output state and may finish independently; it must not block close ack.
    drop(reader_thread);
    flushing.store(false, Ordering::Release);
    flusher_thread.thread().unpark();
    let _ = flusher_thread.join();
    // Drain the old PTY before reporting its final status. A reader retained
    // by a detached job must not write into a replacement shell's history.
    sink.finish();
    emit_status(
        &app_handle,
        &session_id,
        if user_requested_exit {
            SessionStatus::Exited
        } else {
            SessionStatus::Disconnected
        },
        None,
    );
    #[cfg(windows)]
    if !cleaned {
        return Err(AppError::new(
            "session_cleanup_failed",
            "未能确认本地进程树已清空，请检查任务管理器。再次关闭可移除标签。",
        ));
    }
    io_result
}

#[cfg(unix)]
fn terminate_local_processes(
    master: &dyn portable_pty::MasterPty,
    child: &mut dyn portable_pty::Child,
) {
    let foreground = master.as_raw_fd().map(|fd| unsafe { libc::tcgetpgrp(fd) });
    let shell = child.process_id().and_then(|pid| i32::try_from(pid).ok());
    for group in [foreground, shell].into_iter().flatten() {
        // Only terminal-owned process groups; never signal our own group.
        if group > 1 && group != unsafe { libc::getpgrp() } {
            unsafe {
                libc::killpg(group, libc::SIGHUP);
                libc::killpg(group, libc::SIGKILL);
            }
        }
    }
    let _ = child.kill();
}

/// Resolve the actual xterm geometry before a local shell prints its first
/// prompt. zsh's inverse-video `%` end-of-line marker is cleared using the PTY
/// width it sees at that moment; starting at the fallback width and resizing a
/// frame later can leave that marker visible in the scrollback.
fn wait_for_initial_local_resize(
    mut size: TerminalSize,
    rx: &mut mpsc::Receiver<SessionCommand>,
) -> Option<(TerminalSize, Vec<(String, bool)>)> {
    let started = Instant::now();
    let mut pending_input = Vec::new();

    loop {
        match rx.try_recv() {
            Ok(SessionCommand::Resize(next_size)) => {
                size = next_size;
                break;
            }
            Ok(SessionCommand::Input { data, interactive }) => {
                pending_input.push((data, interactive))
            }
            Ok(SessionCommand::ZmodemResponse { .. })
            | Ok(SessionCommand::ZmodemConflictResponse { .. })
            | Ok(SessionCommand::CancelZmodem { .. }) => {}
            Ok(SessionCommand::Close { .. } | SessionCommand::CancelReconnect) => return None,
            Err(mpsc::error::TryRecvError::Disconnected) => return None,
            Err(mpsc::error::TryRecvError::Empty)
                if started.elapsed() >= LOCAL_INITIAL_RESIZE_WAIT =>
            {
                break;
            }
            Err(mpsc::error::TryRecvError::Empty) => thread::sleep(LOCAL_INITIAL_RESIZE_POLL),
        }
    }

    Some((size, pending_input))
}

pub(crate) async fn connect_ssh_with_client(
    config: Arc<client::Config>,
    profile: &SshProfile,
    client: SshClient,
) -> AppResult<client::Handle<SshClient>> {
    let stream = if let Some(proxy) = &profile.proxy {
        let mut stream = super::tcp_connect::connect(&proxy.host, proxy.port)
            .await
            .map_err(proxy_error)?;
        stream.set_nodelay(true).map_err(proxy_error)?;
        negotiate_proxy(
            &mut stream,
            proxy,
            (&profile.host, profile.port),
            Duration::from_secs(10),
        )
        .await?;
        stream
    } else {
        let stream = super::tcp_connect::connect(&profile.host, profile.port)
            .await
            .map_err(ssh_error)?;
        if config.nodelay {
            // Match russh's best-effort socket option on direct connections.
            let _ = stream.set_nodelay(true);
        }
        stream
    };
    client::connect_stream(config, stream, client)
        .await
        .map_err(ssh_error)
}

async fn negotiate_proxy(
    stream: &mut TcpStream,
    proxy: &SshProxy,
    (host, port): (&str, u16),
    limit: Duration,
) -> AppResult<()> {
    tokio::time::timeout(limit, async {
        match proxy.proxy_type.as_str() {
            "socks5" => establish_socks5_tunnel(stream, proxy, host, port).await,
            "http" => establish_http_tunnel(stream, proxy, host, port).await,
            _ => Err(AppError::new("proxy_error", "不支持的代理类型。")),
        }
    })
    .await
    .map_err(|_| AppError::new("proxy_error", "代理协商超时，请检查代理连接。"))?
}

async fn pipe_forwarded_channel(
    channel: russh::Channel<client::Msg>,
    target: RemoteForwardTarget,
) -> std::io::Result<()> {
    let mut outbound = TcpStream::connect((target.local_host.as_str(), target.local_port)).await?;
    let mut stream = channel.into_stream();
    tokio::io::copy_bidirectional(&mut stream, &mut outbound).await?;
    Ok(())
}

async fn establish_socks5_tunnel(
    stream: &mut TcpStream,
    proxy: &SshProxy,
    host: &str,
    port: u16,
) -> AppResult<()> {
    let needs_auth = proxy.username.is_some() || proxy.password.is_some();
    stream
        .write_all(if needs_auth {
            &[5, 2, 0, 2]
        } else {
            &[5, 1, 0]
        })
        .await
        .map_err(proxy_error)?;
    let mut response = [0_u8; 2];
    stream
        .read_exact(&mut response)
        .await
        .map_err(proxy_error)?;
    if response[0] != 5 || response[1] == 0xFF {
        return Err(AppError::new("proxy_error", "SOCKS5 代理拒绝认证方式。"));
    }
    if response[1] == 2 {
        let username = proxy.username.as_deref().unwrap_or_default().as_bytes();
        let password = proxy.password.as_deref().unwrap_or_default().as_bytes();
        if username.len() > 255 || password.len() > 255 {
            return Err(AppError::new(
                "proxy_error",
                "SOCKS5 代理用户名或密码过长。",
            ));
        }
        let mut auth = vec![1, username.len() as u8];
        auth.extend_from_slice(username);
        auth.push(password.len() as u8);
        auth.extend_from_slice(password);
        stream.write_all(&auth).await.map_err(proxy_error)?;
        stream
            .read_exact(&mut response)
            .await
            .map_err(proxy_error)?;
        if response != [1, 0] {
            return Err(AppError::new("proxy_error", "SOCKS5 代理认证失败。"));
        }
    } else if response[1] != 0 {
        return Err(AppError::new(
            "proxy_error",
            "SOCKS5 代理使用了不支持的认证方式。",
        ));
    }
    let host_bytes = host.as_bytes();
    if host_bytes.len() > 255 {
        return Err(AppError::new("proxy_error", "目标主机名过长。"));
    }
    let mut request = vec![5, 1, 0, 3, host_bytes.len() as u8];
    request.extend_from_slice(host_bytes);
    request.extend_from_slice(&port.to_be_bytes());
    stream.write_all(&request).await.map_err(proxy_error)?;
    stream
        .read_exact(&mut response)
        .await
        .map_err(proxy_error)?;
    if response[0] != 5 || response[1] != 0 {
        return Err(AppError::new(
            "proxy_error",
            format!("SOCKS5 连接目标失败（错误码 {}）。", response[1]),
        ));
    }
    let mut address_header = [0_u8; 2]; // reserved byte, followed by address type
    stream
        .read_exact(&mut address_header)
        .await
        .map_err(proxy_error)?;
    if address_header[0] != 0 {
        return Err(AppError::new("proxy_error", "SOCKS5 响应无效。"));
    }
    let address_length = match address_header[1] {
        1 => 4,
        3 => {
            let mut length = [0_u8; 1];
            stream.read_exact(&mut length).await.map_err(proxy_error)?;
            usize::from(length[0])
        }
        4 => 16,
        _ => return Err(AppError::new("proxy_error", "SOCKS5 响应无效。")),
    };
    let mut discard = vec![0_u8; address_length + 2];
    stream.read_exact(&mut discard).await.map_err(proxy_error)?;
    Ok(())
}

async fn establish_http_tunnel(
    stream: &mut TcpStream,
    proxy: &SshProxy,
    host: &str,
    port: u16,
) -> AppResult<()> {
    let authority = format!("{host}:{port}");
    let authorization = match (&proxy.username, &proxy.password) {
        (Some(username), password) => format!(
            "Proxy-Authorization: Basic {}\r\n",
            BASE64.encode(format!(
                "{}:{}",
                username,
                password.as_deref().unwrap_or_default()
            ))
        ),
        _ => String::new(),
    };
    stream
        .write_all(
            format!(
                "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\nProxy-Connection: Keep-Alive\r\n{authorization}\r\n"
            )
            .as_bytes(),
        )
        .await
        .map_err(proxy_error)?;
    let mut headers = Vec::new();
    while headers.len() < 16 * 1024 {
        let byte = stream.read_u8().await.map_err(proxy_error)?;
        headers.push(byte);
        if headers.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    let response = String::from_utf8_lossy(&headers);
    if !response.starts_with("HTTP/1.1 200") && !response.starts_with("HTTP/1.0 200") {
        return Err(AppError::new(
            "proxy_error",
            format!(
                "HTTP 代理连接失败：{}",
                response.lines().next().unwrap_or("无响应")
            ),
        ));
    }
    Ok(())
}

pub async fn authenticate<H: client::Handler>(
    handle: &mut client::Handle<H>,
    profile: &SshProfile,
    auth_prompts: &SshAuthPromptManager,
) -> AppResult<()> {
    let result = match &profile.auth_method {
        AuthMethod::Password { secret_ref } => {
            let password = secret_ref.as_deref().ok_or_else(|| {
                AppError::new("auth_error", "Password is required for this SSH profile.")
            })?;
            handle
                .authenticate_password(profile.username.clone(), password.to_string())
                .await
                .map_err(ssh_error)?
        }
        AuthMethod::PrivateKey {
            key_data,
            passphrase_ref,
            ..
        } => {
            let key_data = key_data.as_deref().ok_or_else(|| {
                AppError::new(
                    "auth_error",
                    "This SSH profile does not have an uploaded key.",
                )
            })?;
            let key_pair =
                decode_secret_key(key_data, passphrase_ref.as_deref()).map_err(ssh_error)?;
            let key = PrivateKeyWithHashAlg::new(
                Arc::new(key_pair),
                handle
                    .best_supported_rsa_hash()
                    .await
                    .map_err(ssh_error)?
                    .flatten(),
            );
            handle
                .authenticate_publickey(profile.username.clone(), key)
                .await
                .map_err(ssh_error)?
        }
    };

    match result {
        AuthResult::Success => Ok(()),
        AuthResult::Failure {
            remaining_methods, ..
        } if remaining_methods.contains(&MethodKind::KeyboardInteractive) => {
            authenticate_keyboard_interactive(handle, profile, auth_prompts).await
        }
        AuthResult::Failure { .. } => {
            Err(AppError::new("auth_error", "SSH authentication failed."))
        }
    }
}

async fn authenticate_keyboard_interactive<H: client::Handler>(
    handle: &mut client::Handle<H>,
    profile: &SshProfile,
    auth_prompts: &SshAuthPromptManager,
) -> AppResult<()> {
    // Servers may reject an OTP with an authentication failure, then invite a
    // new keyboard-interactive attempt. Give the user a bounded number of
    // complete attempts instead of treating the first mistyped code as a
    // terminal connection failure.
    let mut response = handle
        .authenticate_keyboard_interactive_start(profile.username.clone(), None::<String>)
        .await
        .map_err(ssh_error)?;
    let mut failed_code_attempts = 0;
    let mut retry_message = None;

    for _ in 0..MAX_KEYBOARD_INTERACTIVE_CHALLENGE_ROUNDS {
        match response {
            KeyboardInteractiveAuthResponse::Success => return Ok(()),
            KeyboardInteractiveAuthResponse::Failure {
                remaining_methods, ..
            } if remaining_methods.contains(&MethodKind::KeyboardInteractive) => {
                failed_code_attempts += 1;
                if let Some(remaining_attempts) = remaining_otp_attempts(failed_code_attempts) {
                    retry_message = Some(format!(
                        "验证码不正确，请重新输入。还可尝试 {remaining_attempts} 次。"
                    ));
                    response = handle
                        .authenticate_keyboard_interactive_start(
                            profile.username.clone(),
                            None::<String>,
                        )
                        .await
                        .map_err(ssh_error)?;
                } else {
                    return Err(AppError::new(
                        "auth_error",
                        "SSH 多因子认证连续失败 3 次，连接已结束。",
                    ));
                }
            }
            KeyboardInteractiveAuthResponse::Failure { .. } => {
                return Err(AppError::new(
                    "auth_error",
                    "SSH 多因子认证失败，请检查验证码后重试。",
                ));
            }
            KeyboardInteractiveAuthResponse::InfoRequest {
                name,
                instructions,
                prompts,
            } => {
                let answers = if prompts.is_empty() {
                    Vec::new()
                } else {
                    tokio::select! {
                        // A challenge belongs to this exact transport. Stop
                        // waiting as soon as it closes, so a reconnect cannot
                        // leave a stale dialog in front of the new challenge.
                        _ = &mut *handle => {
                            return Err(AppError::new(
                                "auth_connection_closed",
                                "SSH 连接已在等待验证码时断开。",
                            ));
                        }
                        answers = auth_prompts.request(
                            profile,
                            name,
                            instructions,
                            retry_message.take(),
                            prompts
                                .into_iter()
                                .map(|prompt| SshAuthPrompt {
                                    prompt: prompt.prompt,
                                    echo: prompt.echo,
                                })
                                .collect(),
                        ) => answers?,
                    }
                };
                response = handle
                    .authenticate_keyboard_interactive_respond(answers)
                    .await
                    .map_err(ssh_error)?;
            }
        }
    }

    Err(AppError::new(
        "auth_error",
        "SSH 服务器请求了过多轮多因子认证。",
    ))
}

fn remaining_otp_attempts(failed_attempts: usize) -> Option<usize> {
    MAX_OTP_ATTEMPTS
        .checked_sub(failed_attempts)
        .filter(|remaining| *remaining > 0)
}

#[derive(Default)]
struct PendingOutput {
    text: String,
    last_flush: Option<Instant>,
    finished: bool,
}

impl PendingOutput {
    /// Buffer a chunk and report whether it should go out now: either the burst
    /// is already large enough to stop growing the buffer, or the coalescing
    /// window has elapsed (which includes the first chunk after an idle gap, so
    /// interactive echo is never held back).
    fn push(&mut self, text: &str) -> bool {
        if self.finished {
            return false;
        }
        self.text.push_str(text);
        self.text.len() >= OUTPUT_FLUSH_BYTES
            || self
                .last_flush
                .is_none_or(|last| last.elapsed() >= OUTPUT_FLUSH_INTERVAL)
    }

    fn flush_wait(&self) -> Option<Duration> {
        if self.text.is_empty() {
            return None;
        }
        Some(self.last_flush.map_or(Duration::ZERO, |last| {
            OUTPUT_FLUSH_INTERVAL.saturating_sub(last.elapsed())
        }))
    }

    fn take(&mut self) -> Option<String> {
        if self.text.is_empty() {
            return None;
        }
        self.last_flush = Some(Instant::now());
        Some(std::mem::take(&mut self.text))
    }
}

/// Coalesces terminal output so a burst of small SSH packets turns into a few
/// larger events instead of one IPC round trip per packet.
///
/// The first chunk after an idle gap is emitted straight away, so interactive
/// echo is never delayed; chunks that arrive while the window is still open are
/// accumulated until the window closes or the buffer passes the size threshold.
/// The retained snapshot is written from the same flush, so `read_terminal` and
/// the frontend always observe the identical byte stream.
///
// Leave old alternate buffers and partial controls, reset modes and margins,
// then clear only the visible screen. Existing scrollback remains available.
const TERMINAL_CONNECTION_SCREEN: &str = "\x18\x1b[?1049l\x1b[!p\x1b[?7h\x1b[H\x1b[2J";

/// Cloning shares the buffer: the reader and its owner can both force a flush.
#[derive(Clone)]
struct OutputSink {
    session_id: String,
    output: Arc<Mutex<RetainedOutput>>,
    output_changed: Option<Arc<Notify>>,
    pending: Arc<Mutex<PendingOutput>>,
    delivery: Arc<Mutex<OutputDelivery>>,
}

impl OutputSink {
    fn new(app_handle: AppHandle, session_id: String, output: Arc<Mutex<RetainedOutput>>) -> Self {
        let output_changed = app_handle
            .try_state::<crate::app::AppState>()
            .and_then(|state| state.sessions.output_signal(&session_id).ok());
        let delivery = app_handle
            .try_state::<crate::app::AppState>()
            .and_then(|state| state.sessions.output_delivery(&session_id))
            .unwrap_or_default();
        Self {
            session_id,
            output,
            output_changed,
            delivery,
            pending: Arc::new(Mutex::new(PendingOutput::default())),
        }
    }

    /// Buffer a decoded chunk, emitting immediately when the burst is already
    /// large or the coalescing window has elapsed.
    fn push(&self, text: &str) {
        self.push_with_waker(text, None);
    }

    fn run_local_flusher(&self, running: &AtomicBool) {
        while running.load(Ordering::Acquire) {
            match self.flush_wait() {
                None => thread::park(),
                Some(wait) if wait.is_zero() => self.flush(),
                Some(wait) => thread::park_timeout(wait),
            }
        }
    }

    fn push_with_waker(&self, text: &str, waker: Option<&thread::Thread>) {
        if text.is_empty() {
            return;
        }
        if let Ok(mut pending) = self.pending.lock() {
            let was_empty = pending.text.is_empty();
            if pending.push(text) {
                self.emit_pending(&mut pending);
            } else if was_empty
                && !pending.text.is_empty()
                && let Some(thread) = waker
            {
                thread.unpark();
            }
        }
    }

    fn flush_wait(&self) -> Option<Duration> {
        self.pending.lock().ok()?.flush_wait()
    }

    /// Emit everything buffered so far as a single event.
    fn flush(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            self.emit_pending(&mut pending);
        }
    }

    fn finish(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.finished = true;
            self.emit_pending(&mut pending);
        }
    }

    fn emit_pending(&self, pending: &mut PendingOutput) {
        let Some(text) = pending.take() else {
            return;
        };
        // Snapshot/registration and status sends use these same locks. Keep
        // delivery locked until IPC send so lifecycle cannot overtake output.
        let Ok(mut output) = self.output.lock() else {
            return;
        };
        let Ok(mut delivery) = self.delivery.lock() else {
            return;
        };
        output.append(&text);
        drop(output);
        if let Some(signal) = &self.output_changed {
            signal.notify_waiters();
        }
        #[cfg(debug_assertions)]
        output_metrics::record(text.len());
        delivery.publish(&self.session_id, &text);
    }
}

/// Debug-only event-rate counter for the terminal output path. It exists so the
/// coalescing above can be measured against a recorded baseline; release builds
/// do not compile it in.
#[cfg(debug_assertions)]
mod output_metrics {
    use std::sync::{
        Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    };
    use std::time::{Duration, Instant};

    static EVENTS: AtomicU64 = AtomicU64::new(0);
    static BYTES: AtomicU64 = AtomicU64::new(0);
    static WINDOW_START: OnceLock<Mutex<Instant>> = OnceLock::new();

    pub fn record(len: usize) {
        EVENTS.fetch_add(1, Ordering::Relaxed);
        BYTES.fetch_add(len as u64, Ordering::Relaxed);

        let Ok(mut window_start) = WINDOW_START
            .get_or_init(|| Mutex::new(Instant::now()))
            .lock()
        else {
            return;
        };
        if window_start.elapsed() < Duration::from_secs(1) {
            return;
        }
        *window_start = Instant::now();

        let events = EVENTS.swap(0, Ordering::Relaxed);
        let bytes = BYTES.swap(0, Ordering::Relaxed);
        if let Some(average) = bytes.checked_div(events) {
            eprintln!(
                "[terminal-output] {events} events/s, {bytes} bytes/s, {average} bytes/event"
            );
        }
    }
}

fn emit_status(
    app_handle: &AppHandle,
    session_id: &str,
    status: SessionStatus,
    message: Option<String>,
) {
    publish_status(
        app_handle,
        TerminalStatusEvent {
            session_id: session_id.to_string(),
            status,
            message,
            failure: None,
        },
    );
}

fn ssh_session_failure(error: &AppError) -> SshSessionFailure {
    use SshSessionFailureCode::*;
    let message = error.message.to_ascii_lowercase();
    let (code, summary) = match error.code.as_str() {
        "session_cleanup_failed" => (Session, error.message.as_str()),
        "auth_error" => (
            Authentication,
            "SSH 认证失败，请检查用户名、凭据和服务器允许的认证方式。",
        ),
        "ssh_channel_open_rejected" | "ssh_channel_limit" => (
            Session,
            "服务器拒绝新的终端通道，可能已达到会话数量限制，请关闭部分会话后重试。",
        ),
        "proxy_error" => (Proxy, "无法通过代理连接 SSH，请检查代理地址、端口及认证。"),
        _ if message.contains("connection refused") => (
            ConnectionRefused,
            "SSH 端口拒绝连接，请确认端口和服务器的 SSH 服务。",
        ),
        _ if message.contains("timed out") || message.contains("timeout") => {
            (Timeout, "SSH 连接超时，请检查网络、VPN 和服务器防火墙。")
        }
        _ if message.contains("unknown server key") || message.contains("host key changed") => {
            (HostIdentity, "服务器身份未通过验证，请核对主机密钥提示。")
        }
        _ if error.message.contains("(os error 65)") && cfg!(target_os = "macos") => (
            Session,
            "无法到达 SSH 主机，请检查网络、VPN 和 Duo SSH 的本地网络权限。",
        ),
        _ => (Session, "无法建立 SSH 会话，请检查连接地址和网络后重试。"),
    };
    SshSessionFailure {
        code,
        summary: summary.into(),
    }
}

fn publish_status(app_handle: &AppHandle, event: TerminalStatusEvent) {
    if !matches!(
        event.status,
        SessionStatus::Connected | SessionStatus::Connecting
    ) && let Some(attention) =
        app_handle.try_state::<crate::terminal::attention::AgentAttention>()
    {
        attention.invalidate(&event.session_id);
    }
    if app_handle
        .try_state::<crate::app::AppState>()
        .is_some_and(|state| state.sessions.update_status(&event))
    {
        return;
    }
    // Kept for non-renderer observers. Workbenches receive status only through
    // their ordered subscription, alongside their PTY output.
    let _ = app_handle.emit(TERMINAL_STATUS_EVENT, event);
}

fn is_background(app: AppHandle, id: &str) -> bool {
    app.try_state::<crate::app::AppState>()
        .is_some_and(|state| state.sessions.is_background(id))
}

/// Finder/LaunchServices do not inherit a terminal's locale. A byte-oriented
/// zsh miscounts Unicode prompts and moves the cursor incorrectly on backspace.
/// Set defaults on this child only; explicit locale choices remain authoritative.
#[cfg(any(target_os = "macos", test))]
fn configure_macos_local_environment(command: &mut CommandBuilder) {
    let has_locale = ["LC_ALL", "LC_CTYPE", "LANG"].iter().any(|key| {
        command
            .get_env(key)
            .is_some_and(|value| !value.to_string_lossy().trim().is_empty())
    });
    if !has_locale {
        command.env("LANG", "en_US.UTF-8");
        command.env("LC_CTYPE", "en_US.UTF-8");
    }
    if command
        .get_env("TERM")
        .is_none_or(|value| value.is_empty() || value == "dumb")
    {
        command.env("TERM", "xterm-256color");
    }
}

struct LocalShell {
    program: String,
    args: Vec<String>,
}

fn default_shell() -> LocalShell {
    if cfg!(windows) {
        windows_shell(env::var("DSHELL").ok(), env::var("COMSPEC").ok())
    } else {
        let program = env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
        LocalShell {
            args: login_shell_args(&program),
            program,
        }
    }
}

/// CMD uses the same .cmd tool entry points as an external Command Prompt,
/// without changing PowerShell's script execution policy. Explicit overrides
/// remain single executable paths; spawning errors are handled by the caller.
fn windows_shell(dshell: Option<String>, comspec: Option<String>) -> LocalShell {
    let program = dshell
        .filter(|value| !value.trim().is_empty())
        .or_else(|| comspec.filter(|value| !value.trim().is_empty()))
        .unwrap_or_else(|| "cmd.exe".to_string());
    // Recognize Windows paths on Unix too, so the selection can be tested on
    // every development platform without mutating process-wide environment.
    let name = program.rsplit(['\\', '/']).next().unwrap_or_default();
    let args = match name.to_ascii_lowercase().as_str() {
        "powershell" | "powershell.exe" | "pwsh" | "pwsh.exe" => {
            vec!["-NoLogo".to_string()]
        }
        _ => Vec::new(),
    };
    LocalShell { program, args }
}

/// GUI applications on macOS and Linux generally start with a minimal PATH.
/// Starting a common interactive shell as a login shell makes it load the same
/// system environment as Terminal.app and other terminal emulators. In
/// particular, this lets `.zshrc` safely invoke tools installed by Homebrew.
/// Unknown shells keep their default invocation to avoid passing an unsupported
/// `-l` flag.
fn login_shell_args(program: &str) -> Vec<String> {
    let shell_path = PathBuf::from(program);
    let shell_name = shell_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();

    match shell_name {
        "bash" | "fish" | "ksh" | "mksh" | "zsh" => vec!["-l".to_string()],
        _ => Vec::new(),
    }
}

fn local_shell_title() -> String {
    if cfg!(windows) {
        "本地终端".to_string()
    } else {
        env::var("SHELL")
            .ok()
            .and_then(|shell| {
                PathBuf::from(shell)
                    .file_name()
                    .map(|name| name.to_string_lossy().to_string())
            })
            .unwrap_or_else(|| "本地终端".to_string())
    }
}

fn pty_size(size: &TerminalSize) -> PtySize {
    PtySize {
        rows: size.rows,
        cols: size.cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// Preserve xterm input exactly. The requested SSH PTY enables ICRNL so normal
/// shells receive Enter as a line feed, while full-screen TUI programs running
/// in raw mode (such as `pi /login`) retain the carriage return they use to
/// confirm a selected option.
fn normalize_input(data: &str) -> Vec<u8> {
    data.as_bytes().to_vec()
}

#[derive(Default)]
struct ShellExitIntent {
    pending_command: String,
    requested_at: Option<Instant>,
}

impl ShellExitIntent {
    fn observe(&mut self, data: &str, interactive: bool) {
        if !interactive {
            *self = Self::default();
            return;
        }
        self.requested_at =
            input_requests_clean_exit(&mut self.pending_command, data).then(Instant::now);
    }

    fn is_recent(&self) -> bool {
        // A nested shell can accept exit and return to its parent. Do not
        // carry that intent forward to a later, unrelated channel close.
        self.requested_at
            .is_some_and(|time| time.elapsed() < Duration::from_secs(5))
    }
}

/// Detect an intentional interactive-shell exit before the SSH channel closes.
/// PTY shells are not required to send `ExitStatus` (some servers only send
/// EOF/Close), so relying on the channel message alone can incorrectly enter
/// the network reconnect path after the user types `exit` or `logout`.
fn input_requests_clean_exit(pending_command: &mut String, data: &str) -> bool {
    let mut clean_exit = false;
    for character in data.chars() {
        match character {
            '\r' | '\n' => {
                let command = pending_command.trim();
                let command_name = command.split_whitespace().next().unwrap_or_default();
                if matches!(command_name, "exit" | "logout") {
                    clean_exit = true;
                }
                pending_command.clear();
            }
            '\u{8}' | '\u{7f}' => {
                pending_command.pop();
            }
            '\u{4}' if pending_command.trim().is_empty() => {
                clean_exit = true;
            }
            character if character.is_control() => {
                // Ignore other control keys (Ctrl-C, arrows, function keys)
                // rather than treating their escape sequences as shell text.
                pending_command.clear();
            }
            character => {
                pending_command.push(character);
                if pending_command.len() > 256 {
                    pending_command.clear();
                }
            }
        }
    }
    clean_exit
}

/// Decode a stream of PTY bytes into UTF-8 text while tolerating multi-byte
/// characters (e.g. CJK) that are split across packet boundaries. Any trailing
/// incomplete sequence is held in `carry` until the next chunk arrives;
/// genuinely invalid bytes are replaced so the stream never stalls.
fn decode_with_carry(carry: &mut Vec<u8>, incoming: &[u8]) -> String {
    carry.extend_from_slice(incoming);
    let mut out = String::new();
    loop {
        match std::str::from_utf8(carry) {
            Ok(text) => {
                out.push_str(text);
                carry.clear();
                break;
            }
            Err(error) => {
                let valid = error.valid_up_to();
                if valid > 0 {
                    out.push_str(std::str::from_utf8(&carry[..valid]).unwrap_or_default());
                    carry.drain(..valid);
                    continue;
                }
                match error.error_len() {
                    Some(invalid_len) => {
                        out.push('\u{FFFD}');
                        carry.drain(..invalid_len);
                        continue;
                    }
                    None => break,
                }
            }
        }
    }
    out
}

fn terminal_modes() -> &'static [(Pty, u32)] {
    &[
        (Pty::VINTR, 3),
        (Pty::VQUIT, 28),
        (Pty::VERASE, 127),
        (Pty::VKILL, 21),
        (Pty::VEOF, 4),
        (Pty::VSTART, 17),
        (Pty::VSTOP, 19),
        (Pty::VSUSP, 26),
        (Pty::ICRNL, 1),
        (Pty::IXON, 1),
        (Pty::ISIG, 1),
        (Pty::ICANON, 1),
        (Pty::ECHO, 1),
        (Pty::ECHOE, 1),
        (Pty::ECHOK, 1),
        (Pty::IEXTEN, 1),
        (Pty::OPOST, 1),
        (Pty::ONLCR, 1),
        (Pty::CS8, 1),
        (Pty::TTY_OP_ISPEED, 38400),
        (Pty::TTY_OP_OSPEED, 38400),
    ]
}

fn create_session_id() -> String {
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis());
    format!("session-{millis}-{id}")
}

pub fn ssh_error(error: impl std::fmt::Display) -> AppError {
    AppError::new(
        "ssh_error",
        crate::error::network_error_message(error.to_string()),
    )
}

fn proxy_error(error: impl std::fmt::Display) -> AppError {
    AppError::new("proxy_error", error.to_string())
}

fn local_terminal_error(error: impl std::fmt::Display) -> AppError {
    AppError::new("local_terminal_error", error.to_string())
}

fn check_shell_integration_handle(handle: &SessionHandle) -> AppResult<()> {
    if !matches!(handle.status, SessionStatus::Connected)
        || !matches!(handle.kind, TerminalSessionKind::Ssh)
        || handle.hidden()
        || crate::jumpserver::is_target(&handle.profile_id)
        || handle.closed.borrow().is_some()
    {
        return Err(AppError::new(
            "shell_integration_session",
            "请在已连接的普通 SSH 终端中启用命令识别。",
        ));
    }
    Ok(())
}

fn queue_session_input(
    handle: &mut SessionHandle,
    data: String,
    interactive: bool,
) -> AppResult<()> {
    if handle.closed.borrow().is_some() {
        return Err(AppError::new(
            "session_closed",
            "终端已关闭，请重新读取活动会话。",
        ));
    }
    handle
        .tx
        .try_send(SessionCommand::Input { data, interactive })
        .map_err(|_| AppError::new("session_send_error", "无法向终端发送输入，请稍后重试。"))?;
    handle.input_revision = handle.input_revision.wrapping_add(1);
    Ok(())
}

fn queue_approved_input(
    handle: &mut SessionHandle,
    snapshot: &TerminalInputSnapshot,
    data: String,
    on_queued: impl FnOnce(),
) -> AppResult<()> {
    let output = handle.output.clone();
    let current = output.lock().map_err(lock_error)?;
    if handle.input_revision != snapshot.input_revision
        || current.revision() != snapshot.output_revision
        || !current.matches(&snapshot.output)
    {
        return Err(AppError::new(
            "terminal_changed",
            "确认期间终端已有新输入或输出，未发送内容。请重新读取终端并确认。",
        ));
    }
    queue_session_input(handle, data, false)?;
    // Announce input while holding the output lock, so resulting PTY output
    // cannot overtake the observer event in the UI's command/asset trackers.
    on_queued();
    Ok(())
}

fn lock_error(error: impl std::fmt::Display) -> AppError {
    AppError::new("state_lock_error", error.to_string())
}

#[cfg(test)]
impl SshClient {
    pub(crate) fn test_pinned(key: russh::keys::PublicKey) -> Self {
        Self {
            verifier: SshIdentity::Pinned(key),
            host: "synthetic-loopback".into(),
            port: 0,
            remote_forwards: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    #[tokio::test]
    async fn silent_proxy_negotiation_times_out() {
        use tokio::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        for kind in ["http", "socks5"] {
            let proxy = super::SshProxy {
                proxy_type: kind.into(),
                host: "127.0.0.1".into(),
                port,
                username: None,
                password: None,
            };
            let mut stream = crate::ssh::tcp_connect::connect(&proxy.host, port)
                .await
                .unwrap();
            let _peer = listener.accept().await.unwrap();
            let error = super::negotiate_proxy(
                &mut stream,
                &proxy,
                ("example.test", 22),
                std::time::Duration::from_millis(30),
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, "proxy_error");
            assert!(error.message.contains("超时"));
        }
    }

    #[test]
    fn ssh_session_diagnostic_does_not_serialize_raw_error() {
        for (source_code, expected) in [
            ("auth_error", "ssh_authentication"),
            ("proxy_error", "ssh_proxy"),
            ("ssh_error", "ssh_session"),
        ] {
            let error =
                crate::error::AppError::new(source_code, "fixture raw credential and host output");
            let payload = serde_json::to_value(super::ssh_session_failure(&error)).unwrap();
            assert_eq!(payload["code"], expected);
            assert!(!payload.to_string().contains("fixture raw"));
        }
    }

    #[test]
    fn retained_ssh_failure_is_included_in_the_subscription_snapshot() {
        let (mut handle, _rx, _closed) = interactive_test_session();
        handle.failure = Some(super::ssh_session_failure(&crate::error::AppError::new(
            "auth_error",
            "fixture credential",
        )));
        handle.status = crate::models::terminal::SessionStatus::Failed;
        let snapshot = handle
            .subscribe_output(
                "failed-pty",
                "main",
                "subscription",
                tauri::ipc::Channel::new(|_| Ok(())),
                None,
            )
            .unwrap();
        let session = serde_json::to_value(snapshot.session).unwrap();
        assert_eq!(session["failure"]["code"], "ssh_authentication");
        assert!(!session.to_string().contains("fixture credential"));
    }

    use super::{
        ConnOutcome, OUTPUT_FLUSH_BYTES, OUTPUT_FLUSH_INTERVAL, PendingOutput, RemoteForwardTarget,
        SessionCommand, SessionHandle, TerminalInputSnapshot, ZmodemDownloadFile, ZmodemFinishKind,
        ZmodemInputGate, ZmodemPendingConflict, classify_channel_end,
        finish_staged_zmodem_overwrite, input_requests_clean_exit, login_shell_args,
        normalize_input, queue_approved_input, queue_session_input, rearm_zmodem_probes_for_input,
        remaining_otp_attempts, resolve_remote_forward_target, stage_zmodem_overwrite,
        wait_for_initial_local_resize, zmodem_download_file_name, zmodem_stage_path,
    };
    use crate::models::terminal::TerminalSize;
    use crate::ssh::zmodem::{ZmodemDownloadProbe, ZmodemFinishFilter, ZmodemProbe};
    use tokio::io::AsyncWriteExt;
    use zmodem2::{Action, Receiver, Sender};

    #[tokio::test]
    async fn ssh_startup_waits_for_the_view_and_uses_the_latest_size_before_shell() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(4);
        let mut startup = super::SshStartup::new(
            TerminalSize {
                cols: 100,
                rows: 30,
            },
            true,
        );
        let send_fit = async {
            tokio::task::yield_now().await;
            tx.send(SessionCommand::Input {
                data: "pwd\r".into(),
                interactive: true,
            })
            .await
            .unwrap();
            tx.send(SessionCommand::Resize(TerminalSize {
                cols: 120,
                rows: 40,
            }))
            .await
            .unwrap();
            tx.send(SessionCommand::Resize(TerminalSize {
                cols: 140,
                rows: 43,
            }))
            .await
            .unwrap();
        };
        let (prepared, ()) = tokio::join!(startup.prepare_pty(&mut rx, true), send_fit);
        assert!(prepared.unwrap());
        assert_eq!((startup.size.cols, startup.size.rows), (140, 43));
        assert_eq!(startup.input, "pwd\r");
    }

    #[tokio::test]
    async fn ssh_startup_can_close_before_the_view_reports_a_size() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        let mut startup = super::SshStartup::new(
            TerminalSize {
                cols: 100,
                rows: 30,
            },
            true,
        );
        tx.send(SessionCommand::Close {
            cleanup_foreground: false,
        })
        .await
        .unwrap();
        assert!(!startup.prepare_pty(&mut rx, true).await.unwrap());
    }

    #[tokio::test]
    async fn terminal_close_reports_cleanup_failure_before_dismissal() {
        let (handle, mut rx, closed) = interactive_test_session();
        let worker = async {
            assert!(matches!(
                rx.recv().await,
                Some(SessionCommand::Close {
                    cleanup_foreground: false
                })
            ));
            closed.send(Some(Err("unconfirmed".into()))).unwrap();
        };
        let (result, ()) = tokio::join!(super::stop_session_worker(&handle, false), worker);
        assert_eq!(result.unwrap_err().code, "session_cleanup_failed");
        super::stop_session_worker(&handle, false).await.unwrap();
    }

    #[tokio::test]
    async fn ssh_tab_detaches_before_ack_and_stays_removed_on_cleanup_failure() {
        let (handle, mut rx, closed) = interactive_test_session();
        let (other, mut other_rx, _other_closed) = interactive_test_session();
        let mut sessions = std::collections::HashMap::from([
            ("tab".to_string(), handle),
            ("other".to_string(), other),
        ]);
        let cleanup = super::take_ssh_tab(&mut sessions, "tab", true).unwrap();
        assert!(!sessions.contains_key("tab"));
        assert!(super::take_ssh_tab(&mut sessions, "tab", true).is_none());
        let worker = async {
            assert!(matches!(
                rx.recv().await,
                Some(SessionCommand::Close {
                    cleanup_foreground: true
                })
            ));
            closed.send(Some(Err("unconfirmed".into()))).unwrap();
        };
        tokio::join!(cleanup, worker);
        assert_eq!(sessions.len(), 1);
        assert!(sessions.contains_key("other"));
        assert!(matches!(
            other_rx.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));
    }

    #[test]
    fn ssh_tab_detach_does_not_bypass_local_close() {
        let (mut handle, _rx, _closed) = interactive_test_session();
        handle.kind = crate::models::terminal::TerminalSessionKind::Local;
        let mut sessions = std::collections::HashMap::from([("local".to_string(), handle)]);
        assert!(super::take_ssh_tab(&mut sessions, "local", true).is_none());
        assert!(sessions.contains_key("local"));
    }

    #[tokio::test]
    async fn terminal_close_needs_peer_response_after_output() {
        use super::{ShellChannelEnd::*, SshReadEvent};
        for (end, expected) in [
            (Close, true),
            (ExitSignal, true),
            (ExitStatus, true),
            (TransportLost, false),
        ] {
            let (tx, mut rx) = tokio::sync::mpsc::channel(2);
            tx.send(SshReadEvent::Data(vec![1])).await.unwrap();
            tx.send(SshReadEvent::End(end)).await.unwrap();
            assert_eq!(super::wait_for_peer_end(&mut rx).await, expected);
        }
    }

    fn interactive_test_session() -> (
        SessionHandle,
        tokio::sync::mpsc::Receiver<SessionCommand>,
        tokio::sync::watch::Sender<super::WorkerCompletion>,
    ) {
        let (tx, rx) = tokio::sync::mpsc::channel(4);
        let (closed_tx, closed) = tokio::sync::watch::channel(None);
        let initial_output = "Welcome to JumpServer\nOpt> ";
        let mut initial_delivery = super::OutputDelivery::default();
        initial_delivery.record(initial_output.len());
        (
            SessionHandle {
                kind: crate::models::terminal::TerminalSessionKind::Ssh,
                profile_id: "gateway".into(),
                title: "JumpServer".into(),
                tx,
                closed,
                closing: false,
                output: Arc::new(Mutex::new(initial_output.into())),
                output_changed: Arc::new(tokio::sync::Notify::new()),
                output_delivery: Arc::new(Mutex::new(initial_delivery)),
                input_revision: 0,
                status: crate::models::terminal::SessionStatus::Connected,
                failure: None,
                background: None,
            },
            rx,
            closed_tx,
        )
    }

    #[test]
    fn shell_integration_rejects_non_live_or_private_shells_and_stale_confirmation() {
        use crate::models::terminal::{SessionStatus, ShellIntegrationShell, TerminalSessionKind};
        let (mut handle, mut rx, closed) = interactive_test_session();
        assert!(super::check_shell_integration_handle(&handle).is_ok());
        for status in [
            SessionStatus::Reconnecting,
            SessionStatus::Disconnected,
            SessionStatus::Exited,
        ] {
            handle.status = status;
            assert!(super::check_shell_integration_handle(&handle).is_err());
        }
        handle.status = SessionStatus::Connected;
        handle.kind = TerminalSessionKind::Local;
        assert!(super::check_shell_integration_handle(&handle).is_err());
        handle.kind = TerminalSessionKind::Ssh;
        let snapshot = input_snapshot(&handle);
        let input = super::super::shell_integration::command(&ShellIntegrationShell::Bash);
        queue_session_input(&mut handle, "user input".into(), true).unwrap();
        rx.try_recv().unwrap();
        assert!(
            queue_approved_input(&mut handle, &snapshot, input.clone(), || panic!(
                "expired approval must not notify"
            ))
            .is_err()
        );
        assert!(rx.try_recv().is_err());
        let snapshot = input_snapshot(&handle);
        queue_approved_input(&mut handle, &snapshot, input, || {}).unwrap();
        assert!(matches!(
            rx.try_recv().unwrap(),
            SessionCommand::Input {
                interactive: false,
                ..
            }
        ));
        closed.send(Some(Ok(()))).unwrap();
        assert!(super::check_shell_integration_handle(&handle).is_err());
        let (private, _rx, _closed) = background_test_session();
        assert!(super::check_shell_integration_handle(&private).is_err());
    }

    fn input_snapshot(handle: &SessionHandle) -> TerminalInputSnapshot {
        let output = handle.output.lock().unwrap();
        TerminalInputSnapshot {
            output: output.snapshot(),
            output_revision: output.revision(),
            input_revision: handle.input_revision,
        }
    }

    fn background_test_session() -> (
        SessionHandle,
        tokio::sync::mpsc::Receiver<SessionCommand>,
        tokio::sync::watch::Sender<super::WorkerCompletion>,
    ) {
        let (mut handle, rx, closed) = interactive_test_session();
        handle.background = Some(super::BackgroundOwner {
            conversation: "chat-a".into(),
            taken_over: false,
            closing: false,
            touched: std::time::Instant::now(),
        });
        (handle, rx, closed)
    }

    #[test]
    fn subscription_snapshot_output_and_status_use_one_ordered_stream() {
        use crate::models::terminal::{SessionStatus, TerminalStatusEvent};
        let (handle, _rx, _closed) = interactive_test_session();
        *handle.output.lock().unwrap() = Default::default();
        *handle.output_delivery.lock().unwrap() = Default::default();
        let sink = super::OutputSink {
            session_id: "pty".into(),
            output: handle.output.clone(),
            output_changed: None,
            pending: Arc::default(),
            delivery: handle.output_delivery.clone(),
        };
        sink.push("登录😀");
        let events = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
        let capture = events.clone();
        let checkpoint = handle
            .subscribe_output(
                "pty",
                "main",
                "subscription",
                tauri::ipc::Channel::new(move |body| {
                    let tauri::ipc::InvokeResponseBody::Json(json) = body else {
                        panic!("expected typed JSON");
                    };
                    capture
                        .lock()
                        .unwrap()
                        .push(serde_json::from_str(&json).unwrap());
                    Ok(())
                }),
                None,
            )
            .unwrap();
        assert_eq!(checkpoint.data, "登录😀");
        assert_eq!(checkpoint.start_offset, 0);
        assert_eq!(checkpoint.end_offset, 10);
        sink.push(" shell$");
        sink.flush();
        handle
            .output_delivery
            .lock()
            .unwrap()
            .send_status(&TerminalStatusEvent {
                session_id: "pty".into(),
                status: SessionStatus::Disconnected,
                message: None,
                failure: None,
            });
        let received = events.lock().unwrap();
        assert_eq!(received.len(), 2);
        assert_eq!(received[0]["type"], "output");
        assert_eq!(received[0]["startOffset"], checkpoint.end_offset);
        assert_eq!(received[0]["endOffset"], 17);
        assert_eq!(received[0]["data"], " shell$");
        assert_eq!(received[1]["type"], "status");
        assert_eq!(received[1]["status"], "disconnected");
        assert_eq!(received[1]["subscriptionId"], "subscription");
        drop(received);
        handle.output_delivery.lock().unwrap().remove_window("main");
        sink.push("after close");
        sink.finish();
        assert_eq!(events.lock().unwrap().len(), 2);
        assert!(
            handle
                .output
                .lock()
                .unwrap()
                .snapshot()
                .ends_with("after close")
        );
    }

    #[test]
    fn hidden_background_output_cannot_be_subscribed_before_takeover() {
        let (mut handle, _rx, _closed) = background_test_session();
        let subscribe = |handle: &SessionHandle, token: &str| {
            handle.subscribe_output(
                "pty",
                "main",
                token,
                tauri::ipc::Channel::new(|_| Ok(())),
                None,
            )
        };
        assert!(subscribe(&handle, "subscription").is_err());
        handle.take_over("chat-a").unwrap();
        assert!(subscribe(&handle, "subscription").is_ok());
        assert!(subscribe(&handle, "").is_err());
    }

    #[test]
    fn output_overflow_does_not_prevent_interrupt_from_entering_the_pty_input_queue() {
        let (mut handle, mut rx, _closed) = interactive_test_session();
        handle
            .subscribe_output(
                "pty",
                "main",
                "stalled",
                tauri::ipc::Channel::new(|_| Ok(())),
                None,
            )
            .unwrap();
        let sink = super::OutputSink {
            session_id: "pty".into(),
            output: handle.output.clone(),
            output_changed: None,
            pending: Arc::default(),
            delivery: handle.output_delivery.clone(),
        };
        sink.push(&"x".repeat(5 * 1024 * 1024));
        sink.flush();
        queue_session_input(&mut handle, "\x03".into(), true).unwrap();
        assert!(
            matches!(rx.try_recv().unwrap(), SessionCommand::Input { data, interactive:true } if data == "\x03")
        );
    }

    #[test]
    fn failed_checkpoint_resume_keeps_original_subscriber_and_valid_resume_joins_live_output() {
        let (handle, _rx, _closed) = interactive_test_session();
        let sink = super::OutputSink {
            session_id: "pty".into(),
            output: handle.output.clone(),
            output_changed: None,
            pending: Arc::default(),
            delivery: handle.output_delivery.clone(),
        };
        let events = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
        let capture = events.clone();
        let initial = handle
            .subscribe_output(
                "pty",
                "main",
                "original",
                tauri::ipc::Channel::new(move |body| {
                    let tauri::ipc::InvokeResponseBody::Json(json) = body else {
                        panic!("expected typed JSON")
                    };
                    capture
                        .lock()
                        .unwrap()
                        .push(serde_json::from_str(&json).unwrap());
                    Ok(())
                }),
                None,
            )
            .unwrap();
        sink.push(&"x".repeat(crate::ssh::retained_output::RETAINED_OUTPUT_BYTES + 1));
        sink.flush();
        loop {
            let end = events.lock().unwrap().last().unwrap()["endOffset"]
                .as_u64()
                .unwrap();
            handle
                .output_delivery
                .lock()
                .unwrap()
                .acknowledge("pty", "main", "original", end)
                .unwrap();
            if end == handle.output_delivery.lock().unwrap().end_offset() {
                break;
            }
        }
        let error = handle
            .subscribe_output(
                "pty",
                "main",
                "invalid",
                tauri::ipc::Channel::new(|_| Ok(())),
                Some(initial.end_offset),
            )
            .unwrap_err();
        assert_eq!(error.code, "terminal_output_gap");
        sink.push("\x1b[");
        sink.flush();
        let checkpoint = handle.output_delivery.lock().unwrap().end_offset();
        sink.push("?25h中😀");
        sink.flush();
        let resumed = handle
            .subscribe_output(
                "pty",
                "detached-1",
                "resumed",
                tauri::ipc::Channel::new(|_| Ok(())),
                Some(checkpoint),
            )
            .unwrap();
        assert_eq!(resumed.start_offset, checkpoint);
        assert_eq!(resumed.data, "?25h中😀");
        assert_eq!(resumed.end_offset, checkpoint + resumed.data.len() as u64);
        sink.push("still live");
        sink.finish();
        let events = events.lock().unwrap();
        assert_eq!(events.last().unwrap()["data"], "still live");
        assert!(
            events
                .iter()
                .all(|event| event["subscriptionId"] == "original")
        );
    }

    #[test]
    fn finished_terminal_keeps_its_id_and_scrollback_for_manual_restart() {
        let (mut handle, _rx, closed) = interactive_test_session();
        handle.status = crate::models::terminal::SessionStatus::Exited;
        let old_worker = handle.closed.clone();
        let old_output = handle.output.clone();
        let old_delivery = handle.output_delivery.clone();
        let sessions = Mutex::new(std::collections::HashMap::from([("pty".into(), handle)]));
        super::finish_session_worker(&sessions, "pty", closed, Ok(()));

        let mut sessions = sessions.lock().unwrap();
        let retained = &sessions["pty"];
        assert!(matches!(
            retained.status,
            crate::models::terminal::SessionStatus::Exited
        ));
        assert!(old_worker.borrow().is_some());
        let old_input = input_snapshot(retained);

        let (replacement, _rx, _closed) = interactive_test_session();
        let restart = Some(("pty", &old_worker));
        let output =
            super::register_session_worker(&mut sessions, "pty", restart, replacement).unwrap();
        assert!(Arc::ptr_eq(&output, &old_output));
        assert!(Arc::ptr_eq(&sessions["pty"].output_delivery, &old_delivery));
        assert_eq!(sessions.len(), 1);
        assert_ne!(
            input_snapshot(&sessions["pty"]).input_revision,
            old_input.input_revision
        );

        let (duplicate, _rx, _closed) = interactive_test_session();
        assert!(super::register_session_worker(&mut sessions, "pty", restart, duplicate).is_err());
    }

    #[test]
    fn closing_terminal_cannot_be_restarted_and_private_worker_is_removed() {
        let (mut closing, _rx, closed) = interactive_test_session();
        closing.closing = true;
        let old_worker = closing.closed.clone();
        let (private, _private_rx, private_closed) = background_test_session();
        let sessions = Mutex::new(std::collections::HashMap::from([
            ("closing".into(), closing),
            ("private".into(), private),
        ]));
        super::finish_session_worker(&sessions, "closing", closed, Ok(()));
        super::finish_session_worker(&sessions, "private", private_closed, Ok(()));

        let mut sessions = sessions.lock().unwrap();
        assert!(!sessions.contains_key("private"));
        let (replacement, _rx, _closed) = interactive_test_session();
        assert!(
            super::register_session_worker(
                &mut sessions,
                "closing",
                Some(("closing", &old_worker)),
                replacement
            )
            .is_err()
        );
    }

    #[test]
    fn background_session_is_private_and_reports_real_status() {
        let (mut handle, _rx, _closed) = background_test_session();
        assert!(handle.hidden());
        assert!(handle.visible_to_ai("chat-a"));
        assert!(!handle.visible_to_ai("chat-b"));
        assert!(handle.ai_access("chat-b", false).is_err());
        assert!(handle.ai_access("chat-b", true).is_err());
        handle.status = crate::models::terminal::SessionStatus::Connecting;
        assert!(matches!(
            handle.descriptor("pty").status,
            crate::models::terminal::SessionStatus::Connecting
        ));
    }

    #[test]
    fn background_pty_supports_multiple_turns_without_a_renderer() {
        let (mut handle, mut rx, _closed) = background_test_session();
        for (input, output) in [
            ("10.20.30.40", "1 asset 10.20.30.40\nChoose> "),
            ("1", "1 root\nAccount> "),
            ("1", "root@asset:~# "),
            ("pwd", "/root\nroot@asset:~# "),
        ] {
            handle.ai_access("chat-a", true).unwrap();
            let snapshot = input_snapshot(&handle);
            queue_approved_input(&mut handle, &snapshot, format!("{input}\r"), || {}).unwrap();
            assert!(
                matches!(rx.try_recv().unwrap(), SessionCommand::Input { data, interactive: false } if data == format!("{input}\r"))
            );
            *handle.output.lock().unwrap() = output.into();
        }
        assert!(handle.hidden());
        assert!(handle.ai_access("chat-a", false).is_ok());
        assert!(handle.output.lock().unwrap().snapshot().contains("/root"));
    }

    #[test]
    fn takeover_keeps_the_same_pty_and_invalidates_pending_and_future_ai_input() {
        let (mut handle, mut rx, _closed) = background_test_session();
        let snapshot = input_snapshot(&handle);
        assert!(handle.take_over("chat-b").is_err());
        handle.take_over("chat-a").unwrap();
        assert!(!handle.hidden());
        assert_eq!(handle.descriptor("original-pty").id, "original-pty");
        assert!(queue_approved_input(&mut handle, &snapshot, "1\r".into(), || {}).is_err());
        assert!(handle.ai_access("chat-a", true).is_err());
        assert!(handle.begin_background_close("chat-a").is_err());
        assert!(rx.try_recv().is_err());
        queue_session_input(&mut handle, "manual\r".into(), true).unwrap();
        assert!(
            matches!(rx.try_recv().unwrap(), SessionCommand::Input { data, interactive: true } if data == "manual\r")
        );
    }

    #[test]
    fn closing_background_session_blocks_takeover_and_ai_writes() {
        let (mut handle, mut rx, _closed) = background_test_session();
        let snapshot = input_snapshot(&handle);
        assert!(handle.begin_background_close("chat-b").is_err());
        handle.begin_background_close("chat-a").unwrap();
        assert!(handle.hidden());
        assert!(handle.take_over("chat-a").is_err());
        assert!(handle.ai_access("chat-a", true).is_err());
        assert!(queue_approved_input(&mut handle, &snapshot, "1\r".into(), || {}).is_err());
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn ai_activity_refreshes_background_idle_time_and_user_sessions_stay_usable() {
        let (mut handle, _rx, _closed) = background_test_session();
        handle.background.as_mut().unwrap().touched =
            std::time::Instant::now() - std::time::Duration::from_secs(1000);
        handle.ai_access("chat-a", false).unwrap();
        assert!(
            handle.background.as_ref().unwrap().touched.elapsed()
                < std::time::Duration::from_secs(1)
        );
        let (mut visible, _rx, _closed) = interactive_test_session();
        assert!(!visible.hidden());
        assert!(visible.visible_to_ai("chat-b"));
        assert!(visible.ai_access("chat-b", true).is_ok());
        assert!(visible.begin_background_close("chat-b").is_err());
    }

    #[test]
    fn idle_cleanup_cannot_race_takeover_or_recent_activity() {
        let (mut handle, _rx, _closed) = background_test_session();
        assert!(!handle.begin_idle_close());
        handle.background.as_mut().unwrap().touched =
            std::time::Instant::now() - std::time::Duration::from_secs(1000);
        assert!(handle.begin_idle_close());
        assert!(handle.take_over("chat-a").is_err());
        let (mut attached, _rx, _closed) = background_test_session();
        attached.take_over("chat-a").unwrap();
        attached.background.as_mut().unwrap().touched =
            std::time::Instant::now() - std::time::Duration::from_secs(1000);
        assert!(!attached.begin_idle_close());
    }

    #[test]
    fn jumpserver_ip_asset_and_account_selection_use_the_same_terminal_channel() {
        let (mut handle, mut rx, _closed_tx) = interactive_test_session();
        for (input, output) in [
            ("10.20.30.40", "1 app 10.20.30.40\nOpt> "),
            ("1", "Select account:\n1 root\n2 deploy\nID> "),
            ("2", "Connecting to 10.20.30.40\n[deploy@app ~]$ "),
        ] {
            let snapshot = input_snapshot(&handle);
            queue_approved_input(&mut handle, &snapshot, format!("{input}\r"), || {}).unwrap();
            match rx.try_recv().unwrap() {
                SessionCommand::Input {
                    data,
                    interactive: false,
                } => assert_eq!(data, format!("{input}\r")),
                _ => panic!("selection must use PTY input"),
            }
            handle.output.lock().unwrap().append(output);
        }
        assert_eq!(handle.input_revision, 3);
    }

    #[test]
    fn new_output_invalidates_approval_even_when_retained_text_is_identical() {
        let (mut handle, mut rx, _closed) = interactive_test_session();
        let repeated = "x".repeat(super::super::retained_output::RETAINED_OUTPUT_BYTES);
        *handle.output.lock().unwrap() = repeated.as_str().into();
        let snapshot = input_snapshot(&handle);
        handle.output.lock().unwrap().append("x");
        assert_eq!(snapshot.output, handle.output.lock().unwrap().snapshot());
        assert_eq!(
            queue_approved_input(&mut handle, &snapshot, "approved\r".into(), || {})
                .unwrap_err()
                .code,
            "terminal_changed"
        );
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn approved_input_rejects_changed_output_and_user_input_even_without_echo() {
        let (mut handle, mut rx, _closed_tx) = interactive_test_session();
        let snapshot = input_snapshot(&handle);
        handle.output.lock().unwrap().append("Connection changed\n");
        assert_eq!(
            queue_approved_input(&mut handle, &snapshot, "10.20.30.40\r".into(), || {})
                .unwrap_err()
                .code,
            "terminal_changed"
        );
        assert!(rx.try_recv().is_err());
        let snapshot = input_snapshot(&handle);
        queue_session_input(&mut handle, "manual input".into(), true).unwrap();
        let _ = rx.try_recv().unwrap();
        assert_eq!(
            queue_approved_input(&mut handle, &snapshot, "10.20.30.40\r".into(), || {})
                .unwrap_err()
                .code,
            "terminal_changed"
        );
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn approval_cannot_be_replayed_or_sent_to_a_closed_terminal() {
        let (mut handle, mut rx, closed_tx) = interactive_test_session();
        let snapshot = input_snapshot(&handle);
        queue_approved_input(&mut handle, &snapshot, "1\r".into(), || {}).unwrap();
        let _ = rx.try_recv().unwrap();
        assert!(queue_approved_input(&mut handle, &snapshot, "1\r".into(), || {}).is_err());
        let snapshot = input_snapshot(&handle);
        closed_tx.send(Some(Ok(()))).unwrap();
        assert_eq!(
            queue_approved_input(&mut handle, &snapshot, "1\r".into(), || {})
                .unwrap_err()
                .code,
            "session_closed"
        );
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn interactive_input_observer_runs_once_before_output_can_overtake_it() {
        let (mut handle, mut rx, _closed_tx) = interactive_test_session();
        let snapshot = input_snapshot(&handle);
        let output = handle.output.clone();
        let mut notified = 0;
        queue_approved_input(&mut handle, &snapshot, "1\r".into(), || {
            notified += 1;
            assert!(output.try_lock().is_err());
        })
        .unwrap();
        assert_eq!(notified, 1);
        let _ = rx.try_recv().unwrap();
        assert!(
            queue_approved_input(&mut handle, &snapshot, "1\r".into(), || {
                notified += 1;
            })
            .is_err()
        );
        assert_eq!(notified, 1);
    }

    #[test]
    fn only_a_requested_shell_exit_can_close_the_terminal() {
        use super::ShellChannelEnd::*;

        for end in [ExitStatus, ExitSignal, Close, TransportLost] {
            assert!(matches!(
                classify_channel_end(end, false, false),
                ConnOutcome::Dropped
            ));
        }
        assert!(matches!(
            classify_channel_end(ExitStatus, true, false),
            ConnOutcome::ShellExited
        ));
        assert!(matches!(
            classify_channel_end(Close, true, false),
            ConnOutcome::ShellExited
        ));
        assert!(matches!(
            classify_channel_end(Close, true, true),
            ConnOutcome::Dropped
        ));
        assert!(matches!(
            classify_channel_end(ExitSignal, true, false),
            ConnOutcome::Dropped
        ));
        assert!(matches!(
            classify_channel_end(TransportLost, true, true),
            ConnOutcome::Dropped
        ));
    }

    #[test]
    fn exit_intent_does_not_survive_later_input_or_an_unrelated_close() {
        let mut intent = super::ShellExitIntent::default();
        intent.observe("exit\r", false);
        assert!(!intent.is_recent());
        intent.observe("exit\r", true);
        assert!(intent.is_recent());
        intent.observe("pwd\r", true);
        assert!(!intent.is_recent());
        intent.requested_at = Some(std::time::Instant::now() - std::time::Duration::from_secs(6));
        assert!(!intent.is_recent());
    }

    #[cfg(unix)]
    #[test]
    fn closing_local_terminal_terminates_foreground_job_not_only_shell() {
        use portable_pty::{CommandBuilder, PtySize, native_pty_system};
        use std::{
            io::Write,
            thread,
            time::{Duration, Instant},
        };

        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("open test PTY");
        let mut command = CommandBuilder::new("/bin/bash");
        command.args(["--noprofile", "--norc", "-i"]);
        let mut child = pair.slave.spawn_command(command).expect("spawn test shell");
        drop(pair.slave);
        let shell = child.process_id().expect("shell PID") as i32;
        let fd = pair.master.as_raw_fd().expect("master fd");
        let mut writer = pair.master.take_writer().expect("PTY writer");
        writer
            .write_all(b"sleep 60\r")
            .expect("start foreground job");
        writer.flush().expect("flush test command");
        let deadline = Instant::now() + Duration::from_secs(1);
        let foreground = loop {
            let group = unsafe { libc::tcgetpgrp(fd) };
            if group > 1 && group != shell {
                break Some(group);
            }
            if Instant::now() >= deadline {
                break None;
            }
            thread::sleep(Duration::from_millis(10));
        };
        super::terminate_local_processes(&*pair.master, &mut *child);
        // Match the production shutdown order. Holding the master or writer
        // open can keep a PTY-backed child wait blocked on macOS runners.
        drop(writer);
        drop(pair.master);
        child.wait().expect("reap test shell");
        let foreground = foreground.expect("foreground task has its own process group");
        let deadline = Instant::now() + Duration::from_secs(1);
        while unsafe { libc::killpg(foreground, 0) } == 0 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(
            unsafe { libc::killpg(foreground, 0) },
            -1,
            "foreground job must not survive closure"
        );
    }

    #[test]
    fn finished_sz_keeps_typed_command_until_oo_and_shell_return() {
        let mut filter = ZmodemFinishFilter::default();
        filter.finish_download_transfer();
        let mut gate = ZmodemInputGate::new(ZmodemFinishKind::Download);
        for key in ["s", "z", "\r"] {
            assert!(gate.queue(key.to_string(), true));
        }

        let first = filter.feed(b"\r\x8aO");
        gate.observe_output(&first, &filter);
        assert!(!gate.ready());
        assert!(filter.awaiting_sender_oo());

        let second = filter.feed(b"O\r\n");
        gate.observe_output(&second, &filter);
        assert_eq!(second, b"\r\n");
        assert!(!filter.awaiting_sender_oo());
        assert!(gate.release_at.is_none());

        let prompt = filter.feed(b"user@host:~$ ");
        gate.observe_output(&prompt, &filter);
        assert_eq!(prompt, b"user@host:~$ ");
        assert!(!gate.ready());
        assert_eq!(
            gate.queued_input
                .into_iter()
                .map(|(data, _)| data)
                .collect::<String>(),
            "sz\r"
        );
    }

    #[test]
    fn finished_rz_does_not_replay_input_on_protocol_trailer_alone() {
        let mut filter = ZmodemFinishFilter::default();
        filter.finish_transfer();
        let mut gate = ZmodemInputGate::new(ZmodemFinishKind::Upload);
        assert!(gate.queue("s".to_string(), true));
        let trailer = filter.feed(b"\r\x8a\x11");
        gate.observe_output(&trailer, &filter);
        assert!(!gate.ready());
        assert!(gate.release_at.is_none());

        let prompt = filter.feed(b"user@host:~$ ");
        gate.observe_output(&prompt, &filter);
        assert_eq!(prompt, b"user@host:~$ ");
        assert!(gate.release_at.is_some());
        assert!(!gate.ready());
    }

    #[test]
    fn repeated_r_echo_is_not_lost_when_each_keystroke_rearms_probes() {
        let mut upload_probe = ZmodemProbe::default();
        let mut download_probe = ZmodemDownloadProbe::default();
        let mut finish_filter = ZmodemFinishFilter::default();
        finish_filter.finish_download_transfer();
        let prompt = finish_filter.feed(b"OO\r\n[j3xie@host ~]$ ");
        let prompt = download_probe.feed(&prompt);
        assert_eq!(
            upload_probe.feed(&prompt.text).text,
            b"\r\n[j3xie@host ~]$ "
        );
        for key in ["r", "r", "\u{7f}"] {
            rearm_zmodem_probes_for_input(key, &mut upload_probe, &mut download_probe);
            let filtered = finish_filter.feed(key.as_bytes());
            let download_output = download_probe.feed(&filtered);
            let visible = upload_probe.feed(&download_output.text);
            assert_eq!(visible.text, key.as_bytes());
            assert!(visible.detection.is_none());
            assert!(download_output.detection.is_none());
        }
    }

    #[test]
    fn windows_local_shell_defaults_to_cmd_and_honors_comspec() {
        for (dshell, comspec, expected) in [
            (None, None, "cmd.exe"),
            (Some(" \t"), Some("\n"), "cmd.exe"),
            (
                None,
                Some(r"C:\Windows\System32\cmd.exe"),
                r"C:\Windows\System32\cmd.exe",
            ),
            (Some(""), Some("custom-cmd.exe"), "custom-cmd.exe"),
        ] {
            let shell = super::windows_shell(dshell.map(str::to_owned), comspec.map(str::to_owned));
            assert_eq!(shell.program, expected);
            assert!(shell.args.is_empty());
        }
    }

    #[test]
    fn windows_local_shell_preserves_explicit_program_and_uses_matching_args() {
        for (program, expected_args) in [
            ("powershell.exe", vec!["-NoLogo"]),
            ("PoWeRsHeLl", vec!["-NoLogo"]),
            (
                r"C:\Windows\System32\WindowsPowerShell\v1.0\PowerShell.EXE",
                vec!["-NoLogo"],
            ),
            (r"C:\Program Files\PowerShell\7\pwsh.exe", vec!["-NoLogo"]),
            ("C:/Program Files/PowerShell/7/PWSH", vec!["-NoLogo"]),
            ("cmd", vec![]),
            (r"C:\Windows\System32\CMD.EXE", vec![]),
            ("C:/Windows/System32/cmd.exe", vec![]),
            (r"C:\Program Files\Git\bin\bash.exe", vec![]),
            (r"Z:\missing shell.exe", vec![]),
            ("mypwsh.exe", vec![]),
        ] {
            let shell = super::windows_shell(Some(program.to_owned()), Some("cmd.exe".to_owned()));
            assert_eq!(shell.program, program);
            assert_eq!(shell.args, expected_args, "arguments for {program}");
        }
    }

    #[test]
    fn macos_local_environment_defaults_are_child_scoped_and_preserve_explicit_locales() {
        use portable_pty::CommandBuilder;
        let mut command = CommandBuilder::new("/bin/zsh");
        command.env_clear();
        super::configure_macos_local_environment(&mut command);
        assert_eq!(command.get_env("LANG").unwrap(), "en_US.UTF-8");
        assert_eq!(command.get_env("LC_CTYPE").unwrap(), "en_US.UTF-8");
        assert_eq!(command.get_env("TERM").unwrap(), "xterm-256color");
        for (key, value) in [
            ("LANG", "zh_CN.UTF-8"),
            ("LC_ALL", "C"),
            ("LC_CTYPE", "UTF-8"),
        ] {
            let mut explicit = CommandBuilder::new("/bin/zsh");
            explicit.env_clear();
            explicit.env(key, value);
            explicit.env("TERM", "screen-256color");
            super::configure_macos_local_environment(&mut explicit);
            assert_eq!(explicit.get_env(key).unwrap(), value);
            assert_eq!(explicit.get_env("TERM").unwrap(), "screen-256color");
            if key != "LANG" {
                assert!(explicit.get_env("LANG").is_none());
            }
        }
        let mut empty = CommandBuilder::new("/bin/zsh");
        empty.env_clear();
        empty.env("LANG", "");
        empty.env("LC_ALL", "");
        empty.env("LC_CTYPE", "");
        empty.env("TERM", "dumb");
        super::configure_macos_local_environment(&mut empty);
        assert_eq!(empty.get_env("LANG").unwrap(), "en_US.UTF-8");
        assert_eq!(empty.get_env("TERM").unwrap(), "xterm-256color");
    }

    #[test]
    fn common_local_shells_start_as_login_shells() {
        for shell in ["/bin/zsh", "/bin/bash", "/opt/homebrew/bin/fish"] {
            assert_eq!(login_shell_args(shell), vec!["-l"]);
        }
        assert!(login_shell_args("/bin/sh").is_empty());
        assert!(login_shell_args("/usr/local/bin/nu").is_empty());
    }

    #[test]
    fn local_shell_uses_the_first_renderer_size_before_starting() {
        let (tx, mut rx) = tokio::sync::mpsc::channel(2);
        tx.blocking_send(SessionCommand::Resize(TerminalSize { cols: 47, rows: 18 }))
            .expect("initial resize should be queued");

        let (size, pending_input) = wait_for_initial_local_resize(
            TerminalSize {
                cols: 100,
                rows: 30,
            },
            &mut rx,
        )
        .expect("session should start");

        assert_eq!(size.cols, 47);
        assert_eq!(size.rows, 18);
        assert!(pending_input.is_empty());
    }

    #[test]
    fn output_coalescing_emits_the_first_chunk_after_an_idle_gap_immediately() {
        let mut pending = PendingOutput::default();

        assert!(pending.push("$ "), "interactive echo must not be delayed");
        assert_eq!(pending.take().as_deref(), Some("$ "));
    }

    #[test]
    fn output_coalescing_merges_chunks_that_arrive_inside_the_window() {
        let mut pending = PendingOutput::default();
        pending.push("first");
        pending.take();

        assert!(!pending.push("second"));
        assert!(!pending.push("third"));
        assert_eq!(pending.take().as_deref(), Some("secondthird"));
    }

    #[test]
    fn output_coalescing_gives_up_on_merging_once_the_burst_is_large() {
        let mut pending = PendingOutput::default();
        pending.push("first");
        pending.take();

        let chunk = "x".repeat(OUTPUT_FLUSH_BYTES / 2);
        assert!(!pending.push(&chunk));
        assert!(pending.push(&chunk), "a large burst must not keep growing");
    }

    #[test]
    fn output_coalescing_reopens_the_window_once_it_elapses() {
        let mut pending = PendingOutput::default();
        pending.push("first");
        pending.take();

        std::thread::sleep(OUTPUT_FLUSH_INTERVAL * 2);
        assert!(pending.push("later"));
    }

    #[test]
    fn local_flusher_wakes_for_tail_and_finish_blocks_late_reader() {
        let (handle, _rx, _closed) = interactive_test_session();
        *handle.output.lock().unwrap() = Default::default();
        let sink = super::OutputSink {
            session_id: "pty".into(),
            output: handle.output.clone(),
            output_changed: None,
            pending: Arc::default(),
            delivery: handle.output_delivery.clone(),
        };
        let running = Arc::new(super::AtomicBool::new(true));
        let worker = {
            let sink = sink.clone();
            let running = running.clone();
            std::thread::spawn(move || sink.run_local_flusher(&running))
        };
        sink.push_with_waker("first", Some(worker.thread()));
        sink.push_with_waker("tail", Some(worker.thread()));
        let start = std::time::Instant::now();
        while sink.flush_wait().is_some() && start.elapsed() < std::time::Duration::from_secs(2) {
            std::thread::sleep(OUTPUT_FLUSH_INTERVAL);
        }
        running.store(false, super::Ordering::Release);
        worker.thread().unpark();
        worker.join().unwrap();
        assert_eq!(sink.output.lock().unwrap().snapshot(), "firsttail");
        sink.pending.lock().unwrap().text.push_str("final");
        sink.finish();
        sink.push_with_waker("late", None);
        sink.flush();
        assert_eq!(sink.output.lock().unwrap().snapshot(), "firsttailfinal");
    }

    #[test]
    fn output_deadline_is_absent_when_idle_and_does_not_reset_on_append() {
        let mut pending = PendingOutput::default();
        assert_eq!(pending.flush_wait(), None);
        pending.push("first");
        pending.take();
        assert_eq!(pending.flush_wait(), None);
        pending.push("tail");
        let wait = pending.flush_wait().unwrap();
        pending.push("more");
        assert!(pending.flush_wait().unwrap() <= wait);
        pending.last_flush = Some(std::time::Instant::now() - OUTPUT_FLUSH_INTERVAL);
        assert_eq!(pending.flush_wait(), Some(std::time::Duration::ZERO));
        assert_eq!(pending.take().as_deref(), Some("tailmore"));
        assert_eq!(pending.flush_wait(), None);
    }

    #[test]
    fn output_coalescing_has_nothing_to_emit_when_idle() {
        let mut pending = PendingOutput::default();

        assert!(pending.take().is_none());
        pending.push("data");
        pending.take();
        assert!(pending.take().is_none());
    }

    #[test]
    fn terminal_input_preserves_carriage_return_for_raw_mode_programs() {
        assert_eq!(normalize_input("\r"), b"\r");
        assert_eq!(normalize_input("\r\n"), b"\r\n");
    }

    #[test]
    fn cancelled_zmodem_probes_detect_the_next_rz_and_sz_without_ctrl_c() {
        let mut upload_probe = ZmodemProbe::default();
        let mut download_probe = ZmodemDownloadProbe::default();
        upload_probe.suppress_until_cancel();
        download_probe.suppress_until_cancel();

        let mut receiver = Receiver::new().unwrap();
        let rz_handshake = match receiver.poll() {
            Action::WriteWire(bytes) => bytes.to_vec(),
            action => panic!("expected rz handshake, got {action:?}"),
        };
        let mut sender = Sender::new().unwrap();
        let sz_handshake = match sender.poll() {
            Action::WriteWire(bytes) => bytes.to_vec(),
            action => panic!("expected sz handshake, got {action:?}"),
        };

        rearm_zmodem_probes_for_input("", &mut upload_probe, &mut download_probe);
        assert!(upload_probe.feed(&rz_handshake).detection.is_none());
        assert!(download_probe.feed(&sz_handshake).detection.is_none());

        rearm_zmodem_probes_for_input("rz\r", &mut upload_probe, &mut download_probe);
        assert!(upload_probe.feed(&rz_handshake).detection.is_some());
        rearm_zmodem_probes_for_input("sz\r", &mut upload_probe, &mut download_probe);
        assert!(download_probe.feed(&sz_handshake).detection.is_some());
    }

    #[test]
    fn clean_exit_detection_handles_chunked_commands_and_ctrl_d() {
        let mut pending = String::new();
        assert!(!input_requests_clean_exit(&mut pending, "ex"));
        assert!(input_requests_clean_exit(&mut pending, "it\r"));

        pending.clear();
        assert!(input_requests_clean_exit(&mut pending, "logout\n"));

        pending.clear();
        assert!(input_requests_clean_exit(&mut pending, "\u{4}"));
    }

    #[test]
    fn clean_exit_detection_does_not_match_commands_containing_exit() {
        let mut pending = String::new();
        assert!(!input_requests_clean_exit(&mut pending, "echo exit\r"));
        assert!(!input_requests_clean_exit(&mut pending, "exitless\r"));
    }

    #[test]
    fn otp_allows_two_retries_after_the_first_two_rejections() {
        assert_eq!(remaining_otp_attempts(1), Some(2));
        assert_eq!(remaining_otp_attempts(2), Some(1));
        assert_eq!(remaining_otp_attempts(3), None);
    }

    #[test]
    fn zmodem_download_rejects_unsafe_remote_file_names() {
        assert_eq!(
            zmodem_download_file_name(b"release.tar.gz").unwrap(),
            "release.tar.gz"
        );
        for unsafe_name in [
            b"../secret".as_slice(),
            b"C:boot.ini",
            b"CON.txt",
            b"name\n.txt",
        ] {
            assert!(
                zmodem_download_file_name(unsafe_name).is_err(),
                "{unsafe_name:?}"
            );
        }
    }

    #[tokio::test]
    async fn staged_sz_overwrite_preserves_original_until_download_completes() {
        let directory = zmodem_stage_path(&std::env::temp_dir());
        std::fs::create_dir(&directory).unwrap();
        let destination = directory.join("payload.txt");
        std::fs::write(&destination, b"old content").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&destination, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        let metadata = std::fs::metadata(&destination).unwrap();
        let conflict = ZmodemPendingConflict {
            name: "payload.txt".to_string(),
            size: 11,
            destination: destination.clone(),
            original_size: metadata.len(),
            original_modified: metadata.modified().ok(),
            original_permissions: metadata.permissions(),
        };

        let (file, staged) = stage_zmodem_overwrite(&conflict).await.unwrap();
        let stage_path = staged.path.clone().unwrap();
        let mut download = ZmodemDownloadFile {
            name: conflict.name,
            size: 11,
            file: tokio::io::BufWriter::with_capacity(super::zmodem_io::BUFFER_BYTES, file),
            transferred: 11,
            staged: Some(staged),
        };
        download.file.write_all(b"new content").await.unwrap();
        assert_eq!(std::fs::read(&destination).unwrap(), b"old content");
        assert_eq!(download.finish().await.unwrap(), 11);
        assert_eq!(std::fs::read(&destination).unwrap(), b"new content");
        assert!(!stage_path.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&destination)
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }

        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[tokio::test]
    async fn sz_completion_flushes_short_tail_before_committing() {
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("tail.bin");
        let payload = vec![42; super::zmodem_io::BUFFER_BYTES + 17];
        let mut download = ZmodemDownloadFile {
            name: "tail.bin".into(),
            size: payload.len() as u64,
            file: tokio::io::BufWriter::with_capacity(
                super::zmodem_io::BUFFER_BYTES,
                tokio::fs::File::create(&destination).await.unwrap(),
            ),
            transferred: 0,
            staged: None,
        };
        for bytes in payload.chunks(1024) {
            download.write_chunk(bytes).await.unwrap();
        }
        assert_eq!(download.finish().await.unwrap(), payload.len() as u64);
        assert_eq!(tokio::fs::read(destination).await.unwrap(), payload);
    }

    #[tokio::test]
    async fn sz_rejects_extra_bytes_without_writing_them() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("bounded.bin");
        let mut download = ZmodemDownloadFile {
            name: "bounded.bin".into(),
            size: 3,
            transferred: 0,
            staged: None,
            file: tokio::io::BufWriter::with_capacity(
                super::zmodem_io::BUFFER_BYTES,
                tokio::fs::File::create(&path).await.unwrap(),
            ),
        };
        download.write_chunk(b"abc").await.unwrap();
        assert_eq!(
            download.write_chunk(b"d").await.unwrap_err().code,
            "zmodem_protocol_error"
        );
        assert_eq!(download.transferred, 3);
        download.finish().await.unwrap();
        assert_eq!(tokio::fs::read(path).await.unwrap(), b"abc");
    }

    #[tokio::test]
    async fn sz_flush_failure_preserves_the_original_and_removes_the_stage() {
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("payload.txt");
        tokio::fs::write(&destination, b"old content")
            .await
            .unwrap();
        let metadata = tokio::fs::metadata(&destination).await.unwrap();
        let conflict = ZmodemPendingConflict {
            name: "payload.txt".into(),
            size: 11,
            destination: destination.clone(),
            original_size: metadata.len(),
            original_modified: metadata.modified().ok(),
            original_permissions: metadata.permissions(),
        };
        let (file, staged) = stage_zmodem_overwrite(&conflict).await.unwrap();
        let stage_path = staged.path.clone().unwrap();
        drop(file);
        // A read-only handle makes the buffered tail fail at flush, not at write_all.
        let mut download = ZmodemDownloadFile {
            name: conflict.name,
            size: 11,
            transferred: 11,
            staged: Some(staged),
            file: tokio::io::BufWriter::with_capacity(
                super::zmodem_io::BUFFER_BYTES,
                tokio::fs::File::open(&stage_path).await.unwrap(),
            ),
        };
        download.file.write_all(b"new content").await.unwrap();
        assert_eq!(
            download.finish().await.unwrap_err().code,
            "zmodem_file_write_error"
        );
        assert_eq!(tokio::fs::read(&destination).await.unwrap(), b"old content");
        assert!(!stage_path.exists());
    }

    // Unix set_len leaves holes; avoid allocating multi-GiB fixtures on Windows.
    #[cfg(unix)]
    #[tokio::test]
    async fn rz_selection_has_no_three_gib_cap_and_checks_wire_size() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("large.bin");
        let file = tokio::fs::File::create(&path).await.unwrap();
        file.set_len(3 * 1024 * 1024 * 1024 + 1).await.unwrap();
        let paths = vec![path.to_string_lossy().into_owned()];
        let (files, total) = super::prepare_zmodem_files(paths.clone()).await.unwrap();
        assert_eq!(total, 3 * 1024 * 1024 * 1024 + 1);
        assert_eq!(files.len(), 1);
        drop(files);
        file.set_len(u64::from(u32::MAX) + 1).await.unwrap();
        let error = super::prepare_zmodem_files(paths).await.err().unwrap();
        assert_eq!(error.code, "zmodem_file_size_unsupported");
    }

    #[tokio::test]
    async fn cancelled_sz_overwrite_removes_only_its_temporary_file() {
        let directory = zmodem_stage_path(&std::env::temp_dir());
        std::fs::create_dir(&directory).unwrap();
        let destination = directory.join("payload.txt");
        std::fs::write(&destination, b"old content").unwrap();
        let metadata = std::fs::metadata(&destination).unwrap();
        let conflict = ZmodemPendingConflict {
            name: "payload.txt".to_string(),
            size: 11,
            destination: destination.clone(),
            original_size: metadata.len(),
            original_modified: metadata.modified().ok(),
            original_permissions: metadata.permissions(),
        };

        let (mut file, staged) = stage_zmodem_overwrite(&conflict).await.unwrap();
        let stage_path = staged.path.clone().unwrap();
        file.write_all(b"incomplete").await.unwrap();
        drop(ZmodemDownloadFile {
            name: conflict.name,
            size: conflict.size,
            file: tokio::io::BufWriter::with_capacity(super::zmodem_io::BUFFER_BYTES, file),
            transferred: 10,
            staged: Some(staged),
        });
        assert_eq!(std::fs::read(&destination).unwrap(), b"old content");
        assert!(!stage_path.exists());

        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[tokio::test]
    async fn sz_overwrite_refuses_to_replace_a_changed_local_file() {
        let directory = zmodem_stage_path(&std::env::temp_dir());
        std::fs::create_dir(&directory).unwrap();
        let destination = directory.join("payload.txt");
        std::fs::write(&destination, b"old content").unwrap();
        let metadata = std::fs::metadata(&destination).unwrap();
        let conflict = ZmodemPendingConflict {
            name: "payload.txt".to_string(),
            size: 11,
            destination: destination.clone(),
            original_size: metadata.len(),
            original_modified: metadata.modified().ok(),
            original_permissions: metadata.permissions(),
        };

        let (mut file, mut staged) = stage_zmodem_overwrite(&conflict).await.unwrap();
        file.write_all(b"new content").await.unwrap();
        file.sync_all().await.unwrap();
        drop(file);
        std::fs::write(&destination, b"changed by another process").unwrap();
        assert!(finish_staged_zmodem_overwrite(&mut staged).await.is_err());
        drop(staged);
        assert_eq!(
            std::fs::read(&destination).unwrap(),
            b"changed by another process"
        );

        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn remote_forward_target_prefers_exact_route_and_rejects_ambiguous_fallback() {
        let mut forwards = HashMap::new();
        forwards.insert(
            ("127.0.0.1".to_string(), 8080),
            RemoteForwardTarget {
                local_host: "localhost".to_string(),
                local_port: 3000,
            },
        );
        forwards.insert(
            ("0.0.0.0".to_string(), 8080),
            RemoteForwardTarget {
                local_host: "localhost".to_string(),
                local_port: 4000,
            },
        );

        let exact = resolve_remote_forward_target(&forwards, "127.0.0.1", 8080)
            .expect("exact route should resolve");
        assert_eq!(exact.local_port, 3000);
        assert!(resolve_remote_forward_target(&forwards, "localhost", 8080).is_none());

        forwards.remove(&("0.0.0.0".to_string(), 8080));
        let fallback = resolve_remote_forward_target(&forwards, "localhost", 8080)
            .expect("a unique port fallback should resolve");
        assert_eq!(fallback.local_port, 3000);
    }
}
