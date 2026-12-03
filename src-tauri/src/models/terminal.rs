use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSize {
    pub cols: u16,
    pub rows: u16,
}

/// Ephemeral xterm screen state passed between the parent and a detached
/// window. It is deliberately not persisted alongside terminal sessions.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSnapshot {
    pub data: String,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSession {
    pub id: String,
    pub profile_id: String,
    pub title: String,
    pub kind: TerminalSessionKind,
    pub status: SessionStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<SshSessionFailure>,
}

/// An allowlisted diagnostic. Error chains and remote output are not included.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshSessionFailure {
    pub code: SshSessionFailureCode,
    pub summary: String,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
pub enum SshSessionFailureCode {
    #[serde(rename = "ssh_authentication")]
    Authentication,
    #[serde(rename = "ssh_proxy")]
    Proxy,
    #[serde(rename = "ssh_session")]
    Session,
    #[serde(rename = "ssh_connection_refused")]
    ConnectionRefused,
    #[serde(rename = "ssh_timeout")]
    Timeout,
    #[serde(rename = "ssh_host_identity")]
    HostIdentity,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TerminalSessionKind {
    Local,
    Ssh,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartLocalSessionRequest {
    pub size: TerminalSize,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartSshSessionRequest {
    pub profile_id: String,
    pub size: TerminalSize,
    #[serde(default)]
    pub wait_for_initial_resize: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteSshSessionRequest {
    pub session_id: String,
    pub data: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResizeSshSessionRequest {
    pub session_id: String,
    pub size: TerminalSize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOutputEvent {
    pub session_id: String,
    pub subscription_id: String,
    pub data: String,
    pub start_offset: u64,
    pub end_offset: u64,
}

/// Registering a subscriber and reading this checkpoint is atomic with output.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOutputSubscription {
    pub session: TerminalSession,
    pub data: String,
    pub start_offset: u64,
    pub end_offset: u64,
}

/// Output and lifecycle share one ordered window-bound channel. A delayed
/// payload fetch must not put a disconnect/reset before the last PTY output.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TerminalStreamEvent {
    Output(TerminalOutputEvent),
    Status(TerminalStatusDelivery),
    Paused(TerminalOutputPaused),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOutputPaused {
    pub session_id: String,
    pub subscription_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStatusDelivery {
    pub subscription_id: String,
    #[serde(flatten)]
    pub status: TerminalStatusEvent,
}

/// Already-sent AI input, observed by renderers for command and asset tracking.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInputEvent {
    pub session_id: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStatusEvent {
    pub session_id: String,
    pub status: SessionStatus,
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failure: Option<SshSessionFailure>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalTransferPromptEvent {
    pub session_id: String,
    pub detection_id: String,
    pub direction: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalTransferConflictEvent {
    pub session_id: String,
    pub detection_id: String,
    pub file_name: String,
    pub file_size: u64,
    pub file_index: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalTransferStatusEvent {
    pub session_id: String,
    pub detection_id: String,
    pub direction: String,
    pub state: String,
    pub file_name: Option<String>,
    pub file_index: Option<u32>,
    pub file_count: Option<u32>,
    pub transferred: u64,
    pub total: Option<u64>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionStatus {
    Connecting,
    Connected,
    Reconnecting,
    Disconnecting,
    Disconnected,
    /// The shell ended after an explicit exit from the terminal.
    Exited,
    Failed,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ShellIntegrationShell {
    Bash,
    Zsh,
}

/// Read-only preparation; no terminal contents or arbitrary script are returned.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellIntegrationApproval {
    pub window_label: String,
    pub session_id: String,
    pub label: String,
    pub input_revision: u64,
    pub output_revision: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnableShellIntegrationRequest {
    pub approval: ShellIntegrationApproval,
    pub shell: ShellIntegrationShell,
}
