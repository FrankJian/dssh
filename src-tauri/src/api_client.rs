use crate::error::{AppError, AppResult};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::{Duration, Instant};

const LIMIT: usize = 5 * 1024 * 1024;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequest {
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: String,
    #[serde(default)]
    options: TransportOptions,
}
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadPart {
    name: String,
    #[serde(default)]
    value: String,
    filename: Option<String>,
    content_type: Option<String>,
    data_base64: Option<String>,
}
fn default_timeout() -> u64 {
    30_000
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransportOptions {
    #[serde(default = "default_timeout")]
    timeout_ms: u64,
    #[serde(default)]
    follow_redirects: bool,
    #[serde(default)]
    cookie_jar: bool,
    #[serde(default)]
    collection_key: String,
    proxy_url: Option<String>,
    proxy_username: Option<String>,
    proxy_password: Option<String>,
    ca_pem: Option<String>,
    identity_pem: Option<String>,
    body_base64: Option<String>,
    #[serde(default)]
    multipart: Vec<UploadPart>,
}
impl Default for TransportOptions {
    fn default() -> Self {
        Self {
            timeout_ms: default_timeout(),
            follow_redirects: false,
            cookie_jar: false,
            collection_key: String::new(),
            proxy_url: None,
            proxy_username: None,
            proxy_password: None,
            ca_pem: None,
            identity_pem: None,
            body_base64: None,
            multipart: Vec::new(),
        }
    }
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
    elapsed_ms: u128,
    size: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    body_base64: Option<String>,
    is_binary: bool,
}
fn invalid(message: &str) -> AppError {
    AppError::new("api_request_error", message)
}
fn network(error: reqwest::Error) -> AppError {
    invalid(if error.is_timeout() {
        "请求超时，请调整超时设置或检查网络。"
    } else if error.is_connect() {
        "连接失败，请检查地址、网络和服务器证书。"
    } else {
        "HTTP 请求失败，请检查请求格式或网络。"
    })
}
async fn send_request(
    request: ApiRequest,
    jar: Option<Arc<reqwest::cookie::Jar>>,
) -> AppResult<ApiResponse> {
    let url =
        reqwest::Url::parse(&request.url).map_err(|_| invalid("请输入完整的 HTTP(S) 地址。"))?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(invalid("仅支持不含嵌入凭据的 HTTP(S) 地址。"));
    }
    if request.body.len() > LIMIT || request.headers.len() > 200 {
        return Err(invalid("请求内容超出限制。"));
    }
    let method = match request.method.as_str() {
        "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS" => {
            reqwest::Method::from_bytes(request.method.as_bytes())
                .map_err(|_| invalid("无效请求方法。"))?
        }
        _ => return Err(invalid("不支持该请求方法。")),
    };
    let options = request.options;
    if !(100..=300_000).contains(&options.timeout_ms) || options.multipart.len() > 200 {
        return Err(invalid("超时须为 100～300000 毫秒，表单最多 200 项。"));
    }
    let origin = url.clone();
    let redirects = options.follow_redirects;
    let mut client = reqwest::Client::builder()
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if !redirects {
                return attempt.stop();
            }
            if attempt.previous().len() >= 10 {
                return attempt.error("redirect limit");
            }
            let target = attempt.url();
            if target.scheme() != origin.scheme()
                || target.host_str() != origin.host_str()
                || target.port_or_known_default() != origin.port_or_known_default()
            {
                return attempt.stop();
            }
            attempt.follow()
        }))
        .timeout(Duration::from_millis(options.timeout_ms));
    if let Some(jar) = jar {
        client = client.cookie_provider(jar);
    }
    if let Some(proxy) = options
        .proxy_url
        .as_deref()
        .filter(|p| !p.trim().is_empty())
    {
        let parsed = reqwest::Url::parse(proxy).map_err(|_| invalid("代理地址无效。"))?;
        if !matches!(parsed.scheme(), "http" | "https" | "socks5" | "socks5h")
            || !parsed.username().is_empty()
            || parsed.password().is_some()
        {
            return Err(invalid(
                "代理地址仅支持 HTTP(S)/SOCKS5，请通过单独的用户名和密码输入认证。",
            ));
        }
        let mut proxy = reqwest::Proxy::all(proxy).map_err(|_| invalid("代理配置无效。"))?;
        if let Some(username) = options.proxy_username.as_deref().filter(|p| !p.is_empty()) {
            proxy = proxy.basic_auth(username, options.proxy_password.as_deref().unwrap_or(""));
        }
        client = client.proxy(proxy);
    }
    if let Some(pem) = options.ca_pem.as_deref().filter(|p| !p.is_empty()) {
        if pem.len() > 256 * 1024 {
            return Err(invalid("CA 文件超过 256 KiB。"));
        }
        for cert in reqwest::Certificate::from_pem_bundle(pem.as_bytes())
            .map_err(|_| invalid("CA 证书必须为 PEM 格式。"))?
        {
            client = client.add_root_certificate(cert);
        }
    }
    if let Some(pem) = options.identity_pem.as_deref().filter(|p| !p.is_empty()) {
        if pem.len() > 256 * 1024 {
            return Err(invalid("客户端证书超过 256 KiB。"));
        }
        client = client.identity(
            reqwest::Identity::from_pem(pem.as_bytes())
                .map_err(|_| invalid("客户端 PEM 必须包含证书与私钥。"))?,
        );
    }
    let client = client.build().map_err(network)?;
    let mut builder = client.request(method, url);
    for (key, value) in request.headers {
        if !options.multipart.is_empty() && key.eq_ignore_ascii_case("content-type") {
            return Err(invalid(
                "multipart 请求的 Content-Type 由客户端自动生成，请移除自定义值。",
            ));
        }
        let key = reqwest::header::HeaderName::from_bytes(key.as_bytes())
            .map_err(|_| invalid("请求头名称无效。"))?;
        let value = reqwest::header::HeaderValue::from_str(&value)
            .map_err(|_| invalid("请求头值无效。"))?;
        builder = builder.header(key, value);
    }
    let started = Instant::now();
    let mut total = 0;
    if !options.multipart.is_empty() {
        if options.body_base64.is_some() {
            return Err(invalid("不能同时发送二进制与 multipart 请求体。"));
        }
        let mut form = reqwest::multipart::Form::new();
        for part in options.multipart {
            total += part.value.len() + part.name.len();
            let mut value = if let Some(data) = part.data_base64 {
                if data.len() > LIMIT * 2 {
                    return Err(invalid("上传文件超过 5 MiB。"));
                }
                let bytes = STANDARD
                    .decode(data)
                    .map_err(|_| invalid("上传文件编码无效。"))?;
                total += bytes.len();
                reqwest::multipart::Part::bytes(bytes)
            } else {
                reqwest::multipart::Part::text(part.value)
            };
            if total > LIMIT {
                return Err(invalid("上传内容总大小超过 5 MiB。"));
            }
            if let Some(filename) = part.filename {
                value = value.file_name(filename);
            }
            if let Some(content_type) = part.content_type {
                value = value
                    .mime_str(&content_type)
                    .map_err(|_| invalid("附件 MIME 类型无效。"))?;
            }
            form = form.part(part.name, value);
        }
        builder = builder.multipart(form);
    } else if let Some(data) = options.body_base64 {
        if data.len() > LIMIT * 2 {
            return Err(invalid("二进制请求体超过 5 MiB。"));
        }
        let bytes = STANDARD
            .decode(data)
            .map_err(|_| invalid("二进制请求体编码无效。"))?;
        if bytes.len() > LIMIT {
            return Err(invalid("二进制请求体超过 5 MiB。"));
        }
        builder = builder.body(bytes);
    } else {
        builder = builder.body(request.body);
    }
    let mut response = builder.send().await.map_err(network)?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let headers = response
        .headers()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("[binary]").to_string()))
        .collect();
    if response.content_length().is_some_and(|n| n > LIMIT as u64) {
        return Err(invalid("响应超过 5 MiB 限制。"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network)? {
        if bytes.len() + chunk.len() > LIMIT {
            return Err(invalid("响应超过 5 MiB 限制。"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let is_binary = std::str::from_utf8(&bytes).is_err()
        || content_type.starts_with("image/")
        || content_type.starts_with("audio/")
        || content_type.starts_with("video/")
        || content_type.contains("octet-stream")
        || content_type.contains("application/pdf");
    Ok(ApiResponse {
        body_base64: if is_binary {
            Some(STANDARD.encode(&bytes))
        } else {
            None
        },
        is_binary,
        status,
        headers,
        body: String::from_utf8_lossy(&bytes).into_owned(),
        elapsed_ms: started.elapsed().as_millis(),
        size: bytes.len(),
    })
}

#[derive(Default)]
pub struct ApiManager {
    cookies:
        std::sync::Mutex<std::collections::HashMap<(String, String), Arc<reqwest::cookie::Jar>>>,
    requests: std::sync::Mutex<
        std::collections::HashMap<(String, String), tokio_util::sync::CancellationToken>,
    >,
}
impl ApiManager {
    pub fn close_owner(&self, owner: &str) {
        if let Ok(mut jars) = self.cookies.lock() {
            jars.retain(|(label, _), _| label != owner);
        }
        if let Ok(mut requests) = self.requests.lock() {
            requests.retain(|(label, _), token| {
                if label == owner {
                    token.cancel();
                    false
                } else {
                    true
                }
            });
        }
    }
}
#[tauri::command]
pub async fn api_send_request(
    caller: tauri::Webview,
    state: tauri::State<'_, crate::app::AppState>,
    manager: tauri::State<'_, ApiManager>,
    request_id: String,
    request: ApiRequest,
) -> AppResult<ApiResponse> {
    crate::browser::trusted(&caller)?;
    if state.app_lock.status()?.locked {
        return Err(AppError::new(
            "app_locked",
            "Unlock the application before sending API requests.",
        ));
    }
    if request_id.is_empty() || request_id.len() > 100 {
        return Err(invalid("Invalid request ID."));
    }
    let key = (caller.window_ref().label().to_string(), request_id);
    let token = tokio_util::sync::CancellationToken::new();
    let jar = if request.options.cookie_jar {
        if request.options.collection_key.is_empty() || request.options.collection_key.len() > 100 {
            return Err(invalid("Cookie Collection 标识无效。"));
        }
        let mut jars = manager
            .cookies
            .lock()
            .map_err(|_| invalid("Cookie 管理暂不可用。"))?;
        let jar_key = (key.0.clone(), request.options.collection_key.clone());
        if jars.len() >= 128 && !jars.contains_key(&jar_key) {
            return Err(invalid("Cookie 集合数量超出限制，请清理后重试。"));
        }
        Some(jars.entry(jar_key).or_default().clone())
    } else {
        None
    };
    {
        let mut requests = manager
            .requests
            .lock()
            .map_err(|_| invalid("Request manager unavailable."))?;
        if requests.len() >= 32 || requests.contains_key(&key) {
            return Err(invalid("Too many active requests."));
        }
        requests.insert(key.clone(), token.clone());
    }
    let result = tokio::select! { result = send_request(request, jar) => result, _ = token.cancelled() => Err(AppError::new("api_cancelled", "Request cancelled.")) };
    if let Ok(mut requests) = manager.requests.lock() {
        requests.remove(&key);
    }
    result
}
#[tauri::command]
pub fn api_cancel_request(
    caller: tauri::Webview,
    manager: tauri::State<'_, ApiManager>,
    request_id: String,
) -> AppResult<()> {
    crate::browser::trusted(&caller)?;
    let key = (caller.window_ref().label().to_string(), request_id);
    let prefix = format!("{}:", key.1);
    for ((owner, id), token) in manager
        .requests
        .lock()
        .map_err(|_| invalid("Request manager unavailable."))?
        .iter()
    {
        if owner == &key.0 && (id == &key.1 || id.starts_with(&prefix)) {
            token.cancel();
        }
    }
    Ok(())
}

#[tauri::command]
pub fn api_clear_cookies(
    caller: tauri::Webview,
    manager: tauri::State<'_, ApiManager>,
    collection_key: String,
) -> AppResult<()> {
    crate::browser::trusted(&caller)?;
    manager
        .cookies
        .lock()
        .map_err(|_| invalid("Cookie 管理暂不可用。"))?
        .remove(&(caller.window_ref().label().into(), collection_key));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancellation_is_scoped_to_window_owner() {
        let manager = ApiManager::default();
        let first = tokio_util::sync::CancellationToken::new();
        let second = tokio_util::sync::CancellationToken::new();
        manager
            .requests
            .lock()
            .unwrap()
            .insert(("main".into(), "a".into()), first.clone());
        manager
            .requests
            .lock()
            .unwrap()
            .insert(("detached-other".into(), "a".into()), second.clone());
        manager.close_owner("main");
        assert!(first.is_cancelled());
        assert!(!second.is_cancelled());
        assert_eq!(manager.requests.lock().unwrap().len(), 1);
    }
    #[tokio::test]
    async fn rejects_non_http_and_credentials() {
        for url in ["file:///etc/hosts", "https://user:pass@example.com"] {
            assert!(
                send_request(
                    ApiRequest {
                        method: "GET".into(),
                        url: url.into(),
                        headers: vec![],
                        body: String::new(),
                        options: TransportOptions::default()
                    },
                    None
                )
                .await
                .is_err()
            );
        }
    }
    #[tokio::test]
    async fn returns_error_status_and_does_not_follow_redirects() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut buffer = [0; 4096];
            let _ = socket.read(&mut buffer);
            socket.write_all(b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok").unwrap();
        });
        let result = send_request(
            ApiRequest {
                method: "GET".into(),
                url: format!("http://{addr}"),
                headers: vec![],
                body: String::new(),
                options: TransportOptions::default(),
            },
            None,
        )
        .await
        .unwrap();
        assert_eq!(result.status, 302);
        assert_eq!(result.body, "ok");
        assert_eq!(result.size, 2);
        server.join().unwrap();
    }
}

#[cfg(test)]
mod transport_tests {
    use super::*;
    use std::io::{Read, Write};
    type Captured = Arc<std::sync::Mutex<Vec<Vec<u8>>>>;
    fn server(
        count: usize,
        response: impl Fn(usize) -> Vec<u8> + Send + 'static,
    ) -> (String, Captured, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let captured: Captured = Arc::default();
        let output = captured.clone();
        let worker = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(5);
            for index in 0..count {
                let mut socket = loop {
                    match listener.accept() {
                        Ok((socket, _)) => break socket,
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            assert!(Instant::now() < deadline, "mock HTTP server timed out");
                            std::thread::sleep(Duration::from_millis(5));
                        }
                        Err(error) => panic!("{error}"),
                    }
                };
                // Accepted sockets can inherit the listener's nonblocking mode on
                // macOS. Only accept is polled; request/response I/O is blocking.
                socket.set_nonblocking(false).unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut request = Vec::new();
                loop {
                    let mut buf = [0; 8192];
                    let n = socket.read(&mut buf).unwrap();
                    if n == 0 {
                        break;
                    }
                    request.extend_from_slice(&buf[..n]);
                    if let Some(end) = request.windows(4).position(|w| w == b"\r\n\r\n") {
                        let headers = String::from_utf8_lossy(&request[..end]).to_lowercase();
                        let len = headers
                            .lines()
                            .find_map(|l| {
                                l.strip_prefix("content-length:")
                                    .and_then(|n| n.trim().parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if request.len() >= end + 4 + len {
                            break;
                        }
                    }
                    assert!(request.len() < LIMIT + 8192);
                }
                output.lock().unwrap().push(request);
                let _ = socket.write_all(&response(index));
            }
        });
        (url, captured, worker)
    }
    #[test]
    fn mock_server_waits_for_fragmented_request() {
        let (url, captured, worker) = server(1, |_| {
            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_vec()
        });
        let mut socket =
            std::net::TcpStream::connect(url.strip_prefix("http://").unwrap()).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let headers = b"POST /fragmented HTTP/1.1\r\nHost: localhost\r\nContent-Length: 4\r\n\r\n";
        // Leave accept and both reads waiting for bytes, as a real client may do.
        std::thread::sleep(Duration::from_millis(50));
        socket.write_all(headers).unwrap();
        std::thread::sleep(Duration::from_millis(50));
        socket.write_all(b"body").unwrap();
        let mut response = String::new();
        socket.read_to_string(&mut response).unwrap();
        worker.join().unwrap();
        assert!(response.ends_with("\r\n\r\nok"));
        let mut expected = headers.to_vec();
        expected.extend_from_slice(b"body");
        assert_eq!(*captured.lock().unwrap(), vec![expected]);
    }
    fn request(url: String, options: TransportOptions) -> ApiRequest {
        ApiRequest {
            method: "POST".into(),
            url,
            headers: Vec::new(),
            body: String::new(),
            options,
        }
    }
    #[tokio::test]
    async fn cookie_jar_and_same_origin_redirect_roundtrip() {
        let (url, captured, worker) = server(2, |i| {
            if i == 0 {
                b"HTTP/1.1 303 See Other\r\nLocation: /next\r\nSet-Cookie: duo=fixture; Path=/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()
            } else {
                b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_vec()
            }
        });
        let result = send_request(
            request(
                url,
                TransportOptions {
                    follow_redirects: true,
                    ..Default::default()
                },
            ),
            Some(Arc::new(reqwest::cookie::Jar::default())),
        )
        .await
        .unwrap();
        assert_eq!(result.status, 200);
        worker.join().unwrap();
        let requests = captured.lock().unwrap();
        assert!(String::from_utf8_lossy(&requests[1]).contains("duo=fixture"));
        assert!(requests[1].starts_with(b"GET /next"));
    }
    #[tokio::test]
    async fn multipart_upload_and_binary_response_keep_exact_bytes() {
        let (url, captured, worker) = server(1, |_| {
            let mut bytes=b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 3\r\nConnection: close\r\n\r\n".to_vec();
            bytes.extend_from_slice(&[0, 255, 1]);
            bytes
        });
        let part = UploadPart {
            name: "file".into(),
            filename: Some("sample.bin".into()),
            data_base64: Some(STANDARD.encode([0, 1, 255])),
            content_type: Some("application/octet-stream".into()),
            ..Default::default()
        };
        let result = send_request(
            request(
                url,
                TransportOptions {
                    multipart: vec![part],
                    ..Default::default()
                },
            ),
            None,
        )
        .await
        .unwrap();
        assert!(result.is_binary);
        assert_eq!(
            STANDARD.decode(result.body_base64.unwrap()).unwrap(),
            vec![0, 255, 1]
        );
        worker.join().unwrap();
        let requests = captured.lock().unwrap();
        assert!(requests[0].windows(3).any(|w| w == [0, 1, 255]));
        assert!(String::from_utf8_lossy(&requests[0]).contains("multipart/form-data; boundary="));
    }
    #[tokio::test]
    async fn rejects_invalid_proxy_certificate_and_timeout_before_network() {
        for options in [
            TransportOptions {
                timeout_ms: 0,
                ..Default::default()
            },
            TransportOptions {
                proxy_url: Some("file:///tmp/socket".into()),
                ..Default::default()
            },
            TransportOptions {
                ca_pem: Some("invalid".into()),
                ..Default::default()
            },
            TransportOptions {
                identity_pem: Some("invalid".into()),
                ..Default::default()
            },
        ] {
            assert!(
                send_request(request("http://127.0.0.1:1".into(), options), None)
                    .await
                    .is_err()
            );
        }
    }
    #[tokio::test]
    async fn explicit_http_proxy_receives_the_target_and_proxy_auth() {
        let (proxy, captured, worker) = server(1, |_| {
            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_vec()
        });
        let options = TransportOptions {
            proxy_url: Some(proxy),
            proxy_username: Some("fixture-user".into()),
            proxy_password: Some("fixture-value".into()),
            ..Default::default()
        };
        let response = send_request(
            request("http://api.example.invalid/resource".into(), options),
            None,
        )
        .await
        .unwrap();
        assert_eq!(response.status, 200);
        worker.join().unwrap();
        let requests = captured.lock().unwrap();
        let text = String::from_utf8_lossy(&requests[0]).to_lowercase();
        assert!(text.starts_with("post http://api.example.invalid/resource"));
        assert!(text.contains("proxy-authorization: basic "));
    }
    #[tokio::test]
    async fn timeout_interrupts_a_stalled_response() {
        let (url, _, worker) = server(1, |_| {
            std::thread::sleep(Duration::from_millis(300));
            b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()
        });
        let result = send_request(
            request(
                url,
                TransportOptions {
                    timeout_ms: 100,
                    ..Default::default()
                },
            ),
            None,
        )
        .await
        .unwrap_err();
        assert!(result.message.contains("超时"));
        worker.join().unwrap();
    }
}

#[cfg(all(test, unix))]
mod tls_tests {
    use super::*;
    use std::{
        io::{Read, Write},
        path::Path,
        process::Command,
    };
    fn openssl(dir: &Path, args: &[&str]) {
        let result = Command::new("openssl")
            .current_dir(dir)
            .args(args)
            .output()
            .expect("openssl is required for local TLS tests");
        assert!(
            result.status.success(),
            "openssl fixture generation failed: {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
    #[tokio::test]
    #[ignore = "requires openssl executable and local TCP permission"]
    async fn custom_ca_and_mutual_tls_authenticate_a_local_server() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        std::fs::write(path.join("ca.cnf"),"[req]\ndistinguished_name=dn\nx509_extensions=ca\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n").unwrap();
        openssl(
            path,
            &[
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-keyout",
                "ca.key",
                "-out",
                "ca.pem",
                "-subj",
                "/CN=Duo API Test CA",
                "-days",
                "1",
                "-config",
                "ca.cnf",
            ],
        );
        for name in ["server", "client"] {
            let key = format!("{name}.key");
            let csr = format!("{name}.csr");
            let cert = format!("{name}.pem");
            let ext = format!("{name}.ext");
            let der = format!("{name}.der");
            std::fs::write(
                path.join(&ext),
                if name == "server" {
                    "subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n"
                } else {
                    "extendedKeyUsage=clientAuth\n"
                },
            )
            .unwrap();
            openssl(
                path,
                &[
                    "req",
                    "-new",
                    "-newkey",
                    "rsa:2048",
                    "-nodes",
                    "-keyout",
                    &key,
                    "-out",
                    &csr,
                    "-subj",
                    "/CN=Duo API Test",
                ],
            );
            openssl(
                path,
                &[
                    "x509",
                    "-req",
                    "-in",
                    &csr,
                    "-CA",
                    "ca.pem",
                    "-CAkey",
                    "ca.key",
                    "-CAcreateserial",
                    "-out",
                    &cert,
                    "-days",
                    "1",
                    "-extfile",
                    &ext,
                ],
            );
            openssl(
                path,
                &["x509", "-in", &cert, "-outform", "DER", "-out", &der],
            );
        }
        openssl(
            path,
            &["x509", "-in", "ca.pem", "-outform", "DER", "-out", "ca.der"],
        );
        openssl(
            path,
            &[
                "pkcs8",
                "-topk8",
                "-nocrypt",
                "-in",
                "server.key",
                "-outform",
                "DER",
                "-out",
                "server.pk8",
            ],
        );
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut roots = rustls::RootCertStore::empty();
        roots
            .add(rustls::pki_types::CertificateDer::from(
                std::fs::read(path.join("ca.der")).unwrap(),
            ))
            .unwrap();
        let verifier = rustls::server::WebPkiClientVerifier::builder_with_provider(
            Arc::new(roots),
            provider.clone(),
        )
        .build()
        .unwrap();
        let key = rustls::pki_types::PrivatePkcs8KeyDer::from(
            std::fs::read(path.join("server.pk8")).unwrap(),
        );
        let config = rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_client_cert_verifier(verifier)
            .with_single_cert(
                vec![rustls::pki_types::CertificateDer::from(
                    std::fs::read(path.join("server.der")).unwrap(),
                )],
                key.into(),
            )
            .unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("https://{}", listener.local_addr().unwrap());
        let worker = std::thread::spawn(move || {
            for index in 0..3 {
                let (socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let connection = rustls::ServerConnection::new(Arc::new(config.clone())).unwrap();
                let mut tls = rustls::StreamOwned::new(connection, socket);
                let mut request = [0; 4096];
                let result = tls.read(&mut request);
                if index < 2 {
                    assert!(result.is_err());
                    continue;
                }
                assert!(result.unwrap() > 0);
                assert!(tls.conn.peer_certificates().is_some());
                tls.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                )
                .unwrap();
                tls.flush().unwrap();
            }
        });
        for ca_pem in [
            None,
            Some(std::fs::read_to_string(path.join("ca.pem")).unwrap()),
        ] {
            let options = TransportOptions {
                ca_pem,
                ..Default::default()
            };
            assert!(
                send_request(
                    ApiRequest {
                        method: "GET".into(),
                        url: url.clone(),
                        headers: vec![],
                        body: String::new(),
                        options
                    },
                    None
                )
                .await
                .is_err()
            );
        }
        let options = TransportOptions {
            ca_pem: Some(std::fs::read_to_string(path.join("ca.pem")).unwrap()),
            identity_pem: Some(format!(
                "{}\n{}",
                std::fs::read_to_string(path.join("client.pem")).unwrap(),
                std::fs::read_to_string(path.join("client.key")).unwrap()
            )),
            ..Default::default()
        };
        let response = send_request(
            ApiRequest {
                method: "GET".into(),
                url,
                headers: vec![],
                body: String::new(),
                options,
            },
            None,
        )
        .await
        .unwrap();
        assert_eq!(response.status, 200);
        assert_eq!(response.body, "ok");
        worker.join().unwrap();
    }
}
