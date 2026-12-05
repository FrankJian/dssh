use crate::{
    browser,
    error::{AppError, AppResult},
    models::window_material::{WindowMaterialKind, WindowMaterialRequest, WindowMaterialSupport},
};
use tauri::{Webview, utils::WindowEffect};

fn support(kind: WindowMaterialKind, reduced: bool) -> WindowMaterialSupport {
    let available = kind != WindowMaterialKind::None;
    WindowMaterialSupport {
        window_mode: available && !reduced,
        kind,
        reduced_transparency: reduced,
        reason: if reduced {
            Some("系统已启用减少透明度或高对比度。".into())
        } else if !available {
            Some("当前系统不支持原生玻璃材质。".into())
        } else {
            None
        },
    }
}

#[cfg(target_os = "macos")]
fn platform_support() -> WindowMaterialSupport {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::NSProcessInfo;
    let workspace = NSWorkspace::sharedWorkspace();
    let reduced = workspace.accessibilityDisplayShouldReduceTransparency()
        || workspace.accessibilityDisplayShouldIncreaseContrast();
    let version = NSProcessInfo::processInfo().operatingSystemVersion();
    support(
        if version.majorVersion >= 26 {
            WindowMaterialKind::LiquidGlass
        } else if version.majorVersion > 10
            || (version.majorVersion == 10 && version.minorVersion >= 14)
        {
            WindowMaterialKind::Vibrancy
        } else {
            WindowMaterialKind::None
        },
        reduced,
    )
}

#[cfg(target_os = "windows")]
mod windows {
    use super::*;
    use std::{ffi::c_void, mem::size_of};

    #[repr(C)]
    struct Version {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        service_pack: [u16; 128],
    }
    #[repr(C)]
    struct HighContrast {
        size: u32,
        flags: u32,
        scheme: *mut u16,
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn RtlGetVersion(version: *mut Version) -> i32;
    }
    #[link(name = "dwmapi")]
    unsafe extern "system" {
        fn DwmIsCompositionEnabled(enabled: *mut i32) -> i32;
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn SystemParametersInfoW(action: u32, param: u32, value: *mut c_void, flags: u32) -> i32;
    }
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegGetValueW(
            key: *mut c_void,
            subkey: *const u16,
            name: *const u16,
            flags: u32,
            kind: *mut u32,
            data: *mut c_void,
            size: *mut u32,
        ) -> i32;
    }

    pub fn detect() -> WindowMaterialSupport {
        let mut version = Version {
            size: size_of::<Version>() as u32,
            major: 0,
            minor: 0,
            build: 0,
            platform: 0,
            service_pack: [0; 128],
        };
        let mut composition = 0;
        let mut contrast = HighContrast {
            size: size_of::<HighContrast>() as u32,
            flags: 0,
            scheme: std::ptr::null_mut(),
        };
        let mut transparency = 1u32;
        let mut bytes = size_of::<u32>() as u32;
        let path: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\0"
            .encode_utf16()
            .collect();
        let name: Vec<u16> = "EnableTransparency\0".encode_utf16().collect();
        // SAFETY: These Win32 calls receive initialized, correctly sized C structs
        // and writable DWORD buffers. HKEY_CURRENT_USER is a predefined pseudo-handle.
        unsafe {
            let available = RtlGetVersion(&mut version) == 0
                && version.build >= 22000
                && DwmIsCompositionEnabled(&mut composition) >= 0
                && composition != 0;
            let contrast_known = SystemParametersInfoW(
                0x0042,
                contrast.size,
                (&mut contrast as *mut HighContrast).cast(),
                0,
            ) != 0;
            let transparency_known = RegGetValueW(
                0x80000001u32 as i32 as isize as *mut c_void,
                path.as_ptr(),
                name.as_ptr(),
                0x00000010,
                std::ptr::null_mut(),
                (&mut transparency as *mut u32).cast(),
                &mut bytes,
            ) == 0;
            support(
                if available {
                    WindowMaterialKind::Mica
                } else {
                    WindowMaterialKind::None
                },
                (contrast_known && contrast.flags & 1 != 0)
                    || (transparency_known && transparency == 0),
            )
        }
    }
}

