//! Resolve supported launchers as paths/argv, never execute batch-file contents.
use std::{
    io::Read,
    path::{Component, Path, PathBuf},
};

use crate::error::{AppError, AppResult};

fn package(name: &str) -> Option<&'static str> {
    match name {
        "claude" => Some("@anthropic-ai/claude-code"),
        "codex" => Some("@openai/codex"),
        "dsh" => Some("@deepseek-ai/dsh"),
        _ => None,
    }
}

fn bounded_text(path: &Path) -> Option<String> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(64 * 1024 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() <= 64 * 1024)
        .then(|| String::from_utf8(bytes).ok())
        .flatten()
}

pub fn is_script(path: &Path) -> bool {
    path.extension().and_then(|s| s.to_str()).is_some_and(|s| {
        ["js", "cjs", "mjs"]
            .iter()
            .any(|ext| s.eq_ignore_ascii_case(ext))
    })
}

pub fn is_batch(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("cmd") || s.eq_ignore_ascii_case("bat"))
}

fn manifest_bin(root: &Path, name: &str) -> Option<PathBuf> {
    let manifest: serde_json::Value =
        serde_json::from_str(&bounded_text(&root.join("package.json"))?).ok()?;
    let bin = manifest["bin"]
        .as_str()
        .or_else(|| manifest["bin"][name].as_str())?;
    let relative = Path::new(bin);
    if relative.is_absolute()
        || relative
            .components()
            .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return None;
    }
    let path = root.join(relative);
    (path.is_file()
        && (is_script(&path)
            || path
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case("exe"))))
    .then_some(path)
}

pub fn npm_entry(path: &Path) -> AppResult<PathBuf> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::new("local_agent_path", "无效的安装路径。"))?;
    let name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let package = package(&name).ok_or_else(|| {
        AppError::new("local_agent_path", "不支持此批处理启动器，请选择原生程序。")
    })?;
    // npm, pnpm and custom prefixes may point the shim at a different package tree.
    // Only extract a quoted literal path to this engine's known package. No shell evaluation.
    let mut roots = vec![parent.join("node_modules").join(package)];
    if let Some(text) = bounded_text(path) {
        for quoted in text.split('"').skip(1).step_by(2) {
            let lower = quoted.to_ascii_lowercase();
            let tail = if lower.starts_with("%~dp0") || lower.starts_with("%dp0%") {
                Some(&quoted[5..])
            } else {
                None
            };
            let Some(tail) = tail else { continue };
            if tail.contains(['%', '!', '"', '\r', '\n']) {
                continue;
            }
            let normalized = tail.replace('\\', "/");
            let marker = format!("/{package}/");
            let Some(index) = normalized.find(&marker) else {
                continue;
            };
            let root = parent.join(normalized[..index + marker.len() - 1].trim_start_matches('/'));
            roots.push(root);
        }
    }
    for root in roots {
        if let Some(entry) = manifest_bin(&root, &name) {
            return Ok(entry);
        }
        // Older packages/shims may not have a readable manifest.
        let legacy = match name.as_str() {
            "claude" => "cli.js",
            "codex" => "bin/codex.js",
            _ => "lib/bin.js",
        };
        let entry = root.join(legacy);
        if entry.is_file() {
            return Ok(entry);
        }
    }
    Err(AppError::new(
        "local_agent_path",
        "无法定位安装入口，请重新安装或修复该 Agent，或指定实际程序路径（Claude Code 可选择 claude.exe）。",
    ))
}

