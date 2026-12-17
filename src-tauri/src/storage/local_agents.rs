use rusqlite::{OptionalExtension, params};

use super::ProfileRepository;
use crate::{
    ai::local_agent::types::{AgentConfig, Engine, LocalSelection, Session},
    error::{AppError, AppResult},
};

type StoredSession = (String, Option<String>, Option<String>, Option<String>);

impl ProfileRepository {
    pub fn local_agent_configs(&self) -> AppResult<Vec<AgentConfig>> {
        Engine::ALL
            .into_iter()
            .map(|engine| self.local_agent_config(engine))
            .collect()
    }

    pub fn local_agent_config(&self, engine: Engine) -> AppResult<AgentConfig> {
        let json: Option<String> = self
            .connection()?
            .query_row(
                "SELECT config_json FROM ai_local_agents WHERE engine = ?1",
                [engine.command()],
                |row| row.get(0),
            )
            .optional()?;
        match json {
            Some(value) => serde_json::from_str(&value)
                .map_err(|_| AppError::new("local_agent_config", "无法读取本地 Agent 配置。")),
            None => Ok(AgentConfig::automatic(engine)),
        }
    }

    pub fn save_local_agent_config(&self, config: &AgentConfig) -> AppResult<()> {
        let json = serde_json::to_string(config)
            .map_err(|_| AppError::new("local_agent_config", "无法保存本地 Agent 配置。"))?;
        self.connection()?.execute(
            "INSERT INTO ai_local_agents(engine, config_json) VALUES (?1, ?2) ON CONFLICT(engine) DO UPDATE SET config_json=excluded.config_json",
            params![config.engine.command(), json],
        )?;
        Ok(())
    }

    pub fn local_agent_session(
        &self,
        owner: &str,
        conversation: &str,
    ) -> AppResult<Option<Session>> {
        self.require_ai_conversation(owner, conversation)?;
        let row: Option<StoredSession> = self.connection()?.query_row(
            "SELECT selection_json, native_id, version, initial_context FROM ai_local_agent_sessions WHERE conversation_id=?1",
            [conversation], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        ).optional()?;
        row.map(|(selection, native_id, version, initial_context)| {
            Ok(Session {
                selection: serde_json::from_str(&selection).map_err(|_| {
                    AppError::new("local_agent_session", "无法读取本地 Agent 会话。")
                })?,
                native_id,
                version,
                initial_context,
            })
        })
        .transpose()
    }

    pub fn set_local_agent_selection(
        &self,
        owner: &str,
        conversation: &str,
        selection: Option<&LocalSelection>,
    ) -> AppResult<()> {
        self.set_local_agent_selection_with_context(owner, conversation, selection, None, false)
    }

    pub fn set_local_agent_selection_with_context(
        &self,
        owner: &str,
        conversation: &str,
        selection: Option<&LocalSelection>,
        context: Option<&str>,
        new_session: bool,
    ) -> AppResult<()> {
        self.require_ai_conversation(owner, conversation)?;
        match selection {
            Some(selection) => {
                let json = serde_json::to_string(selection)
                    .map_err(|_| AppError::new("local_agent_session", "无法保存工作目录。"))?;
                self.connection()?.execute(
                    "INSERT INTO ai_local_agent_sessions(conversation_id,selection_json,initial_context) VALUES (?1,?2,?3)
                     ON CONFLICT(conversation_id) DO UPDATE SET
                     native_id=CASE WHEN ?4=0 AND ?3 IS NULL AND selection_json=excluded.selection_json THEN native_id ELSE NULL END,
                     version=CASE WHEN ?4=0 AND ?3 IS NULL AND selection_json=excluded.selection_json THEN version ELSE NULL END,
                     initial_context=CASE WHEN ?3 IS NOT NULL THEN ?3 WHEN ?4=0 AND selection_json=excluded.selection_json THEN initial_context ELSE NULL END,
                     selection_json=excluded.selection_json",
                    params![conversation,json,context,i64::from(new_session)],
                )?;
            }
            None => {
                self.connection()?.execute(
                    "DELETE FROM ai_local_agent_sessions WHERE conversation_id=?1",
                    [conversation],
                )?;
            }
        }
        Ok(())
    }

