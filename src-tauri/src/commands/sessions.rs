use tauri::Emitter;
use tauri::{AppHandle, State, Webview};

use crate::{
    app::AppState,
    error::{AppError, AppResult},
    models::{
        ssh_profile::SshProfile,
        terminal::{
            ResizeSshSessionRequest, SessionStatus, StartLocalSessionRequest,
            StartSshSessionRequest, TerminalSession, TerminalSessionKind, TerminalSize,
            WriteSshSessionRequest,
        },
    },
};

#[tauri::command]
pub fn list_ssh_sessions(state: State<'_, AppState>) -> AppResult<Vec<TerminalSession>> {
    state.sessions.list_sessions()
}

/// Reads retained scrollback for a live terminal. This is used when a tab is
/// attached to a different Tauri webview so its new renderer can paint the
/// existing terminal contents before receiving future output events.
#[tauri::command]
pub fn read_ssh_session_output(
    state: State<'_, AppState>,
    session_id: String,
) -> AppResult<String> {
    state.sessions.read_session_output(&session_id)
}

#[tauri::command]
pub fn subscribe_terminal_output(
    state: State<'_, AppState>,
    webview: Webview,
    session_id: String,
    subscription_id: String,
    on_output: tauri::ipc::Channel<crate::models::terminal::TerminalStreamEvent>,
    after_offset: Option<u64>,
) -> AppResult<crate::models::terminal::TerminalOutputSubscription> {
    crate::browser::trusted(&webview)?;
    state.sessions.subscribe_output(
        &session_id,
        webview.label(),
        &subscription_id,
        on_output,
        after_offset,
    )
}

#[tauri::command]
pub fn acknowledge_terminal_output(
    state: State<'_, AppState>,
    webview: Webview,
    session_id: String,
    subscription_id: String,
    end_offset: u64,
) -> AppResult<()> {
    crate::browser::trusted(&webview)?;
    state
        .sessions
        .acknowledge_output(&session_id, webview.label(), &subscription_id, end_offset)
}

#[tauri::command]
pub fn unsubscribe_terminal_output(
    state: State<'_, AppState>,
    webview: Webview,
    session_id: String,
    subscription_id: String,
) -> AppResult<()> {
    crate::browser::trusted(&webview)?;
    state
        .sessions
        .unsubscribe_output(&session_id, webview.label(), &subscription_id)
}

#[tauri::command]
pub async fn start_ssh_session(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    request: StartSshSessionRequest,
    webview: Webview,
) -> AppResult<TerminalSession> {
    let owned = state.inner().clone();
    super::blocking(move || {
        let profile = resolve_ssh_profile(&owned, &webview, &request.profile_id)?;
        owned.sessions.start_session_with_initial_fit(
            app_handle,
            profile,
            request.size,
            request.wait_for_initial_resize,
        )
    })
    .await
}

fn resolve_ssh_profile(
    state: &AppState,
    webview: &Webview,
    profile_id: &str,
) -> AppResult<SshProfile> {
    if crate::jumpserver::is_target(profile_id) {
        crate::browser::trusted(webview)?;
        if state.app_lock.status()?.locked {
            return Err(AppError::new("jumpserver_locked", "请先解锁 Duo SSH。"));
        }
        return state.jumpserver.source(profile_id);
    }
    state.profiles.get_profile(profile_id)?.ok_or_else(|| {
        AppError::new(
            "profile_not_found",
            format!("SSH profile '{profile_id}' does not exist."),
        )
    })
}

#[tauri::command]
pub fn start_local_session(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    request: StartLocalSessionRequest,
) -> AppResult<TerminalSession> {
    state.sessions.start_local_session(app_handle, request.size)
}

#[tauri::command]
pub fn write_ssh_session(
    state: State<'_, AppState>,
    request: WriteSshSessionRequest,
) -> AppResult<()> {
    state
        .sessions
        .write_session(&request.session_id, request.data)
}

#[tauri::command]
pub fn respond_zmodem_prompt(
    state: State<'_, AppState>,
    session_id: String,
    detection_id: String,
    paths: Option<Vec<String>>,
) -> AppResult<()> {
    state
        .sessions
        .respond_zmodem_prompt(&session_id, detection_id, paths)
}

#[tauri::command]
pub fn cancel_zmodem_transfer(
    state: State<'_, AppState>,
    session_id: String,
    detection_id: String,
) -> AppResult<()> {
    state
        .sessions
        .cancel_zmodem_transfer(&session_id, detection_id)
}

#[tauri::command]
pub fn respond_zmodem_conflict(
    state: State<'_, AppState>,
    session_id: String,
    detection_id: String,
    overwrite: bool,
) -> AppResult<()> {
    state
        .sessions
        .respond_zmodem_conflict(&session_id, detection_id, overwrite)
}

