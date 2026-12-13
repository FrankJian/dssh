//! Query real notification authorization; the notification plugin's desktop
//! permission API always returns granted and cannot be used for this purpose.
use super::{NotificationPermission, authorization_needed, failure};
use crate::error::AppResult;
use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_foundation::{NSBundle, NSError};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNNotificationSettings, UNUserNotificationCenter,
};
use std::{ptr::NonNull, sync::Mutex, time::Duration};
use tokio::sync::oneshot;

fn has_bundle() -> bool {
    NSBundle::mainBundle().bundleIdentifier().is_some()
}

async fn settings() -> AppResult<NotificationPermission> {
    if !has_bundle() {
        return Ok(NotificationPermission::Unavailable);
    }
    let (sender, receiver) = oneshot::channel();
    {
        let sender = Mutex::new(Some(sender));
        let callback = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            // SAFETY: Apple supplies a live, non-null settings object throughout
            // this completion callback. Only the numeric status escapes it.
            let status = unsafe { settings.as_ref() }.authorizationStatus();
            let permission = match status {
                UNAuthorizationStatus::NotDetermined => NotificationPermission::Prompt,
                UNAuthorizationStatus::Denied => NotificationPermission::Denied,
                UNAuthorizationStatus::Authorized
                | UNAuthorizationStatus::Provisional
                | UNAuthorizationStatus::Ephemeral => NotificationPermission::Granted,
                _ => NotificationPermission::Unavailable,
            };
            if let Ok(mut sender) = sender.lock()
                && let Some(sender) = sender.take()
            {
                let _ = sender.send(permission);
            }
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .getNotificationSettingsWithCompletionHandler(&callback);
    }
    tokio::time::timeout(Duration::from_secs(15), receiver)
        .await
        .map_err(|_| failure())?
        .map_err(|_| failure())
}

pub async fn permission(request: bool) -> AppResult<NotificationPermission> {
    let current = settings().await?;
    if !authorization_needed(request, current) {
        return Ok(current);
    }
    let (sender, receiver) = oneshot::channel();
    {
        let sender = Mutex::new(Some(sender));
        let callback = RcBlock::new(move |_granted: Bool, error: *mut NSError| {
            if let Ok(mut sender) = sender.lock()
                && let Some(sender) = sender.take()
            {
                let _ = sender.send(error.is_null());
            }
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .requestAuthorizationWithOptions_completionHandler(
                UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
                &callback,
            );
    }
    if !tokio::time::timeout(Duration::from_secs(120), receiver)
        .await
        .map_err(|_| failure())?
        .map_err(|_| failure())?
    {
        return Err(failure());
    }
    settings().await
}
