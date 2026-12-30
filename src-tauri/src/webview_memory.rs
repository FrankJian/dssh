//! Hint only: suspending a workspace would also suspend live terminal consumers.
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Manager, WebviewWindow, WindowEvent};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    ICoreWebView2_19,
};
use windows::core::Interface;

#[derive(Default)]
struct Policy {
    inactive: bool,
    low: bool,
    generation: u64,
}

#[derive(Debug, PartialEq)]
enum Action {
    Wait(u64),
    Apply(bool),
    None,
}

impl Policy {
    fn change(&mut self, inactive: bool, minimized: bool) -> Action {
        if !inactive {
            self.inactive = false;
            return if std::mem::take(&mut self.low) {
                Action::Apply(false)
            } else {
                Action::None
            };
        }
        if self.low {
            return Action::None;
        }
        if minimized {
            self.inactive = true;
            self.low = true;
            return Action::Apply(true);
        }
        if self.inactive {
            return Action::None;
        }
        self.inactive = true;
        self.generation += 1;
        Action::Wait(self.generation)
    }

    fn elapsed(&mut self, generation: u64) -> Action {
        if self.inactive && self.generation == generation && !self.low {
            self.low = true;
            return Action::Apply(true);
        }
        Action::None
    }
}

pub(crate) fn install(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    let policy = Arc::new(Mutex::new(Policy::default()));
    window.on_window_event(move |event| {
        let action = match event {
            WindowEvent::Focused(focused) => {
                let minimized = !focused
                    && app
                        .get_window(&label)
                        .is_some_and(|w| w.is_minimized().unwrap_or(false));
                policy.lock().unwrap().change(!focused, minimized)
            }
            WindowEvent::Resized(_)
                if app
                    .get_window(&label)
                    .is_some_and(|w| w.is_minimized().unwrap_or(false)) =>
            {
                policy.lock().unwrap().change(true, true)
            }
            _ => return,
        };
        match action {
            Action::None => {}
            Action::Apply(low) => apply(&app, &label, &policy, low),
            Action::Wait(generation) => {
                let state = Arc::downgrade(&policy);
                let app = app.clone();
                let label = label.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(15)).await;
                    let Some(state) = state.upgrade() else { return };
                    let action = state.lock().unwrap().elapsed(generation);
                    if let Action::Apply(low) = action {
                        apply(&app, &label, &state, low);
                    }
                });
            }
        }
    });
}

fn apply(app: &tauri::AppHandle, label: &str, policy: &Arc<Mutex<Policy>>, low: bool) {
    let Some(view) = app.get_webview(label) else {
        return;
    };
    let state = Arc::downgrade(policy);
    let _ = view.with_webview(move |platform| {
        // Focus can change while this callback waits for the UI thread.
        if !state
            .upgrade()
            .is_some_and(|s| s.lock().unwrap().low == low)
        {
            return;
        }
        let level = if low {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        // SAFETY: Tauri runs this callback on the WebView's STA. No COM
        // references escape. Older runtimes may lack the optional interface.
        unsafe {
            if let Ok(core) = platform.controller().CoreWebView2()
                && let Ok(memory) = core.cast::<ICoreWebView2_19>()
            {
                let _ = memory.SetMemoryUsageTargetLevel(level);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_timeout_cannot_lower_a_refocused_window() {
        let mut p = Policy::default();
        assert_eq!(p.change(true, false), Action::Wait(1));
        assert_eq!(p.change(false, false), Action::None);
        assert_eq!(p.elapsed(1), Action::None);
        assert_eq!(p.change(true, false), Action::Wait(2));
        assert_eq!(p.elapsed(1), Action::None);
        assert_eq!(p.elapsed(2), Action::Apply(true));
        assert_eq!(p.change(false, false), Action::Apply(false));
    }

    #[test]
    fn minimize_is_immediate_and_idempotent() {
        let mut p = Policy::default();
        assert_eq!(p.change(true, false), Action::Wait(1));
        assert_eq!(p.change(true, true), Action::Apply(true));
        assert_eq!(p.change(true, true), Action::None);
        assert_eq!(p.elapsed(1), Action::None);
        assert_eq!(p.change(false, false), Action::Apply(false));
        assert_eq!(p.change(false, false), Action::None);
    }
}
