use super::diagnostics::Redactor;
use crate::models::ai::AiRequestHeader;
use genai::chat::Tool;
mod stdio;
use reqwest::{Client, Url, header::HeaderValue};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

const VERSION: &str = "2025-06-18";
const LIMIT: usize = 512 * 1024;

#[derive(Clone, Deserialize, serde::Serialize)]
pub struct Selection {
    pub url: String,
    pub tools: Vec<String>,
    #[serde(default)]
    pub headers: Vec<AiRequestHeader>,
    pub args: Option<Vec<String>>,
}

pub struct Server {
    local: Option<stdio::Pipe>,
    target: String,
    index: usize,
    secrets: Redactor,
    client: Client,
    url: Url,
    session: Option<HeaderValue>,
    protocol: String,
    tools: Vec<Value>,
    serial: u64,
}

fn endpoint(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "请输入完整的 MCP 地址。")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || raw.len() > 2048
    {
        return Err("请使用 HTTP 或 HTTPS 地址，地址中不能包含账号、查询参数或片段。".into());
    }
    Ok(url)
}

fn response(value: Value, id: u64) -> Result<Value, String> {
    if value["jsonrpc"] != "2.0" || value["id"] != id {
        return Err("MCP 响应编号或协议不匹配。".into());
    }
    if let Some(error) = value.get("error") {
        return Err(format!(
            "MCP 请求失败，错误码 {}",
            error["code"].as_i64().unwrap_or_default()
        ));
    }
    value
        .get("result")
        .filter(|v| v.is_object())
        .cloned()
        .ok_or("MCP 响应缺少结果。".into())
}

fn redact(v: &mut Value, secrets: &Redactor) {
    match v {
        Value::String(s) => secrets.redact_echo(s),
        Value::Array(items) => items.iter_mut().for_each(|x| redact(x, secrets)),
        Value::Object(obj) => obj.values_mut().for_each(|x| redact(x, secrets)),
        _ => (),
    }
}

impl Selection {
    pub fn validate(&self) -> Result<reqwest::header::HeaderMap, String> {
        let config = self;
        let headers = super::headers::request_headers(&config.headers).map_err(|e| e.message)?;
        if headers.keys().any(|k| {
            matches!(
                k.as_str(),
                "accept"
                    | "content-type"
                    | "mcp-session-id"
                    | "mcp-protocol-version"
                    | "proxy-authorization"
                    | "accept-encoding"
            )
        }) || headers.values().any(|v| v.is_empty())
        {
            return Err("请填写请求头值，不能覆盖 MCP 协议头。".into());
        }

        if let Some(args) = &self.args {
            if !headers.is_empty()
                || !std::path::Path::new(&self.url).is_absolute()
                || args.len() > 64
                || args
                    .iter()
                    .any(|a| a.len() > 4096 || a.contains(['\n', '\r']))
            {
                return Err("请检查本地服务路径和参数。".into());
            }
        } else {
            endpoint(&self.url)?;
        }
        Ok(headers)
    }
}

impl Server {
    pub async fn connect(config: &Selection, index: usize) -> Result<Self, String> {
        let headers = config.validate()?;
        let secrets = Redactor::with_values(
            None,
            "",
            config.headers.iter().filter_map(|h| h.value.as_deref()),
        );
        let (url, local, target) = if let Some(args) = &config.args {
            if !headers.is_empty() {
                return Err("本地服务不支持 HTTP 请求头。".into());
            }
            (
                Url::parse("stdio:local").unwrap(),
                Some(stdio::Pipe::spawn(&config.url, args)?),
                config.url.clone(),
            )
        } else {
            let url = endpoint(&config.url)?;
            (url.clone(), None, url.to_string())
        };
        let client = Client::builder()
            .default_headers(headers)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(|_| "无法初始化 MCP 客户端。")?;
        let mut server = Self {
            local,
            target,
            index,
            secrets,
            client,
            url,
            session: None,
            protocol: VERSION.into(),
            tools: vec![],
            serial: 0,
        };
        tokio::time::timeout(Duration::from_secs(15), server.discover())
            .await
            .map_err(|_| "MCP 工具检测超时。")??;
        Ok(server)
    }