#[cfg(target_os = "windows")]
fn platform_support() -> WindowMaterialSupport {
    windows::detect()
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn platform_support() -> WindowMaterialSupport {
    support(WindowMaterialKind::None, false)
}

fn effect_for(
    support: &WindowMaterialSupport,
    request: &WindowMaterialRequest,
) -> Option<WindowEffect> {
    if !request.enabled || request.reduced_transparency || !support.window_mode {
        return None;
    }
    match support.kind {
        WindowMaterialKind::LiquidGlass => Some(WindowEffect::LiquidGlassRegular),
        WindowMaterialKind::Vibrancy => Some(WindowEffect::UnderWindowBackground),
        WindowMaterialKind::Mica => Some(WindowEffect::Mica),
        WindowMaterialKind::None => None,
    }
}

// Tauri's set_effects currently logs native errors and returns Ok. Call its
// material library directly so an unsuccessful application never exposes HTML.
#[cfg(target_os = "macos")]
fn apply_native(window: &tauri::Window, effect: Option<WindowEffect>, dark: bool) -> AppResult<()> {
    use window_vibrancy::{
        LiquidGlassOptions, NSGlassEffectViewStyle, NSVisualEffectMaterial, NSVisualEffectState,
    };
    window_vibrancy::clear_liquid_glass(window).map_err(|_| material_error())?;
    window_vibrancy::clear_vibrancy(window).map_err(|_| material_error())?;
    match effect {
        Some(WindowEffect::LiquidGlassRegular) => window_vibrancy::apply_liquid_glass(
            window,
            LiquidGlassOptions::new(NSGlassEffectViewStyle::Regular),
        )
        .map_err(|_| material_error()),
        Some(_) => window_vibrancy::apply_vibrancy(
            window,
            NSVisualEffectMaterial::UnderWindowBackground,
            Some(NSVisualEffectState::FollowsWindowActiveState),
            None,
        )
        .map_err(|_| material_error()),
        None => Ok(()),
    }?;
    if effect.is_some() {
        use objc2::{ClassType, runtime::NSObjectProtocol};
        use objc2_app_kit::{
            NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua,
            NSAppearanceNameDarkAqua, NSView,
        };
        // SAFETY: Tauri supplies a live NSView pointer; this function runs on
        // AppKit's main thread. Theme only our material, preserving WebKit's
        // system appearance observation and the existing follow-system setting.
        let view = unsafe {
            &*window
                .ns_view()
                .map_err(|_| material_error())?
                .cast::<NSView>()
        };
        let appearance = NSAppearance::appearanceNamed(unsafe {
            if dark {
                NSAppearanceNameDarkAqua
            } else {
                NSAppearanceNameAqua
            }
        });
        for child in view.subviews() {
            if (effect == Some(WindowEffect::LiquidGlassRegular)
                && child.isKindOfClass(window_vibrancy::NSGlassEffectViewTagged::class()))
                || (effect != Some(WindowEffect::LiquidGlassRegular)
                    && child.isKindOfClass(window_vibrancy::NSVisualEffectViewTagged::class()))
            {
                child.setAppearance(appearance.as_deref());
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn apply_native(window: &tauri::Window, effect: Option<WindowEffect>, dark: bool) -> AppResult<()> {
    if effect.is_some() {
        window_vibrancy::apply_mica(window, Some(dark)).map_err(|_| material_error())
    } else {
        window_vibrancy::clear_mica(window).map_err(|_| material_error())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn apply_native(
    _window: &tauri::Window,
    _effect: Option<WindowEffect>,
    _dark: bool,
) -> AppResult<()> {
    Ok(())
}

#[tauri::command]
pub async fn window_material_support(caller: Webview) -> AppResult<WindowMaterialSupport> {
    browser::trusted(&caller)?;
    let (send, receive) = tokio::sync::oneshot::channel();
    caller
        .run_on_main_thread(move || {
            let _ = send.send(platform_support());
        })
        .map_err(|_| material_error())?;
    receive.await.map_err(|_| material_error())
}

#[tauri::command]
pub async fn apply_window_material(
    caller: Webview,
    material: WindowMaterialRequest,
) -> AppResult<WindowMaterialSupport> {
    browser::trusted(&caller)?;
    let window = caller.window();
    let (send, receive) = tokio::sync::oneshot::channel();
    caller
        .run_on_main_thread(move || {
            let support = platform_support();
            let effect = effect_for(&support, &material);
            let result = (|| {
                if support.kind != WindowMaterialKind::None {
                    apply_native(&window, effect, material.dark)?;
                }
                Ok(support)
            })();
            let _ = send.send(result);
        })
        .map_err(|_| material_error())?;
    receive.await.map_err(|_| material_error())?
}

fn material_error() -> AppError {
    AppError::new(
        "window_material_failed",
        "无法应用原生玻璃，已恢复实色外观，请重试。",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn effects_respect_platform_user_and_accessibility() {
        let mut request = WindowMaterialRequest {
            enabled: true,
            dark: true,
            reduced_transparency: false,
        };
        for (kind, expected) in [
            (
                WindowMaterialKind::LiquidGlass,
                WindowEffect::LiquidGlassRegular,
            ),
            (
                WindowMaterialKind::Vibrancy,
                WindowEffect::UnderWindowBackground,
            ),
            (WindowMaterialKind::Mica, WindowEffect::Mica),
        ] {
            let available = support(kind, false);
            assert_eq!(effect_for(&available, &request), Some(expected));
            assert!(effect_for(&support(kind, true), &request).is_none());
            request.enabled = false;
            assert!(effect_for(&available, &request).is_none());
            request.enabled = true;
        }
        request.reduced_transparency = true;
        assert!(effect_for(&support(WindowMaterialKind::LiquidGlass, false), &request).is_none());
        assert!(effect_for(&support(WindowMaterialKind::None, false), &request).is_none());
    }
    #[test]
    fn contract_is_camel_case() {
        let value = serde_json::to_value(support(WindowMaterialKind::LiquidGlass, false)).unwrap();
        assert_eq!(value["windowMode"], true);
        assert_eq!(value["kind"], "liquidGlass");
        assert_eq!(value["reducedTransparency"], false);
        assert!(
            serde_json::from_str::<WindowMaterialRequest>(
                r#"{"enabled":true,"dark":false,"reducedTransparency":true}"#
            )
            .unwrap()
            .reduced_transparency
        );
    }
}
