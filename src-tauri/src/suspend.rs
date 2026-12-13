//! Process-wide suspend/resume detection for database session invalidation.
//!
//! Tauri does not surface desktop sleep/resume events. macOS posts
//! `NSWorkspaceDidWakeNotification`; the observer only sets a flag, and the
//! main event loop performs invalidation so it never blocks AppKit.
#[cfg(target_os = "macos")]
use std::sync::OnceLock;
#[cfg(any(target_os = "macos", test))]
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(any(target_os = "macos", test))]
static WAKE_PENDING: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
struct SendObserver(
    #[allow(dead_code)]
    objc2::rc::Retained<objc2::runtime::ProtocolObject<dyn objc2_foundation::NSObjectProtocol>>,
);
// SAFETY: The observer token is only retained for the lifetime of the process;
// it is never dropped cross-thread or accessed outside the main-thread install.
#[cfg(target_os = "macos")]
unsafe impl Send for SendObserver {}
#[cfg(target_os = "macos")]
unsafe impl Sync for SendObserver {}
#[cfg(target_os = "macos")]
static OBSERVER: OnceLock<SendObserver> = OnceLock::new();

/// Register the wake observer once. Safe to call on the AppKit main thread.
#[cfg(target_os = "macos")]
pub fn install() -> Result<(), Box<dyn std::error::Error>> {
    use objc2::rc::Retained;
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::NSNotificationCenter;

    let workspace = NSWorkspace::sharedWorkspace();
    let center: Retained<NSNotificationCenter> = workspace.notificationCenter();
    let block = block2::RcBlock::new(|_| {
        WAKE_PENDING.store(true, Ordering::Release);
    });
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(objc2_app_kit::NSWorkspaceDidWakeNotification),
            None,
            None,
            &block,
        )
    };
    OBSERVER
        .set(SendObserver(observer))
        .map_err(|_| std::io::Error::other("系统唤醒观察器已初始化。"))?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn install() -> Result<(), Box<dyn std::error::Error>> {
    Ok(())
}

/// Consume a pending wake on the main loop. Every database session invalidates;
/// no SQL is replayed and unrelated SSH/SFTP/terminal resources are untouched.
#[cfg(target_os = "macos")]
pub fn drain_wakeups(database: &crate::database::manager::DatabaseManager) {
    if WAKE_PENDING.swap(false, Ordering::AcqRel) {
        database.suspend_all();
    }
}

#[cfg(test)]
pub fn request_test_wakeup() {
    WAKE_PENDING.store(true, Ordering::Release);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wake_flag_is_consumed_once_without_a_runtime_or_window() {
        WAKE_PENDING.store(false, Ordering::Release);
        request_test_wakeup();
        assert!(WAKE_PENDING.swap(false, Ordering::AcqRel));
        assert!(!WAKE_PENDING.swap(false, Ordering::AcqRel));
    }
}
