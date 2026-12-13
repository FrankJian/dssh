//! Query real notification authorization; the notification plugin's desktop
//! permission API always returns granted and cannot be used for this purpose.
use super::{NotificationPermission, authorization_needed};
use crate::error::{AppError, AppResult};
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
        .map_err(|_| permission_error(false, true))?
        .map_err(|_| permission_error(false, false))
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
            // Apple keeps NSError alive for this callback. Copy only its safe
            // domain/code, never userInfo or localized descriptions.
            let result = unsafe { error.as_ref() }.map_or(Ok(()), |error| {
                Err(authorization_error(
                    &error.domain().to_string(),
                    error.code() as i64,
                ))
            });
            if let Ok(mut sender) = sender.lock()
                && let Some(sender) = sender.take()
            {
                let _ = sender.send(result);
            }
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .requestAuthorizationWithOptions_completionHandler(
                UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
                &callback,
            );
    }
    tokio::time::timeout(Duration::from_secs(120), receiver)
        .await
        .map_err(|_| permission_error(true, true))?
        .map_err(|_| permission_error(true, false))??;
    settings().await
}

fn permission_error(requesting: bool, timeout: bool) -> AppError {
    let stage = if requesting {
        "申请通知授权"
    } else {
        "查询通知权限"
    };
    let reason = if timeout { "超时" } else { "回调中断" };
    AppError::new(
        if timeout {
            "agent_notification_timeout"
        } else {
            "agent_notification_callback"
        },
        format!("macOS {stage}{reason}，请确认系统授权窗口是否仍在等待，并点击重新检查。"),
    )
}
fn authorization_error(domain: &str, code: i64) -> AppError {
    let domain = match domain {
        "UNErrorDomain" | "NSCocoaErrorDomain" | "NSOSStatusErrorDomain" | "NSPOSIXErrorDomain" => {
            domain
        }
        _ => "OtherErrorDomain",
    };
    AppError::new(
        "agent_notification_authorization",
        format!(
            "macOS 通知授权请求失败（{domain}/{code}）。请检查 Duo SSH 应用包签名及系统通知设置后重新检查。"
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn authorization_diagnostics_keep_only_safe_domain_and_numeric_code() {
        let known = authorization_error("UNErrorDomain", 1);
        assert_eq!(known.code, "agent_notification_authorization");
        assert!(known.message.contains("UNErrorDomain/1"));
        let unknown = authorization_error("private/path/or/token", -42);
        assert!(unknown.message.contains("OtherErrorDomain/-42"));
        assert!(!unknown.message.contains("private"));
        assert_ne!(
            permission_error(true, true).code,
            permission_error(true, false).code
        );
        assert!(permission_error(false, true).message.contains("查询"));
    }
}
