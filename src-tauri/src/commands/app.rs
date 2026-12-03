use std::time::Duration;

use font_kit::source::SystemSource;
use serde::Serialize;

use crate::models::app::AppHealth;
use crate::{
    config::APP_NAME,
    error::{AppError, AppResult},
};

/// Update manifests are published to the GitHub release that the updater plugin
/// reads (`plugins.updater.endpoints` in tauri.conf.json). Keep both lists in
/// sync so the diagnostics below probe exactly what the updater uses.
const UPDATE_ENDPOINTS: [&str; 1] =
    ["https://github.com/FrankJian/dssh/releases/latest/download/latest.json"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateEndpointDiagnostic {
    pub url: String,
    pub error: Option<String>,
    pub failure: Option<UpdateEndpointFailure>,
    pub http_status: Option<u16>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateEndpointFailure {
    InvalidProxy,
    Client,
    Timeout,
    Connection,
    Redirect,
    Request,
    Http,
}

impl UpdateEndpointFailure {
    fn message(self) -> &'static str {
        match self {
            Self::InvalidProxy => "代理地址无效，请检查协议、主机和端口。",
            Self::Client => "无法初始化更新网络连接，请检查代理配置。",
            Self::Timeout => "等待更新服务器响应超时。",
            Self::Connection => "无法连接更新服务器，请检查网络与代理。",
            Self::Redirect => "更新地址重定向失败。",
            Self::Request => "发送更新检查请求失败。",
            Self::Http => "更新服务器返回了非成功状态。",
        }
    }

    fn from_request(error: &reqwest::Error) -> Self {
        if error.is_timeout() {
            Self::Timeout
        } else if error.is_connect() {
            Self::Connection
        } else if error.is_redirect() {
            Self::Redirect
        } else {
            Self::Request
        }
    }
}

impl UpdateEndpointDiagnostic {
    fn failed(url: &str, failure: UpdateEndpointFailure, http_status: Option<u16>) -> Self {
        Self {
            url: url.to_owned(),
            error: Some(failure.message().to_owned()),
            failure: Some(failure),
            http_status,
        }
    }
}

#[tauri::command]
pub fn app_health() -> AppHealth {
    AppHealth {
        app_name: APP_NAME.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        status: "ok".to_string(),
    }
}

fn collect_system_font_families() -> AppResult<Vec<String>> {
    let mut families = SystemSource::new()
        .all_families()
        .map_err(|error| AppError::new("font_enumeration_failed", error.to_string()))?;
    families.retain(|family| !family.trim().is_empty());
    families.sort_unstable_by_key(|family| family.to_lowercase());
    families.dedup_by(|left, right| left.eq_ignore_ascii_case(right));
    Ok(families)
}

/// Enumerate installed system font families without exposing font files or
/// machine-specific paths to the frontend.
#[tauri::command]
pub async fn list_system_font_families() -> AppResult<Vec<String>> {
    tauri::async_runtime::spawn_blocking(collect_system_font_families)
        .await
        .map_err(|error| AppError::new("font_enumeration_failed", error.to_string()))?
}

/// Probe every configured updater manifest endpoint so the UI can show the
/// failure for each URL rather than only the updater plugin's final error.
///
/// `proxy` mirrors the proxy the user configured for update checks, so a failing
/// direct connection and a working proxied one are distinguishable here.
#[tauri::command]
pub async fn app_update_endpoint_diagnostics(
    proxy: Option<String>,
) -> Vec<UpdateEndpointDiagnostic> {
    let mut builder = reqwest::Client::builder().timeout(Duration::from_secs(12));

    if let Some(url) = proxy.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        match reqwest::Proxy::all(url) {
            Ok(proxy) => builder = builder.proxy(proxy),
            Err(_) => {
                return UPDATE_ENDPOINTS
                    .iter()
                    .map(|url| {
                        UpdateEndpointDiagnostic::failed(
                            url,
                            UpdateEndpointFailure::InvalidProxy,
                            None,
                        )
                    })
                    .collect();
            }
        }
    }

    let client = match builder.build() {
        Ok(client) => client,
        Err(_) => {
            return UPDATE_ENDPOINTS
                .iter()
                .map(|url| {
                    UpdateEndpointDiagnostic::failed(url, UpdateEndpointFailure::Client, None)
                })
                .collect();
        }
    };

    let mut diagnostics = Vec::with_capacity(UPDATE_ENDPOINTS.len());
    for url in UPDATE_ENDPOINTS {
        let diagnostic = match client.get(url).send().await {
            Ok(response) if response.status().is_success() => UpdateEndpointDiagnostic {
                url: url.to_owned(),
                error: None,
                failure: None,
                http_status: Some(response.status().as_u16()),
            },
            Ok(response) => UpdateEndpointDiagnostic::failed(
                url,
                UpdateEndpointFailure::Http,
                Some(response.status().as_u16()),
            ),
            Err(error) => UpdateEndpointDiagnostic::failed(
                url,
                UpdateEndpointFailure::from_request(&error),
                error.status().map(|status| status.as_u16()),
            ),
        };
        diagnostics.push(diagnostic);
    }
    diagnostics
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn invalid_update_proxy_diagnostic_does_not_echo_credentials() {
        let diagnostics = app_update_endpoint_diagnostics(Some(
            "http://fixture-user:fixture-secret@[invalid".to_owned(),
        ))
        .await;
        assert_eq!(diagnostics.len(), UPDATE_ENDPOINTS.len());
        let value = serde_json::to_value(&diagnostics).unwrap();
        assert_eq!(value[0]["failure"], "invalid_proxy");
        assert_eq!(value[0]["url"], UPDATE_ENDPOINTS[0]);
        let serialized = value.to_string();
        assert!(!serialized.contains("fixture-user"));
        assert!(!serialized.contains("fixture-secret"));
        assert!(!serialized.contains("invalid]"));
    }

    #[test]
    fn update_request_failure_retains_category_and_http_status_only() {
        let error = reqwest::Client::new()
            .get("http://fixture-user:fixture-secret@[invalid")
            .build()
            .unwrap_err();
        let diagnostic = UpdateEndpointDiagnostic::failed(
            UPDATE_ENDPOINTS[0],
            UpdateEndpointFailure::from_request(&error),
            None,
        );
        let value = serde_json::to_value(diagnostic).unwrap();
        assert_eq!(value["failure"], "request");
        assert!(!value.to_string().contains("fixture-secret"));
        let http = serde_json::to_value(UpdateEndpointDiagnostic::failed(
            UPDATE_ENDPOINTS[0],
            UpdateEndpointFailure::Http,
            Some(503),
        ))
        .unwrap();
        assert_eq!(http["httpStatus"], 503);
        assert_eq!(http["failure"], "http");
    }
}
