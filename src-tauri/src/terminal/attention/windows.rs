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
    pub fn permission(app_id: &str, request: bool) -> Result<Option<bool>> {
        let _apartment = step("runtime", Apartment::enter())?;
        let notifier = step(
            "identity",
            ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id)),
        )?;
        let current = notification_setting(notifier.Setting())?;
        if current.is_some() || !request {
            return Ok(current);
        }
        // On first use Windows can return ERROR_NOT_FOUND until Show creates
        // the sender's notification settings. Only an explicit opt-in may
        // initialize them. Do not infer permission from this error or write
        // Windows' private settings registry keys ourselves.
        let xml = step("content", XmlDocument::new())?;
        step("content", xml.LoadXml(&HSTRING::from("<toast><visual><binding template=\"ToastGeneric\"><text>Duo SSH</text><text>桌面通知已启用。</text></binding></visual></toast>")))?;
        let toast = step("content", ToastNotification::CreateToastNotification(&xml))?;
        step("content", toast.SetSuppressPopup(true))?;
        step("send", notifier.Show(&toast))?;
        // This initializes a sender, not an actionable session notification.
        // Withdraw it immediately; it has no navigation or activation payload.
        let setting = notification_setting(notifier.Setting());
        let hidden = step("send", notifier.Hide(&toast));
        hidden?;
        setting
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
        message: &str,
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
        step("content", xml.LoadXml(&HSTRING::from(format!("<toast><visual><binding template=\"ToastGeneric\"><text>Duo SSH</text><text>{message}</text></binding></visual></toast>"))))?;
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

fn notification_setting(setting: WinResult<NotificationSetting>) -> Result<Option<bool>> {
    match setting {
        Ok(setting) => Ok(Some(setting == NotificationSetting::Enabled)),
        Err(error) if error.code().0 == 0x80070490_u32 as i32 => Ok(None),
        Err(error) => Err(ToastError {
            stage: "permission",
            hresult: error.code().0,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::core::{Error, HRESULT};

    #[test]
    fn first_use_is_undetermined_and_other_errors_are_preserved() {
        assert_eq!(
            notification_setting(Ok(NotificationSetting::Enabled)).unwrap(),
            Some(true)
        );
        for setting in [
            NotificationSetting::DisabledForApplication,
            NotificationSetting::DisabledForUser,
            NotificationSetting::DisabledByGroupPolicy,
            NotificationSetting::DisabledByManifest,
        ] {
            assert_eq!(notification_setting(Ok(setting)).unwrap(), Some(false));
        }
        assert_eq!(
            notification_setting(Err(Error::from_hresult(HRESULT(0x80070490_u32 as i32)))).unwrap(),
            None
        );
        let error = notification_setting(Err(Error::from_hresult(HRESULT(0x80070005_u32 as i32))))
            .unwrap_err();
        assert_eq!(error.stage, "permission");
        assert_eq!(error.hresult, 0x80070005_u32 as i32);
    }
}
