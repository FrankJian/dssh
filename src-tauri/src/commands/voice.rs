use crate::ai::offline_voice::{Change, Status, Store};
use crate::{
    ai::voice::{self, Action, Microphone},
    app::AppState,
    browser,
    error::{AppError, AppResult},
    models::ai::{AiProtocol, AiProviderConfig, AiVoiceRequest},
};
use std::sync::Arc;
use tauri::{Manager, State, Webview, ipc::Channel};

fn check(webview: &Webview, state: &AppState, id: &str) -> AppResult<()> {
    browser::trusted(webview)?;
    if state.app_lock.status()?.locked {
        return Err(AppError::new("app_locked", "请先解锁 Duo SSH。"));
    }
    state.profiles.require_ai_conversation(webview.label(), id)
}

fn provider(
    webview: &Webview,
    state: &AppState,
    request: &AiVoiceRequest,
) -> AppResult<AiProviderConfig> {
    check(webview, state, &request.conversation_id)?;
    if request.id.is_empty()
        || request.id.len() > 128
        || request.model.trim().is_empty()
        || request.model.len() > 256
        || request.model.chars().any(char::is_control)
    {
        return Err(AppError::new("ai_voice", "请检查语音输入的模型配置。"));
    }
    state.profiles.get_ai_provider(&request.provider_id)
}

#[tauri::command]
pub(crate) async fn ai_voice_settings(
    webview: Webview,
    state: State<'_, AppState>,
    store: State<'_, Arc<Store>>,
    change: Option<Change>,
) -> AppResult<Status> {
    browser::trusted(&webview)?;
    if state.app_lock.status()?.locked {
        return Err(AppError::new("app_locked", "请先解锁 Duo SSH。"));
    }
    store.update(change)
}

#[tauri::command]
pub(crate) async fn ai_voice_record(
    webview: Webview,
    state: State<'_, AppState>,
    microphone: State<'_, Microphone>,
    request: AiVoiceRequest,
    progress: Channel<voice::Progress>,
    store: State<'_, Arc<Store>>,
    offline: bool,
) -> AppResult<String> {
    check(&webview, &state, &request.conversation_id)?;
    store.require(!offline)?;
    let service = if offline {
        None
    } else {
        Some(provider(&webview, &state, &request)?)
    };
    if service
        .as_ref()
        .is_some_and(|s| s.kind == AiProtocol::Anthropic)
    {
        return Err(AppError::new(
            "ai_voice",
            "请选择支持 OpenAI 兼容转写接口的服务。",
        ));
    }
    let (_lease, mut control) = microphone.acquire(webview.label(), &request.id)?;
    #[cfg(target_os = "macos")]
    tokio::select! {
        result=voice::authorize()=>result?,
        _=control.changed()=>return Err(AppError::new("ai_voice","已取消录音。")),
    }
    let app = webview.app_handle().clone();
    let owner = webview.label().to_owned();
    let lock = state.app_lock.clone();
    let rx = control.clone();
    let current = store.inner().clone();
    let wav = super::blocking(move || {
        voice::capture(rx, progress, || {
            lock.status().is_ok_and(|s| !s.locked)
                && current.enabled()
                && app.get_webview(&owner).is_some()
        })
    })
    .await?;
    check(&webview, &state, &request.conversation_id)?;
    store.require(!offline)?;
    if *control.borrow_and_update() != Action::Finish {
        return Err(AppError::new("ai_voice", "录音已取消。"));
    }
    let worker = control.clone();
    let transcription = async {
        match service {
            None => store.recognize(wav, worker).await,
            Some(service) => voice::transcribe(&service, request.model, wav).await,
        }
    };
    tokio::select! {
        biased;
        _=control.changed()=>Err(AppError::new("ai_voice","已取消转写。")),
        result=transcription=>{
            store.require(!offline)?;
            check(&webview,&state,&request.conversation_id)?;
            result
        },
    }
}

#[tauri::command]
pub(crate) fn ai_voice_control(
    webview: Webview,
    microphone: State<'_, Microphone>,
    id: String,
    cancel: bool,
) -> AppResult<()> {
    browser::trusted(&webview)?;
    microphone.control(
        webview.label(),
        &id,
        if cancel {
            Action::Cancel
        } else {
            Action::Finish
        },
    )
}

#[tauri::command]
pub(crate) async fn ai_voice_polish(
    webview: Webview,
    state: State<'_, AppState>,
    request: AiVoiceRequest,
    text: String,
    store: State<'_, Arc<Store>>,
) -> AppResult<String> {
    if !store.enabled() {
        return Err(AppError::new("ai_voice", "语音输入未开启。"));
    }
    let mut service = provider(&webview, &state, &request)?;
    if text.trim().is_empty()
        || text.len() > 64000
        || (service.model != request.model && !service.models.iter().any(|m| m.id == request.model))
    {
        return Err(AppError::new("ai_voice", "请检查整理模型和转写文本。"));
    }
    service.model = request.model;
    let result = voice::polish(&service, text).await?;
    check(&webview, &state, &request.conversation_id)?;
    Ok(result)
}
