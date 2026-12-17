use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Engine {
    Claude,
    Codex,
    Dsh,
}

impl Engine {
    pub const ALL: [Self; 3] = [Self::Claude, Self::Codex, Self::Dsh];

    pub fn command(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Dsh => "dsh",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::Dsh => "DeepSeek Harness",
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfig {
    pub engine: Engine,
    #[serde(default)]
    pub executable: String,
    #[serde(default)]
    pub node_executable: String,
    #[serde(default)]
    pub model: String,
    #[serde(default = "sdk_profile")]
    pub profile: String,
}

fn sdk_profile() -> String {
    "sdk".into()
}

impl AgentConfig {
    pub fn automatic(engine: Engine) -> Self {
        Self {
            engine,
            executable: String::new(),
            node_executable: String::new(),
            model: String::new(),
            profile: sdk_profile(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInstallation {
    pub engine: Engine,
    pub label: String,
    pub executable: Option<String>,
    pub node_executable: Option<String>,
    pub version: Option<String>,
    pub status: String,
    pub message: String,
    pub config: AgentConfig,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalChoice {
    pub engine: Engine,
    #[serde(default)]
    pub model: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSelection {
    pub engine: Engine,
    pub cwd: String,
    #[serde(default)]
    pub model: String,
}

#[derive(Debug, Clone)]
pub struct Session {
    pub selection: LocalSelection,
    pub native_id: Option<String>,
    pub version: Option<String>,
    pub initial_context: Option<String>,
}
