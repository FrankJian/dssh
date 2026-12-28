use std::{
    fs,
    path::{Path, PathBuf},
};

use super::types::{Engine, Session};
use crate::{
    error::{AppError, AppResult},
    storage::ProfileRepository,
};

fn io_error(error: std::io::Error) -> AppError {
    let mut result = AppError::new(
        "local_agent_workspace",
        "无法准备 AI 会话专属目录，请检查应用数据目录的访问权限。",
    );
    result.details = Some(serde_json::json!({"osError":error.raw_os_error()}));
    result
}

fn create_private_directory(path: &Path, recursive: bool) -> AppResult<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(recursive);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match builder.create(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(io_error(error)),
    }
    // Managed path components must be directories, never links into a user's project.
    if !fs::symlink_metadata(path)
        .map_err(io_error)?
        .file_type()
        .is_dir()
    {
        return Err(AppError::new(
            "local_agent_workspace",
            "AI 会话专属目录被其他文件或链接占用。",
        ));
    }
    Ok(())
}

pub(super) fn prepare(root: &Path, conversation: &str, engine: Engine) -> AppResult<PathBuf> {
    if conversation.is_empty()
        || conversation.len() > 128
        || !conversation
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err(AppError::new(
            "local_agent_workspace",
            "无效的 AI 会话标识。",
        ));
    }
    // The application chooses root; neither the renderer nor the model supplies it.
    // Canonicalizing the app root supports normal platform aliases, such as /var.
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(root).map_err(io_error)?;
    let base = fs::canonicalize(root)
        .map_err(io_error)?
        .join("local-agent-workspaces");
    create_private_directory(&base, false)?;
    let conversation_directory = base.join(conversation);
    create_private_directory(&conversation_directory, false)?;
    let directory = conversation_directory.join(engine.command());
    create_private_directory(&directory, false)?;
    Ok(directory)
}

pub(super) fn restore(
    profiles: &ProfileRepository,
    owner: &str,
    conversation: &str,
    root: &Path,
) -> AppResult<Session> {
    let mut session = profiles
        .local_agent_session(owner, conversation)?
        .ok_or_else(|| AppError::new("local_agent_session", "请先选择本地 Agent。"))?;
    let cwd = prepare(root, conversation, session.selection.engine)?
        .to_string_lossy()
        .into_owned();
    if session.selection.cwd != cwd {
        session.selection.cwd = cwd;
        profiles.set_local_agent_selection_with_context(
            owner,
            conversation,
            Some(&session.selection),
            session.initial_context.as_deref(),
            true,
        )?;
        session.native_id = None;
        session.version = None;
    }
    Ok(session)
}

#[cfg(test)]
mod tests {
    use super::super::types::LocalSelection;
    use super::*;

    #[cfg(windows)]
    #[test]
    fn denied_workspace_creation_does_not_fall_back_to_another_directory() {
        // Only this fresh temporary directory denies adding subdirectories.
        // The rule is not inherited and does not restrict deleting the directory.
        let root = tempfile::tempdir().unwrap();
        let acl = std::process::Command::new("icacls.exe")
            .arg(root.path())
            .args(["/deny", "*S-1-1-0:(AD)"])
            .output()
            .unwrap();
        assert!(acl.status.success());
        let error = prepare(root.path(), "denied", Engine::Claude).unwrap_err();
        assert_eq!(error.code, "local_agent_workspace");
        assert_eq!(error.details.unwrap()["osError"], 5);
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
        root.close().unwrap();
    }

