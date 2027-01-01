use crate::models::{
    ai::{ApprovalMode, CommandScope},
    ssh_profile::SshProfile,
};
use serde_json::Value;

// Accept only a small literal command language. Never try to remove unsafe
// fragments and then classify the remainder as the command to execute.
fn diagnostic(command: &str) -> bool {
    if command.len() > 2048
        || !command
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b" -_./:|&".contains(&b))
    {
        return false;
    }
    command
        .split("&&")
        .all(|chain| chain.split('|').all(diagnostic_stage))
}

fn diagnostic_stage(stage: &str) -> bool {
    if stage.contains('&') {
        return false;
    }
    let mut words = stage.split_ascii_whitespace();
    let Some(program) = words.next() else {
        return false;
    };
    let args: Vec<_> = words.collect();
    let flags = |allowed: &str| {
        args.iter().all(|a| {
            a.strip_prefix('-')
                .is_some_and(|v| !v.is_empty() && v.chars().all(|c| allowed.contains(c)))
        })
    };
    match program {
        "uptime" | "pwd" | "whoami" | "id" | "nproc" | "date" | "hostname" | "sw_vers"
        | "Get-Process" | "Get-Service" | "Get-Volume" | "Get-Date" | "Get-Uptime" | "tasklist" => {
            args.is_empty()
        }
        "uname" => flags("asnrvmpio"),
        "df" => flags("ahHiPTkml"),
        "free" => flags("bhkmgtw"),
        "ls" => flags("laAhtrS"),
        "ps" => matches!(args.as_slice(), [] | ["aux" | "-aux" | "-ef" | "-e" | "-A"]),
        "lsblk" => flags("afp"),
        "ss" => flags("tulnap"),
        "ip" => matches!(
            args.as_slice(),
            ["a" | "addr" | "route" | "link"] | ["addr" | "route" | "link", "show"]
        ),
        "head" | "tail" => matches!(args.as_slice(), [] | ["-n", "10" | "20" | "50" | "100"]),
        "cat" => matches!(
            args.as_slice(),
            ["/etc/os-release"
                | "/proc/loadavg"
                | "/proc/meminfo"
                | "/proc/cpuinfo"
                | "/proc/uptime"]
        ),
        "systemctl" => {
            matches!(args.as_slice(), ["status" | "is-active" | "is-enabled", service] if !service.starts_with('-') && !service.contains('/'))
        }
        _ => false,
    }
}

// A remembered grant is narrower than a shell prefix. Only literal, single
// read operations can share one. Keep resource names in the family key.
fn read_family(command: &str) -> Option<String> {
    if command.len() > 2048
        || !command
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b" -_./".contains(&b))
    {
        return None;
    }
    let words = command.split_ascii_whitespace().collect::<Vec<_>>();
    match words.as_slice() {
        [program @ ("head" | "tail"), rest @ ..] => {
            let path = match rest {
                [file] => file,
                ["-n", n, file]
                    if n.bytes().all(|b| b.is_ascii_digit())
                        && matches!(n.parse::<u16>(), Ok(1..=1000)) =>
                {
                    file
                }
                _ => return None,
            };
            if !path.starts_with('/') || path.split('/').any(|p| p == "..") {
                return None;
            }
            Some(format!("{program} {path}（最多 1000 行）"))
        }
        ["ls", flags @ .., path]
            if path.starts_with('/')
                && !path.split('/').any(|p| p == "..")
                && flags
                    .iter()
                    .all(|f| f.starts_with('-') && diagnostic_stage(&format!("ls {f}"))) =>
        {
            Some(format!("ls {path}"))
        }
        ["cat" | "systemctl" | "ip", ..] if diagnostic_stage(command) => Some(words.join(" ")),
        [program, ..] if diagnostic_stage(command) => Some((*program).to_string()),
        _ => None,
    }
}

pub(super) fn ssh_target(profile: &SshProfile) -> String {
    serde_json::json!([
        "ssh",
        profile.id,
        profile.host,
        profile.port,
        profile.username,
        profile.updated_at
    ])
    .to_string()
}

