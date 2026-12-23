use std::{collections::BTreeMap, io::Read, path::Path};

use serde::Serialize;
use serde_yaml::Value;

use crate::error::{AppError, AppResult};

const MAX_CONFIG_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModel {
    pub value: String,
    pub label: String,
}

fn failure() -> AppError {
    AppError::new(
        "local_agent_models",
        "无法读取 Harness 模型配置，请检查所选 Profile；仍可手动填写模型。",
    )
}

fn text(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(char::is_control))
}

/// Only project model identifiers and display names; credentials and endpoints stay local.
fn collect(document: &Value, models: &mut BTreeMap<String, LocalModel>) {
    let Some(rows) = document.as_sequence() else {
        return;
    };
    for row in rows {
        if row["id"].as_str() != Some("llm-pi-ai") {
            continue;
        }
        let Some(providers) = row["config"]["providers"].as_mapping() else {
            continue;
        };
        for (provider, config) in providers {
            let Some(provider) = text(provider).filter(|p| !p.contains('/')) else {
                continue;
            };
            let name = text(&config["displayName"]).unwrap_or(provider);
            let Some(entries) = config["models"].as_sequence() else {
                continue;
            };
            // A patch's explicit model list replaces the previous list.
            models.retain(|_, model| !model.value.starts_with(&format!("{provider}/")));
            for entry in entries {
                let Some(id) = text(&entry["id"]) else {
                    continue;
                };
                let value = format!("{provider}/{id}");
                if value.len() > 256 || models.len() >= 2000 {
                    continue;
                }
                let label = format!("{name} · {}", text(&entry["name"]).unwrap_or(id));
                models.insert(value.clone(), LocalModel { value, label });
            }
        }
    }
}

pub fn read(home: &Path, profile: &str) -> AppResult<Vec<LocalModel>> {
    if profile.is_empty()
        || !profile
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err(failure());
    }
    let directory = home.join("profiles").join(profile);
    let mut models = BTreeMap::new();
    for filename in ["cordis.yml", "cordis.patch.yml"] {
        let file = match std::fs::File::open(directory.join(filename)) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err(failure()),
        };
        let mut bytes = Vec::new();
        file.take(MAX_CONFIG_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| failure())?;
        if bytes.len() as u64 > MAX_CONFIG_BYTES {
            return Err(failure());
        }
        let document: Value = serde_yaml::from_slice(&bytes).map_err(|_| failure())?;
        collect(&document, &mut models);
    }
    Ok(models.into_values().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_magpie_models_without_credentials_and_keeps_slashes() {
        let home = tempfile::tempdir().unwrap();
        let profile = home.path().join("profiles/sdk");
        std::fs::create_dir_all(&profile).unwrap();
        std::fs::write(
            profile.join("cordis.patch.yml"),
            r#"
- id: llm-pi-ai
  config:
    providers:
      magpie:
        displayName: Magpie
        apiKey: fixture-private-value
        baseURL: https://example.invalid
        models:
          - id: vendor/deepseek/model
            name: DeepSeek
          - id: vendor/deepseek/model
            name: DeepSeek
"#,
        )
        .unwrap();
        let models = read(home.path(), "sdk").unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].value, "magpie/vendor/deepseek/model");
        assert_eq!(models[0].label, "Magpie · DeepSeek");
        let json = serde_json::to_string(&models).unwrap();
        assert!(!json.contains("fixture-private-value"));
        assert!(!json.contains("example.invalid"));
        assert!(read(home.path(), "../desktop").is_err());
        assert!(read(home.path(), "missing").unwrap().is_empty());
        std::fs::write(profile.join("cordis.patch.yml"), "[invalid").unwrap();
        assert!(read(home.path(), "sdk").is_err());
    }

    #[test]
    fn patch_replaces_explicit_models_and_configuration_size_is_bounded() {
        let home = tempfile::tempdir().unwrap();
        let profile = home.path().join("profiles/sdk");
        std::fs::create_dir_all(&profile).unwrap();
        std::fs::write(profile.join("cordis.yml"), "- id: llm-pi-ai\n  config:\n    providers:\n      custom:\n        models: [{id: old}]\n").unwrap();
        std::fs::write(profile.join("cordis.patch.yml"), "- id: llm-pi-ai\n  config:\n    providers:\n      custom:\n        models: [{id: new}]\n").unwrap();
        let models = read(home.path(), "sdk").unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].value, "custom/new");
        std::fs::write(
            profile.join("cordis.patch.yml"),
            vec![b' '; MAX_CONFIG_BYTES as usize + 1],
        )
        .unwrap();
        assert!(read(home.path(), "sdk").is_err());
    }
}