#[tauri::command]
pub fn resize_ssh_session(
    state: State<'_, AppState>,
    request: ResizeSshSessionRequest,
) -> AppResult<()> {
    state
        .sessions
        .resize_session(&request.session_id, request.size)
}

#[tauri::command]
pub async fn close_ssh_session(
    state: State<'_, AppState>,
    attention: State<'_, crate::terminal::attention::AgentAttention>,
    session_id: String,
    cleanup_foreground: Option<bool>,
    background_cleanup: Option<bool>,
) -> AppResult<()> {
    attention.invalidate(&session_id);
    if let Some(cleanup) = state
        .sessions
        .detach_ssh_tab(&session_id, cleanup_foreground.unwrap_or(false))?
    {
        let forwards = state.forwards.clone();
        let cleanup = async move {
            tokio::join!(cleanup, forwards.stop_session(&session_id));
        };
        let task = tauri::async_runtime::spawn(cleanup);
        if !background_cleanup.unwrap_or(false) {
            // Window/application shutdown should give the worker time to exit.
            let _ = tokio::time::timeout(std::time::Duration::from_secs(10), task).await;
        }
        return Ok(());
    }
    let result = state.sessions.close_session(&session_id).await;
    state.forwards.stop_session(&session_id).await;
    result
}

#[tauri::command]
pub async fn reconnect_ssh_session(
    app_handle: AppHandle,
    attention: State<'_, crate::terminal::attention::AgentAttention>,
    state: State<'_, AppState>,
    webview: Webview,
    session_id: String,
    size: TerminalSize,
) -> AppResult<()> {
    attention.invalidate(&session_id);
    let session = state.sessions.reconnect_target(&session_id)?;
    let profile = match session.kind {
        TerminalSessionKind::Local => None,
        TerminalSessionKind::Ssh => {
            Some(resolve_ssh_profile(&state, &webview, &session.profile_id)?)
        }
    };
    if matches!(session.status, SessionStatus::Connected) {
        state.forwards.stop_session(&session_id).await;
    }
    state
        .sessions
        .reconnect_session(app_handle, &session_id, profile, size)
        .await
}

#[tauri::command]
pub fn cancel_reconnect(state: State<'_, AppState>, session_id: String) -> AppResult<()> {
    state.sessions.cancel_reconnect(&session_id)
}

/// Answer a host-key trust prompt raised during an SSH connection.
#[tauri::command]
pub fn respond_host_key_prompt(state: State<'_, AppState>, prompt_id: String, accept: bool) {
    state.host_keys.respond(&prompt_id, accept);
}

/// Answer or cancel a keyboard-interactive SSH authentication challenge.
#[tauri::command]
pub fn respond_ssh_auth_prompt(
    state: State<'_, AppState>,
    prompt_id: String,
    responses: Option<Vec<String>>,
) -> AppResult<()> {
    state.ssh_auth_prompts.respond(&prompt_id, responses)
}

fn check_shell_integration_access(state: &AppState, webview: &Webview) -> AppResult<()> {
    crate::browser::trusted(webview)?;
    if state.app_lock.status()?.locked {
        return Err(AppError::new("app_locked", "请先解锁 Duo SSH。"));
    }
    Ok(())
}

#[tauri::command]
pub fn prepare_shell_integration(
    state: State<'_, AppState>,
    webview: Webview,
    session_id: String,
) -> AppResult<crate::models::terminal::ShellIntegrationApproval> {
    check_shell_integration_access(&state, &webview)?;
    state
        .detached_workspaces
        .with_terminal_owner(webview.label(), &session_id, || {
            state
                .sessions
                .prepare_shell_integration(&session_id, webview.label())
        })
}

#[tauri::command]
pub fn enable_shell_integration(
    app: AppHandle,
    state: State<'_, AppState>,
    webview: Webview,
    request: crate::models::terminal::EnableShellIntegrationRequest,
) -> AppResult<()> {
    check_shell_integration_access(&state, &webview)?;
    if request.approval.window_label != webview.label() {
        return Err(AppError::new(
            "shell_integration_owner",
            "终端归属已变化，请重新确认。",
        ));
    }
    state.detached_workspaces.with_terminal_owner(
        webview.label(),
        &request.approval.session_id,
        || {
            state.sessions.enable_shell_integration(&request, |data| {
                let _ = app.emit_to(
                    webview.label(),
                    "terminal-input-observed",
                    crate::models::terminal::TerminalInputEvent {
                        session_id: request.approval.session_id.clone(),
                        data,
                    },
                );
            })
        },
    )
}
