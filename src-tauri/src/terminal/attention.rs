//! Ephemeral notification targets. Never store terminal text or accept navigation URLs.
use crate::{
    app::AppState,
    error::{AppError, AppResult},
    models::terminal::SessionStatus,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State, Webview};
#[cfg(not(windows))]
use tauri_plugin_notification::NotificationExt;

#[cfg(target_os = "macos")]
mod macos;
mod navigation;
#[cfg(windows)]
mod windows;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NotificationPermission {
    Granted,
    Denied,
    Prompt,
    Unavailable,
}

#[cfg(any(target_os = "macos", test))]
fn authorization_needed(request: bool, current: NotificationPermission) -> bool {
    request && current == NotificationPermission::Prompt
}

async fn notification_permission(
    app: &AppHandle,
    request: bool,
) -> AppResult<NotificationPermission> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        macos::permission(request).await
    }
    #[cfg(windows)]
    {
        windows::Transport::permission(&app.config().identifier, request)
            .map(|allowed| match allowed {
                Some(true) => NotificationPermission::Granted,
                Some(false) => NotificationPermission::Denied,
                None => NotificationPermission::Prompt,
            })
            .map_err(|error| windows_notification_error(error.stage, error.hresult))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (app, request);
        Ok(NotificationPermission::Unavailable)
    }
}

#[tauri::command]
pub async fn agent_attention_permission(
    app: AppHandle,
    state: State<'_, AppState>,
    webview: Webview,
    request: bool,
) -> AppResult<NotificationPermission> {
    crate::browser::trusted(&webview)?;
    if request && state.app_lock.status()?.locked {
        return Err(AppError::new("app_locked", "请先解锁 Duo SSH。"));
    }
    notification_permission(&app, request).await
}

/// Only a fixed OS settings destination is accepted; no URL comes from IPC.
#[tauri::command]
pub fn agent_attention_open_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    webview: Webview,
) -> AppResult<()> {
    crate::browser::trusted(&webview)?;
    if state.app_lock.status()?.locked {
        return Err(AppError::new("app_locked", "请先解锁 Duo SSH。"));
    }
    #[cfg(any(target_os = "macos", windows))]
    {
        use tauri_plugin_opener::OpenerExt;
        #[cfg(target_os = "macos")]
        let url = "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.dssh.desktop";
        #[cfg(windows)]
        let url = "ms-settings:notifications";
        app.opener().open_url(url, None::<&str>).map_err(|_| {
            AppError::new(
                "agent_notification_settings",
                "无法打开系统通知设置，请在系统设置中找到 Duo SSH 的通知权限。",
            )
        })
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = app;
        Err(AppError::new(
            "agent_notification_settings",
            "请在操作系统设置中检查通知权限。",
        ))
    }
}

