//! Cross-medium credential updates. A durable cleanup journal holds references only.
use super::secrets::DatabaseSecretStore;
use crate::{
    error::{AppError, AppResult},
    models::database::{
        DatabasePasswordUpdate, DatabaseProfile, SaveDatabaseProfileRequest,
        SaveDatabaseProfileResult,
    },
    storage::ProfileRepository,
};
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

pub struct DatabaseProfiles<S: DatabaseSecretStore> {
    repository: ProfileRepository,
    secrets: Arc<S>,
    writes: Arc<Mutex<()>>,
}
impl<S: DatabaseSecretStore> Clone for DatabaseProfiles<S> {
    fn clone(&self) -> Self {
        Self {
            repository: self.repository.clone(),
            secrets: self.secrets.clone(),
            writes: self.writes.clone(),
        }
    }
}
impl<S: DatabaseSecretStore> DatabaseProfiles<S> {
    pub fn new(repository: ProfileRepository, secrets: S) -> Self {
        Self {
            repository,
            secrets: Arc::new(secrets),
            writes: Arc::new(Mutex::new(())),
        }
    }
    pub fn list(&self) -> AppResult<Vec<DatabaseProfile>> {
        self.repository.list_database_profiles()
    }
    pub fn read_password(&self, id: &str) -> AppResult<Option<Zeroizing<String>>> {
        let _guard = self.writes.lock().map_err(|_| store_error())?;
        self.repository
            .database_secret_reference(id)?
            .as_deref()
            .map(|reference| self.secrets.read(reference))
            .transpose()
    }
    pub fn save(
        &self,
        request: SaveDatabaseProfileRequest,
    ) -> AppResult<SaveDatabaseProfileResult> {
        request.config.validate()?;
        let _guard = self.writes.lock().map_err(|_| store_error())?;
        let old = if let Some(id) = &request.id {
            let profile = self.repository.get_database_profile(id)?;
            if request.expected_revision.as_deref() != Some(&profile.revision) {
                return Err(conflict());
            }
            self.repository.database_secret_reference(id)?
        } else {
            if request.expected_revision.is_some() {
                return Err(conflict());
            }
            None
        };
        if request.config.engine.known()
            == Some(crate::models::database::KnownDatabaseEngine::Sqlite)
            && (matches!(request.password, DatabasePasswordUpdate::Replace { .. })
                || (matches!(request.password, DatabasePasswordUpdate::Keep {}) && old.is_some()))
        {
            return Err(AppError::new(
                "database_invalid_credentials",
                "SQLite 不使用网络密码，请明确清除旧密码后保存。",
            ));
        }
        // Keep may only retain this profile's reference. A new/duplicated config has none.
        let reference = match &request.password {
            DatabasePasswordUpdate::Keep {} => old.clone(),
            DatabasePasswordUpdate::Clear {} => None,
            DatabasePasswordUpdate::Replace { value } => {
                if value.len() > 64 * 1024 {
                    return Err(AppError::new("database_password_limit", "密码内容过长。"));
                }
                let reference = format!("database:{:032x}", rand::random::<u128>());
                // Commit journal before touching the OS store, so crash/DB failure is recoverable.
                self.repository
                    .schedule_database_secret_cleanup(&reference)?;
                self.secrets.write(&reference, value)?;
                Some(reference)
            }
        };
        if old != reference
            && let Some(old) = &old
        {
            self.repository.schedule_database_secret_cleanup(old)?;
        }
        let saved = self.repository.save_database_config(
            request.id.as_deref(),
            request.expected_revision.as_deref(),
            &request.config,
            reference.as_deref(),
        );
        if saved.is_err() {
            let _ = self.cleanup_locked();
        }
        let profile = saved?;
        let credential_cleanup_pending = self.cleanup_locked().unwrap_or(true);
        Ok(SaveDatabaseProfileResult {
            profile,
            credential_cleanup_pending,
        })
    }
    pub fn delete(&self, id: &str, revision: &str) -> AppResult<bool> {
        let _guard = self.writes.lock().map_err(|_| store_error())?;
        self.repository.delete_database_config(id, revision)?;
        Ok(self.cleanup_locked().unwrap_or(true))
    }
    pub fn retry_cleanup(&self) -> AppResult<bool> {
        let _guard = self.writes.lock().map_err(|_| store_error())?;
        self.cleanup_locked()
    }
    fn cleanup_locked(&self) -> AppResult<bool> {
        let candidates = self.repository.database_secret_cleanup_candidates()?;
        let mut pending = false;
        for reference in candidates {
            if self.secrets.remove(&reference).is_err() {
                pending = true;
                continue;
            }
            self.repository.finish_database_secret_cleanup(&reference)?;
        }
        Ok(pending
            || !self
                .repository
                .database_secret_cleanup_candidates()?
                .is_empty())
    }
}
fn store_error() -> AppError {
    AppError::new("database_profile_store", "数据库凭据操作未完成，请重试。")
}
fn conflict() -> AppError {
    AppError::new("database_profile_conflict", "配置已变化，请刷新后重试。")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        collections::HashMap,
        sync::atomic::{AtomicBool, Ordering},
    };
    #[derive(Default)]
    struct FakeStore {
        values: Mutex<HashMap<String, String>>,
        fail_write: AtomicBool,
        fail_remove: AtomicBool,
    }
    impl DatabaseSecretStore for FakeStore {
        fn read(&self, key: &str) -> AppResult<Zeroizing<String>> {
            self.values
                .lock()
                .unwrap()
                .get(key)
                .cloned()
                .map(Zeroizing::new)
                .ok_or_else(store_error)
        }
        fn write(&self, key: &str, value: &str) -> AppResult<()> {
            if self.fail_write.load(Ordering::SeqCst) {
                return Err(store_error());
            }
            self.values.lock().unwrap().insert(key.into(), value.into());
            Ok(())
        }
        fn remove(&self, key: &str) -> AppResult<()> {
            if self.fail_remove.load(Ordering::SeqCst) {
                return Err(store_error());
            }
            self.values.lock().unwrap().remove(key);
            Ok(())
        }
    }
    fn request(
        id: Option<&str>,
        revision: Option<&str>,
        password: serde_json::Value,
    ) -> SaveDatabaseProfileRequest {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/database-contract.json"
        ))
        .unwrap();
        serde_json::from_value(serde_json::json!({"id":id,"expectedRevision":revision,"config":fixture["profile"]["config"],"password":password})).unwrap()
    }
    #[test]
    fn rotation_and_cleanup_failure_are_recoverable_and_never_fall_back_to_plaintext() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let profiles = DatabaseProfiles::new(repo.clone(), FakeStore::default());
        let first = profiles
            .save(request(
                None,
                None,
                serde_json::json!({"action":"replace","value":"synthetic-one"}),
            ))
            .unwrap()
            .profile;
        profiles.secrets.fail_write.store(true, Ordering::SeqCst);
        assert!(
            profiles
                .save(request(
                    Some(&first.id),
                    Some("1"),
                    serde_json::json!({"action":"replace","value":"synthetic-two"})
                ))
                .is_err()
        );
        assert_eq!(
            &**profiles.read_password(&first.id).unwrap().as_ref().unwrap(),
            "synthetic-one"
        );
        assert_eq!(repo.get_database_profile(&first.id).unwrap().revision, "1");
        profiles.secrets.fail_write.store(false, Ordering::SeqCst);
        profiles.secrets.fail_remove.store(true, Ordering::SeqCst);
        let updated = profiles
            .save(request(
                Some(&first.id),
                Some("1"),
                serde_json::json!({"action":"replace","value":"synthetic-two"}),
            ))
            .unwrap();
        assert!(updated.credential_cleanup_pending);
        assert_eq!(
            &**profiles.read_password(&first.id).unwrap().as_ref().unwrap(),
            "synthetic-two"
        );
        let copy = profiles
            .save(request(None, None, serde_json::json!({"action":"keep"})))
            .unwrap();
        assert!(!copy.profile.has_password);
        profiles.secrets.fail_remove.store(false, Ordering::SeqCst);
        assert!(!profiles.retry_cleanup().unwrap());
        assert_eq!(profiles.secrets.values.lock().unwrap().len(), 1);
        assert!(!profiles.delete(&updated.profile.id, "2").unwrap());
        assert!(profiles.secrets.values.lock().unwrap().is_empty());
        let bytes = std::fs::read(dir.path().join("test.sqlite")).unwrap();
        assert!(
            !bytes
                .windows("synthetic-one".len())
                .any(|w| w == b"synthetic-one")
        );
        assert!(
            !bytes
                .windows("synthetic-two".len())
                .any(|w| w == b"synthetic-two")
        );
    }
    #[test]
    fn deleting_one_profile_never_removes_another_profiles_secret() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let profiles = DatabaseProfiles::new(repo, FakeStore::default());
        let first = profiles
            .save(request(
                None,
                None,
                serde_json::json!({"action":"replace","value":"synthetic-first"}),
            ))
            .unwrap()
            .profile;
        let second = profiles
            .save(request(
                None,
                None,
                serde_json::json!({"action":"replace","value":"synthetic-second"}),
            ))
            .unwrap()
            .profile;
        assert!(!profiles.delete(&first.id, &first.revision).unwrap());
        assert!(profiles.read_password(&first.id).is_err());
        assert_eq!(
            &**profiles
                .read_password(&second.id)
                .unwrap()
                .as_ref()
                .unwrap(),
            "synthetic-second"
        );
        assert_eq!(profiles.secrets.values.lock().unwrap().len(), 1);
    }

    #[test]
    fn database_failure_after_keyring_write_cleans_only_the_new_reference() {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let profiles = DatabaseProfiles::new(repo.clone(), FakeStore::default());
        // A failing SQLite trigger simulates disk/DB failure after a successful keyring write.
        let connection = rusqlite::Connection::open(dir.path().join("test.sqlite")).unwrap();
        connection.execute_batch("CREATE TRIGGER fail_database_insert BEFORE INSERT ON database_profiles BEGIN SELECT RAISE(FAIL,'synthetic-failure'); END;").unwrap();
        assert!(
            profiles
                .save(request(
                    None,
                    None,
                    serde_json::json!({"action":"replace","value":"synthetic-input"})
                ))
                .is_err()
        );
        assert!(profiles.list().unwrap().is_empty());
        assert!(profiles.secrets.values.lock().unwrap().is_empty());
    }
    #[test]
    fn sqlite_conversion_requires_explicit_secret_clear_and_never_creates_a_data_file() {
        let directory = tempfile::tempdir().unwrap();
        let repository =
            ProfileRepository::initialize(directory.path(), "profiles.sqlite").unwrap();
        let profiles = DatabaseProfiles::new(repository.clone(), FakeStore::default());
        let original = profiles
            .save(request(
                None,
                None,
                serde_json::json!({"action":"replace","value":"synthetic-only"}),
            ))
            .unwrap()
            .profile;
        let path = directory.path().join("not-created.sqlite");
        let convert = |password| SaveDatabaseProfileRequest {
            id: Some(original.id.clone()),
            expected_revision: Some(original.revision.clone()),
            config: crate::models::database::DatabaseConfig {
                name: "SQLite".into(),
                engine: crate::models::database::DatabaseEngine("sqlite".into()),
                environment: crate::models::database::DatabaseEnvironment::Local,
                target: crate::models::database::DatabaseTarget::File {
                    path: path.to_string_lossy().into_owned(),
                },
            },
            password,
        };
        assert!(
            profiles
                .save(convert(DatabasePasswordUpdate::Keep {}))
                .is_err()
        );
        assert!(
            profiles
                .save(convert(DatabasePasswordUpdate::Replace {
                    value: Zeroizing::new("synthetic-rejected".into())
                }))
                .is_err()
        );
        assert_eq!(profiles.secrets.values.lock().unwrap().len(), 1);
        assert_eq!(
            repository
                .get_database_profile(&original.id)
                .unwrap()
                .config
                .engine
                .0,
            "postgres"
        );
        let saved = profiles
            .save(convert(DatabasePasswordUpdate::Clear {}))
            .unwrap()
            .profile;
        assert!(!saved.has_password);
        assert!(profiles.secrets.values.lock().unwrap().is_empty());
        assert!(!path.exists());
    }
}