    pub fn local_agent_context_to_transfer(
        &self,
        owner: &str,
        conversation: &str,
    ) -> AppResult<String> {
        self.require_ai_conversation(owner, conversation)?;
        let raw: String = self.connection()?.query_row(
            "SELECT items_json FROM ai_conversations WHERE id=?1 AND owner=?2",
            params![conversation, owner],
            |row| row.get(0),
        )?;
        let items: Vec<serde_json::Value> = serde_json::from_str(&raw)
            .map_err(|_| AppError::new("local_agent_context", "无法读取聊天记录。"))?;
        let visible: Vec<_> = items
            .into_iter()
            .filter_map(|item| {
                let kind = item["type"].as_str()?;
                if kind != "user" && !(kind == "assistant" && item["final"].as_bool() == Some(true))
                {
                    return None;
                }
                Some(serde_json::json!({"role":kind,"content":item["text"].as_str()?}))
            })
            .collect();
        let context = serde_json::to_string(&visible)
            .map_err(|_| AppError::new("local_agent_context", "无法编码聊天记录。"))?;
        if context.len() > 128 * 1024 {
            return Err(AppError::new(
                "local_agent_context",
                "聊天记录超过可传递范围，请取消带入记录或新建对话。",
            ));
        }
        Ok(context)
    }

    pub fn consume_local_agent_context(&self, owner: &str, conversation: &str) -> AppResult<()> {
        self.require_ai_conversation(owner, conversation)?;
        self.connection()?.execute(
            "UPDATE ai_local_agent_sessions SET initial_context=NULL WHERE conversation_id=?1",
            [conversation],
        )?;
        Ok(())
    }