const EVENT: &str = "terminal://agent-attention";
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NoticeKind {
    #[default]
    Interaction,
    Completion,
}
impl NoticeKind {
    fn message(self) -> &'static str {
        match self {
            Self::Interaction => "编程智能体需要你处理，点击前往终端。",
            Self::Completion => "编程智能体任务已完成，点击前往终端。",
        }
    }
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attention {
    pub session_id: String,
    pub generation: u64,
    pub request_id: String,
    pub pending: bool,
    pub clicked: bool,
    pub kind: NoticeKind,
}
struct Entry {
    target: Attention,
    notification_id: i32,
    last_sent: Option<Instant>,
}
struct Registry {
    epoch: String,
    entries: HashMap<String, Entry>,
    next: u64,
}
impl Default for Registry {
    fn default() -> Self {
        Self {
            entries: HashMap::new(),
            next: 0,
            epoch: format!("{:032x}", rand::random::<u128>()),
        }
    }
}
impl Registry {
    fn validate_generation(&self, session_id: &str, generation: u64) -> AppResult<()> {
        if self
            .entries
            .get(session_id)
            .is_some_and(|entry| entry.target.generation == generation)
        {
            Ok(())
        } else {
            Err(failure())
        }
    }
    fn update(
        &mut self,
        request: &AttentionUpdate,
        background: bool,
        now: Instant,
    ) -> AppResult<(Attention, Option<i32>)> {
        let entry = self.entries.get(&request.session_id).ok_or_else(failure)?;
        if entry.target.generation != request.generation {
            return Err(failure());
        }
        let new_request = entry.target.request_id != request.request_id;
        if !new_request && !entry.target.pending && request.pending {
            return Ok((entry.target.clone(), None));
        }
        self.next += u64::from(new_request);
        let notification_id = (self.next % i32::MAX as u64) as i32;
        let entry = self
            .entries
            .get_mut(&request.session_id)
            .ok_or_else(failure)?;
        if new_request {
            entry.notification_id = 0;
        }
        entry.target.request_id.clone_from(&request.request_id);
        entry.target.pending = request.pending;
        entry.target.kind = request.kind;
        entry.target.clicked = false;
        let send = new_request
            && request.pending
            && request.desktop
            && background
            && entry
                .last_sent
                .is_none_or(|sent| now.duration_since(sent) >= Duration::from_secs(2));
        if send {
            entry.last_sent = Some(now);
            entry.notification_id = notification_id;
        }
        Ok((entry.target.clone(), send.then_some(notification_id)))
    }
    fn activate(&mut self, notification_id: i32, epoch: &str) -> Option<Attention> {
        if self.epoch != epoch {
            return None;
        }
        let entry = self
            .entries
            .values_mut()
            .find(|entry| notification_id > 0 && entry.notification_id == notification_id)?;
        if entry.target.request_id.is_empty() {
            return None;
        }
        entry.target.clicked = true;
        Some(entry.target.clone())
    }

    fn target(&self, session_id: &str, generation: u64, request_id: &str) -> AppResult<Attention> {
        let target = &self.entries.get(session_id).ok_or_else(failure)?.target;
        if target.generation != generation
            || target.request_id != request_id
            || request_id.is_empty()
        {
            return Err(AppError::new(
                "agent_attention_expired",
                "该交互提醒已失效。",
            ));
        }
        Ok(target.clone())
    }
}