pub(super) fn command_scope(
    state: &crate::app::AppState,
    args: &Value,
    local: bool,
) -> Option<CommandScope> {
    let family = read_family(args["command"].as_str()?)?;
    let server = args
        .get("server_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let (target, label) = match server {
        Some("local") => ("local".to_string(), "本机".to_string()),
        None if local => ("local".to_string(), "本机".to_string()),
        Some(id) => {
            let profile = state.profiles.get_profile(id).ok()??;
            (
                ssh_target(&profile),
                format!("{}@{}:{}", profile.username, profile.host, profile.port),
            )
        }
        None => return None,
    };
    Some(CommandScope {
        target,
        family,
        label,
    })
}

pub(super) fn native_scope(
    name: &str,
    args: &Value,
    cwd: &str,
    engine: &str,
) -> Option<CommandScope> {
    if !matches!(
        name,
        "Bash" | "bash" | "shell" | "执行命令" | "shell_command" | "exec_command"
    ) || !args.as_object()?.keys().all(|k| {
        matches!(
            k.as_str(),
            "command"
                | "description"
                | "timeout"
                | "timeout_ms"
                | "itemId"
                | "turnId"
                | "threadId"
                | "reason"
                | "commandActions"
        ) || (k == "cwd" && args[k].as_str() == Some(cwd))
    }) {
        return None;
    }
    Some(CommandScope {
        target: serde_json::json!(["native", engine, cwd, name]).to_string(),
        family: read_family(args["command"].as_str()?)?,
        label: format!("本机 · {engine}"),
    })
}

pub(super) fn needs_approval(mode: ApprovalMode, name: &str, args: &Value) -> bool {
    if name == "ask_user_question" {
        return false;
    }
    match mode {
        ApprovalMode::Ask => true,
        ApprovalMode::Bypass => false,
        ApprovalMode::Auto => match name {
            "run_command" => !args["command"].as_str().is_some_and(diagnostic),
            "list_servers"
            | "list_terminal_sessions"
            | "read_terminal"
            | "browser_list_pages"
            | "list_jumpserver_platforms"
            | "search_jumpserver_assets"
            | "list_jumpserver_accounts"
            | "open_ssh_session"
            | "open_jumpserver_asset" => false,
            // An existing PTY may be in a prompt, editor or partial command.
            // Browser, database and external calls can disclose private data.
            _ => true,
        },
    }
}

// Only infer a low-risk file read for an explicit workspace file. Do not
// resolve arbitrary external paths or follow links out of this agent's cwd.
fn workspace_read(args: &Value, cwd: &str) -> bool {
    use std::path::{Component, Path};
    let Some(fields) = args.as_object() else {
        return false;
    };
    let mut paths = ["file_path", "path", "filePath"]
        .into_iter()
        .filter_map(|k| fields.get(k));
    let Some(raw) = paths.next().and_then(Value::as_str) else {
        return false;
    };
    if paths.next().is_some()
        || !fields.keys().all(|k| {
            matches!(
                k.as_str(),
                "file_path" | "path" | "filePath" | "limit" | "offset" | "pages"
            )
        })
    {
        return false;
    }
    let root = Path::new(cwd);
    let Ok(relative) = Path::new(raw).strip_prefix(root) else {
        return false;
    };
    if !root.is_absolute() || !relative.components().all(|part| matches!(part, Component::Normal(name) if !name.to_string_lossy().starts_with('.'))) ||
       !matches!(relative.extension().and_then(|ext| ext.to_str()), Some("md" | "txt" | "rs" | "js" | "ts" | "tsx" | "py" | "go" | "java" | "css" | "html")) {
        return false;
    }
    let mut file = root.to_owned();
    for component in relative.components() {
        file.push(component);
        if !file
            .symlink_metadata()
            .is_ok_and(|metadata| !metadata.is_symlink())
        {
            return false;
        }
    }
    file.is_file()
}