    pub fn save_local_agent_native_id(
        &self,
        owner: &str,
        conversation: &str,
        id: &str,
        version: &str,
    ) -> AppResult<()> {
        self.require_ai_conversation(owner, conversation)?;
        if id.is_empty() || id.len() > 256 || id.chars().any(char::is_control) {
            return Err(AppError::new(
                "local_agent_session",
                "本地 Agent 返回了无效会话标识。",
            ));
        }
        self.connection()?.execute(
            "UPDATE ai_local_agent_sessions SET native_id=?2,version=?3 WHERE conversation_id=?1",
            params![conversation, id, version],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, ProfileRepository, String) {
        let directory = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(directory.path(), "agents.sqlite3").unwrap();
        let conversation = repo.create_ai_conversation("main").unwrap();
        (directory, repo, conversation.id)
    }

    #[test]
    fn local_agents_keep_legacy_conversations_and_migrations_compatible() {
        let (directory, repo, id) = setup();
        assert_eq!(repo.local_agent_configs().unwrap().len(), 3);
        assert!(repo.local_agent_session("main", &id).unwrap().is_none());
        let reopened = ProfileRepository::initialize(directory.path(), "agents.sqlite3").unwrap();
        let conversations = reopened.list_ai_conversations("main").unwrap();
        assert_eq!(conversations.len(), 1);
        assert!(conversations[0].local_agent.is_none());
    }

    #[test]
    fn early_local_session_schema_is_upgraded_without_losing_data() {
        let (directory, repo, id) = setup();
        let mut conversation = repo.list_ai_conversations("main").unwrap().remove(0);
        conversation.title = Some("Existing conversation".into());
        conversation.draft = "keep draft".into();
        conversation
            .items
            .push(serde_json::json!({"id":"user-one","type":"user","text":"keep history"}));
        repo.save_ai_conversation("main", conversation).unwrap();
        let mut config = AgentConfig::automatic(Engine::Claude);
        config.model = "fixture-model".into();
        repo.save_local_agent_config(&config).unwrap();
        let selection = LocalSelection {
            engine: Engine::Claude,
            cwd: "/legacy/workspace".into(),
            model: "fixture-model".into(),
        };
        // Reproduce the schema created by the first local-agent implementation.
        let connection = repo.connection().unwrap();
        connection.execute_batch(
            "DROP TABLE ai_local_agent_sessions;
             CREATE TABLE ai_local_agent_sessions (
                 conversation_id TEXT PRIMARY KEY NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
                 selection_json TEXT NOT NULL, native_id TEXT, version TEXT
             );"
        ).unwrap();
        connection.execute("INSERT INTO ai_local_agent_sessions(conversation_id,selection_json,native_id,version) VALUES (?1,?2,?3,?4)",
            params![id,serde_json::to_string(&selection).unwrap(),"legacy-claude-session","2.1.341"]).unwrap();
        drop(connection);

        let upgraded = ProfileRepository::initialize(directory.path(), "agents.sqlite3").unwrap();
        let session = upgraded.local_agent_session("main", &id).unwrap().unwrap();
        assert_eq!(session.native_id.as_deref(), Some("legacy-claude-session"));
        assert_eq!(session.version.as_deref(), Some("2.1.341"));
        assert_eq!(session.selection.cwd, selection.cwd);
        assert!(session.initial_context.is_none());
        assert_eq!(
            upgraded.local_agent_config(Engine::Claude).unwrap().model,
            "fixture-model"
        );
        let stored = upgraded.list_ai_conversations("main").unwrap().remove(0);
        assert_eq!(stored.title.as_deref(), Some("Existing conversation"));
        assert_eq!(stored.draft, "keep draft");
        assert_eq!(stored.items[0]["text"], "keep history");

        upgraded
            .set_local_agent_selection_with_context(
                "main",
                &id,
                Some(&selection),
                Some("approved context"),
                false,
            )
            .unwrap();
        let reopened = ProfileRepository::initialize(directory.path(), "agents.sqlite3").unwrap();
        assert_eq!(
            reopened
                .local_agent_session("main", &id)
                .unwrap()
                .unwrap()
                .initial_context
                .as_deref(),
            Some("approved context")
        );
        reopened.clear_ai_conversation("main", &id).unwrap();
        assert!(
            reopened
                .local_agent_session("main", &id)
                .unwrap()
                .unwrap()
                .initial_context
                .is_none()
        );
    }

    #[test]
    fn local_sessions_are_owned_and_selection_changes_invalidate_native_ids() {
        let (_directory, repo, id) = setup();
        let selection = LocalSelection {
            engine: Engine::Codex,
            cwd: "/work/one".into(),
            model: String::new(),
        };
        repo.set_local_agent_selection("main", &id, Some(&selection))
            .unwrap();
        repo.save_local_agent_native_id("main", &id, "native-a", "0.173.0")
            .unwrap();
        assert!(repo.local_agent_session("other", &id).is_err());
        assert!(
            repo.save_local_agent_native_id("other", &id, "native-b", "0.173.0")
                .is_err()
        );
        assert!(repo.set_local_agent_selection("other", &id, None).is_err());
        repo.set_local_agent_selection("main", &id, Some(&selection))
            .unwrap();
        assert_eq!(
            repo.local_agent_session("main", &id)
                .unwrap()
                .unwrap()
                .native_id
                .as_deref(),
            Some("native-a")
        );
        let changed = LocalSelection {
            cwd: "/work/two".into(),
            ..selection
        };
        repo.set_local_agent_selection("main", &id, Some(&changed))
            .unwrap();
        assert!(
            repo.local_agent_session("main", &id)
                .unwrap()
                .unwrap()
                .native_id
                .is_none()
        );
        repo.save_local_agent_native_id("main", &id, "native-c", "0.173.0")
            .unwrap();
        repo.clear_ai_conversation("main", &id).unwrap();
        assert!(
            repo.local_agent_session("main", &id)
                .unwrap()
                .unwrap()
                .native_id
                .is_none()
        );
        assert!(repo.local_agent_session("main", &id).unwrap().is_some());
        repo.delete_ai_conversation("main", &id).unwrap();
        let count: i64 = repo
            .connection()
            .unwrap()
            .query_row("SELECT count(*) FROM ai_local_agent_sessions", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn local_configuration_does_not_change_api_providers_or_export_credentials() {
        let (_directory, repo, _id) = setup();
        let mut config = AgentConfig::automatic(Engine::Claude);
        config.executable = "/tools/claude".into();
        repo.save_local_agent_config(&config).unwrap();
        assert_eq!(
            repo.local_agent_config(Engine::Claude).unwrap().executable,
            "/tools/claude"
        );
        assert!(repo.list_ai_providers().unwrap().is_empty());
        assert!(repo.export_ssh_profiles().unwrap().0.is_empty());
    }
    #[test]
    fn transferred_context_only_contains_visible_messages_and_is_consumed_once() {
        let (directory, repo, id) = setup();
        let items = serde_json::json!([
            {"type":"user","text":"user request"},
            {"type":"assistant","text":"process detail","final":false},
            {"type":"tool","result":"internal tool result"},
            {"type":"assistant","text":"visible answer","final":true}
        ]);
        repo.connection()
            .unwrap()
            .execute(
                "UPDATE ai_conversations SET items_json=?1 WHERE id=?2",
                params![items.to_string(), id],
            )
            .unwrap();
        let context = repo.local_agent_context_to_transfer("main", &id).unwrap();
        assert!(context.contains("visible answer"));
        assert!(!context.contains("process detail"));
        assert!(!context.contains("internal tool result"));
        let selection = LocalSelection {
            engine: Engine::Codex,
            cwd: "/work".into(),
            model: String::new(),
        };
        repo.set_local_agent_selection_with_context(
            "main",
            &id,
            Some(&selection),
            Some(&context),
            false,
        )
        .unwrap();
        repo.save_local_agent_native_id("main", &id, "exact-native-session", "0.173.0")
            .unwrap();
        let reopened = ProfileRepository::initialize(directory.path(), "agents.sqlite3").unwrap();
        let session = reopened.local_agent_session("main", &id).unwrap().unwrap();
        assert_eq!(session.native_id.as_deref(), Some("exact-native-session"));
        assert_eq!(session.initial_context.as_deref(), Some(context.as_str()));
        assert_eq!(
            reopened.list_ai_conversations("main").unwrap()[0]
                .local_agent
                .as_ref()
                .unwrap()
                .engine,
            Engine::Codex
        );
        reopened
            .set_local_agent_selection_with_context("main", &id, Some(&selection), None, true)
            .unwrap();
        assert!(
            reopened
                .local_agent_session("main", &id)
                .unwrap()
                .unwrap()
                .native_id
                .is_none()
        );
        assert!(
            reopened
                .local_agent_session("main", &id)
                .unwrap()
                .unwrap()
                .initial_context
                .is_none()
        );
        assert!(
            reopened.list_ai_conversations("main").unwrap()[0]
                .items
                .len()
                >= 2
        );
        reopened.consume_local_agent_context("main", &id).unwrap();
        assert!(
            reopened
                .local_agent_session("main", &id)
                .unwrap()
                .unwrap()
                .initial_context
                .is_none()
        );
        reopened
            .set_local_agent_selection_with_context(
                "main",
                &id,
                Some(&selection),
                Some(&context),
                false,
            )
            .unwrap();
        assert!(
            reopened
                .local_agent_session("main", &id)
                .unwrap()
                .unwrap()
                .native_id
                .is_none()
        );
    }
}
