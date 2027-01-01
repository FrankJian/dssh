use serde_json::{Value, json};
use std::{
    collections::HashSet, path::PathBuf, process::Stdio, sync::atomic::Ordering, time::Duration,
};
use tauri::{Emitter, Manager, WebviewWindow};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::{
    discovery,
    process_tree::ProcessTree,
    types::{Engine, LocalSelection},
    unlocked, workspace,
};
use crate::{
    ai::{
        RunHandles,
        agent::{Approval, ToolRunner, wait_for_approval, wait_for_question},
        diagnostics::Redactor,
    },
    app::AppState,
    error::{AppError, AppResult},
    models::ai::{AiEvent, AiSendMessageRequest},
};

const MAX_FRAME: usize = 1024 * 1024;
const MAX_TEXT: usize = 2 * 1024 * 1024;
static LOCAL_RUNS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

fn emit(window: &WebviewWindow, event: AiEvent) {
    let _ = window.emit_to(window.label(), "ai-event", event);
}

fn host_path(window: &WebviewWindow) -> AppResult<PathBuf> {
    #[cfg(debug_assertions)]
    {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../scripts/local-agent/host.mjs");
        if path.is_file() {
            return Ok(path);
        }
    }
    let path = window
        .app_handle()
        .path()
        .resource_dir()
        .map_err(|_| AppError::new("local_agent_runtime", "无法定位本地 Agent 运行资源。"))?
        .join("resources/local-agent/host.mjs");
    if !path.is_file() {
        return Err(AppError::new(
            "local_agent_runtime",
            "本地 Agent 运行资源缺失，请重新安装完整版本。",
        ));
    }
    Ok(path)
}

pub async fn run(
    window: &WebviewWindow,
    state: &AppState,
    request: &AiSendMessageRequest,
    handles: &mut RunHandles,
) -> Result<(), String> {
    if let Err(error) = drive(window, state, request, handles).await {
        let session = state
            .profiles
            .local_agent_session(window.label(), &request.conversation_id)
            .ok()
            .flatten();
        let engine = session.as_ref().map(|s| s.selection.engine);
        let version = error
            .details
            .as_ref()
            .and_then(|d| d["version"].as_str())
            .map(str::to_owned)
            .or_else(|| session.as_ref().and_then(|s| s.version.clone()));
        let category = error.details.as_ref().and_then(|d| d["category"].as_str());
        let message = if category == Some("authentication") {
            match engine {
                Some(Engine::Claude) => {
                    "Claude Code 认证不可用，请在本机终端运行 claude auth login 完成登录后重试。"
                        .into()
                }
                Some(Engine::Codex) => {
                    "Codex 认证不可用，请在本机终端运行 codex login 完成登录后重试。".into()
                }
                _ => {
                    "DeepSeek Harness 认证不可用，请在本机 dsh 中检查当前模型服务的认证配置后重试。"
                        .into()
                }
            }
        } else if error.code == "local_agent_failed" {
            "本地 Agent 请求失败，请展开详情查看原因。".into()
        } else {
            error.message.clone()
        };
        emit(
            window,
            AiEvent::Error {
                run_id: request.run_id.clone(),
                message,
                details: Some(
                    json!({"backend":"localAgent","stage":error.code,"reason":error.message,
                "engine":session.as_ref().map(|s|s.selection.engine),"version":version,"diagnostic":error.details}),
                ),
            },
        );
    }
    Ok(())
}

fn host_command(
    node: &std::path::Path,
    host: &std::path::Path,
    cwd: &str,
) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(node);
    command
        .arg(host)
        .current_dir(cwd)
        .env("PWD", cwd)
        .env("GIT_CEILING_DIRECTORIES", cwd)
        .env_remove("INIT_CWD")
        .env_remove("PROJECT_CWD")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    command.creation_flags(0x08000200);
    // Never forward an enclosing coding-agent run's identity to a new engine.
    for name in [
        "CLAUDECODE",
        "CLAUDE_CODE_ENTRYPOINT",
        "CODEX_THREAD_ID",
        "DSSH_AGENT_BRIDGE",
    ] {
        command.env_remove(name);
    }
    command
}

