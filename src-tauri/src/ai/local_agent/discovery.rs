use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command};

use super::entrypoint;
use super::types::{AgentConfig, AgentInstallation, Engine};
use crate::error::{AppError, AppResult};

fn candidate_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<_> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    let home = if cfg!(windows) {
        std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
    } else {
        std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))
    };
    if let Some(home) = home {
        let home = PathBuf::from(home);
        for relative in [".local/bin", ".cargo/bin", ".volta/bin", ".fnm/current/bin"] {
            dirs.push(home.join(relative));
        }
        for relative in [
            ".local/share/fnm/node-versions",
            ".fnm/node-versions",
            ".nvm/versions/node",
        ] {
            version_dirs(&mut dirs, &home.join(relative));
        }
    }
    #[cfg(unix)]
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    #[cfg(windows)]
    dirs.extend(windows_dirs(|key| std::env::var_os(key).map(PathBuf::from)));
    dirs.retain(|path| path.is_absolute());
    dirs
}

fn version_dirs(dirs: &mut Vec<PathBuf>, root: &Path) {
    if let Ok(entries) = std::fs::read_dir(root) {
        let mut versions: Vec<_> = entries.flatten().map(|entry| entry.path()).collect();
        versions.sort();
        for version in versions.into_iter().rev().take(32) {
            // Windows Node installations have their executables directly here.
            dirs.push(version.join("installation"));
            dirs.push(version.join("installation/bin"));
            dirs.push(version.join("bin"));
            dirs.push(version);
        }
    }
}

