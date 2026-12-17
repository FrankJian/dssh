use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command};

use super::types::{AgentConfig, AgentInstallation, Engine};
use crate::error::{AppError, AppResult};

fn candidate_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<_> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home = PathBuf::from(home);
        for relative in [".local/bin", ".cargo/bin", ".volta/bin", ".fnm/current/bin"] {
            dirs.push(home.join(relative));
        }
        for relative in [
            ".local/share/fnm/node-versions",
            ".fnm/node-versions",
            ".nvm/versions/node",
        ] {
            if let Ok(entries) = std::fs::read_dir(home.join(relative)) {
                let mut versions: Vec<_> = entries.flatten().map(|entry| entry.path()).collect();
                versions.sort();
                for version in versions.into_iter().rev().take(32) {
                    dirs.push(version.join("installation/bin"));
                    dirs.push(version.join("bin"));
                }
            }
        }
    }
    #[cfg(unix)]
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    #[cfg(windows)]
    {
        for key in ["APPDATA", "LOCALAPPDATA", "ProgramFiles"] {
            if let Some(base) = std::env::var_os(key) {
                for relative in ["npm", "Programs/nodejs", "nodejs", "Claude"] {
                    dirs.push(PathBuf::from(&base).join(relative));
                }
            }
        }
    }
    dirs
}

pub fn executable_path(name: &str, explicit: &str) -> AppResult<PathBuf> {
    let candidates: Vec<PathBuf> = if explicit.trim().is_empty() {
        candidate_dirs()
            .into_iter()
            .flat_map(|dir| {
                #[cfg(windows)]
                let names = vec![
                    dir.join(format!("{name}.exe")),
                    dir.join(format!("{name}.cmd")),
                    dir.join(name),
                ];
                #[cfg(not(windows))]
                let names = vec![dir.join(name)];
                names
            })
            .collect()
    } else {
        let path = PathBuf::from(explicit.trim());
        if !path.is_absolute() {
            return Err(AppError::new(
                "local_agent_path",
                "请选择可执行文件的绝对路径。",
            ));
        }
        vec![path]
    };
    candidates
        .into_iter()
        .find(|path| executable_file(path))
        .ok_or_else(|| {
            AppError::new(
                "local_agent_missing",
                format!("找不到 {name}，请安装或指定其路径。"),
            )
        })
}

fn executable_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|metadata| metadata.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    true
}

/// Resolve npm entrypoints without letting cmd.exe interpret user arguments.
pub fn command(path: &Path, node: Option<&Path>) -> AppResult<Command> {
    if matches!(
        path.extension().and_then(OsStr::to_str),
        Some("cmd" | "bat")
    ) {
        let parent = path
            .parent()
            .ok_or_else(|| AppError::new("local_agent_path", "无效的安装路径。"))?;
        let name = path.file_stem().and_then(OsStr::to_str).unwrap_or_default();
        let script = match name {
            "claude" => parent.join("node_modules/@anthropic-ai/claude-code/cli.js"),
            "codex" => parent.join("node_modules/@openai/codex/bin/codex.js"),
            "dsh" => parent.join("node_modules/@deepseek-ai/dsh/lib/bin.js"),
            _ => {
                return Err(AppError::new(
                    "local_agent_path",
                    "不支持此批处理启动器，请选择原生程序。",
                ));
            }
        };
        if !script.is_file() {
            return Err(AppError::new(
                "local_agent_path",
                "无法定位 npm 安装入口，请选择实际程序路径。",
            ));
        }
        let node = node.ok_or_else(|| {
            AppError::new("local_agent_node", "找不到 Node.js，请指定 Node.js 路径。")
        })?;
        let mut command = Command::new(node);
        command.arg(script);
        return Ok(command);
    }
    let mut command = Command::new(path);
    if let Some(parent) = node.and_then(Path::parent) {
        let mut paths = vec![parent.to_path_buf()];
        paths.extend(
            std::env::var_os("PATH")
                .map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
                .unwrap_or_default(),
        );
        if let Ok(paths) = std::env::join_paths(paths) {
            command.env("PATH", paths);
        }
    }
    Ok(command)
}

