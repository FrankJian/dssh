//! Keep Activated subscribed while the toast resides in Notification Center.
//! A banner timeout does not end the lifetime of an actionable request.
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use windows::{
    Data::Xml::Dom::XmlDocument,
    Foundation::TypedEventHandler,
    UI::Notifications::{
        NotificationSetting, ToastNotification, ToastNotificationManager, ToastNotifier,
    },
    Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    core::{HSTRING, IInspectable, Result as WinResult},
};

#[derive(Debug)]
pub struct ToastError {
    pub stage: &'static str,
    pub hresult: i32,
}
type Result<T> = std::result::Result<T, ToastError>;
fn step<T>(stage: &'static str, result: WinResult<T>) -> Result<T> {
    result.map_err(|error| ToastError {
        stage,
        hresult: error.code().0,
    })
}

struct Apartment(bool);
impl Apartment {
    fn enter() -> WinResult<Self> {
        // SAFETY: Every successful RoInitialize is balanced on the same thread.
        // RPC_E_CHANGED_MODE means Tauri already initialized a usable STA.
        match unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
            Ok(()) => Ok(Self(true)),
            Err(error) if error.code().0 == 0x80010106_u32 as i32 => Ok(Self(false)),
            Err(error) => Err(error),
        }
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { RoUninitialize() };
        }
    }
}

struct TrackedToast {
    toast: ToastNotification,
    notifier: ToastNotifier,
    token: i64,
    tag: HSTRING,
    app_id: HSTRING,
}
impl Drop for TrackedToast {
    fn drop(&mut self) {
        let _apartment = Apartment::enter().ok();
        let _ = self.toast.RemoveActivated(self.token);
        let _ = self.notifier.Hide(&self.toast);
        if let Ok(history) = ToastNotificationManager::History() {
            let _ =
                history.RemoveGroupedTagWithId(&self.tag, &HSTRING::from("agent"), &self.app_id);
        }
    }
}

#[derive(Default)]
pub struct Transport(Mutex<HashMap<String, TrackedToast>>);
impl Transport {
    pub fn allowed(app_id: &str) -> Result<bool> {
        let _apartment = step("runtime", Apartment::enter())?;
        let notifier = step(
            "identity",
            ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id)),
        )?;
        Ok(step("permission", notifier.Setting())? == NotificationSetting::Enabled)
    }
    pub fn clear(&self, session_id: &str) {
        // Drop outside the mutex: removing a native toast may dispatch events.
        let removed = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(session_id);
        drop(removed);
    }
    pub fn show(
        &self,
        app_id: &str,
        session_id: &str,
        id: i32,
        clicked: Arc<dyn Fn(i32) + Send + Sync>,
    ) -> Result<()> {
        let _apartment = step("runtime", Apartment::enter())?;
        self.clear(session_id);
        let app_id = HSTRING::from(app_id);
        let notifier = step(
            "identity",
            ToastNotificationManager::CreateToastNotifierWithId(&app_id),
        )?;
        let xml = step("content", XmlDocument::new())?;
        // Fixed content only. No terminal output or launch/URL arguments.
        step("content", xml.LoadXml(&HSTRING::from("<toast><visual><binding template=\"ToastGeneric\"><text>Duo SSH</text><text>编程智能体需要你处理，点击前往终端。</text></binding></visual></toast>")))?;
        let toast = step("content", ToastNotification::CreateToastNotification(&xml))?;
        let tag = HSTRING::from(format!("a{id:x}"));
        step("content", toast.SetTag(&tag))?;
        step("content", toast.SetGroup(&HSTRING::from("agent")))?;
        let handler = TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, _| {
            clicked(id);
            Ok(())
        });
        let token = step("activation", toast.Activated(&handler))?;
        let tracked = TrackedToast {
            toast,
            notifier,
            token,
            tag,
            app_id,
        };
        // Insert before Show so an immediate activation can resolve its target.
        let toast = tracked.toast.clone();
        let notifier = tracked.notifier.clone();
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(session_id.to_owned(), tracked);
        if let Err(error) = notifier.Show(&toast) {
            self.clear(session_id);
            return Err(ToastError {
                stage: "send",
                hresult: error.code().0,
            });
        }
        Ok(())
    }
}