#[cfg(any(windows, test))]
fn windows_dirs(env: impl Fn(&str) -> Option<PathBuf>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for key in [
        "APPDATA",
        "LOCALAPPDATA",
        "ProgramFiles",
        "ProgramFiles(x86)",
    ] {
        if let Some(base) = env(key) {
            for relative in [
                "npm",
                "Programs/nodejs",
                "nodejs",
                "Claude",
                "Programs/DeepSeek Harness/resources/runtime/cli/bin",
                "DeepSeek Harness/resources/runtime/cli/bin",
            ] {
                dirs.push(base.join(relative));
            }
            version_dirs(&mut dirs, &base.join("fnm/node-versions"));
        }
    }
    for key in [
        "NVM_HOME",
        "NVM_SYMLINK",
        "FNM_DIR",
        "VOLTA_HOME",
        "PNPM_HOME",
    ] {
        if let Some(base) = env(key) {
            dirs.push(base.clone());
            dirs.push(base.join("bin"));
            version_dirs(&mut dirs, &base.join("node-versions"));
            if key == "NVM_HOME" {
                version_dirs(&mut dirs, &base);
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
                    dir.join(format!("{name}.bat")),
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
    let mut invalid = None;
    for path in candidates {
        if !executable_file(&path) {
            continue;
        }
        #[cfg(windows)]
        if entrypoint::is_batch(&path) && entrypoint::desktop_dsh(&path).is_none() {
            match entrypoint::npm_entry(&path) {
                Ok(entry) => return Ok(entry),
                Err(error) => {
                    invalid = Some(error);
                    continue;
                }
            }
        }
        return Ok(path);
    }
    // Keep an actionable diagnosis when a stale shim shadows a missing package.
    Err(invalid.take().unwrap_or_else(|| AppError::new(
        "local_agent_missing",
        if name == "dsh" {
            "找不到 dsh 命令。桌面版请在 DeepSeek Harness 的 Application（应用）菜单中打开 Manage dsh Command（管理 dsh 命令）并安装，之后重启 Duo SSH；也可指定 dsh.cmd 路径。".into()
        } else { format!("找不到 {name}，请安装或指定其路径。") },
    )))
}

fn executable_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if !path.is_file() {
            return false;
        }
        path.metadata()
            .is_ok_and(|metadata| metadata.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    path.is_file()
}

/// Resolve npm entrypoints without letting cmd.exe interpret user arguments.
pub fn command(path: &Path, node: Option<&Path>) -> AppResult<Command> {
    if let Some((exe, script)) = entrypoint::desktop_dsh(path) {
        let mut command = Command::new(exe);
        command
            .env("ELECTRON_RUN_AS_NODE", "1")
            .arg("--expose-internals")
            .arg(script);
        return Ok(command);
    }
    let resolved = if entrypoint::is_batch(path) {
        entrypoint::npm_entry(path)?
    } else {
        path.to_path_buf()
    };
    if entrypoint::is_script(&resolved) {
        let node = node.ok_or_else(|| {
            AppError::new("local_agent_node", "找不到 Node.js，请指定 Node.js 路径。")
        })?;
        let mut command = Command::new(node);
        command.arg(resolved);
        return Ok(command);
    }
    let mut command = Command::new(resolved);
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
    let located = executable_path(config.engine.command(), &config.executable);
    let discovery_error = located.as_ref().err().map(|error| error.message.clone());
    let executable = located.ok();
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
    let (status, message) = if let Some(message) = discovery_error {
        ("missing", message)
    } else if version.is_none() {
        ("incompatible", "无法验证版本，请检查程序路径".into())
    } else if !compatible {
        ("incompatible", "版本不受支持，请升级本地 Agent".into())
    } else if !node_ready {
        ("needsSetup", "需要 Node.js 18.14 或更新版本".into())
    } else {
        ("detected", "已检测到，启动时检查认证与交互能力".into())
    };
    AgentInstallation {
        engine: config.engine,
        label: config.engine.label().into(),
        executable: executable.map(|path| path.to_string_lossy().into_owned()),
        node_executable: node.map(|path| path.to_string_lossy().into_owned()),
        version,
        status: status.into(),
        message,
        config,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executable_candidates_require_files_and_unix_execute_permissions() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("agent.exe");
        assert!(!executable_file(&path));
        assert!(!executable_file(temp.path()));
        std::fs::write(&path, "fixture").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(!executable_file(&path));
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert!(executable_file(&path));
    }

    #[test]
    fn windows_version_managers_and_desktop_dirs_do_not_need_terminal_path() {
        let temp = tempfile::tempdir().unwrap();
        let local = temp.path().join("Local AppData");
        let fnm = local.join("fnm/node-versions/v24.18.0/installation");
        let nvm = temp.path().join("nvm/v24.18.0");
        std::fs::create_dir_all(&fnm).unwrap();
        std::fs::create_dir_all(&nvm).unwrap();
        let dirs = windows_dirs(|key| match key {
            "LOCALAPPDATA" => Some(local.clone()),
            "NVM_HOME" => Some(temp.path().join("nvm")),
            _ => None,
        });
        assert!(dirs.contains(&fnm));
        assert!(dirs.contains(&nvm));
        assert!(dirs.contains(&local.join("Programs/DeepSeek Harness/resources/runtime/cli/bin")));
    }

    #[test]
    fn batch_resolution_uses_native_binary_or_node_argv_and_never_cmd() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("node_modules/@anthropic-ai/claude-code");
        std::fs::create_dir_all(root.join("bin")).unwrap();
        let shim = temp.path().join("claude.cmd");
        std::fs::write(&shim, "fixture").unwrap();
        let exe = root.join("bin/claude.exe");
        std::fs::write(&exe, "native fixture").unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{"bin":{"claude":"bin/claude.exe"}}"#,
        )
        .unwrap();
        let native = command(&shim, None).unwrap();
        assert_eq!(native.as_std().get_program(), exe);
        assert_eq!(native.as_std().get_args().count(), 0);
        std::fs::remove_file(&exe).unwrap();
        let script = root.join("cli.js");
        std::fs::write(&script, "fixture").unwrap();
        let node = temp.path().join("node.exe");
        let js = command(&shim, Some(&node)).unwrap();
        assert_eq!(js.as_std().get_program(), node);
        // Windows accepts both separators; compare paths rather than raw argv bytes.
        assert_eq!(
            js.as_std()
                .get_args()
                .map(PathBuf::from)
                .collect::<Vec<_>>(),
            vec![script]
        );
        assert!(command(&shim, None).is_err());
        assert!(command(&temp.path().join("unknown.cmd"), Some(&node)).is_err());
    }

    #[test]
    fn desktop_dsh_command_sets_electron_node_mode_without_batch_execution() {
        let temp = tempfile::tempdir().unwrap();
        let bin = temp.path().join("resources/runtime/cli/bin");
        std::fs::create_dir_all(&bin).unwrap();
        let path = bin.join("dsh.cmd");
        std::fs::write(&path, "set \"ELECTRON_RUN_AS_NODE=1\"\n--expose-internals app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js").unwrap();
        let exe = temp.path().join("DeepSeek Harness.exe");
        std::fs::write(&exe, "fixture").unwrap();
        std::fs::write(temp.path().join("resources/app.asar"), "fixture").unwrap();
        let launch = command(&path, None).unwrap();
        assert_eq!(launch.as_std().get_program(), exe);
        assert_eq!(
            launch.as_std().get_args().next().unwrap(),
            "--expose-internals"
        );
        assert!(
            launch
                .as_std()
                .get_envs()
                .any(|(key, value)| key == "ELECTRON_RUN_AS_NODE" && value.unwrap() == "1")
        );
    }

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