#[derive(Default)]
pub struct AgentAttention(Mutex<Registry>, #[cfg(windows)] windows::Transport);
/// Never surface COM's arbitrary message text or terminal content.
#[cfg(any(windows, test))]
fn windows_notification_error(stage: &str, hresult: i32) -> AppError {
    let stage = match stage {
        "runtime" => "初始化通知运行时",
        "identity" => "创建通知身份",
        "permission" => "查询通知权限",
        "content" => "准备通知内容",
        "activation" => "注册通知点击",
        "send" => "发送通知",
        _ => "调用通知服务",
    };
    let hint = match hresult as u32 {
        0x80070490 => {
            "请使用安装版并检查开始菜单中的 Duo SSH（dssh）快捷方式；必要时使用安装程序修复安装。"
        }
        0x80040154 => "Windows 通知组件未注册，请检查 Windows 通知服务和系统组件。",
        0x80070005 => "请检查系统通知设置及组织策略是否允许此应用。",
        _ => "请检查系统通知设置、通知服务和安装版应用身份。",
    };
    AppError::new(
        "agent_notification_windows",
        format!(
            "Windows {stage}失败（HRESULT 0x{:08X}）。{hint}",
            hresult as u32
        ),
    )
}

fn failure() -> AppError {
    AppError::new("agent_attention", "交互提醒暂不可用，请直接查看终端。")
}
fn live(state: &AppState, id: &str) -> AppResult<()> {
    if state
        .sessions
        .list_sessions()?
        .iter()
        .any(|s| s.id == id && matches!(s.status, SessionStatus::Connected))
    {
        Ok(())
    } else {
        Err(AppError::new(
            "agent_attention_expired",
            "该交互提醒已失效。",
        ))
    }
}
impl AgentAttention {
    pub fn invalidate(&self, id: &str) {
        if let Ok(mut registry) = self.0.lock() {
            registry.entries.remove(id);
        }
        #[cfg(windows)]
        self.1.clear(id);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttentionUpdate {
    session_id: String,
    generation: u64,
    request_id: String,
    pending: bool,
    desktop: bool,
    #[serde(default)]
    kind: NoticeKind,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StatusTerminator {
    Bell,
    St,
}
impl StatusTerminator {
    fn reply(&self) -> String {
        let terminator = match self {
            Self::Bell => "\x07",
            Self::St => "\x1b\\",
        };
        format!(
            "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth{terminator}"
        )
    }
}

/// Only the fixed capability response can be written, never payload-supplied input.
#[tauri::command]
pub fn agent_attention_reply(
    state: State<'_, AppState>,
    store: State<'_, AgentAttention>,
    webview: Webview,
    session_id: String,
    generation: u64,
    terminator: StatusTerminator,
) -> AppResult<()> {
    crate::browser::trusted(&webview)?;
    state
        .detached_workspaces
        .with_terminal_owner(webview.label(), &session_id, || {
            live(&state, &session_id)?;
            store
                .0
                .lock()
                .map_err(|_| failure())?
                .validate_generation(&session_id, generation)?;
            state
                .sessions
                .write_session(&session_id, terminator.reply())
        })
}
#[tauri::command]
pub fn agent_attention_attach(
    state: State<'_, AppState>,
    store: State<'_, AgentAttention>,
    webview: Webview,
    session_id: String,
) -> AppResult<Attention> {
    crate::browser::trusted(&webview)?;
    state
        .detached_workspaces
        .with_terminal_owner(webview.label(), &session_id, || {
            let sessions = state.sessions.list_sessions()?;
            if !sessions.iter().any(|session| session.id == session_id) {
                return Err(failure());
            }
            let mut registry = store.0.lock().map_err(|_| failure())?;
            registry
                .entries
                .retain(|id, _| sessions.iter().any(|session| &session.id == id));
            if let Some(entry) = registry.entries.get(&session_id) {
                return Ok(entry.target.clone());
            }
            registry.next += 1;
            let target = Attention {
                session_id: session_id.clone(),
                generation: registry.next,
                request_id: String::new(),
                pending: false,
                clicked: false,
                kind: NoticeKind::Interaction,
            };
            registry.entries.insert(
                session_id.clone(),
                Entry {
                    target: target.clone(),
                    notification_id: 0,
                    last_sent: None,
                },
            );
            Ok(target)
        })
}

#[tauri::command]
pub async fn agent_attention_update(
    app: AppHandle,
    state: State<'_, AppState>,
    store: State<'_, AgentAttention>,
    webview: Webview,
    request: AttentionUpdate,
) -> AppResult<Attention> {
    crate::browser::trusted(&webview)?;
    if request.request_id.len() > 64
        || !request
            .request_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(failure());
    }
    let desktop_allowed = request.pending
        && request.desktop
        && notification_permission(&app, false)
            .await
            .unwrap_or(NotificationPermission::Unavailable)
            == NotificationPermission::Granted;
    // Wry getters wait for the UI thread, which can itself be waiting for
    // the workspace lock in a synchronous command. Sample before locking.
    let background = desktop_allowed
        && (webview.window().is_minimized().unwrap_or(true)
            || !webview.window().is_focused().unwrap_or(false));
    state
        .detached_workspaces
        .with_terminal_owner(webview.label(), &request.session_id, || {
            if request.pending {
                live(&state, &request.session_id)?;
            }
            let mut registry = store.0.lock().map_err(|_| failure())?;
            #[cfg(windows)]
            let clear = !request.pending
                || registry
                    .entries
                    .get(&request.session_id)
                    .is_some_and(|entry| entry.target.request_id != request.request_id);
            let mut update = AttentionUpdate {
                session_id: request.session_id.clone(),
                generation: request.generation,
                request_id: request.request_id.clone(),
                pending: request.pending,
                desktop: request.desktop,
                kind: request.kind,
            };
            update.desktop = desktop_allowed;
            let (target, notification_id) = registry.update(&update, background, Instant::now())?;
            let epoch = registry.epoch.clone();
            drop(registry);
            #[cfg(windows)]
            if clear {
                store.1.clear(&update.session_id);
            }
            let _ = app.emit_to(webview.label(), EVENT, &target);
            if let Some(notification_id) = notification_id {
                #[cfg(windows)]
                {
                    let clicked_app = app.clone();
                    store
                        .1
                        .show(
                            &app.config().identifier,
                            &update.session_id,
                            notification_id,
                            target.kind.message(),
                            std::sync::Arc::new(move |id| activate(&clicked_app, id, &epoch)),
                        )
                        .map_err(|error| windows_notification_error(error.stage, error.hresult))?;
                }
                #[cfg(not(windows))]
                app.notification()
                    .builder()
                    .id(notification_id)
                    .extra("attentionEpoch", &epoch)
                    .title("Duo SSH")
                    .body(target.kind.message())
                    .show()
                    .map_err(|_| failure())?;
            }
            Ok(target)
        })
}

#[tauri::command]
pub fn agent_attention_open(
    state: State<'_, AppState>,
    store: State<'_, AgentAttention>,
    webview: Webview,
    session_id: String,
    generation: u64,
    request_id: String,
) -> AppResult<Attention> {
    crate::browser::trusted(&webview)?;
    if state.app_lock.status()?.locked {
        return Err(AppError::new("app_locked", "请先解锁 Duo SSH。"));
    }
    state
        .detached_workspaces
        .with_terminal_owner(webview.label(), &session_id, || {
            live(&state, &session_id)?;
            store
                .0
                .lock()
                .map_err(|_| failure())?
                .target(&session_id, generation, &request_id)
        })
}

fn expired(app: &AppHandle) {
    let _ = app.emit("terminal://agent-attention-expired", ());
}

fn activate(app: &AppHandle, notification_id: i32, epoch: &str) {
    let target = app
        .state::<AgentAttention>()
        .0
        .lock()
        .ok()
        .and_then(|mut registry| registry.activate(notification_id, epoch));
    let Some(target) = target else {
        expired(app);
        return;
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if navigation::navigate(&WindowNavigation(&handle), &target).is_err() {
            expired(&handle);
        }
    });
}

struct WindowNavigation<'a>(&'a AppHandle);
impl navigation::Navigation for WindowNavigation<'_> {
    fn validate(&self, target: &Attention) -> AppResult<()> {
        let store = self.0.state::<AgentAttention>();
        store.0.lock().map_err(|_| failure())?.target(
            &target.session_id,
            target.generation,
            &target.request_id,
        )?;
        if let Err(error) = live(&self.0.state::<AppState>(), &target.session_id) {
            store.invalidate(&target.session_id);
            return Err(error);
        }
        Ok(())
    }
    fn owner(&self, session_id: &str) -> AppResult<String> {
        self.0
            .state::<AppState>()
            .detached_workspaces
            .terminal_owner(session_id)
    }
    fn open_if_owned(&self, owner: &str, target: &Attention) -> AppResult<()> {
        let state = self.0.state::<AppState>();
        state
            .detached_workspaces
            .with_terminal_owner(owner, &target.session_id, || {
                // Validate again while ownership is stable, before touching a window.
                self.validate(target)?;
                let window = self.0.get_webview_window(owner).ok_or_else(|| {
                    AppError::new("agent_attention_expired", "该交互提醒已失效。")
                })?;
                window.unminimize().map_err(|_| failure())?;
                window.show().map_err(|_| failure())?;
                window.set_focus().map_err(|_| failure())?;
                self.0.emit_to(owner, EVENT, target).map_err(|_| failure())
            })
    }
}

