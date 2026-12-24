use crate::models::terminal::TerminalSize;

pub mod auth_prompts;
pub mod command;
pub mod connection_pool;
pub mod host_keys;
mod output_delivery;
mod retained_output;
pub mod session_manager;
mod shell_integration;
mod tcp_connect;
pub(crate) mod zmodem;
mod zmodem_io;

pub use auth_prompts::{SSH_AUTH_PROMPT_EVENT, SshAuthPromptManager};
pub use command::{CommandOutput, run_ssh_command};
pub use connection_pool::{
    ChannelLease, ChannelOwner, ConnectionKey, ConnectionLease, SSH_TRANSPORT_STATUS_EVENT,
    SshConnectionDiagnostics, SshConnectionPool, SshTransportStatusEvent,
    transport_recovering_error,
};
#[cfg(test)]
pub(crate) use host_keys::HostKeyTestObserver;
pub use host_keys::HostKeyVerifier;
pub use session_manager::SessionManager;

#[derive(Debug, Clone)]
pub struct SshSessionOptions {
    pub profile_id: String,
    pub initial_size: TerminalSize,
}