    #[test]
    fn managed_directories_are_reused_isolated_and_recreated() {
        let root = tempfile::tempdir().unwrap();
        let a = prepare(root.path(), "conversation-a", Engine::Claude).unwrap();
        fs::write(a.join("own-file"), "preserved").unwrap();
        assert_eq!(
            prepare(root.path(), "conversation-a", Engine::Claude).unwrap(),
            a
        );
        assert_ne!(
            prepare(root.path(), "conversation-b", Engine::Claude).unwrap(),
            a
        );
        assert_ne!(
            prepare(root.path(), "conversation-a", Engine::Codex).unwrap(),
            a
        );
        assert_eq!(fs::read_to_string(a.join("own-file")).unwrap(), "preserved");
        let empty = prepare(root.path(), "empty", Engine::Dsh).unwrap();
        fs::remove_dir(&empty).unwrap();
        assert_eq!(prepare(root.path(), "empty", Engine::Dsh).unwrap(), empty);
        assert!(empty.is_dir());
        assert!(prepare(root.path(), "../escape", Engine::Codex).is_err());
        fs::write(
            root.path().join("local-agent-workspaces/blocked"),
            "untouched",
        )
        .unwrap();
        assert!(prepare(root.path(), "blocked", Engine::Codex).is_err());
        assert_eq!(
            fs::read_to_string(root.path().join("local-agent-workspaces/blocked")).unwrap(),
            "untouched"
        );
    }

    #[test]
    fn legacy_session_moves_without_touching_the_previous_directory_or_history() {
        let root = tempfile::tempdir().unwrap();
        let profiles = ProfileRepository::initialize(root.path(), "test.sqlite3").unwrap();
        let mut conversation = profiles.create_ai_conversation("main").unwrap();
        conversation
            .items
            .push(serde_json::json!({"type":"user","text":"keep history"}));
        profiles
            .save_ai_conversation("main", conversation.clone())
            .unwrap();
        let previous = root.path().join("user-project");
        fs::create_dir(&previous).unwrap();
        fs::write(previous.join("file"), "do not change").unwrap();
        let selection = LocalSelection {
            engine: Engine::Codex,
            cwd: previous.to_string_lossy().into_owned(),
            model: String::new(),
        };
        profiles
            .set_local_agent_selection("main", &conversation.id, Some(&selection))
            .unwrap();
        profiles
            .save_local_agent_native_id(
                "main",
                &conversation.id,
                "legacy-native-session",
                "0.173.0",
            )
            .unwrap();
        assert!(restore(&profiles, "other-window", &conversation.id, root.path()).is_err());
        let session = restore(&profiles, "main", &conversation.id, root.path()).unwrap();
        assert_ne!(session.selection.cwd, selection.cwd);
        assert!(session.native_id.is_none());
        assert_eq!(
            fs::read_to_string(previous.join("file")).unwrap(),
            "do not change"
        );
        assert!(
            !profiles.list_ai_conversations("main").unwrap()[0]
                .items
                .is_empty()
        );
        profiles
            .save_local_agent_native_id(
                "main",
                &conversation.id,
                "managed-native-session",
                "0.173.0",
            )
            .unwrap();
        assert_eq!(
            restore(&profiles, "main", &conversation.id, root.path())
                .unwrap()
                .native_id
                .as_deref(),
            Some("managed-native-session")
        );
    }

    #[cfg(unix)]
    #[test]
    fn managed_folders_are_private_and_cannot_redirect_into_another_project() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let root = tempfile::tempdir().unwrap();
        let external = tempfile::tempdir().unwrap();
        fs::write(external.path().join("file"), "untouched").unwrap();
        let managed = prepare(root.path(), "one", Engine::Codex).unwrap();
        assert_eq!(
            fs::metadata(&managed).unwrap().permissions().mode() & 0o777,
            0o700
        );
        let base = root.path().join("local-agent-workspaces");
        symlink(external.path(), base.join("redirect")).unwrap();
        assert!(prepare(root.path(), "redirect", Engine::Claude).is_err());
        fs::remove_dir(&managed).unwrap();
        symlink(external.path(), &managed).unwrap();
        assert!(prepare(root.path(), "one", Engine::Codex).is_err());
        assert_eq!(
            fs::read_to_string(external.path().join("file")).unwrap(),
            "untouched"
        );
        assert!(!external.path().join("claude").exists());
    }
}