    async fn discover(&mut self) -> Result<(), String> {
        let init=self.rpc("initialize",json!({"protocolVersion":VERSION,"capabilities":{},"clientInfo":{"name":"duo-ssh","version":env!("CARGO_PKG_VERSION")}})).await?;
        self.protocol = match init["protocolVersion"].as_str() {
            Some(v @ ("2025-03-26" | "2025-06-18" | "2025-11-25")) => v.into(),
            _ => return Err("MCP 协议版本不兼容。".into()),
        };
        if !init["capabilities"]["tools"].is_object() {
            return Err("该服务未声明 MCP 工具能力。".into());
        }
        self.rpc("notifications/initialized", json!({})).await?;
        let mut params = json!({});
        for _ in 0..8 {
            let page = self.rpc("tools/list", params).await?;
            for tool in page["tools"].as_array().ok_or("无法读取 MCP 工具列表。")? {
                let name = tool["name"].as_str().unwrap_or_default();
                if name.is_empty()
                    || name.len() > 57
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    || tool["inputSchema"]["type"] != "object"
                    || self.tools.iter().any(|t| t["name"] == name)
                {
                    continue;
                }
                self.tools.push(tool.clone());
                if self.tools.len() == 128 {
                    return Ok(());
                }
            }
            let Some(cursor) = page["nextCursor"].as_str() else {
                break;
            };
            params = json!({"cursor":cursor});
        }
        if self.tools.is_empty() {
            return Err("未找到兼容的 MCP 工具。".into());
        }
        Ok(())
    }

    pub fn names(&self) -> Vec<String> {
        self.tools
            .iter()
            .filter_map(|t| t["name"].as_str().map(String::from))
            .collect()
    }

    pub fn select(&mut self, names: &[String]) -> Result<Vec<Tool>, String> {
        self.tools.retain(|t| names.iter().any(|n| t["name"] == *n));
        if names.is_empty()
            || names.len() > 16
            || self.tools.len() != names.len()
            || self
                .tools
                .iter()
                .map(|t| t.to_string().len())
                .sum::<usize>()
                > 65536
        {
            return Err("MCP 工具已变化或超出限制，请重新检测并减少选择。".into());
        }
        Ok(self
            .tools
            .iter()
            .map(|t| {
                Tool::new(format!(
                    "mcp__{}_{}",
                    self.index,
                    t["name"].as_str().unwrap_or_default()
                ))
                .with_description(t["description"].as_str().unwrap_or("MCP tool"))
                .with_schema(t["inputSchema"].clone())
            })
            .collect())
    }

    pub fn target(&self, name: &str) -> Option<&str> {
        self.tools
            .iter()
            .any(|t| t["name"] == name)
            .then_some(self.target.as_str())
    }