pub async fn version(path: &Path, node: Option<&Path>) -> AppResult<String> {
    let mut command = command(path, node)?;
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .spawn()
        .map_err(|_| AppError::new("local_agent_probe", "无法启动版本检测。"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::new("local_agent_probe", "无法读取版本。"))?;
    let result = tokio::time::timeout(Duration::from_secs(5), async {
        let mut bytes = Vec::new();
        stdout.take(4097).read_to_end(&mut bytes).await?;
        let status = child.wait().await?;
        if !status.success() || bytes.len() > 4096 {
            return Err(std::io::Error::other("invalid version"));
        }
        Ok::<_, std::io::Error>(String::from_utf8_lossy(&bytes).trim().to_owned())
    })
    .await;
    match result {
        Ok(Ok(version))
            if version.len() <= 256
                && !version.is_empty()
                && !version.chars().any(char::is_control) =>
        {
            Ok(version)
        }
        _ => {
            let _ = child.kill().await;
            Err(AppError::new(
                "local_agent_probe",
                "版本检测失败或超时，请检查程序路径。",
            ))
        }
    }
}

fn numeric_version(value: &str) -> Option<(u32, u32, u32)> {
    let start = value.find(|c: char| c.is_ascii_digit())?;
    let mut parts = value[start..].split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch: String = parts
        .next()?
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    Some((major, minor, patch.parse().ok()?))
}

pub fn validate_engine(engine: Engine, value: &str) -> AppResult<()> {
    let minimum = match engine {
        Engine::Claude => (2, 1, 341),
        Engine::Codex => (0, 173, 0),
        Engine::Dsh => (0, 2, 2),
    };
    if numeric_version(value).is_none_or(|v| v < minimum)
        || (engine == Engine::Dsh
            && numeric_version(value) == Some((0, 2, 2))
            && value.contains("-rc.")
            && value
                .split("-rc.")
                .nth(1)
                .and_then(|s| s.trim().parse::<u32>().ok())
                .is_none_or(|v| v < 5))
    {
        return Err(AppError::new(
            "local_agent_version",
            format!(
                "{} 版本不受支持，请升级到 {}.{}.{}{} 或更新版本。",
                engine.label(),
                minimum.0,
                minimum.1,
                minimum.2,
                if engine == Engine::Dsh { "-rc.5" } else { "" }
            ),
        ));
    }
    Ok(())
}

pub async fn validate_node(path: &Path) -> AppResult<()> {
    if numeric_version(&version(path, None).await?).is_none_or(|v| v < (18, 14, 0)) {
        return Err(AppError::new(
            "local_agent_node",
            "需要 Node.js 18.14 或更新版本，请检查 Node.js 路径。",
        ));
    }
    Ok(())
}

pub async fn inspect(config: AgentConfig) -> AgentInstallation {
    let node = executable_path("node", &config.node_executable).ok();
    let executable = executable_path(config.engine.command(), &config.executable).ok();
    let version = match &executable {
        Some(path) => version(path, node.as_deref()).await.ok(),
        None => None,
    };
    let node_ready = match &node {
        Some(path) => validate_node(path).await.is_ok(),
        None => false,
    };
    let compatible = version
        .as_ref()
        .is_some_and(|v| validate_engine(config.engine, v).is_ok());
    let (status, message) = if executable.is_none() {
        ("missing", "未安装，或尚未找到程序路径")
    } else if version.is_none() {
        ("incompatible", "无法验证版本，请检查程序路径")
    } else if !compatible {
        ("incompatible", "版本不受支持，请升级本地 Agent")
    } else if !node_ready {
        ("needsSetup", "需要 Node.js 18.14 或更新版本")
    } else {
        ("detected", "已检测到，启动时检查认证与交互能力")
    };
    AgentInstallation {
        engine: config.engine,
        label: config.engine.label().into(),
        executable: executable.map(|path| path.to_string_lossy().into_owned()),
        node_executable: node.map(|path| path.to_string_lossy().into_owned()),
        version,
        status: status.into(),
        message: message.into(),
        config,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn versions_reject_old_or_unrecognized_protocols() {
        assert!(validate_engine(Engine::Codex, "codex-cli 0.173.0").is_ok());
        assert!(validate_engine(Engine::Claude, "2.1.341 (Claude Code)").is_ok());
        assert!(validate_engine(Engine::Dsh, "0.2.2-rc.5").is_ok());
        assert!(validate_engine(Engine::Codex, "0.172.0").is_err());
        assert!(validate_engine(Engine::Dsh, "0.2.2-rc.4").is_err());
        assert!(validate_engine(Engine::Claude, "unexpected banner").is_err());
        assert!(executable_path("missing", "relative/tool").is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn explicit_paths_with_spaces_are_literal_and_version_output_is_bounded() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tool with spaces; no shell");
        std::fs::write(&path, "#!/bin/sh\nprintf 'codex-cli 0.173.0\\n'\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            executable_path("unused", path.to_str().unwrap()).unwrap(),
            path
        );
        assert_eq!(version(&path, None).await.unwrap(), "codex-cli 0.173.0");
        std::fs::write(&path, "#!/bin/sh\n/usr/bin/yes invalid\n").unwrap();
        assert!(version(&path, None).await.is_err());
        std::fs::write(&path, "#!/bin/sh\nprintf 'bad\\nversion\\n'\n").unwrap();
        assert!(version(&path, None).await.is_err());
        assert!(executable_path("unused", dir.path().join("missing").to_str().unwrap()).is_err());
        std::fs::write(&path, "#!/bin/sh\nexec /bin/sleep 60\n").unwrap();
        let start = std::time::Instant::now();
        assert!(version(&path, None).await.is_err());
        assert!(start.elapsed() < Duration::from_secs(7));
    }
}