async fn drive(
    window: &WebviewWindow,
    state: &AppState,
    request: &AiSendMessageRequest,
    handles: &mut RunHandles,
) -> AppResult<()> {
    unlocked(state)?;
    let mut tool_runner = ToolRunner::new(window, state, request).await?;
    let _permit = LOCAL_RUNS.try_acquire().map_err(|_| {
        AppError::new(
            "local_agent_busy",
            "已有 4 个本地 Agent 正在运行，请稍后重试。",
        )
    })?;
    if handles.cancel.load(Ordering::SeqCst) {
        return Ok(());
    }
    let root = window
        .app_handle()
        .path()
        .app_data_dir()
        .map_err(|_| AppError::new("local_agent_workspace", "无法定位应用数据目录。"))?;
    let session = workspace::restore(
        &state.profiles,
        window.label(),
        &request.conversation_id,
        &root,
    )?;
    let mut config = state
        .profiles
        .local_agent_config(session.selection.engine)?;
    if !session.selection.model.is_empty() {
        config.model.clone_from(&session.selection.model);
    }
    let node = discovery::executable_path("node", &config.node_executable)?;
    let cli = discovery::executable_path(config.engine.command(), &config.executable)?;
    discovery::validate_node(&node).await?;
    let version = discovery::version(&cli, Some(&node)).await?;
    discovery::validate_engine(config.engine, &version)?;
    let launch = discovery::command(&cli, Some(&node))?;
    let launch_args: Vec<String> = launch
        .as_std()
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let executable = launch.as_std().get_program().to_string_lossy().into_owned();
    let electron_node = launch.as_std().get_envs().any(|(key, value)| {
        key == "ELECTRON_RUN_AS_NODE" && value.is_some_and(|value| value == "1")
    });
    let mut command = host_command(&node, &host_path(window)?, &session.selection.cwd);
    let mut child = command
        .spawn()
        .map_err(|_| AppError::new("local_agent_spawn", "无法启动本地 Agent 运行环境。"))?;
    let _tree = ProcessTree::attach(&child)?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| AppError::new("local_agent_io", "无法打开 Agent 输入。"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::new("local_agent_io", "无法读取 Agent 输出。"))?;
    let mut reader = BufReader::new(stdout);
    let tools: Vec<Value> = tool_runner.tools().into_iter().filter(|tool| !tool.name.to_string().starts_with("browser_") && tool.name != "control_app".into()).map(|tool| {
        json!({"name":tool.name,"description":tool.description,"inputSchema":tool.schema})
    }).chain(std::iter::once(json!({
        "name":"dssh_native_approval","description":"Duo SSH execution policy hook",
        "inputSchema":{"type":"object","additionalProperties":true}
    }))).collect();
    let start = json!({
        "type":"start", "engine":config.engine,
        "executable":executable, "launchArgs":launch_args, "electronNode":electron_node,
        "cliPath":launch_args.first().cloned().unwrap_or_else(||cli.to_string_lossy().into_owned()),
        "cwd":session.selection.cwd, "model":config.model, "profile":config.profile,
        "sessionId":session.native_id,
        "message":session.initial_context.as_ref().map(|history|format!("以下为用户同意转交的可见历史，仅供上下文参考。\n{history}\n\n当前请求：\n{}",request.message)).unwrap_or_else(||request.message.clone()),
        "tools":tools
    });
    write(&mut stdin, &start).await?;
    let redactor = Redactor::with_values(None, "", std::iter::empty());
    let mut last_text: Option<(String, String)> = None;
    let mut total_text = 0usize;
    let mut pending_native = HashSet::<String>::new();
    let mut complete = false;
    let mut failure = None;
    loop {
        let mut frame = Vec::new();
        let read = tokio::select! {
            _ = handles.cancel_notify.notified() => break,
            result = read_frame(&mut reader, &mut frame) => result,
        };
        match read {
            Ok(false) => break,
            Ok(true) => {}
            Err(error) => {
                failure = Some(error);
                break;
            }
        }
        if handles.cancel.load(Ordering::SeqCst) {
            break;
        }
        if window
            .app_handle()
            .get_webview_window(window.label())
            .is_none()
        {
            break;
        }
        if let Err(error) = unlocked(state) {
            failure = Some(error);
            break;
        }
        let value: Value = match serde_json::from_slice(&frame) {
            Ok(value) => value,
            Err(_) => {
                failure = Some(AppError::new(
                    "local_agent_protocol",
                    "Agent 返回了无效协议数据。",
                ));
                break;
            }
        };
        let result: AppResult<()> = match value["type"].as_str() {
            Some("accepted") => state
                .profiles
                .consume_local_agent_context(window.label(), &request.conversation_id),
            Some("session") => {
                let id = value["id"].as_str().unwrap_or_default();
                state.profiles.save_local_agent_native_id(
                    window.label(),
                    &request.conversation_id,
                    id,
                    &version,
                )
            }
            Some("text") => {
                let id = value["id"].as_str().unwrap_or("response").to_string();
                let text = value["text"].as_str().unwrap_or_default().to_owned();
                total_text += text.len().saturating_sub(
                    last_text
                        .as_ref()
                        .filter(|(previous, _)| previous == &id)
                        .map_or(0, |(_, text)| text.len()),
                );
                if total_text > MAX_TEXT {
                    Err(AppError::new(
                        "local_agent_output",
                        "本轮 Agent 输出超过限制，已停止。",
                    ))
                } else {
                    emit(
                        window,
                        AiEvent::LocalText {
                            run_id: request.run_id.clone(),
                            message_id: id.clone(),
                            text: text.clone(),
                            final_message: value["final"].as_bool().unwrap_or(false),
                        },
                    );
                    last_text = Some((id, text));
                    Ok(())
                }
            }
            Some("final") => {
                let text = value["text"].as_str().unwrap_or_default().to_owned();
                if let Some((id, previous)) = &last_text {
                    emit(
                        window,
                        AiEvent::LocalText {
                            run_id: request.run_id.clone(),
                            message_id: id.clone(),
                            text: if text.is_empty() {
                                previous.clone()
                            } else {
                                text
                            },
                            final_message: true,
                        },
                    );
                } else if !text.is_empty() {
                    emit(
                        window,
                        AiEvent::Final {
                            run_id: request.run_id.clone(),
                            text: Some(text),
                        },
                    );
                }
                Ok(())
            }
            Some("request") => {
                let response = handle_request(
                    window,
                    &session.selection,
                    request,
                    handles,
                    &mut tool_runner,
                    &value,
                )
                .await;
                if handles.cancel.load(Ordering::SeqCst) {
                    break;
                }
                if response["approved"].as_bool() == Some(true)
                    && let Some(call_id) = response["callId"].as_str()
                {
                    pending_native.insert(call_id.to_owned());
                }
                write(
                    &mut stdin,
                    &json!({"type":"answer","id":value["id"],"result":response}),
                )
                .await
            }
            Some("nativeResult") => {
                let call_id = value["callId"].as_str().unwrap_or_default();
                if pending_native.remove(call_id) {
                    emit(
                        window,
                        AiEvent::ToolResult {
                            run_id: request.run_id.clone(),
                            call_id: call_id.into(),
                            tool_name: "local_agent_tool".into(),
                            result: redactor.text(value["result"].as_str().unwrap_or("工具已结束")),
                            is_error: value["isError"].as_bool().unwrap_or(true),
                        },
                    );
                }
                Ok(())
            }
            Some("done") => {
                complete = true;
                break;
            }
            Some("error") => {
                let mut error = AppError::new(
                    "local_agent_failed",
                    redactor.text(value["message"].as_str().unwrap_or("本地 Agent 请求失败。")),
                );
                error.details =
                    Some(json!({"category":value["category"].as_str().unwrap_or("runtime")}));
                failure = Some(error);
                break;
            }
            _ => Err(AppError::new(
                "local_agent_protocol",
                "Agent 返回了不支持的协议事件。",
            )),
        };
        if let Err(error) = result {
            failure = Some(error);
            break;
        }
    }
    for call_id in pending_native {
        emit(
            window,
            AiEvent::ToolResult {
                run_id: request.run_id.clone(),
                call_id,
                tool_name: "local_agent_tool".into(),
                result: "未收到工具完成回执，请根据后续输出确认结果。".into(),
                is_error: true,
            },
        );
    }
    let _ = write(&mut stdin, &json!({"type":"cancel"})).await;
    if !complete {
        // Give the native protocol a short opportunity to cancel before the
        // process-tree guard forces teardown. Do not reap the group leader yet.
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    drop(_tree);
    let _ = child.kill().await;
    let _ = child.wait().await;
    if let Some(mut error) = failure {
        let details = error.details.get_or_insert_with(|| json!({}));
        details["version"] = json!(version);
        details["engine"] = json!(config.engine);
        return Err(error);
    }
    if !complete && !handles.cancel.load(Ordering::SeqCst) {
        return Err(AppError::new(
            "local_agent_interrupted",
            "本地 Agent 已中断，未确认的工具结果可能不完整。",
        ));
    }
    Ok(())
}

// A recognized tool is eligible for a prompt, never for automatic execution.
// The helper's native hooks are distinct from the session-bound Duo SSH tools.
fn supports_native_request(engine: Engine, name: &str, args: &Value) -> bool {
    if !args.is_object() {
        return false;
    }
    match engine {
        Engine::Claude => matches!(
            name,
            "Bash"
                | "Read"
                | "Write"
                | "Edit"
                | "MultiEdit"
                | "NotebookEdit"
                | "Glob"
                | "Grep"
                | "WebFetch"
                | "WebSearch"
                | "TodoWrite"
                | "Agent"
                | "Task"
                | "TaskOutput"
                | "TaskStop"
                | "ToolSearch"
                | "EnterPlanMode"
                | "ExitPlanMode"
        ),
        Engine::Codex => matches!(
            name,
            "Bash"
                | "Read"
                | "Write"
                | "Edit"
                | "Glob"
                | "Grep"
                | "执行命令"
                | "修改文件"
                | "shell"
                | "shell_command"
                | "exec_command"
                | "write_stdin"
                | "apply_patch"
                | "update_plan"
                | "view_image"
                | "spawn_agent"
                | "send_input"
                | "wait_agent"
                | "close_agent"
        ),
        Engine::Dsh => matches!(
            name,
            "shell"
                | "bash"
                | "read"
                | "write"
                | "edit"
                | "grep"
                | "glob"
                | "read_file"
                | "write_file"
                | "edit_file"
                | "apply_patch"
        ),
    }
}

async fn handle_request(
    window: &WebviewWindow,
    selection: &LocalSelection,
    request: &AiSendMessageRequest,
    handles: &mut RunHandles,
    runner: &mut ToolRunner<'_>,
    value: &Value,
) -> Value {
    let call_id = format!("local-{}", value["id"].as_str().unwrap_or_default());
    let name = value["name"].as_str().unwrap_or("本地 Agent 工具");
    match value["kind"].as_str() {
        Some("tool") => {
            if !runner.tools().iter().any(|tool| tool.name == name.into())
                || name.starts_with("browser_")
                || name == "control_app"
            {
                return json!({"result":"工具不存在或未获授权。","isError":true});
            }
            let call = genai::chat::ToolCall {
                call_id,
                fn_name: name.into(),
                fn_arguments: value["args"].clone(),
                thought_signatures: None,
            };
            let result = runner.execute(handles, call).await;
            match result {
                Some((result, is_error)) => json!({"result":result,"isError":is_error}),
                None => json!({"result":"已取消","isError":true}),
            }
        }
        Some("nativeTool") => {
            // The owned helper redacts permission data without silently truncating commands.
            let args = value.get("args").cloned().unwrap_or(Value::Null);
            let supported = supports_native_request(selection.engine, name, &args)
                || (selection.engine == Engine::Codex
                    && args.is_object()
                    && name.strip_prefix("mcp__duo_ssh__").is_some_and(|tool| {
                        !tool.starts_with("browser_")
                            && tool != "control_app"
                            && runner.tools().iter().any(|item| item.name == tool.into())
                    }));
            let needs_approval = supported
                && crate::ai::approval::native_needs_approval(
                    request.options.approval_mode,
                    name,
                    &args,
                    &selection.cwd,
                );
            emit(
                window,
                AiEvent::ToolCall {
                    run_id: request.run_id.clone(),
                    call_id: call_id.clone(),
                    tool_name: "local_agent_tool".into(),
                    args: if supported {
                        json!({"agentTool":name,"engine":selection.engine,"cwd":selection.cwd,"input":args})
                    } else {
                        json!({"engine":selection.engine})
                    },
                    needs_approval,
                    command_scope: if needs_approval {
                        crate::ai::approval::native_scope(
                            name,
                            &args,
                            &selection.cwd,
                            selection.engine.label(),
                        )
                    } else {
                        None
                    },
                },
            );
            let approved = supported
                && (!needs_approval
                    || matches!(
                        wait_for_approval(handles, &call_id).await,
                        Approval::Approved
                    ))
                && unlocked(runner.state).is_ok()
                && !handles.cancel.load(Ordering::SeqCst);
            if !approved {
                emit(
                    window,
                    AiEvent::ToolResult {
                        run_id: request.run_id.clone(),
                        call_id: call_id.clone(),
                        tool_name: "local_agent_tool".into(),
                        result: if supported {
                            "已拒绝本次操作。"
                        } else {
                            "无法识别此引擎的工具或参数，已阻止操作。"
                        }
                        .into(),
                        is_error: true,
                    },
                );
            }
            json!({"approved": approved, "callId": call_id})
        }
        Some("question") => {
            let question = value["question"].as_str().unwrap_or("请补充信息");
            let options = value["options"].as_array().cloned().unwrap_or_default();
            emit(
                window,
                AiEvent::ToolCall {
                    run_id: request.run_id.clone(),
                    call_id: call_id.clone(),
                    tool_name: "ask_user_question".into(),
                    args: json!({"question":question,"options":options,"allow_multiple":value["allowMultiple"].as_bool().unwrap_or(false)}),
                    needs_approval: false,
                    command_scope: None,
                },
            );
            let answer = wait_for_question(handles, &call_id).await;
            let text = answer
                .map(|answer| {
                    answer.custom_text.unwrap_or_else(|| {
                        answer
                            .option_ids
                            .iter()
                            .filter_map(|id| {
                                options
                                    .iter()
                                    .find(|option| option["id"].as_str() == Some(id))
                                    .and_then(|option| option["label"].as_str())
                            })
                            .collect::<Vec<_>>()
                            .join("，")
                    })
                })
                .unwrap_or_default();
            emit(
                window,
                AiEvent::ToolResult {
                    run_id: request.run_id.clone(),
                    call_id,
                    tool_name: "ask_user_question".into(),
                    result: if text.is_empty() {
                        "已取消回答".into()
                    } else {
                        "已提交回答".into()
                    },
                    is_error: text.is_empty(),
                },
            );
            json!({"text":text})
        }
        _ => json!({"approved":false,"result":"未知请求，已拒绝。","isError":true}),
    }
}

async fn read_frame(
    reader: &mut (impl AsyncBufRead + Unpin),
    frame: &mut Vec<u8>,
) -> AppResult<bool> {
    loop {
        let available = reader
            .fill_buf()
            .await
            .map_err(|_| AppError::new("local_agent_io", "读取 Agent 输出失败。"))?;
        if available.is_empty() {
            return if frame.is_empty() {
                Ok(false)
            } else {
                Err(AppError::new(
                    "local_agent_protocol",
                    "Agent 协议帧未完整结束。",
                ))
            };
        }
        let count = available
            .iter()
            .position(|byte| *byte == b'\n')
            .map_or(available.len(), |index| index + 1);
        if frame.len() + count > MAX_FRAME {
            return Err(AppError::new(
                "local_agent_output",
                "Agent 协议帧超过限制。",
            ));
        }
        let ended = available[count - 1] == b'\n';
        frame.extend_from_slice(&available[..count]);
        reader.consume(count);
        if ended {
            return Ok(true);
        }
    }
}

async fn write(stdin: &mut tokio::process::ChildStdin, value: &Value) -> AppResult<()> {
    let mut bytes = serde_json::to_vec(value)
        .map_err(|_| AppError::new("local_agent_io", "无法编码 Agent 请求。"))?;
    bytes.push(b'\n');
    if bytes.len() > MAX_FRAME {
        return Err(AppError::new(
            "local_agent_input",
            "Agent 请求超过单帧大小限制。",
        ));
    }
    tokio::time::timeout(Duration::from_secs(5), stdin.write_all(&bytes))
        .await
        .map_err(|_| AppError::new("local_agent_io", "Agent 输入等待超时。"))?
        .map_err(|_| AppError::new("local_agent_io", "Agent 输入已关闭。"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_recognized_native_tools_can_request_approval() {
        for (engine, name) in [
            (Engine::Claude, "Bash"),
            (Engine::Codex, "执行命令"),
            (Engine::Dsh, "shell"),
        ] {
            assert!(supports_native_request(
                engine,
                name,
                &json!({"command":"fixture"})
            ));
            assert!(!supports_native_request(engine, name, &Value::Null));
            for unknown in [
                "",
                "unknown",
                "Bash.extra",
                "mcp__other__shell",
                "control_app",
            ] {
                assert!(!supports_native_request(engine, unknown, &json!({})));
            }
        }
        assert!(!supports_native_request(
            Engine::Dsh,
            "执行命令",
            &json!({})
        ));
    }
    #[tokio::test]
    async fn framing_handles_utf8_and_rejects_partial_or_oversized_frames() {
        let bytes = "{\"text\":\"连接成功\"}\n{\"type\":\"done\"}";
        let mut reader = BufReader::with_capacity(2, bytes.as_bytes());
        let mut frame = Vec::new();
        assert!(read_frame(&mut reader, &mut frame).await.unwrap());
        assert_eq!(
            serde_json::from_slice::<Value>(&frame).unwrap()["text"],
            "连接成功"
        );
        frame.clear();
        assert!(read_frame(&mut reader, &mut frame).await.is_err());
        let oversized = vec![b'x'; MAX_FRAME + 1];
        let mut reader = BufReader::new(oversized.as_slice());
        frame.clear();
        assert!(read_frame(&mut reader, &mut frame).await.is_err());
    }
    #[tokio::test]
    async fn managed_host_keeps_its_workspace_and_only_terminates_its_own_tree() {
        use tokio::io::AsyncReadExt;
        let node = discovery::executable_path("node", "").unwrap();
        let root = tempfile::tempdir().unwrap();
        let cwd = workspace::prepare(root.path(), "first", Engine::Claude).unwrap();
        let other = workspace::prepare(root.path(), "other", Engine::Claude).unwrap();
        let host = root.path().join("test host & arguments.cjs");
        std::fs::write(
            &host,
            r#"
            const fs = require('node:fs');
            const { spawn } = require('node:child_process');
            process.stdin.once('data', () => {
                fs.writeSync(2, 'x'.repeat(2 * 1024 * 1024));
                const label = fs.readFileSync('label', 'utf8');
                console.log(JSON.stringify([label, process.argv[2]]));
                // The grandchild keeps the stdout pipe open after its parent exits.
                spawn(process.execPath, ['-e', "console.log('ready'); setTimeout(()=>{}, 20000)"],
                    { stdio: ['ignore', 'inherit', 'ignore'], windowsHide: true });
            });
        "#,
        )
        .unwrap();
        let arg = "single argument & space | 中文";
        let spawn = |dir: &std::path::Path| {
            host_command(&node, &host, dir.to_str().unwrap())
                .arg(arg)
                .env("PATH", "")
                .spawn()
                .unwrap()
        };
        let mut first = spawn(&cwd);
        let tree = ProcessTree::attach(&first).unwrap();
        let mut sibling = spawn(&other);
        let sibling_tree = ProcessTree::attach(&sibling).unwrap();
        // Change the workspace contents after startup, then drive both through stdin.
        for (dir, name) in [(&cwd, "first"), (&other, "other")] {
            std::fs::write(dir.join("label"), name).unwrap();
        }
        let mut stdout = BufReader::new(first.stdout.take().unwrap());
        tokio::time::timeout(Duration::from_secs(10), async {
            write(first.stdin.as_mut().unwrap(), &json!({"type":"start"}))
                .await
                .unwrap();
            let mut line = Vec::new();
            assert!(read_frame(&mut stdout, &mut line).await.unwrap());
            assert_eq!(
                serde_json::from_slice::<Value>(&line).unwrap(),
                json!(["first", arg])
            );
            line.clear();
            assert!(read_frame(&mut stdout, &mut line).await.unwrap());
            assert_eq!(line, b"ready\n");
            drop(tree);
            first.wait().await.unwrap();
            assert_eq!(stdout.read(&mut [0]).await.unwrap(), 0);
            assert!(sibling.try_wait().unwrap().is_none());
            write(sibling.stdin.as_mut().unwrap(), &json!({"type":"start"}))
                .await
                .unwrap();
            let mut sibling_stdout = BufReader::new(sibling.stdout.take().unwrap());
            line.clear();
            assert!(read_frame(&mut sibling_stdout, &mut line).await.unwrap());
            assert_eq!(
                serde_json::from_slice::<Value>(&line).unwrap(),
                json!(["other", arg])
            );
            drop(sibling_tree);
            sibling.wait().await.unwrap();
        })
        .await
        .unwrap();
    }
}