pub fn install(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    app.manage(AgentAttention::default());
    #[cfg(not(windows))]
    {
        let handle = app.clone();
        app.notification().on_action(move |action| {
            if action.action_id() == "tap"
                && let Some(notification) = action.notification()
            {
                activate(
                    &handle,
                    notification.id(),
                    notification
                        .extra()
                        .get("attentionEpoch")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or(""),
                );
            }
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn registry() -> Registry {
        let mut registry = Registry::default();
        registry.entries.insert(
            "pty-a".into(),
            Entry {
                target: Attention {
                    session_id: "pty-a".into(),
                    generation: 7,
                    request_id: String::new(),
                    pending: false,
                    clicked: false,
                    kind: NoticeKind::Interaction,
                },
                notification_id: 0,
                last_sent: None,
            },
        );
        registry
    }
    fn request(id: &str) -> AttentionUpdate {
        AttentionUpdate {
            session_id: "pty-a".into(),
            generation: 7,
            request_id: id.into(),
            pending: true,
            desktop: true,
            kind: NoticeKind::Interaction,
        }
    }
    #[test]
    fn completion_keeps_its_kind_and_invalidates_the_old_click_target() {
        let mut registry = registry();
        let now = Instant::now();
        let (_, old_id) = registry.update(&request("question"), true, now).unwrap();
        let mut completed = request("completed");
        completed.kind = NoticeKind::Completion;
        let (target, id) = registry
            .update(&completed, true, now + Duration::from_secs(3))
            .unwrap();
        assert_eq!(target.kind, NoticeKind::Completion);
        assert!(
            registry
                .activate(old_id.unwrap(), &registry.epoch.clone())
                .is_none()
        );
        let clicked = registry
            .activate(id.unwrap(), &registry.epoch.clone())
            .unwrap();
        assert_eq!(clicked.kind, NoticeKind::Completion);
        assert_eq!(clicked.request_id, "completed");
        assert!(
            registry
                .update(&completed, true, now + Duration::from_secs(6))
                .unwrap()
                .1
                .is_none()
        );
    }

    #[test]
    fn notification_kind_is_a_closed_enum_with_compatible_default() {
        let legacy =
            r#"{"sessionId":"pty-a","generation":7,"requestId":"a","pending":true,"desktop":true}"#;
        let parsed: AttentionUpdate = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.kind, NoticeKind::Interaction);
        assert!(serde_json::from_str::<NoticeKind>(r#""arbitrary content""#).is_err());
        assert_eq!(
            NoticeKind::Completion.message(),
            "编程智能体任务已完成，点击前往终端。"
        );
    }
    #[test]
    fn program_status_reply_is_fixed_and_rejects_stale_generation() {
        let registry = registry();
        assert!(registry.validate_generation("pty-a", 7).is_ok());
        assert!(registry.validate_generation("pty-a", 8).is_err());
        assert!(registry.validate_generation("other", 7).is_err());
        for (terminator, suffix) in [
            (StatusTerminator::Bell, "\x07"),
            (StatusTerminator::St, "\x1b\\"),
        ] {
            assert_eq!(
                terminator.reply(),
                format!(
                    "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth{suffix}"
                )
            );
            assert!(!terminator.reply().contains('\n'));
            assert!(!terminator.reply().contains('\r'));
        }
        assert!(serde_json::from_str::<StatusTerminator>(r#""arbitrary input""#).is_err());
    }
    #[test]
    fn redraw_viewed_requests_and_foreground_do_not_resend() {
        let mut registry = registry();
        let now = Instant::now();
        assert!(
            registry
                .update(&request("first"), true, now)
                .unwrap()
                .1
                .is_some()
        );
        assert!(
            registry
                .update(&request("first"), true, now)
                .unwrap()
                .1
                .is_none()
        );
        registry.entries.get_mut("pty-a").unwrap().target.clicked = true;
        let mut viewed = request("first");
        viewed.pending = false;
        assert!(!registry.update(&viewed, true, now).unwrap().0.clicked);
        let (target, send) = registry
            .update(&request("first"), true, now + Duration::from_secs(3))
            .unwrap();
        assert!(!target.pending);
        assert!(send.is_none());
        assert!(
            registry
                .update(&request("second"), false, now + Duration::from_secs(4))
                .unwrap()
                .1
                .is_none()
        );
    }
    #[test]
    fn rate_limit_retains_latest_request_and_stale_generation_never_routes() {
        let mut registry = registry();
        let now = Instant::now();
        registry.update(&request("first"), true, now).unwrap();
        let (latest, send) = registry
            .update(&request("second"), true, now + Duration::from_millis(200))
            .unwrap();
        assert!(latest.pending);
        assert!(send.is_none());
        assert_eq!(registry.entries["pty-a"].notification_id, 0);
        assert!(registry.target("pty-a", 7, "first").is_err());
        assert!(registry.target("pty-a", 6, "second").is_err());
        assert!(registry.target("other-pty", 7, "second").is_err());
        assert!(registry.target("pty-a", 7, "second").is_ok());
        let mut stale = request("third");
        stale.generation = 6;
        assert!(registry.update(&stale, true, now).is_err());
        let mut ended = request("");
        ended.pending = false;
        registry.update(&ended, false, now).unwrap();
        assert!(registry.target("pty-a", 7, "second").is_err());
        assert!(registry.target("pty-a", 7, "").is_err());
    }
    #[test]
    fn windows_notification_errors_keep_stage_and_hresult_without_raw_messages() {
        for (stage, name) in [
            ("runtime", "初始化"),
            ("identity", "身份"),
            ("permission", "权限"),
            ("activation", "点击"),
            ("send", "发送"),
        ] {
            let error = windows_notification_error(stage, 0x80070490_u32 as i32);
            assert_eq!(error.code, "agent_notification_windows");
            assert!(error.message.contains(name));
            assert!(error.message.contains("0x80070490"));
            assert!(error.message.contains("快捷方式"));
        }
        let error = windows_notification_error("private/path/token", 0x81234567_u32 as i32);
        assert!(error.message.contains("0x81234567"));
        assert!(!error.message.contains("private"));
    }

    #[test]
    fn payload_has_no_terminal_content_and_rejects_unexpected_fields() {
        assert!(serde_json::from_str::<AttentionUpdate>(r#"{"sessionId":"a","generation":1,"requestId":"r","pending":true,"desktop":true,"url":"https://example.invalid"}"#).is_err());
        let target = &registry().entries["pty-a"].target;
        let value = serde_json::to_value(target).unwrap();
        assert_eq!(value.as_object().unwrap().len(), 6);
        assert_eq!(value.get("kind").unwrap(), "interaction");
        assert!(value.get("sessionId").is_some());
        assert!(value.get("title").is_none());
        assert!(value.get("command").is_none());
    }
    #[test]
    fn permission_is_requested_only_by_explicit_enable_and_only_once() {
        for permission in [
            NotificationPermission::Granted,
            NotificationPermission::Denied,
            NotificationPermission::Unavailable,
        ] {
            assert!(!authorization_needed(true, permission));
            assert!(!authorization_needed(false, permission));
        }
        assert!(!authorization_needed(false, NotificationPermission::Prompt));
        assert!(authorization_needed(true, NotificationPermission::Prompt));
        assert_eq!(
            serde_json::to_value(NotificationPermission::Unavailable).unwrap(),
            "unavailable"
        );
    }
    #[test]
    fn native_ids_are_invalidated_by_answers_new_requests_and_process_restart() {
        let mut registry = registry();
        let epoch = registry.epoch.clone();
        let now = Instant::now();
        let first = registry
            .update(&request("first"), true, now)
            .unwrap()
            .1
            .unwrap();
        assert_eq!(
            registry.activate(first, &epoch).unwrap().request_id,
            "first"
        );
        registry
            .update(&request("second"), true, now + Duration::from_secs(3))
            .unwrap();
        assert!(registry.activate(first, &epoch).is_none());
        let mut ended = request("");
        ended.pending = false;
        registry
            .update(&ended, false, now + Duration::from_secs(4))
            .unwrap();
        assert!(registry.activate(first, &epoch).is_none());
        assert!(Registry::default().activate(first, &epoch).is_none());
        // Even after the new process has reused the same numeric id, old metadata
        // must not route into its new session/request.
        let mut restarted = super::tests::registry();
        let new_epoch = restarted.epoch.clone();
        let reused = restarted
            .update(&request("new-process"), true, now)
            .unwrap()
            .1
            .unwrap();
        assert_eq!(first, reused);
        assert_ne!(epoch, new_epoch);
        assert!(restarted.activate(first, &epoch).is_none());
        assert_eq!(
            restarted.activate(reused, &new_epoch).unwrap().request_id,
            "new-process"
        );
        assert!(registry.activate(0, &epoch).is_none());
    }
}