    pub async fn call(&mut self, name: &str, args: &Value) -> Result<(String, bool), String> {
        self.target(name).ok_or("未启用此 MCP 工具。")?;
        let result = self
            .rpc("tools/call", json!({"name":name,"arguments":args}))
            .await?;
        let mut text = result["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|c| c["type"] == "text")
            .filter_map(|c| c["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        if text.is_empty()
            && let Some(data) = result.get("structuredContent")
        {
            text = data.to_string()
        }
        if text.is_empty() {
            text = "工具未返回文本内容。".into()
        }
        Ok((
            text.chars().take(12000).collect(),
            result["isError"] == true,
        ))
    }

    async fn rpc(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let mut result = self.exchange(method, params).await?;
        if matches!(method, "tools/list" | "tools/call") {
            redact(&mut result, &self.secrets);
        }
        Ok(result)
    }
    async fn exchange(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.serial += 1;
        let id = self.serial;
        let notification = method == "notifications/initialized";
        let mut body = json!({"jsonrpc":"2.0","method":method,"params":params});
        if !notification {
            body["id"] = json!(id)
        }
        if let Some(pipe) = &mut self.local {
            return tokio::time::timeout(
                Duration::from_secs(45),
                pipe.exchange(body, id, notification),
            )
            .await
            .map_err(|_| "本地 MCP 请求超时。")?;
        }
        let mut req = self
            .client
            .post(self.url.clone())
            .header("Accept", "application/json, text/event-stream")
            .json(&body);
        if method != "initialize" {
            req = req.header("MCP-Protocol-Version", &self.protocol)
        }
        if let Some(session) = &self.session {
            req = req.header("Mcp-Session-Id", session)
        }
        let mut res = req.send().await.map_err(|e| {
            if e.is_timeout() {
                "MCP 请求超时。"
            } else {
                "无法连接 MCP 服务，请检查地址和证书。"
            }
        })?;
        if !res.status().is_success() {
            return Err(format!(
                "MCP {method} 请求失败，HTTP {}",
                res.status().as_u16()
            ));
        }
        if method == "initialize" {
            self.session = res.headers().get("Mcp-Session-Id").cloned()
        }
        if notification {
            return Ok(Value::Null);
        }
        let sse = res
            .headers()
            .get("Content-Type")
            .and_then(|s| s.to_str().ok())
            .is_some_and(|s| s.starts_with("text/event-stream"));
        let mut buf = Vec::new();
        let mut data = Vec::new();
        let mut total = 0;
        while let Some(chunk) = res.chunk().await.map_err(|_| "MCP 响应中断。")? {
            total += chunk.len();
            if total > LIMIT {
                return Err("MCP 响应过大。".into());
            }
            if !sse {
                buf.extend_from_slice(&chunk);
                continue;
            }
            for byte in chunk {
                if byte != b'\n' {
                    buf.push(byte);
                    continue;
                }
                let line = std::str::from_utf8(&buf)
                    .map_err(|_| "MCP 数据编码错误。")?
                    .trim_end_matches('\r');
                if let Some(part) = line.strip_prefix("data:") {
                    data.push(part.to_owned())
                } else if line.is_empty() && !data.is_empty() {
                    let msg: Value =
                        serde_json::from_str(&data.join("\n")).map_err(|_| "MCP 事件无效。")?;
                    data.clear();
                    if msg["id"] == id && msg.get("method").is_none() {
                        return response(msg, id);
                    }
                }
                buf.clear();
            }
        }
        response(
            serde_json::from_slice(&buf).map_err(|_| "MCP 未返回有效的 JSON-RPC 结果。")?,
            id,
        )
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        if let Some(session) = self.session.take()
            && let Ok(runtime) = tokio::runtime::Handle::try_current()
        {
            let req = self
                .client
                .delete(self.url.clone())
                .header("Mcp-Session-Id", session)
                .header("MCP-Protocol-Version", &self.protocol)
                .timeout(Duration::from_secs(3));
            runtime.spawn(async move {
                let _ = req.send().await;
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    #[test]
    fn accepts_http_and_https_endpoints() {
        for url in [
            "http://example.invalid/mcp",
            "http://192.0.2.1:8080/mcp",
            "http://[2001:db8::1]:8080/mcp",
            "https://example.invalid/mcp",
        ] {
            assert_eq!(endpoint(url).unwrap().as_str(), url);
        }
    }

    #[test]
    fn rejects_unsafe_endpoints_and_mismatched_responses() {
        for url in [
            "http://user@example.invalid/mcp",
            "http://example.invalid/mcp?key=x",
            "http://example.invalid/mcp#fragment",
            "file:///tmp/mcp",
            "https://user@example.invalid/mcp",
            "https://example.invalid/mcp?token=x",
        ] {
            assert!(endpoint(url).is_err());
        }
        assert!(response(json!({"jsonrpc":"2.0","id":2,"result":{}}), 1).is_err());
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn stdio_negotiates_and_routes_by_service() {
        let program = r#"read -r line
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}}}}'
read -r line
read -r line
echo '{"jsonrpc":"2.0","id":3,"result":{"tools":[{"name":"lookup","inputSchema":{"type":"object"}}]}}'
read -r line
echo '{"jsonrpc":"2.0","id":4,"result":{"content":[{"type":"text","text":"ok"}]}}'
"#;
        let mut server = Server::connect(
            &Selection {
                url: "/bin/sh".into(),
                tools: vec![],
                headers: vec![],
                args: Some(vec![
                    "-c".into(),
                    program.lines().collect::<Vec<_>>().join("; "),
                ]),
            },
            2,
        )
        .await
        .unwrap();
        assert!(server.select(&["lookup".into()]).unwrap()[0].name == "mcp__2_lookup".into());
        assert_eq!(
            server.call("lookup", &json!({})).await.unwrap(),
            ("ok".into(), false)
        );
    }

    #[tokio::test]
    async fn session_negotiates_filters_calls_and_disconnects() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let worker = tokio::spawn(async move {
            for method in [
                "initialize",
                "notifications/initialized",
                "tools/list",
                "tools/call",
                "delete",
            ] {
                let (socket, _) = listener.accept().await.unwrap();
                let mut stream = BufReader::new(socket);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(stream.read_line(&mut headers).await.unwrap() > 0)
                }
                let headers = headers.to_ascii_lowercase();
                assert!(headers.contains("x-route: integration"));
                assert!(headers.contains("authorization: bearer fixture-value"));
                if method != "initialize" {
                    assert!(headers.contains("mcp-session-id: fixture"))
                }
                if method == "delete" {
                    assert!(headers.starts_with("delete /mcp "));
                    break;
                }
                let size = headers
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length: "))
                    .unwrap()
                    .parse::<usize>()
                    .unwrap();
                let mut body = vec![0; size];
                stream.read_exact(&mut body).await.unwrap();
                let msg: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(msg["method"], method);
                let mut mime = "application/json";
                let mut status = "200 OK";
                let body=match method{
                    "initialize"=>json!({"jsonrpc":"2.0","id":1,"result":{"protocolVersion":VERSION,"capabilities":{"tools":{}}}}).to_string(),
                    "notifications/initialized"=>{assert!(msg.get("id").is_none());status="202 Accepted";String::new()},
                    "tools/list"=>json!({"jsonrpc":"2.0","id":3,"result":{"tools":[{"name":"lookup","inputSchema":{"type":"object"}},{"name":"other","inputSchema":{"type":"object"}}]}}).to_string(),
                    _=>{assert_eq!(msg["params"],json!({"name":"lookup","arguments":{"id":7}}));mime="text/event-stream";format!("event: message\r\ndata: {}\r\n\r\n",json!({"jsonrpc":"2.0","id":4,"result":{"content":[{"type":"text","text":"完成 fixture-value"}]}}))}
                };
                let reply = format!(
                    "HTTP/1.1 {status}\r\nMcp-Session-Id: fixture\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(reply.as_bytes()).await.unwrap();
            }
        });
        let mut server = Server::connect(
            &Selection {
                url,
                args: None,
                tools: vec![],
                headers: [
                    ("X-Route", "integration"),
                    ("Authorization", "Bearer fixture-value"),
                ]
                .into_iter()
                .map(|(name, value)| AiRequestHeader {
                    id: name.into(),
                    name: name.into(),
                    value: Some(value.into()),
                    has_value: false,
                })
                .collect(),
            },
            0,
        )
        .await
        .unwrap();
        assert_eq!(server.names(), ["lookup", "other"]);
        assert_eq!(server.select(&["lookup".into()]).unwrap().len(), 1);
        assert!(server.call("other", &json!({})).await.is_err());
        assert_eq!(
            server.call("lookup", &json!({"id":7})).await.unwrap(),
            ("完成 [已脱敏]".into(), false)
        );
        drop(server);
        tokio::time::timeout(Duration::from_secs(4), worker)
            .await
            .unwrap()
            .unwrap();
    }
}
