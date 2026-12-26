mod catalog;
pub mod discovery;
mod entrypoint;
pub(super) mod process_tree;
mod runtime;
pub mod types;
mod workspace;

pub use runtime::run;

use crate::{
    app::AppState,
    browser,
    error::{AppError, AppResult},
};
use tauri::{Emitter, Manager, State, Webview, WebviewWindow};
use types::{AgentConfig, AgentInstallation, LocalChoice, LocalSelection};

fn unlocked(state: &AppState) -> AppResult<()> {
    if state.app_lock.status()?.locked {
        Err(AppError::new("app_locked", "请先解锁 Duo SSH。"))
    } else {
        Ok(())
    }
}

#[tauri::command]
pub async fn ai_local_agent_models(
    webview: Webview,
    state: State<'_, AppState>,
    config: AgentConfig,
) -> AppResult<Vec<catalog::LocalModel>> {
    browser::trusted(&webview)?;
    unlocked(&state)?;
    if config.engine != types::Engine::Dsh {
        return Ok(Vec::new());
    }
    let home = std::env::var_os("DSH_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
            std::env::var_os(key).map(|home| std::path::PathBuf::from(home).join(".dsh"))
        })
        .ok_or_else(|| AppError::new("local_agent_models", "无法定位 Harness 配置目录。"))?;
    tauri::async_runtime::spawn_blocking(move || catalog::read(&home, &config.profile))
        .await
        .map_err(|_| AppError::new("local_agent_models", "无法读取 Harness 模型列表。"))?
}

#[tauri::command]
pub async fn ai_local_agents(
    webview: Webview,
    state: State<'_, AppState>,
) -> AppResult<Vec<AgentInstallation>> {
    browser::trusted(&webview)?;
    unlocked(&state)?;
    let configs = state.profiles.local_agent_configs()?;
    let mut results = Vec::new();
    for config in configs {
        results.push(discovery::inspect(config).await);
    }
    Ok(results)
}

#[tauri::command]
pub async fn ai_save_local_agent(
    webview: Webview,
    state: State<'_, AppState>,
    config: AgentConfig,
) -> AppResult<AgentInstallation> {
    browser::trusted(&webview)?;
    unlocked(&state)?;
    for value in [
        &config.executable,
        &config.node_executable,
        &config.model,
        &config.profile,
    ] {
        if value.len() > 4096 || value.chars().any(char::is_control) {
            return Err(AppError::new(
                "local_agent_config",
                "本地 Agent 配置包含无效字符。",
            ));
        }
    }
    if config.profile.is_empty()
        || !config
            .profile
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err(AppError::new(
            "local_agent_config",
            "Profile 只能包含字母、数字、下划线或短横线。",
        ));
    }
    let result = discovery::inspect(config.clone()).await;
    state.profiles.save_local_agent_config(&config)?;
    let _ = webview.app_handle().emit("ai-local-agents-changed", ());
    Ok(result)
}

#[tauri::command]
pub async fn ai_select_local_agent(
    window: WebviewWindow,
    webview: Webview,
    state: State<'_, AppState>,
    conversation_id: String,
    selection: Option<LocalChoice>,
    transfer_history: Option<bool>,
    new_session: Option<bool>,
) -> AppResult<Option<LocalSelection>> {
    browser::trusted(&webview)?;
    unlocked(&state)?;
    let _reservation = state.ai.reserve_conversation(
        window.label(),
        &conversation_id,
        &format!("select-{conversation_id}"),
    )?;
    state
        .profiles
        .require_ai_conversation(window.label(), &conversation_id)?;
    let selection = selection
        .map(|choice| {
            if choice.model.len() > 256 || choice.model.chars().any(char::is_control) {
                return Err(AppError::new("local_agent_model", "无效的模型名称。"));
            }
            let root =
                window.app_handle().path().app_data_dir().map_err(|_| {
                    AppError::new("local_agent_workspace", "无法定位应用数据目录。")
                })?;
            let cwd = workspace::prepare(&root, &conversation_id, choice.engine)?;
            Ok(LocalSelection {
                engine: choice.engine,
                cwd: cwd.to_string_lossy().into_owned(),
                model: choice.model,
            })
        })
        .transpose()?;
    let context = if selection.is_some() && transfer_history == Some(true) {
        Some(
            state
                .profiles
                .local_agent_context_to_transfer(window.label(), &conversation_id)?,
        )
    } else {
        None
    };
    state.profiles.set_local_agent_selection_with_context(
        window.label(),
        &conversation_id,
        selection.as_ref(),
        context.as_deref(),
        new_session == Some(true),
    )?;
    Ok(selection)
}