pub(super) fn native_needs_approval(
    mode: ApprovalMode,
    name: &str,
    args: &Value,
    cwd: &str,
) -> bool {
    // The actual bridge invocation goes through ToolRunner with its own arguments.
    if name.starts_with("mcp__duo_ssh__") {
        return false;
    }
    match mode {
        ApprovalMode::Ask => true,
        ApprovalMode::Bypass => false,
        ApprovalMode::Auto => match name {
            "update_plan" | "TodoWrite" | "ToolSearch" => false,
            "Read" | "read" | "read_file" => !workspace_read(args, cwd),
            "Bash" | "bash" | "shell" | "执行命令" | "shell_command" | "exec_command" => {
                !args["command"].as_str().is_some_and(diagnostic)
                    || !args.as_object().is_some_and(|fields| {
                        fields.keys().all(|key| {
                            matches!(
                                key.as_str(),
                                "command"
                                    | "description"
                                    | "timeout"
                                    | "timeout_ms"
                                    | "run_in_background"
                                    | "itemId"
                                    | "turnId"
                                    | "threadId"
                                    | "reason"
                                    | "commandActions"
                            ) || (key == "cwd" && args["cwd"].as_str() == Some(cwd))
                        })
                    })
            }
            _ => true,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ApprovalMode::*;
    use serde_json::json;

    #[test]
    fn remembered_commands_are_literal_and_resource_bound() {
        assert_eq!(read_family("df -h").unwrap(), read_family("df -T").unwrap());
        assert_eq!(
            read_family("tail -n 50 /var/log/app.log").unwrap(),
            read_family("tail /var/log/app.log").unwrap()
        );
        assert_ne!(read_family("tail /a"), read_family("tail /b"));
        assert_ne!(read_family("ls -l /a"), read_family("ls /b"));
        for command in [
            "ls -l /a; id",
            "ls /a && id",
            "ls /a | head",
            "ls /a\nwhoami",
            "ls /a > out",
            "ls $(id)",
            "rm /a",
            "sudo ls",
            "tail -n 1001 /a",
            "tail /a/../b",
            "systemctl restart nginx",
            "cat /etc/shadow",
        ] {
            assert!(read_family(command).is_none(), "{command}");
        }
        let args = json!({"command":"df -h","cwd":"/a"});
        assert!(native_scope("Bash", &args, "/a", "Claude").is_some());
        assert!(native_scope("Bash", &args, "/b", "Claude").is_none());
        assert!(native_scope("Write", &args, "/a", "Claude").is_none());
        assert!(
            native_scope(
                "Bash",
                &json!({"command":"df","sandbox":"off"}),
                "/a",
                "Claude"
            )
            .is_none()
        );
    }

    #[test]
    fn literal_checks_only() {
        for text in [
            "uptime",
            "df -h && free -m",
            "ps aux | head -n 10",
            "systemctl status nginx",
            "cat /proc/loadavg",
        ] {
            assert!(diagnostic(text), "{text}");
        }
        for text in [
            "",
            "rm -rf /tmp/example",
            "ls; touch x",
            "uptime && reboot",
            "ps aux | sh",
            "df & whoami",
            "df || id",
            "df > file",
            "ls $(id)",
            "ls `id`",
            "ls\nwhoami",
            "hostname new",
            "date -s now",
            "free -s 1",
            "cat /etc/shadow",
            "systemctl restart nginx",
            "sudo ls",
        ] {
            assert!(!diagnostic(text), "{text}");
        }
    }

    #[test]
    fn native_read_is_scoped() {
        let root = env!("CARGO_MANIFEST_DIR");
        let file = std::path::Path::new(root).join("src/ai/approval.rs");
        assert!(workspace_read(&json!({"file_path": file}), root));
        assert!(!workspace_read(
            &json!({"file_path": file, "path":"other"}),
            root
        ));
        for path in ["../private.txt", ".env", ".ssh/key.txt", "secret.pem"] {
            assert!(!workspace_read(
                &json!({"path":std::path::Path::new(root).join(path)}),
                root
            ));
        }
    }

    #[test]
    fn policy_is_bound_to_the_actual_call() {
        let args = json!({"command":"uptime"});
        assert!(needs_approval(Ask, "list_servers", &args));
        assert!(!needs_approval(Ask, "ask_user_question", &args));
        assert!(!needs_approval(Auto, "run_command", &args));
        assert!(needs_approval(
            Auto,
            "run_command",
            &json!({"command":"reboot"})
        ));
        for tool in [
            "write_terminal",
            "browser_interact",
            "mcp__0_read",
            "database_query",
            "unknown",
        ] {
            assert!(needs_approval(Auto, tool, &args));
            assert!(!needs_approval(Bypass, tool, &args));
        }
        assert!(native_needs_approval(Ask, "Read", &args, ""));
        assert!(!native_needs_approval(Auto, "Bash", &args, ""));
        assert!(native_needs_approval(
            Auto,
            "Bash",
            &json!({"command":"id","cmd":"reboot"}),
            ""
        ));
        assert!(native_needs_approval(Auto, "Write", &args, ""));
        assert!(!native_needs_approval(Bypass, "Write", &args, ""));
    }
}