/// Official Desktop command layout; Electron itself interprets the ASAR path.
/// See deepseek-ai/deepseek-harness/apps/desktop/cli/dsh.cmd.
pub fn desktop_dsh(path: &Path) -> Option<(PathBuf, PathBuf)> {
    if !is_batch(path) || !path.file_stem()?.eq_ignore_ascii_case("dsh") {
        return None;
    }
    let bin = path.parent()?;
    let cli = bin.parent()?;
    let runtime = cli.parent()?;
    let resources = runtime.parent()?;
    if bin.file_name()? != "bin"
        || cli.file_name()? != "cli"
        || runtime.file_name()? != "runtime"
        || resources.file_name()? != "resources"
    {
        return None;
    }
    let text = bounded_text(path)?.replace('/', "\\").to_ascii_lowercase();
    if !text.contains("electron_run_as_node=1")
        || !text.contains("--expose-internals")
        || !text
            .contains("app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js")
    {
        return None;
    }
    let exe = resources.parent()?.join("DeepSeek Harness.exe");
    let asar = resources.join("app.asar");
    if !exe.is_file() || !asar.is_file() {
        return None;
    }
    Some((
        exe,
        asar.join("dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn npm_resolves_native_manifest_and_legacy_and_pnpm_without_shell() {
        let temp = tempfile::tempdir().unwrap();
        let prefix = temp.path().join("npm with spaces & characters");
        let root = prefix.join("node_modules/@anthropic-ai/claude-code");
        std::fs::create_dir_all(root.join("bin")).unwrap();
        let shim = prefix.join("CLAUDE.CMD");
        std::fs::write(&shim, "@echo off").unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{"bin":{"claude":"bin/claude.exe"}}"#,
        )
        .unwrap();
        std::fs::write(root.join("bin/claude.exe"), b"MZfixture").unwrap();
        assert_eq!(npm_entry(&shim).unwrap(), root.join("bin/claude.exe"));
        std::fs::remove_file(root.join("bin/claude.exe")).unwrap();
        std::fs::write(root.join("cli.js"), "legacy fixture").unwrap();
        assert_eq!(npm_entry(&shim).unwrap(), root.join("cli.js"));
        std::fs::remove_dir_all(prefix.join("node_modules")).unwrap();
        let root = prefix.join("global/5/node_modules/@anthropic-ai/claude-code");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("cli.js"), "pnpm fixture").unwrap();
        std::fs::write(
            &shim,
            r#""%dp0%\global\5\node_modules\@anthropic-ai\claude-code\cli.js" %*"#,
        )
        .unwrap();
        assert_eq!(npm_entry(&shim).unwrap(), root.join("cli.js"));
        std::fs::write(&shim, r#"powershell -c "arbitrary script""#).unwrap();
        assert!(npm_entry(&shim).is_err());
    }

    #[test]
    fn rejects_manifest_escape_and_supports_other_engines() {
        let temp = tempfile::tempdir().unwrap();
        for (name, package, entry) in [
            ("dsh", "@deepseek-ai/dsh", "lib/bin.js"),
            ("codex", "@openai/codex", "bin/codex.js"),
        ] {
            let root = temp.path().join("node_modules").join(package);
            let entry = root.join(entry);
            std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
            std::fs::write(&entry, "fixture").unwrap();
            let shim = temp.path().join(format!("{name}.cmd"));
            std::fs::write(&shim, "fixture").unwrap();
            assert_eq!(npm_entry(&shim).unwrap(), entry);
            std::fs::write(root.join("package.json"), r#"{"bin":"../../outside.exe"}"#).unwrap();
            assert!(manifest_bin(&root, name).is_none());
        }
    }

    #[test]
    fn desktop_launcher_resolves_asar_without_requiring_it_as_a_directory() {
        let temp = tempfile::tempdir().unwrap();
        let bin = temp.path().join("resources/runtime/cli/bin");
        std::fs::create_dir_all(&bin).unwrap();
        let path = bin.join("dsh.cmd");
        std::fs::write(&path, "set \"ELECTRON_RUN_AS_NODE=1\"\n\"%~dp0..\\..\\..\\..\\DeepSeek Harness.exe\" --expose-internals \"%~dp0..\\..\\..\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js\" %*").unwrap();
        std::fs::write(temp.path().join("DeepSeek Harness.exe"), "fixture").unwrap();
        assert!(desktop_dsh(&path).is_none());
        std::fs::write(temp.path().join("resources/app.asar"), "fixture").unwrap();
        let (exe, script) = desktop_dsh(&path).unwrap();
        assert_eq!(exe, temp.path().join("DeepSeek Harness.exe"));
        assert!(!script.is_file());
        std::fs::write(&path, "unknown desktop launcher").unwrap();
        assert!(desktop_dsh(&path).is_none());
    }
}
