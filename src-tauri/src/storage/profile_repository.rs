use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde_json::Value;

use crate::{
    error::{AppError, AppResult},
    models::ai::{AiConversation, AiModelConfig, AiProviderConfig},
    models::app_lock::StoredAppLockSettings,
    models::connection_folder::normalize_folder,
    models::s3::{
        CreateS3ProfileRequest, S3Bookmark, S3Credentials, S3Profile, UpdateS3ProfileRequest,
    },
    models::ssh_profile::{
        AuthMethod, CreateSshProfileRequest, DEFAULT_SSH_PROFILE_ICON, SaveSshCredentialRequest,
        SshCredential, SshProfile, SshProxy, UpdateSshProfileRequest,
    },
};

use super::ssh_credentials::{
    auth_from_columns, get_credential, list_credentials, load_key_file, save_credential,
};

const PROFILE_QUERY: &str = "SELECT p.id, p.name, p.host, p.port, COALESCE(c.username, p.username),
            COALESCE(c.auth_type, p.auth_type), COALESCE(c.secret_ref, p.secret_ref),
            COALESCE(c.key_data, p.key_data), COALESCE(c.key_name, p.key_name),
            COALESCE(c.passphrase_ref, p.passphrase_ref), p.description, p.favorite,
            p.tags, p.created_at, p.updated_at, p.proxy_type, p.proxy_host, p.proxy_port,
            p.proxy_username, p.proxy_password, p.icon, p.folder, p.connection_type,
            p.credential_id, c.revision
     FROM ssh_profiles p LEFT JOIN ssh_credentials c ON p.credential_id = c.id";

const INIT_MIGRATION: &str = include_str!("../../migrations/001_init.sql");
const S3_MIGRATION: &str = include_str!("../../migrations/002_s3_profiles.sql");
const S3_BOOKMARKS_MIGRATION: &str = include_str!("../../migrations/003_s3_bookmarks.sql");
const AI_CHAT_HISTORY_MIGRATION: &str = include_str!("../../migrations/004_ai_chat_history.sql");
const SSH_PROXY_MIGRATION: &str = include_str!("../../migrations/005_ssh_proxies.sql");
const DROP_KUBERNETES_MIGRATION: &str = include_str!("../../migrations/006_drop_kubernetes.sql");
const APP_LOCK_MIGRATION: &str = include_str!("../../migrations/007_app_lock.sql");
const SSH_PROFILE_ICONS_MIGRATION: &str =
    include_str!("../../migrations/008_ssh_profile_icons.sql");
const MAX_AI_CHAT_HISTORY_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct ProfileRepository {
    db_path: PathBuf,
}

impl ProfileRepository {
    pub(crate) fn database_file_path(&self) -> &Path {
        &self.db_path
    }

    pub fn initialize(app_data_dir: impl AsRef<Path>, database_file_name: &str) -> AppResult<Self> {
        fs::create_dir_all(app_data_dir.as_ref())?;
        let db_path = app_data_dir.as_ref().join(database_file_name);
        let repository = Self { db_path };
        repository.migrate()?;
        Ok(repository)
    }

    pub fn list_profiles(&self) -> AppResult<Vec<SshProfile>> {
        list_profiles(&self.connection()?)
    }

    pub fn export_ssh_profiles(&self) -> AppResult<(Vec<SshProfile>, Vec<SshCredential>)> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction()?;
        let profiles = list_profiles(&transaction)?;
        let credentials = list_credentials(&transaction)?;
        transaction.commit()?;
        Ok((profiles, credentials))
    }

    pub fn import_ssh_profiles(
        &self,
        credentials: Vec<(String, SaveSshCredentialRequest)>,
        profiles: Vec<CreateSshProfileRequest>,
    ) -> AppResult<Vec<SshProfile>> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut imported_ids = HashMap::new();
        for (id, request) in credentials {
            let credential = save_credential(&transaction, None, request)?;
            if imported_ids.insert(id, credential.id).is_some() {
                return Err(AppError::new(
                    "import_error",
                    "备份中存在重复的 SSH 凭据标识。",
                ));
            }
        }
        let mut created = Vec::with_capacity(profiles.len());
        for mut request in profiles {
            if let Some(id) = &request.credential_id {
                request.credential_id = Some(imported_ids.get(id).cloned().ok_or_else(|| {
                    AppError::new("import_error", "备份缺少连接引用的 SSH 凭据。")
                })?);
            }
            created.push(create_profile(&transaction, request, None)?);
        }
        transaction.commit()?;
        Ok(created)
    }

    pub fn create_profile(&self, request: CreateSshProfileRequest) -> AppResult<SshProfile> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let profile = create_profile(&transaction, request, None)?;
        transaction.commit()?;
        Ok(profile)
    }

    pub fn clone_profile(
        &self,
        source_id: &str,
        request: CreateSshProfileRequest,
    ) -> AppResult<SshProfile> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let source = get_profile(&transaction, source_id)?
            .ok_or_else(|| AppError::new("profile_not_found", "原连接已删除，无法克隆。"))?;
        let profile = create_profile(&transaction, request, Some(source))?;
        transaction.commit()?;
        Ok(profile)
    }

    pub fn update_profile(&self, request: UpdateSshProfileRequest) -> AppResult<SshProfile> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing = get_profile(&transaction, &request.id)?
            .ok_or_else(|| AppError::new("profile_not_found", "此连接已删除。"))?;
        let (credential_id, username, auth_method) = resolve_profile_auth(
            &transaction,
            request.credential_id,
            request.new_credential,
            request.username,
            request.auth_method,
            request.key_file_path.as_deref(),
            PreviousProfile::Edited(&existing),
        )?;
        let profile = SshProfile {
            id: existing.id,
            name: request.name.trim().to_string(),
            folder: normalize_folder(&request.folder)?,
            connection_type: request.connection_type,
            host: request.host.trim().to_string(),
            port: request.port,
            username,
            auth_method,
            credential_id,
            credential_revision: None,
            proxy: merge_proxy(existing.proxy, request.proxy)?,
            description: normalize_optional(request.description),
            favorite: request.favorite,
            icon: normalize_profile_icon(request.icon)?,
            tags: normalize_tags(request.tags),
            created_at: existing.created_at,
            updated_at: timestamp(),
        };
        validate_profile(&profile)?;
        update_profile(&transaction, &profile)?;
        let saved = get_profile(&transaction, &profile.id)?.expect("updated profile exists");
        transaction.commit()?;
        Ok(saved)
    }

    pub fn delete_profile(&self, id: &str) -> AppResult<()> {
        let connection = self.connection()?;
        connection.execute("DELETE FROM ssh_profiles WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn rename_ssh_tag(&self, old_tag: &str, new_tag: &str) -> AppResult<()> {
        let new_tag = new_tag.trim();
        if old_tag.trim().is_empty() || new_tag.is_empty() {
            return Err(AppError::new("invalid_tag", "标签名称不能为空。"));
        }
        if old_tag == new_tag {
            return Ok(());
        }

        let mut connection = self.connection()?;
        let transaction =
            connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let updates = {
            let mut statement = transaction.prepare("SELECT id, tags FROM ssh_profiles")?;
            let rows = statement.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })?;
            let mut updates = Vec::new();
            for row in rows {
                let (id, stored_tags) = row?;
                let tags = deserialize_tags(stored_tags.as_deref());
                if tags.iter().any(|tag| tag == old_tag) {
                    let tags = normalize_tags(
                        tags.into_iter()
                            .map(|tag| {
                                if tag == old_tag {
                                    new_tag.to_string()
                                } else {
                                    tag
                                }
                            })
                            .collect(),
                    );
                    updates.push((id, serialize_tags(&tags)));
                }
            }
            updates
        };
        let now = timestamp();
        for (id, tags) in updates {
            transaction.execute(
                "UPDATE ssh_profiles SET tags = ?1, updated_at = ?2 WHERE id = ?3",
                params![tags, now, id],
            )?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn set_favorite(&self, id: &str, favorite: bool) -> AppResult<SshProfile> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute(
            "UPDATE ssh_profiles SET favorite = ?1, updated_at = ?2 WHERE id = ?3",
            params![bool_to_i64(favorite), timestamp(), id],
        )?;
        let profile = get_profile(&transaction, id)?
            .ok_or_else(|| AppError::new("profile_not_found", "此连接已删除。"))?;
        transaction.commit()?;
        Ok(profile)
    }

    pub fn get_profile(&self, id: &str) -> AppResult<Option<SshProfile>> {
        get_profile(&self.connection()?, id)
    }

    pub fn list_s3_profiles(&self) -> AppResult<Vec<S3Profile>> {
        let connection = self.connection()?;
        let mut statement = connection.prepare(
            "SELECT id, name, host, port, use_tls, endpoint, region, access_key_id,
                    secret_access_key_ref, session_token_ref, force_path_style, default_bucket,
                    default_acl, favorite, description, tags, created_at, updated_at
             FROM s3_profiles ORDER BY favorite DESC, name COLLATE NOCASE ASC",
        )?;
        Ok(statement
            .query_map([], map_s3_profile_row)?
            .collect::<Result<Vec<_>, _>>()?)
    }

    pub fn get_s3_profile(&self, id: &str) -> AppResult<Option<S3Profile>> {
        let connection = self.connection()?;
        Ok(connection
            .query_row(
                "SELECT id, name, host, port, use_tls, endpoint, region, access_key_id,
                        secret_access_key_ref, session_token_ref, force_path_style, default_bucket,
                        default_acl, favorite, description, tags, created_at, updated_at
                 FROM s3_profiles WHERE id = ?1",
                params![id],
                map_s3_profile_row,
            )
            .optional()?)
    }

    pub fn create_s3_profile(&self, request: CreateS3ProfileRequest) -> AppResult<S3Profile> {
        validate_s3_request(
            &request.name,
            &request.host,
            request.port,
            &request.access_key_id,
            Some(&request.secret_access_key),
        )?;
        let id = create_id_with_prefix("s3-profile");
        let now = timestamp();
        let secret_ref = format!("s3:{id}:secret-access-key");
        let token = normalize_optional(request.session_token);
        let token_ref = token.as_ref().map(|_| format!("s3:{id}:session-token"));
        let profile = S3Profile {
            id: id.clone(),
            name: request.name.trim().to_string(),
            host: normalize_s3_host(&request.host)?,
            port: request.port,
            use_tls: request.use_tls,
            endpoint: build_s3_endpoint(&request.host, request.port, request.use_tls)?,
            region: "us-east-1".to_string(),
            access_key_id: request.access_key_id.trim().to_string(),
            force_path_style: request.force_path_style,
            default_bucket: normalize_optional(request.default_bucket),
            default_acl: normalize_s3_acl(request.default_acl)?,
            favorite: request.favorite,
            description: normalize_optional(request.description),
            tags: normalize_tags(request.tags),
            has_secret_access_key: true,
            has_session_token: token.is_some(),
            created_at: now.clone(),
            updated_at: now,
        };

        let mut connection = self.connection()?;
        let transaction = connection.transaction()?;
        set_secret_on(&transaction, &secret_ref, request.secret_access_key.trim())?;
        if let (Some(reference), Some(value)) = (&token_ref, &token) {
            set_secret_on(&transaction, reference, value)?;
        }
        transaction.execute(
            "INSERT INTO s3_profiles (
                id, name, host, port, use_tls, endpoint, region, access_key_id,
                secret_access_key_ref, session_token_ref, force_path_style, default_bucket,
                default_acl, favorite, description, tags, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                profile.id,
                profile.name,
                profile.host,
                profile.port,
                bool_to_i64(profile.use_tls),
                profile.endpoint,
                profile.region,
                profile.access_key_id,
                secret_ref,
                token_ref,
                bool_to_i64(profile.force_path_style),
                profile.default_bucket,
                profile.default_acl,
                bool_to_i64(profile.favorite),
                profile.description,
                serialize_tags(&profile.tags),
                profile.created_at,
                profile.updated_at,
            ],
        )?;
        transaction.commit()?;
        Ok(profile)
    }

    pub fn update_s3_profile(&self, request: UpdateS3ProfileRequest) -> AppResult<S3Profile> {
        let existing = self.get_s3_profile(&request.id)?.ok_or_else(|| {
            AppError::new(
                "s3_profile_not_found",
                format!("S3 profile '{}' does not exist.", request.id),
            )
        })?;
        validate_s3_request(
            &request.name,
            &request.host,
            request.port,
            &request.access_key_id,
            None,
        )?;
        let secret_ref = format!("s3:{}:secret-access-key", request.id);
        let token_ref = format!("s3:{}:session-token", request.id);
        let token_update = request.session_token.map(|value| value.trim().to_string());
        let has_session_token = match &token_update {
            Some(value) => !value.is_empty(),
            None => existing.has_session_token,
        };
        let profile = S3Profile {
            id: request.id,
            name: request.name.trim().to_string(),
            host: normalize_s3_host(&request.host)?,
            port: request.port,
            use_tls: request.use_tls,
            endpoint: build_s3_endpoint(&request.host, request.port, request.use_tls)?,
            region: "us-east-1".to_string(),
            access_key_id: request.access_key_id.trim().to_string(),
            force_path_style: request.force_path_style,
            default_bucket: normalize_optional(request.default_bucket),
            default_acl: normalize_s3_acl(request.default_acl)?,
            favorite: request.favorite,
            description: normalize_optional(request.description),
            tags: normalize_tags(request.tags),
            has_secret_access_key: true,
            has_session_token,
            created_at: existing.created_at,
            updated_at: timestamp(),
        };

        let mut connection = self.connection()?;
        let transaction = connection.transaction()?;
        if let Some(secret) = request
            .secret_access_key
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            set_secret_on(&transaction, &secret_ref, secret)?;
        }
        match token_update {
            Some(token) if token.is_empty() => {
                transaction
                    .execute("DELETE FROM app_secrets WHERE key = ?1", params![token_ref])?;
            }
            Some(token) => set_secret_on(&transaction, &token_ref, &token)?,
            None => {}
        }
        transaction.execute(
            "UPDATE s3_profiles SET name = ?2, host = ?3, port = ?4, use_tls = ?5,
                endpoint = ?6, region = ?7, access_key_id = ?8, secret_access_key_ref = ?9,
                session_token_ref = ?10, force_path_style = ?11, default_bucket = ?12,
                default_acl = ?13, favorite = ?14, description = ?15, tags = ?16,
                updated_at = ?17 WHERE id = ?1",
            params![
                profile.id,
                profile.name,
                profile.host,
                profile.port,
                bool_to_i64(profile.use_tls),
                profile.endpoint,
                profile.region,
                profile.access_key_id,
                secret_ref,
                profile.has_session_token.then_some(token_ref),
                bool_to_i64(profile.force_path_style),
                profile.default_bucket,
                profile.default_acl,
                bool_to_i64(profile.favorite),
                profile.description,
                serialize_tags(&profile.tags),
                profile.updated_at,
            ],
        )?;
        transaction.commit()?;
        Ok(profile)
    }

    pub fn delete_s3_profile(&self, id: &str) -> AppResult<()> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction()?;
        transaction.execute(
            "DELETE FROM s3_bookmarks WHERE profile_id = ?1",
            params![id],
        )?;
        transaction.execute("DELETE FROM s3_profiles WHERE id = ?1", params![id])?;
        transaction.execute(
            "DELETE FROM app_secrets WHERE key IN (?1, ?2)",
            params![
                format!("s3:{id}:secret-access-key"),
                format!("s3:{id}:session-token")
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn list_s3_bookmarks(&self, profile_id: &str) -> AppResult<Vec<S3Bookmark>> {
        let connection = self.connection()?;
        let mut statement = connection.prepare(
            "SELECT id, profile_id, name, bucket, prefix, created_at
             FROM s3_bookmarks
             WHERE profile_id = ?1
             ORDER BY name COLLATE NOCASE ASC",
        )?;
        Ok(statement
            .query_map(params![profile_id], map_s3_bookmark_row)?
            .collect::<Result<Vec<_>, _>>()?)
    }

    pub fn create_s3_bookmark(
        &self,
        profile_id: &str,
        name: String,
        bucket: String,
        prefix: String,
    ) -> AppResult<S3Bookmark> {
        if self.get_s3_profile(profile_id)?.is_none() {
            return Err(AppError::new(
                "s3_profile_not_found",
                format!("S3 profile '{profile_id}' does not exist."),
            ));
        }
        let name = name.trim().to_string();
        let bucket = bucket.trim().to_string();
        if name.is_empty() || bucket.is_empty() {
            return Err(AppError::new(
                "validation_error",
                "Bookmark name and bucket are required.",
            ));
        }
        let bookmark = S3Bookmark {
            id: create_id_with_prefix("s3-bookmark"),
            profile_id: profile_id.to_string(),
            name,
            bucket,
            prefix: prefix.trim_matches('/').to_string(),
            created_at: timestamp(),
        };
        let connection = self.connection()?;
        connection.execute(
            "INSERT INTO s3_bookmarks (id, profile_id, name, bucket, prefix, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(profile_id, bucket, prefix) DO UPDATE SET name = excluded.name",
            params![
                bookmark.id,
                bookmark.profile_id,
                bookmark.name,
                bookmark.bucket,
                bookmark.prefix,
                bookmark.created_at,
            ],
        )?;
        Ok(connection.query_row(
            "SELECT id, profile_id, name, bucket, prefix, created_at
             FROM s3_bookmarks
             WHERE profile_id = ?1 AND bucket = ?2 AND prefix = ?3",
            params![bookmark.profile_id, bookmark.bucket, bookmark.prefix],
            map_s3_bookmark_row,
        )?)
    }

    pub fn delete_s3_bookmark(&self, profile_id: &str, id: &str) -> AppResult<()> {
        let connection = self.connection()?;
        connection.execute(
            "DELETE FROM s3_bookmarks WHERE id = ?1 AND profile_id = ?2",
            params![id, profile_id],
        )?;
        Ok(())
    }

    pub fn set_s3_profile_favorite(&self, id: &str, favorite: bool) -> AppResult<S3Profile> {
        let connection = self.connection()?;
        let changed = connection.execute(
            "UPDATE s3_profiles SET favorite = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, bool_to_i64(favorite), timestamp()],
        )?;
        if changed == 0 {
            return Err(AppError::new(
                "s3_profile_not_found",
                format!("S3 profile '{id}' does not exist."),
            ));
        }
        self.get_s3_profile(id)?.ok_or_else(|| {
            AppError::new(
                "s3_profile_not_found",
                format!("S3 profile '{id}' does not exist."),
            )
        })
    }

    pub fn s3_credentials(&self, id: &str) -> AppResult<S3Credentials> {
        let profile = self.get_s3_profile(id)?.ok_or_else(|| {
            AppError::new(
                "s3_profile_not_found",
                format!("S3 profile '{id}' does not exist."),
            )
        })?;
        let secret_access_key = self
            .get_secret(&format!("s3:{id}:secret-access-key"))?
            .ok_or_else(|| {
                AppError::new("s3_credentials_missing", "Secret access key is missing.")
            })?;
        let session_token = if profile.has_session_token {
            self.get_secret(&format!("s3:{id}:session-token"))?
        } else {
            None
        };
        Ok(S3Credentials {
            access_key_id: profile.access_key_id,
            secret_access_key,
            session_token,
        })
    }

    fn migrate(&self) -> AppResult<()> {
        let mut connection = self.connection()?;
        // Batch schema writes into one disk commit. Migration 016 owns its transaction.
        let schema = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        schema.execute_batch(INIT_MIGRATION)?;
        schema.execute_batch(S3_MIGRATION)?;
        schema.execute_batch(S3_BOOKMARKS_MIGRATION)?;
        schema.execute_batch(AI_CHAT_HISTORY_MIGRATION)?;
        schema.execute_batch(SSH_PROXY_MIGRATION)?;
        schema.execute_batch(DROP_KUBERNETES_MIGRATION)?;
        schema.execute_batch(APP_LOCK_MIGRATION)?;
        schema.execute_batch(SSH_PROFILE_ICONS_MIGRATION)?;
        schema.execute_batch(
            "CREATE TABLE IF NOT EXISTS app_secrets (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );",
        )?;
        schema.execute_batch(include_str!("../../migrations/009_ai_providers.sql"))?;
        schema.execute_batch(include_str!("../../migrations/010_rdp_profiles.sql"))?;
        schema.execute_batch(include_str!("../../migrations/011_jumpserver_profiles.sql"))?;
        schema.execute_batch(include_str!("../../migrations/012_connection_folders.sql"))?;
        schema.execute_batch(include_str!("../../migrations/013_sftp_profiles.sql"))?;
        schema.execute_batch(include_str!(
            "../../migrations/014_artifactory_profiles.sql"
        ))?;
        schema.execute_batch(include_str!("../../migrations/015_smb_profiles.sql"))?;
        schema.commit()?;
        connection.execute_batch(include_str!("../../migrations/016_ai_conversations.sql"))?;
        let has_ai_title = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('ai_conversations') WHERE name = 'title')",
            [],
            |row| row.get::<_, bool>(0),
        )?;
        if !has_ai_title {
            connection.execute_batch(include_str!(
                "../../migrations/017_ai_conversation_titles.sql"
            ))?;
        }
        ensure_columns(&connection)?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let has_credential_id: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('ssh_profiles') WHERE name = 'credential_id')",
            [],
            |row| row.get(0),
        )?;
        if !has_credential_id {
            transaction.execute_batch(include_str!("../../migrations/018_ssh_credentials.sql"))?;
        }
        let has_database_profiles:bool=transaction.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='database_profiles')",[],|row|row.get(0))?;
        if !has_database_profiles {
            transaction
                .execute_batch(include_str!("../../migrations/019_database_workspace.sql"))?;
        }

        let has_audit_scope: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('database_audit') WHERE name='scope')",
            [],
            |row| row.get(0),
        )?;
        if !has_audit_scope {
            transaction.execute_batch(include_str!(
                "../../migrations/020_database_audit_scope.sql"
            ))?;
        }
        transaction.execute_batch(include_str!(
            "../../migrations/021_database_history_privacy.sql"
        ))?;
        transaction.execute_batch(include_str!(
            "../../migrations/022_database_browse_state.sql"
        ))?;
        let has_database_spaces:bool=transaction.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('database_saved_queries') WHERE name='space_id')",[],|row|row.get(0))?;
        if has_database_spaces {
            transaction.execute_batch(include_str!(
                "../../migrations/023_database_simplification.sql"
            ))?;
        }
        transaction.execute_batch(include_str!("../../migrations/024_local_agents.sql"))?;
        let has_initial_context: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('ai_local_agent_sessions') WHERE name = 'initial_context')",
            [],
            |row| row.get(0),
        )?;
        if !has_initial_context {
            transaction.execute_batch(include_str!(
                "../../migrations/025_local_agent_initial_context.sql"
            ))?;
        }
        transaction.execute_batch(include_str!("../../migrations/026_mcp_services.sql"))?;
        transaction.commit()?;
        Ok(())
    }

    pub fn get_app_lock_settings(&self) -> AppResult<StoredAppLockSettings> {
        let connection = self.connection()?;
        connection
            .query_row(
                "SELECT enabled, auto_lock_enabled, timeout_minutes, password_hash
             FROM app_lock_settings WHERE id = 1",
                [],
                |row| {
                    Ok(StoredAppLockSettings {
                        enabled: row.get::<_, i64>(0)? != 0,
                        auto_lock_enabled: row.get::<_, i64>(1)? != 0,
                        timeout_minutes: row.get::<_, u16>(2)?,
                        password_hash: row.get(3)?,
                    })
                },
            )
            .map_err(Into::into)
    }

    pub fn save_app_lock_settings(&self, settings: &StoredAppLockSettings) -> AppResult<()> {
        let connection = self.connection()?;
        connection.execute(
            "UPDATE app_lock_settings
             SET enabled = ?1, auto_lock_enabled = ?2, timeout_minutes = ?3,
                 password_hash = ?4, updated_at = ?5
             WHERE id = 1",
            params![
                bool_to_i64(settings.enabled),
                bool_to_i64(settings.auto_lock_enabled),
                settings.timeout_minutes,
                settings.password_hash,
                timestamp(),
            ],
        )?;
        Ok(())
    }

    /// Read a stored secret value by key, if present.
    pub fn get_secret(&self, key: &str) -> AppResult<Option<String>> {
        let connection = self.connection()?;
        let value = connection
            .query_row(
                "SELECT value FROM app_secrets WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        Ok(value)
    }

    /// Insert or replace a secret value.
    pub fn set_secret(&self, key: &str, value: &str) -> AppResult<()> {
        let connection = self.connection()?;
        connection.execute(
            "INSERT INTO app_secrets (key, value, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3",
            params![key, value, timestamp()],
        )?;
        Ok(())
    }

    /// Delete a stored secret. No-op if the key does not exist.
    pub fn delete_secret(&self, key: &str) -> AppResult<()> {
        let connection = self.connection()?;
        connection.execute("DELETE FROM app_secrets WHERE key = ?1", params![key])?;
        Ok(())
    }

    pub fn list_ai_providers(&self) -> AppResult<Vec<AiProviderConfig>> {
        let connection = self.connection()?;
        let mut statement =
            connection.prepare("SELECT config_json FROM ai_providers ORDER BY rowid")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|row| {
            serde_json::from_str(&row?)
                .map_err(|_| AppError::new("storage_error", "模型配置无法读取。"))
        })
        .collect()
    }

    /// This secret-bearing descriptor is only used inside Rust.
    pub fn get_ai_provider(&self, id: &str) -> AppResult<AiProviderConfig> {
        let mut provider = self
            .list_ai_providers()?
            .into_iter()
            .find(|item| item.id == id)
            .ok_or_else(|| AppError::new("ai_config_error", "模型服务不存在，请重新选择。"))?;
        crate::ai::providers::resolve_preset(&mut provider)?;
        provider.api_key = self.get_secret(&format!("ai.provider.{id}"))?;
        self.resolve_ai_request_headers(&mut provider)?;
        Ok(provider)
    }

    pub fn resolve_ai_request_headers(&self, provider: &mut AiProviderConfig) -> AppResult<()> {
        crate::ai::headers::validate(&provider.extra_headers)?;
        let saved: std::collections::HashMap<String, String> = self
            .get_secret(&format!("ai.provider.{}.headers", provider.id))?
            .map(|value| serde_json::from_str(&value))
            .transpose()
            .map_err(|_| AppError::new("storage_error", "请求头配置无法读取。"))?
            .unwrap_or_default();
        for header in &mut provider.extra_headers {
            if header.value.is_none() {
                header.value = saved.get(&header.id).cloned();
            }
        }
        crate::ai::headers::request_headers(&provider.extra_headers)?;
        Ok(())
    }

    pub fn save_ai_provider(&self, mut provider: AiProviderConfig) -> AppResult<AiProviderConfig> {
        if provider.id.is_empty()
            || provider.id.len() > 128
            || !provider
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
            || provider.label.trim().is_empty()
            || provider.models.len() > 2000
        {
            return Err(AppError::new(
                "ai_config_error",
                "模型服务名称或模型列表无效。",
            ));
        }
        provider.label = provider.label.trim().to_string();
        crate::ai::providers::resolve_preset(&mut provider)?;
        provider.base_url = crate::ai::providers::endpoint(&provider)?;
        crate::ai::client::build_reqwest_client(&provider.proxy_url)?;
        provider.model = provider.model.trim().to_string();
        for model in &mut provider.models {
            model.id = model.id.trim().to_string();
            model.display_name = model.display_name.trim().to_string();
            if model.id.is_empty()
                || model.id.len() > 512
                || !(4096..=10_000_000).contains(&model.context_window)
            {
                return Err(AppError::new(
                    "ai_config_error",
                    "模型 ID 不能为空，上下文窗口须在 4096 到 10000000 tokens 之间。",
                ));
            }
            if model.max_output_tokens == 0
                || model.max_output_tokens >= model.context_window
                || !model.input_types.iter().any(|t| t == "text")
                || model
                    .input_types
                    .iter()
                    .any(|t| !matches!(t.as_str(), "text" | "image"))
            {
                return Err(AppError::new(
                    "ai_config_error",
                    "最大输出 token 数必须小于上下文窗口，请检查输入类型。",
                ));
            }
            let mut levels = HashSet::new();
            if model.reasoning_levels.len() > 8 {
                return Err(AppError::new("ai_config_error", "推理档位过多。"));
            }
            for row in &mut model.reasoning_levels {
                row.api_value = row.api_value.trim().to_string();
                if !matches!(
                    row.level.as_str(),
                    "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
                ) || !levels.insert(row.level.clone())
                    || row.api_value.len() > 128
                    || row.api_value.chars().any(char::is_control)
                {
                    return Err(AppError::new(
                        "ai_config_error",
                        "推理档位重复或 API 参数值无效。",
                    ));
                }
                if row.level != "off" && row.api_value.is_empty() {
                    row.api_value.clone_from(&row.level);
                }
            }
            if model.reasoning_levels.is_empty() {
                model.reasoning_effort = None;
            } else if !model
                .reasoning_levels
                .iter()
                .any(|row| Some(&row.level) == model.reasoning_effort.as_ref())
            {
                model.reasoning_effort = model
                    .reasoning_levels
                    .iter()
                    .find(|row| row.level == "medium")
                    .or_else(|| model.reasoning_levels.first())
                    .map(|row| row.level.clone());
            }
            if model.display_name.is_empty() {
                model.display_name = model.id.clone();
            }
        }
        if !provider.model.is_empty() && !provider.models.iter().any(|m| m.id == provider.model) {
            provider
                .models
                .insert(0, AiModelConfig::from_id(provider.model.clone()));
        }
        self.resolve_ai_request_headers(&mut provider)?;
        let mut seen = HashSet::new();
        provider.models.retain(|m| seen.insert(m.id.clone()));
        let mut connection = self.connection()?;
        let transaction = connection.transaction()?;
        let secret_ref = format!("ai.provider.{}", provider.id);
        if let Some(key) = provider.api_key.take() {
            if key.trim().is_empty() {
                transaction.execute("DELETE FROM app_secrets WHERE key = ?1", [&secret_ref])?;
            } else {
                transaction.execute(
                    "INSERT INTO app_secrets (key, value, updated_at) VALUES (?1, ?2, ?3)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    params![secret_ref, key.trim(), timestamp()],
                )?;
            }
        }
        provider.has_api_key = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM app_secrets WHERE key = ?1)",
            [&secret_ref],
            |row| row.get(0),
        )?;
        let header_ref = format!("ai.provider.{}.headers", provider.id);
        let mut values = std::collections::HashMap::new();
        for header in &mut provider.extra_headers {
            if let Some(value) = header.value.take() {
                values.insert(header.id.clone(), value);
            }
            header.has_value = true;
        }
        if values.is_empty() {
            transaction.execute("DELETE FROM app_secrets WHERE key = ?1", [&header_ref])?;
        } else {
            let values = serde_json::to_string(&values)
                .map_err(|_| AppError::new("storage_error", "请求头配置无法保存。"))?;
            set_secret_on(&transaction, &header_ref, &values)?;
        }
        let config = serde_json::to_string(&provider)
            .map_err(|_| AppError::new("storage_error", "模型配置无法保存。"))?;
        transaction.execute(
            "INSERT INTO ai_providers (id, config_json) VALUES (?1, ?2)
             ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json",
            params![provider.id, config],
        )?;
        transaction.commit()?;
        Ok(provider)
    }

    pub fn delete_ai_provider(&self, id: &str) -> AppResult<()> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction()?;
        transaction.execute("DELETE FROM ai_providers WHERE id = ?1", [id])?;
        transaction.execute(
            "DELETE FROM app_secrets WHERE key = ?1",
            [format!("ai.provider.{id}")],
        )?;
        transaction.execute(
            "DELETE FROM app_secrets WHERE key = ?1",
            [format!("ai.provider.{id}.headers")],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn list_ai_conversations(&self, owner: &str) -> AppResult<Vec<AiConversation>> {
        let connection = self.connection()?;
        let mut statement = connection.prepare(
            "SELECT c.id, c.items_json, c.draft, c.selection_json, c.title, a.selection_json FROM ai_conversations c LEFT JOIN ai_local_agent_sessions a ON a.conversation_id=c.id WHERE c.owner = ?1 ORDER BY c.rowid",
        )?;
        let rows = statement.query_map([owner], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })?;
        rows.map(|row| {
            let (id, items, draft, selection, title, local_agent) = row?;
            let decode_error = |_| AppError::new("ai_history_error", "无法读取 AI 会话记录。");
            Ok(AiConversation {
                local_agent: local_agent
                    .as_deref()
                    .map(serde_json::from_str)
                    .transpose()
                    .map_err(decode_error)?,
                id,
                title,
                items: normalize_ai_chat_items(serde_json::from_str(&items).map_err(decode_error)?),
                draft,
                selection: selection
                    .as_deref()
                    .map(serde_json::from_str)
                    .transpose()
                    .map_err(decode_error)?,
            })
        })
        .collect()
    }

    pub fn create_ai_conversation(&self, owner: &str) -> AppResult<AiConversation> {
        let id = self.connection()?.query_row(
            "INSERT INTO ai_conversations (id, owner) VALUES (lower(hex(randomblob(16))), ?1) RETURNING id",
            [owner], |row| row.get(0),
        )?;
        Ok(AiConversation {
            local_agent: None,
            id,
            title: None,
            items: Vec::new(),
            draft: String::new(),
            selection: None,
        })
    }

    pub fn require_ai_conversation(&self, owner: &str, id: &str) -> AppResult<()> {
        let exists: bool = self.connection()?.query_row(
            "SELECT EXISTS(SELECT 1 FROM ai_conversations WHERE id = ?1 AND owner = ?2)",
            params![id, owner],
            |row| row.get(0),
        )?;
        require_conversation_row(usize::from(exists))
    }

    pub fn save_ai_conversation(&self, owner: &str, conversation: AiConversation) -> AppResult<()> {
        let encode_error = |_| AppError::new("ai_history_error", "无法保存 AI 会话记录。");
        let items = serde_json::to_string(&conversation.items).map_err(encode_error)?;
        if items.len() + conversation.draft.len() > MAX_AI_CHAT_HISTORY_BYTES {
            return Err(AppError::new(
                "ai_history_too_large",
                "会话记录过大，请清空记录或新建会话。",
            ));
        }
        let selection = conversation
            .selection
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(encode_error)?;
        let title = conversation.title.as_deref().map(str::trim);
        if title.is_some_and(|value| {
            value.is_empty() || value.chars().count() > 64 || value.chars().any(char::is_control)
        }) {
            return Err(AppError::new(
                "ai_conversation_title",
                "会话标题须为 1–64 个字符的单行文字。",
            ));
        }
        let changed = self.connection()?.execute(
            "UPDATE ai_conversations SET items_json = ?3, draft = ?4, selection_json = ?5, title = ?6 WHERE id = ?1 AND owner = ?2",
            params![conversation.id, owner, items, conversation.draft, selection, title],
        )?;
        require_conversation_row(changed)
    }

    pub fn recover_detached_ai_conversations(&self) -> AppResult<()> {
        self.connection()?.execute(
            "UPDATE ai_conversations SET owner = 'main' WHERE owner GLOB 'detached-*'",
            [],
        )?;
        Ok(())
    }

    pub fn clear_ai_conversation(&self, owner: &str, id: &str) -> AppResult<()> {
        let mut connection = self.connection()?;
        let transaction = connection.transaction()?;
        let changed = transaction.execute(
            "UPDATE ai_conversations SET items_json = '[]', draft = '' WHERE id = ?1 AND owner = ?2",
            params![id, owner],
        )?;
        require_conversation_row(changed)?;
        transaction.execute(
            "UPDATE ai_local_agent_sessions SET native_id = NULL, version = NULL, initial_context = NULL WHERE conversation_id = ?1",
            [id],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn delete_ai_conversation(&self, owner: &str, id: &str) -> AppResult<()> {
        let changed = self.connection()?.execute(
            "DELETE FROM ai_conversations WHERE id = ?1 AND owner = ?2",
            params![id, owner],
        )?;
        require_conversation_row(changed)
    }

    pub(super) fn connection(&self) -> AppResult<Connection> {
        let connection = Connection::open(&self.db_path)?;
        connection.pragma_update(None, "foreign_keys", true)?;
        Ok(connection)
    }
}

fn list_profiles(connection: &Connection) -> AppResult<Vec<SshProfile>> {
    let mut statement = connection.prepare(&format!(
        "{PROFILE_QUERY} ORDER BY p.favorite DESC, p.name COLLATE NOCASE"
    ))?;
    Ok(statement
        .query_map([], map_profile_row)?
        .collect::<Result<_, _>>()?)
}

fn get_profile(connection: &Connection, id: &str) -> AppResult<Option<SshProfile>> {
    Ok(connection
        .query_row(
            &format!("{PROFILE_QUERY} WHERE p.id = ?1"),
            [id],
            map_profile_row,
        )
        .optional()?)
}

fn create_profile(
    connection: &Connection,
    request: CreateSshProfileRequest,
    source: Option<SshProfile>,
) -> AppResult<SshProfile> {
    let (credential_id, username, auth_method) = resolve_profile_auth(
        connection,
        request.credential_id,
        request.new_credential,
        request.username,
        request.auth_method,
        request.key_file_path.as_deref(),
        source
            .as_ref()
            .map_or(PreviousProfile::New, PreviousProfile::Cloned),
    )?;
    let now = timestamp();
    let profile = SshProfile {
        id: format!("profile-{:032x}", rand::random::<u128>()),
        name: request.name.trim().to_string(),
        folder: normalize_folder(&request.folder)?,
        connection_type: request.connection_type,
        host: request.host.trim().to_string(),
        port: request.port,
        username,
        auth_method,
        credential_id,
        credential_revision: None,
        proxy: merge_proxy(source.and_then(|profile| profile.proxy), request.proxy)?,
        description: normalize_optional(request.description),
        favorite: request.favorite,
        icon: normalize_profile_icon(request.icon)?,
        tags: normalize_tags(request.tags),
        created_at: now.clone(),
        updated_at: now,
    };
    validate_profile(&profile)?;
    insert_profile(connection, &profile)?;
    Ok(get_profile(connection, &profile.id)?.expect("inserted profile exists"))
}

enum PreviousProfile<'a> {
    New,
    Edited(&'a SshProfile),
    Cloned(&'a SshProfile),
}

fn resolve_profile_auth(
    connection: &Connection,
    credential_id: Option<String>,
    new_credential: Option<SaveSshCredentialRequest>,
    username: String,
    auth_method: Option<AuthMethod>,
    key_file_path: Option<&str>,
    previous: PreviousProfile<'_>,
) -> AppResult<(Option<String>, String, AuthMethod)> {
    let credential = match (credential_id, new_credential) {
        (Some(_), Some(_)) => {
            return Err(AppError::new("validation_error", "请选择一种认证来源。"));
        }
        (Some(id), None) => Some(get_credential(connection, &id)?),
        (None, Some(request)) => Some(save_credential(connection, None, request)?),
        (None, None) => None,
    };
    if let Some(credential) = credential {
        return Ok((
            Some(credential.id),
            credential.username,
            credential.auth_method,
        ));
    }

    let auth = auth_method.ok_or_else(|| AppError::new("validation_error", "请选择认证方式。"))?;
    let mut auth = load_key_file(auth, key_file_path)?;
    let existing = match previous {
        PreviousProfile::Edited(profile) | PreviousProfile::Cloned(profile) => Some(profile),
        PreviousProfile::New => None,
    };
    if let Some(existing) = existing {
        // Switching away from a shared credential requires new authentication material.
        if existing.credential_id.is_some() {
            match &auth {
                AuthMethod::Password { secret_ref }
                    if secret_ref.as_ref().is_none_or(|value| value.is_empty()) =>
                {
                    return Err(AppError::new("validation_error", "请输入连接密码。"));
                }
                AuthMethod::PrivateKey { key_data, .. }
                    if key_data
                        .as_ref()
                        .is_none_or(|value| value.trim().is_empty()) =>
                {
                    return Err(AppError::new("validation_error", "请选择连接密钥文件。"));
                }
                _ => {}
            }
        } else {
            auth = merge_auth_method(
                existing.auth_method.clone(),
                auth,
                matches!(previous, PreviousProfile::Edited(_)),
            );
        }
    }
    Ok((None, username.trim().to_string(), auth))
}

fn insert_profile(connection: &Connection, profile: &SshProfile) -> AppResult<()> {
    let auth_fields = AuthFields::for_profile(profile);
    let proxy_fields = ProxyFields::from(profile.proxy.as_ref());
    connection.execute(
        "INSERT INTO ssh_profiles (
            id, name, host, port, username, auth_type, secret_ref, key_path, key_data,
            key_name, passphrase_ref, description, favorite, tags, created_at, updated_at,
            proxy_type, proxy_host, proxy_port, proxy_username, proxy_password, icon, folder, connection_type, credential_id
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)",
        params![
            profile.id,
            profile.name,
            profile.host,
            profile.port,
            if profile.credential_id.is_some() { "" } else { &profile.username },
            auth_fields.auth_type,
            auth_fields.secret_ref,
            auth_fields.key_path,
            auth_fields.key_data,
            auth_fields.key_name,
            auth_fields.passphrase_ref,
            profile.description,
            bool_to_i64(profile.favorite),
            serialize_tags(&profile.tags),
            profile.created_at,
            profile.updated_at,
            proxy_fields.proxy_type,
            proxy_fields.host,
            proxy_fields.port,
            proxy_fields.username,
            proxy_fields.password,
            profile.icon,
            profile.folder,
            profile.connection_type.as_str(),
            profile.credential_id,
        ],
    )?;
    Ok(())
}

fn update_profile(connection: &Connection, profile: &SshProfile) -> AppResult<()> {
    let auth_fields = AuthFields::for_profile(profile);
    let proxy_fields = ProxyFields::from(profile.proxy.as_ref());
    connection.execute(
        "UPDATE ssh_profiles
         SET name = ?2, host = ?3, port = ?4, username = ?5, auth_type = ?6,
             secret_ref = ?7, key_path = ?8, key_data = ?9, key_name = ?10,
             passphrase_ref = ?11, description = ?12, favorite = ?13, tags = ?14,
             updated_at = ?15, proxy_type = ?16, proxy_host = ?17, proxy_port = ?18,
             proxy_username = ?19, proxy_password = ?20, icon = ?21, folder = ?22, connection_type = ?23, credential_id = ?24
         WHERE id = ?1",
        params![
            profile.id,
            profile.name,
            profile.host,
            profile.port,
            if profile.credential_id.is_some() { "" } else { &profile.username },
            auth_fields.auth_type,
            auth_fields.secret_ref,
            auth_fields.key_path,
            auth_fields.key_data,
            auth_fields.key_name,
            auth_fields.passphrase_ref,
            profile.description,
            bool_to_i64(profile.favorite),
            serialize_tags(&profile.tags),
            profile.updated_at,
            proxy_fields.proxy_type,
            proxy_fields.host,
            proxy_fields.port,
            proxy_fields.username,
            proxy_fields.password,
            profile.icon,
            profile.folder,
            profile.connection_type.as_str(),
            profile.credential_id,
        ],
    )?;
    Ok(())
}

fn map_profile_row(row: &Row<'_>) -> rusqlite::Result<SshProfile> {
    let tags: Option<String> = row.get(12)?;
    let proxy_type: Option<String> = row.get(15)?;
    let proxy_host: Option<String> = row.get(16)?;
    let proxy_port: Option<u16> = row.get(17)?;
    let proxy_username: Option<String> = row.get(18)?;
    let proxy_password: Option<String> = row.get(19)?;
    let icon: Option<String> = row.get(20)?;

    Ok(SshProfile {
        id: row.get(0)?,
        folder: row.get(21)?,
        connection_type: match row.get::<_, String>(22)?.as_str() {
            "ssh" => crate::models::ssh_profile::SshConnectionType::Ssh,
            "sftp" => crate::models::ssh_profile::SshConnectionType::Sftp,
            _ => {
                return Err(rusqlite::Error::InvalidColumnType(
                    22,
                    "connection_type".into(),
                    rusqlite::types::Type::Text,
                ));
            }
        },
        name: row.get(1)?,
        host: row.get(2)?,
        port: row.get(3)?,
        username: row.get(4)?,
        auth_method: auth_from_columns(
            row.get::<_, String>(5)?.as_str(),
            row.get(6)?,
            row.get(7)?,
            row.get(8)?,
            row.get(9)?,
        ),
        credential_id: row.get(23)?,
        credential_revision: row.get(24)?,
        proxy: proxy_type.map(|proxy_type| SshProxy {
            proxy_type,
            host: proxy_host.unwrap_or_default(),
            port: proxy_port.unwrap_or_default(),
            username: proxy_username,
            password: proxy_password,
        }),
        description: row.get(10)?,
        favorite: row.get::<_, i64>(11)? != 0,
        icon: normalize_stored_profile_icon(icon),
        tags: deserialize_tags(tags.as_deref()),
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

fn map_s3_profile_row(row: &Row<'_>) -> rusqlite::Result<S3Profile> {
    let host: Option<String> = row.get(2)?;
    let port: Option<u16> = row.get(3)?;
    let use_tls: Option<i64> = row.get(4)?;
    let endpoint: Option<String> = row.get(5)?;
    let secret_ref: String = row.get(8)?;
    let token_ref: Option<String> = row.get(9)?;
    let resolved_host = host.unwrap_or_else(|| host_from_endpoint(endpoint.as_deref()));
    Ok(S3Profile {
        id: row.get(0)?,
        name: row.get(1)?,
        host: resolved_host,
        port: port.unwrap_or_else(|| port_from_endpoint(endpoint.as_deref())),
        use_tls: use_tls
            .map(|value| value != 0)
            .unwrap_or_else(|| endpoint_uses_tls(endpoint.as_deref())),
        endpoint,
        region: row.get(6)?,
        access_key_id: row.get(7)?,
        has_secret_access_key: !secret_ref.is_empty(),
        has_session_token: token_ref.is_some(),
        force_path_style: row.get::<_, i64>(10)? != 0,
        default_bucket: row.get(11)?,
        default_acl: row.get(12)?,
        favorite: row.get::<_, i64>(13)? != 0,
        description: row.get(14)?,
        tags: deserialize_tags(row.get::<_, Option<String>>(15)?.as_deref()),
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
    })
}

fn map_s3_bookmark_row(row: &Row<'_>) -> rusqlite::Result<S3Bookmark> {
    Ok(S3Bookmark {
        id: row.get(0)?,
        profile_id: row.get(1)?,
        name: row.get(2)?,
        bucket: row.get(3)?,
        prefix: row.get(4)?,
        created_at: row.get(5)?,
    })
}

/// Add columns introduced after the initial schema so existing databases keep
/// working without a full migration runner.
fn ensure_columns(connection: &Connection) -> AppResult<()> {
    let mut statement = connection.prepare("PRAGMA table_info(ssh_profiles)")?;
    let existing: HashSet<String> = statement
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<HashSet<_>, _>>()?;

    for (column, ddl) in [
        (
            "connection_type",
            "ALTER TABLE ssh_profiles ADD COLUMN connection_type TEXT NOT NULL DEFAULT 'ssh' CHECK (connection_type IN ('ssh', 'sftp'))",
        ),
        (
            "key_data",
            "ALTER TABLE ssh_profiles ADD COLUMN key_data TEXT",
        ),
        (
            "key_name",
            "ALTER TABLE ssh_profiles ADD COLUMN key_name TEXT",
        ),
        ("tags", "ALTER TABLE ssh_profiles ADD COLUMN tags TEXT"),
        (
            "folder",
            "ALTER TABLE ssh_profiles ADD COLUMN folder TEXT NOT NULL DEFAULT ''",
        ),
        (
            "proxy_type",
            "ALTER TABLE ssh_profiles ADD COLUMN proxy_type TEXT",
        ),
        (
            "proxy_host",
            "ALTER TABLE ssh_profiles ADD COLUMN proxy_host TEXT",
        ),
        (
            "proxy_port",
            "ALTER TABLE ssh_profiles ADD COLUMN proxy_port INTEGER",
        ),
        (
            "proxy_username",
            "ALTER TABLE ssh_profiles ADD COLUMN proxy_username TEXT",
        ),
        (
            "proxy_password",
            "ALTER TABLE ssh_profiles ADD COLUMN proxy_password TEXT",
        ),
        (
            "icon",
            "ALTER TABLE ssh_profiles ADD COLUMN icon TEXT NOT NULL DEFAULT 'ssh'",
        ),
    ] {
        if !existing.contains(column) {
            connection.execute(ddl, [])?;
        }
    }

    let mut statement = connection.prepare("PRAGMA table_info(s3_profiles)")?;
    let s3_existing: HashSet<String> = statement
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<HashSet<_>, _>>()?;
    for (column, ddl) in [
        ("host", "ALTER TABLE s3_profiles ADD COLUMN host TEXT"),
        (
            "port",
            "ALTER TABLE s3_profiles ADD COLUMN port INTEGER NOT NULL DEFAULT 443",
        ),
        (
            "use_tls",
            "ALTER TABLE s3_profiles ADD COLUMN use_tls INTEGER NOT NULL DEFAULT 1",
        ),
        (
            "default_bucket",
            "ALTER TABLE s3_profiles ADD COLUMN default_bucket TEXT",
        ),
        (
            "default_acl",
            "ALTER TABLE s3_profiles ADD COLUMN default_acl TEXT",
        ),
        (
            "tags",
            "ALTER TABLE s3_profiles ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'",
        ),
    ] {
        if !s3_existing.contains(column) {
            connection.execute(ddl, [])?;
        }
    }
    Ok(())
}

/// When a profile is updated without freshly entered secrets, keep the values
/// that were previously stored. The frontend never receives password / key /
/// passphrase material back, so an omitted (None) field means "unchanged"
/// rather than "clear". Switching auth type replaces everything.
pub(super) fn merge_auth_method(
    existing: AuthMethod,
    incoming: AuthMethod,
    keep_previous_passphrase_with_new_key: bool,
) -> AuthMethod {
    match (existing, incoming) {
        (
            AuthMethod::PrivateKey {
                key_data: existing_data,
                key_name: existing_name,
                passphrase_ref: existing_passphrase,
            },
            AuthMethod::PrivateKey {
                key_data,
                key_name,
                passphrase_ref,
            },
        ) => {
            if key_data.is_some() && !keep_previous_passphrase_with_new_key {
                AuthMethod::PrivateKey {
                    key_data,
                    key_name,
                    passphrase_ref,
                }
            } else {
                AuthMethod::PrivateKey {
                    key_data: key_data.or(existing_data),
                    key_name: key_name.or(existing_name),
                    passphrase_ref: passphrase_ref.or(existing_passphrase),
                }
            }
        }
        (
            AuthMethod::Password {
                secret_ref: existing_secret,
            },
            AuthMethod::Password { secret_ref },
        ) => AuthMethod::Password {
            secret_ref: secret_ref.or(existing_secret),
        },
        (_, incoming) => incoming,
    }
}

fn serialize_tags(tags: &[String]) -> String {
    serde_json::to_string(tags).unwrap_or_else(|_| "[]".to_string())
}

fn deserialize_tags(value: Option<&str>) -> Vec<String> {
    value
        .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok())
        .unwrap_or_default()
}

fn require_conversation_row(changed: usize) -> AppResult<()> {
    if changed == 1 {
        Ok(())
    } else {
        Err(AppError::new(
            "ai_conversation",
            "此 AI 会话不存在或不属于当前窗口。",
        ))
    }
}

fn normalize_ai_chat_items(mut items: Vec<Value>) -> Vec<Value> {
    for item in &mut items {
        let Some(object) = item.as_object_mut() else {
            continue;
        };
        let is_pending_tool = object.get("type").and_then(Value::as_str) == Some("tool")
            && matches!(
                object.get("status").and_then(Value::as_str),
                Some("pendingApproval" | "running")
            );
        if is_pending_tool {
            object.insert("status".to_string(), Value::String("error".to_string()));
            object.insert(
                "result".to_string(),
                Value::String("应用关闭前未完成，此操作未执行。".to_string()),
            );
        }
    }
    items
}

fn normalize_tags(tags: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    tags.into_iter()
        .map(|tag| tag.trim().to_string())
        .filter(|tag| !tag.is_empty())
        .filter(|tag| seen.insert(tag.clone()))
        .collect()
}

fn normalize_proxy(proxy: Option<SshProxy>) -> AppResult<Option<SshProxy>> {
    let Some(mut proxy) = proxy else {
        return Ok(None);
    };
    proxy.proxy_type = proxy.proxy_type.trim().to_ascii_lowercase();
    proxy.host = proxy.host.trim().to_string();
    proxy.username = normalize_optional(proxy.username);
    proxy.password = normalize_optional(proxy.password);
    if !matches!(proxy.proxy_type.as_str(), "socks5" | "http") {
        return Err(AppError::new(
            "validation_error",
            "代理类型必须为 SOCKS5 或 HTTP。",
        ));
    }
    if proxy.host.is_empty() || proxy.port == 0 {
        return Err(AppError::new(
            "validation_error",
            "请输入有效的代理主机和端口。",
        ));
    }
    Ok(Some(proxy))
}

fn merge_proxy(
    existing: Option<SshProxy>,
    incoming: Option<SshProxy>,
) -> AppResult<Option<SshProxy>> {
    match (existing, incoming) {
        (_, None) => Ok(None),
        (Some(existing), Some(incoming)) if incoming.password.is_none() => {
            normalize_proxy(Some(SshProxy {
                password: existing.password,
                ..incoming
            }))
        }
        (_, Some(incoming)) => normalize_proxy(Some(incoming)),
    }
}

fn normalize_s3_acl(value: Option<String>) -> AppResult<Option<String>> {
    let value = normalize_optional(value);
    if let Some(acl) = value.as_deref()
        && !matches!(
            acl,
            "private" | "public-read" | "public-read-write" | "authenticated-read"
        )
    {
        return Err(AppError::new(
            "validation_error",
            format!("Unsupported default S3 ACL: {acl}"),
        ));
    }
    Ok(value)
}

fn normalize_s3_host(value: &str) -> AppResult<String> {
    let host = value
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_string();
    if host.is_empty() || host.contains('/') || host.contains(':') {
        return Err(AppError::new(
            "validation_error",
            "S3 主机名应只包含主机地址，不要包含协议、端口或路径。",
        ));
    }
    Ok(host)
}

fn build_s3_endpoint(host: &str, port: u16, use_tls: bool) -> AppResult<Option<String>> {
    let host = normalize_s3_host(host)?;
    let scheme = if use_tls { "https" } else { "http" };
    Ok(Some(format!("{scheme}://{host}:{port}")))
}

fn host_from_endpoint(endpoint: Option<&str>) -> String {
    endpoint
        .unwrap_or("https://s3.amazonaws.com:443")
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap_or("s3.amazonaws.com")
        .split(':')
        .next()
        .unwrap_or("s3.amazonaws.com")
        .to_string()
}

fn port_from_endpoint(endpoint: Option<&str>) -> u16 {
    endpoint
        .and_then(|value| {
            value
                .trim_start_matches("https://")
                .trim_start_matches("http://")
                .split('/')
                .next()
                .and_then(|authority| authority.rsplit_once(':'))
                .and_then(|(_, port)| port.parse::<u16>().ok())
        })
        .unwrap_or_else(|| if endpoint_uses_tls(endpoint) { 443 } else { 80 })
}

fn endpoint_uses_tls(endpoint: Option<&str>) -> bool {
    !endpoint.is_some_and(|value| value.trim_start().starts_with("http://"))
}

fn validate_profile(profile: &SshProfile) -> AppResult<()> {
    if profile.name.trim().is_empty() {
        return Err(AppError::new("validation_error", "Name is required."));
    }

    if profile.host.trim().is_empty() {
        return Err(AppError::new("validation_error", "Host is required."));
    }

    if profile.username.trim().is_empty() {
        return Err(AppError::new("validation_error", "Username is required."));
    }

    if !is_supported_profile_icon(&profile.icon) {
        return Err(AppError::new(
            "validation_error",
            "Unsupported connection icon.",
        ));
    }

    Ok(())
}

fn normalize_profile_icon(icon: String) -> AppResult<String> {
    let icon = icon.trim();
    if is_supported_profile_icon(icon) {
        Ok(icon.to_string())
    } else {
        Err(AppError::new(
            "validation_error",
            "Unsupported connection icon.",
        ))
    }
}

fn normalize_stored_profile_icon(icon: Option<String>) -> String {
    icon.filter(|icon| is_supported_profile_icon(icon))
        .unwrap_or_else(|| DEFAULT_SSH_PROFILE_ICON.to_string())
}

fn is_supported_profile_icon(icon: &str) -> bool {
    matches!(
        icon,
        "ssh" | "server" | "linux" | "centos" | "ubuntu" | "windows" | "terminal" | "command"
    )
}

fn validate_s3_request(
    name: &str,
    host: &str,
    port: u16,
    access_key_id: &str,
    secret_access_key: Option<&str>,
) -> AppResult<()> {
    if name.trim().is_empty() {
        return Err(AppError::new("validation_error", "Name is required."));
    }
    if host.trim().is_empty() {
        return Err(AppError::new("validation_error", "S3 host is required."));
    }
    if port == 0 {
        return Err(AppError::new(
            "validation_error",
            "S3 port must be between 1 and 65535.",
        ));
    }
    if access_key_id.trim().is_empty() {
        return Err(AppError::new(
            "validation_error",
            "Access key ID is required.",
        ));
    }
    if secret_access_key.is_some_and(|secret| secret.trim().is_empty()) {
        return Err(AppError::new(
            "validation_error",
            "Secret access key is required.",
        ));
    }
    Ok(())
}

fn set_secret_on(connection: &Connection, key: &str, value: &str) -> AppResult<()> {
    connection.execute(
        "INSERT INTO app_secrets (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3",
        params![key, value, timestamp()],
    )?;
    Ok(())
}

fn normalize_optional(value: Option<String>) -> Option<String> {
    value.and_then(|item| {
        let trimmed = item.trim().to_string();
        (!trimmed.is_empty()).then_some(trimmed)
    })
}

fn timestamp() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    millis.to_string()
}

fn create_id_with_prefix(prefix: &str) -> String {
    format!("{prefix}-{}", timestamp())
}

fn bool_to_i64(value: bool) -> i64 {
    if value { 1 } else { 0 }
}

pub(super) struct AuthFields {
    pub(super) auth_type: &'static str,
    pub(super) secret_ref: Option<String>,
    pub(super) key_path: Option<String>,
    pub(super) key_data: Option<String>,
    pub(super) key_name: Option<String>,
    pub(super) passphrase_ref: Option<String>,
}

struct ProxyFields {
    proxy_type: Option<String>,
    host: Option<String>,
    port: Option<u16>,
    username: Option<String>,
    password: Option<String>,
}

impl From<Option<&SshProxy>> for ProxyFields {
    fn from(proxy: Option<&SshProxy>) -> Self {
        Self {
            proxy_type: proxy.map(|item| item.proxy_type.clone()),
            host: proxy.map(|item| item.host.clone()),
            port: proxy.map(|item| item.port),
            username: proxy.and_then(|item| item.username.clone()),
            password: proxy.and_then(|item| item.password.clone()),
        }
    }
}

impl AuthFields {
    fn for_profile(profile: &SshProfile) -> Self {
        if profile.credential_id.is_some() {
            return Self::from(&AuthMethod::Password { secret_ref: None });
        }
        Self::from(&profile.auth_method)
    }
}

impl From<&AuthMethod> for AuthFields {
    fn from(auth_method: &AuthMethod) -> Self {
        match auth_method {
            AuthMethod::Password { secret_ref } => Self {
                auth_type: "password",
                secret_ref: secret_ref.clone(),
                key_path: None,
                key_data: None,
                key_name: None,
                passphrase_ref: None,
            },
            AuthMethod::PrivateKey {
                key_data,
                key_name,
                passphrase_ref,
            } => Self {
                auth_type: "privateKey",
                secret_ref: None,
                key_path: None,
                key_data: key_data.clone(),
                key_name: key_name.clone(),
                passphrase_ref: passphrase_ref.clone(),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sftp_type_migrates_legacy_rows_and_survives_crud_and_clone() {
        use crate::models::ssh_profile::SshConnectionType;
        let directory =
            std::env::temp_dir().join(format!("dssh-sftp-{:032x}", rand::random::<u128>()));
        let repository = ProfileRepository::initialize(&directory, "test.db").unwrap();
        let request = serde_json::json!({"name":"Legacy", "host":"example.test", "port":22,
            "username":"upload", "authMethod":{"type":"password", "secretRef":"fixture-only"},
            "favorite":false, "folder":"a/b", "tags":["backup"]});
        let legacy = repository
            .create_profile(serde_json::from_value(request.clone()).unwrap())
            .unwrap();
        assert_eq!(legacy.connection_type, SshConnectionType::Ssh);
        repository
            .connection()
            .unwrap()
            .execute_batch("ALTER TABLE ssh_profiles DROP COLUMN connection_type")
            .unwrap();
        ProfileRepository::initialize(&directory, "test.db").unwrap();
        let repository = ProfileRepository::initialize(&directory, "test.db").unwrap();
        assert_eq!(
            repository
                .get_profile(&legacy.id)
                .unwrap()
                .unwrap()
                .connection_type,
            SshConnectionType::Ssh
        );
        let mut request = request;
        request["id"] = serde_json::json!(legacy.id);
        request["connectionType"] = serde_json::json!("sftp");
        let updated = repository
            .update_profile(serde_json::from_value(request.clone()).unwrap())
            .unwrap();
        assert_eq!(updated.connection_type, SshConnectionType::Sftp);
        let public = serde_json::to_value(&updated).unwrap();
        assert!(!public.to_string().contains("fixture-only"));
        let cloned = repository
            .clone_profile(&updated.id, serde_json::from_value(public).unwrap())
            .unwrap();
        assert_ne!(cloned.id, updated.id);
        assert_eq!(cloned.connection_type, SshConnectionType::Sftp);
        assert_eq!(cloned.folder, "a/b");
        assert!(matches!(
            cloned.auth_method,
            AuthMethod::Password {
                secret_ref: Some(_)
            }
        ));
        assert_eq!(repository.list_profiles().unwrap().len(), 2);
        request["connectionType"] = serde_json::json!("ftp");
        assert!(serde_json::from_value::<CreateSshProfileRequest>(request).is_err());
        repository.delete_profile(&cloned.id).unwrap();
        assert_eq!(repository.list_profiles().unwrap().len(), 1);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn folder_migration_and_updates_preserve_legacy_connections() {
        let directory =
            std::env::temp_dir().join(format!("dssh-folder-{:032x}", rand::random::<u128>()));
        let repository = ProfileRepository::initialize(&directory, "test.db").unwrap();
        let created = repository
            .create_profile(
                serde_json::from_value(serde_json::json!({
                    "name":"Legacy host", "host":"example.test", "port":22, "username":"deploy",
                    "authMethod":{"type":"password"}, "favorite":false, "tags":["production"]
                }))
                .unwrap(),
            )
            .unwrap();
        assert_eq!(created.folder, "");
        // Model a database created before migration 012, then reopen it twice.
        repository
            .connection()
            .unwrap()
            .execute_batch("ALTER TABLE ssh_profiles DROP COLUMN folder")
            .unwrap();
        let _ = ProfileRepository::initialize(&directory, "test.db").unwrap();
        let repository = ProfileRepository::initialize(&directory, "test.db").unwrap();
        let loaded = repository.get_profile(&created.id).unwrap().unwrap();
        assert_eq!(loaded.name, created.name);
        assert_eq!(loaded.tags, created.tags);
        assert_eq!(loaded.folder, "");
        let mut request = serde_json::to_value(&loaded).unwrap();
        request["folder"] = serde_json::json!(" / a // b / c / ");
        let saved = repository
            .update_profile(serde_json::from_value(request.clone()).unwrap())
            .unwrap();
        assert_eq!(saved.folder, "a/b/c");
        request["folder"] = serde_json::json!("a/../b");
        assert!(
            repository
                .update_profile(serde_json::from_value(request.clone()).unwrap())
                .is_err()
        );
        let repository = ProfileRepository::initialize(&directory, "test.db").unwrap();
        assert_eq!(repository.list_profiles().unwrap()[0].folder, "a/b/c");
        request["folder"] = serde_json::json!("");
        assert_eq!(
            repository
                .update_profile(serde_json::from_value(request).unwrap())
                .unwrap()
                .folder,
            ""
        );
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn ssh_clone_keeps_private_fields_in_rust_and_creates_an_independent_profile() {
        let directory = std::env::temp_dir().join(format!("dssh-clone-{}", timestamp()));
        let repository = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        let source = SshProfile {
            credential_id: None,
            credential_revision: None,
            connection_type: Default::default(),
            id: "clone-source".into(),
            name: "Original".into(),
            folder: "a/b/c".into(),
            host: "original.example.test".into(),
            port: 22,
            username: "deploy".into(),
            // Generated sentinels exercise preservation without using real credential material.
            auth_method: AuthMethod::PrivateKey {
                key_data: Some(create_id_with_prefix("fixture")),
                key_name: Some("deployment.key".into()),
                passphrase_ref: Some(create_id_with_prefix("fixture")),
            },
            proxy: Some(SshProxy {
                proxy_type: "socks5".into(),
                host: "proxy.example.test".into(),
                port: 1080,
                username: None,
                password: Some(create_id_with_prefix("fixture")),
            }),
            description: None,
            favorite: false,
            icon: "ssh".into(),
            tags: vec!["production".into()],
            created_at: timestamp(),
            updated_at: timestamp(),
        };
        insert_profile(&repository.connection().unwrap(), &source).unwrap();
        let mut request: CreateSshProfileRequest =
            serde_json::from_value(serde_json::to_value(&source).unwrap()).unwrap();
        request.name = "Original 克隆".into();
        request.host = "clone.example.test".into();
        let cloned = repository
            .clone_profile(&source.id, request.clone())
            .unwrap();
        assert_ne!(cloned.id, source.id);
        assert_eq!(cloned.host, "clone.example.test");
        assert_eq!(cloned.tags, source.tags);
        assert_eq!(cloned.folder, source.folder);
        assert!(matches!(
            &cloned.auth_method,
            AuthMethod::PrivateKey {
                key_data: Some(_),
                passphrase_ref: Some(_),
                ..
            }
        ));
        assert!(cloned.proxy.as_ref().unwrap().password.is_some());
        let payload = serde_json::to_value(&cloned).unwrap();
        assert!(payload["authMethod"].get("keyData").is_none());
        assert!(payload["authMethod"].get("passphraseRef").is_none());
        assert!(payload["proxy"].get("password").is_none());
        assert_eq!(
            repository.get_profile(&source.id).unwrap().unwrap().host,
            source.host
        );
        repository.delete_profile(&source.id).unwrap();
        assert!(repository.get_profile(&cloned.id).unwrap().is_some());
        assert!(repository.clone_profile(&source.id, request).is_err());
        assert_eq!(repository.list_profiles().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn ssh_tag_rename_is_atomic_and_merges_exact_matches() {
        let directory = std::env::temp_dir().join(format!(
            "dssh-tag-rename-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let repository = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        for (index, tags) in [
            vec!["production", "shared"],
            vec!["production", "renamed"],
            vec!["production-backup"],
        ]
        .into_iter()
        .enumerate()
        {
            insert_profile(
                &repository.connection().unwrap(),
                &SshProfile {
                    credential_id: None,
                    credential_revision: None,
                    connection_type: Default::default(),
                    id: format!("tag-test-{index}"),
                    created_at: timestamp(),
                    updated_at: timestamp(),
                    name: format!("host-{index}"),
                    folder: String::new(),
                    host: format!("host-{index}.example.test"),
                    port: 22,
                    username: "root".into(),
                    auth_method: AuthMethod::Password { secret_ref: None },
                    proxy: None,
                    description: None,
                    favorite: false,
                    icon: "ssh".into(),
                    tags: tags.into_iter().map(String::from).collect(),
                },
            )
            .unwrap();
        }
        let before = repository.list_profiles().unwrap();
        assert!(repository.rename_ssh_tag("production", "  ").is_err());
        let connection = repository.connection().unwrap();
        connection
            .execute_batch(
                "CREATE TRIGGER reject_tag_update BEFORE UPDATE OF tags ON ssh_profiles
             WHEN NEW.name = 'host-1' BEGIN SELECT RAISE(ABORT, 'test failure'); END;",
            )
            .unwrap();
        assert!(repository.rename_ssh_tag("production", "renamed").is_err());
        for (old, current) in before.iter().zip(repository.list_profiles().unwrap()) {
            assert_eq!(old.tags, current.tags);
            assert_eq!(old.updated_at, current.updated_at);
        }
        connection
            .execute_batch("DROP TRIGGER reject_tag_update")
            .unwrap();
        repository
            .rename_ssh_tag("production", " renamed ")
            .unwrap();
        let after = repository.list_profiles().unwrap();
        assert_eq!(after[0].tags, vec!["renamed", "shared"]);
        assert_eq!(after[1].tags, vec!["renamed"]);
        assert_eq!(after[2].tags, vec!["production-backup"]);
        for (old, current) in before.iter().zip(&after) {
            let mut expected = serde_json::to_value(old).unwrap();
            expected["tags"] = serde_json::to_value(&current.tags).unwrap();
            expected["updatedAt"] = serde_json::to_value(&current.updated_at).unwrap();
            assert_eq!(expected, serde_json::to_value(current).unwrap());
        }
        repository.rename_ssh_tag("renamed", "renamed").unwrap();
        repository.rename_ssh_tag("missing", "unused").unwrap();
        assert_eq!(repository.list_profiles().unwrap()[0].tags, after[0].tags);
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn reasoning_mappings_persist_and_duplicate_levels_fail_without_changing_credentials() {
        let directory =
            std::env::temp_dir().join(format!("dssh-reasoning-mapping-{}", timestamp()));
        let repository = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        let mut provider: AiProviderConfig = serde_json::from_value(serde_json::json!({
            "id":"reasoning", "label":"Custom", "presetId":"custom", "baseUrl":"https://gateway.test/v1/", "model":"model",
            "models":[{"id":"model", "reasoningEffort":"high", "reasoningLevels":[
                {"level":"off","apiValue":"legacy-off"},{"level":"high","apiValue":"custom-effort"}
            ]}]
        })).unwrap();
        let saved = repository.save_ai_provider(provider.clone()).unwrap();
        assert_eq!(saved.models[0].reasoning_levels[0].api_value, "legacy-off");
        let loaded = repository.get_ai_provider("reasoning").unwrap();
        assert_eq!(
            loaded.models[0].reasoning_levels[1].api_value,
            "custom-effort"
        );
        let duplicate = provider.models[0].reasoning_levels[0].clone();
        provider.models[0].reasoning_levels.push(duplicate);
        assert!(repository.save_ai_provider(provider).is_err());
        assert_eq!(
            repository.get_ai_provider("reasoning").unwrap().models[0]
                .reasoning_levels
                .len(),
            2
        );
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn ai_model_catalog_keeps_metadata_and_rejects_invalid_context_without_writes() {
        let directory = std::env::temp_dir().join(format!("dssh-ai-catalog-{}", timestamp()));
        let repository = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        // Simulate an existing database written before model metadata existed.
        let legacy = serde_json::json!({
            "id":"catalog", "label":"Models", "baseUrl":"https://gateway.test/v1/", "model":"old", "models":["old"]
        });
        repository
            .connection()
            .unwrap()
            .execute(
                "INSERT INTO ai_providers (id, config_json) VALUES (?1, ?2)",
                params!["catalog", legacy.to_string()],
            )
            .unwrap();
        let mut provider = repository.get_ai_provider("catalog").unwrap();
        assert_eq!(provider.models[0].display_name, "old");
        assert_eq!(
            provider.models[0].context_window,
            crate::models::ai::DEFAULT_MODEL_CONTEXT_WINDOW
        );
        provider.models[0].display_name = "My model".into();
        provider.models[0].context_window = 32768;
        repository.save_ai_provider(provider.clone()).unwrap();
        let stored = repository.get_ai_provider("catalog").unwrap();
        assert_eq!(stored.models[0].display_name, "My model");
        assert_eq!(stored.models[0].context_window, 32768);
        provider.models[0].context_window = 0;
        assert!(repository.save_ai_provider(provider).is_err());
        assert_eq!(
            repository.get_ai_provider("catalog").unwrap().models[0].context_window,
            32768
        );
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn ai_provider_credentials_are_write_only_and_survive_updates() {
        let directory = std::env::temp_dir().join(format!("dssh-ai-storage-{}", timestamp()));
        let repository = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        let input = serde_json::json!({
            "id": "custom-test", "label": "Gateway", "baseUrl": "https://gateway.example.test/v1/responses",
            "kind": "openai-responses", "apiKey": "synthetic-local-credential", "model": "manual-model",
            "models": ["manual-model", "second-model", "manual-model"]
        });
        let provider: AiProviderConfig = serde_json::from_value(input).unwrap();
        let mut saved = repository.save_ai_provider(provider).unwrap();
        assert!(saved.api_key.is_none());
        assert!(saved.has_api_key);
        assert_eq!(
            saved
                .models
                .iter()
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            ["manual-model", "second-model"]
        );
        let descriptor = serde_json::to_value(&saved).unwrap();
        assert!(descriptor.get("apiKey").is_none());
        let connection = repository.connection().unwrap();
        let metadata: String = connection
            .query_row("SELECT config_json FROM ai_providers", [], |r| r.get(0))
            .unwrap();
        assert!(!metadata.contains("synthetic-local-credential"));
        saved.label = "Renamed gateway".into();
        repository.save_ai_provider(saved.clone()).unwrap();
        assert!(
            repository
                .get_ai_provider(&saved.id)
                .unwrap()
                .api_key
                .is_some()
        );
        // Reinitialization is idempotent and preserves descriptors and credentials.
        let reopened = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        assert_eq!(reopened.list_ai_providers().unwrap().len(), 1);
        assert!(
            reopened
                .get_ai_provider(&saved.id)
                .unwrap()
                .api_key
                .is_some()
        );
        saved.api_key = Some(String::new());
        let cleared = repository.save_ai_provider(saved.clone()).unwrap();
        assert!(!cleared.has_api_key);
        assert!(
            repository
                .get_ai_provider(&saved.id)
                .unwrap()
                .api_key
                .is_none()
        );
        saved.api_key = Some("synthetic-replacement".into());
        repository.save_ai_provider(saved.clone()).unwrap();
        repository.delete_ai_provider(&saved.id).unwrap();
        assert!(repository.list_ai_providers().unwrap().is_empty());
        assert!(
            repository
                .get_secret(&format!("ai.provider.{}", saved.id))
                .unwrap()
                .is_none()
        );
        repository
            .set_secret("copilot.github_token", "synthetic-retired-credential")
            .unwrap();
        repository.migrate().unwrap();
        assert!(
            repository
                .get_secret("copilot.github_token")
                .unwrap()
                .is_none()
        );
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn ssh_profile_icon_is_persisted_and_rejects_unknown_icons() {
        let directory =
            std::env::temp_dir().join(format!("dssh-profile-icon-test-{}", timestamp()));
        let repository = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        let created = repository
            .create_profile(CreateSshProfileRequest {
                connection_type: Default::default(),
                name: "Ubuntu host".to_string(),
                folder: String::new(),
                host: "ubuntu.example.test".to_string(),
                port: 22,
                username: "root".to_string(),
                auth_method: Some(AuthMethod::Password { secret_ref: None }),
                credential_id: None,
                new_credential: None,
                key_file_path: None,
                proxy: None,
                description: None,
                favorite: false,
                icon: "ubuntu".to_string(),
                tags: Vec::new(),
            })
            .unwrap();

        assert_eq!(created.icon, "ubuntu");
        assert_eq!(
            repository.get_profile(&created.id).unwrap().unwrap().icon,
            "ubuntu"
        );

        let invalid = repository.create_profile(CreateSshProfileRequest {
            connection_type: Default::default(),
            name: "Unknown icon".to_string(),
            folder: String::new(),
            host: "unknown.example.test".to_string(),
            port: 22,
            username: "root".to_string(),
            auth_method: Some(AuthMethod::Password { secret_ref: None }),
            credential_id: None,
            new_credential: None,
            key_file_path: None,
            proxy: None,
            description: None,
            favorite: false,
            icon: "unsupported".to_string(),
            tags: Vec::new(),
        });
        assert!(invalid.is_err());

        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn s3_profile_crud_keeps_secrets_out_of_profile_rows() {
        let directory = std::env::temp_dir().join(format!("dssh-s3-test-{}", timestamp()));
        let repository = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        let created = repository
            .create_s3_profile(CreateS3ProfileRequest {
                name: "MinIO".to_string(),
                host: "localhost".to_string(),
                port: 9000,
                use_tls: false,
                access_key_id: "access".to_string(),
                secret_access_key: "secret".to_string(),
                session_token: Some("token".to_string()),
                force_path_style: true,
                default_bucket: Some("backups".to_string()),
                default_acl: Some("private".to_string()),
                favorite: false,
                description: None,
                tags: vec!["test".to_string()],
            })
            .unwrap();

        assert_eq!(created.host, "localhost");
        assert_eq!(created.port, 9000);
        assert!(!created.use_tls);
        assert_eq!(created.endpoint.as_deref(), Some("http://localhost:9000"));
        assert_eq!(created.default_bucket.as_deref(), Some("backups"));
        assert_eq!(created.default_acl.as_deref(), Some("private"));
        assert_eq!(created.tags, vec!["test"]);
        let credentials = repository.s3_credentials(&created.id).unwrap();
        assert_eq!(credentials.secret_access_key, "secret");
        assert_eq!(credentials.session_token.as_deref(), Some("token"));

        repository
            .update_s3_profile(UpdateS3ProfileRequest {
                id: created.id.clone(),
                name: "MinIO updated".to_string(),
                host: created.host.clone(),
                port: created.port,
                use_tls: created.use_tls,
                access_key_id: created.access_key_id.clone(),
                secret_access_key: None,
                session_token: None,
                force_path_style: true,
                default_bucket: created.default_bucket.clone(),
                default_acl: created.default_acl.clone(),
                favorite: true,
                description: Some("updated".to_string()),
                tags: vec!["test".to_string(), "updated".to_string()],
            })
            .unwrap();
        let preserved = repository.s3_credentials(&created.id).unwrap();
        assert_eq!(preserved.secret_access_key, "secret");
        assert_eq!(preserved.session_token.as_deref(), Some("token"));

        repository.delete_s3_profile(&created.id).unwrap();
        assert!(repository.get_s3_profile(&created.id).unwrap().is_none());
        assert!(
            repository
                .get_secret(&format!("s3:{}:secret-access-key", created.id))
                .unwrap()
                .is_none()
        );
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn s3_profile_rejects_unsupported_default_acl() {
        let directory = std::env::temp_dir().join(format!("dssh-s3-acl-test-{}", timestamp()));
        let repository = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        let result = repository.create_s3_profile(CreateS3ProfileRequest {
            name: "Invalid".to_string(),
            host: "s3.amazonaws.com".to_string(),
            port: 443,
            use_tls: true,
            access_key_id: "access".to_string(),
            secret_access_key: "secret".to_string(),
            session_token: None,
            force_path_style: false,
            default_bucket: None,
            default_acl: Some("not-an-acl".to_string()),
            favorite: false,
            description: None,
            tags: Vec::new(),
        });
        assert!(result.is_err());
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn ai_conversations_migrate_legacy_history_and_isolate_writes() {
        let directory = std::env::temp_dir().join(format!("dssh-ai-history-{}", timestamp()));
        let repository = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        let items = serde_json::json!([
            { "id": "user-1", "type": "user", "text": "连接服务器" },
            { "id": "tool-1", "type": "tool", "status": "running" }
        ]);
        repository
            .connection()
            .unwrap()
            .execute(
                "INSERT INTO ai_chat_history (id, items_json, updated_at) VALUES (1, ?1, 'test')",
                [items.to_string()],
            )
            .unwrap();
        repository
            .connection()
            .unwrap()
            .execute_batch("ALTER TABLE ai_conversations DROP COLUMN title")
            .unwrap();
        let repository = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        let legacy = repository
            .list_ai_conversations("main")
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(legacy.items[1]["status"], "error");
        assert_eq!(legacy.items[0]["text"], "连接服务器");
        let mut second = repository.create_ai_conversation("main").unwrap();
        assert!(legacy.title.is_none());
        second.title = Some("磁盘空间排查".into());
        second.draft = "draft for second".into();
        assert!(
            repository
                .save_ai_conversation("detached-test", second.clone())
                .is_err()
        );
        repository
            .save_ai_conversation("main", second.clone())
            .unwrap();
        let other = repository.create_ai_conversation("detached-test").unwrap();
        assert_eq!(
            repository.list_ai_conversations("detached-test").unwrap()[0].id,
            other.id
        );
        assert!(
            repository
                .delete_ai_conversation("detached-test", &second.id)
                .is_err()
        );
        repository
            .delete_ai_conversation("main", &legacy.id)
            .unwrap();
        assert!(repository.save_ai_conversation("main", legacy).is_err());
        let reopened = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        let sessions = reopened.list_ai_conversations("main").unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].title.as_deref(), Some("磁盘空间排查"));
        assert_eq!(sessions[0].draft, "draft for second");
        assert!(sessions[0].items.is_empty());
        assert!(
            reopened
                .clear_ai_conversation("detached-test", &second.id)
                .is_err()
        );
        reopened.clear_ai_conversation("main", &second.id).unwrap();
        assert!(
            reopened.list_ai_conversations("main").unwrap()[0]
                .draft
                .is_empty()
        );
        assert_eq!(
            reopened.list_ai_conversations("detached-test").unwrap()[0].id,
            other.id
        );
        reopened.recover_detached_ai_conversations().unwrap();
        assert!(
            reopened
                .list_ai_conversations("detached-test")
                .unwrap()
                .is_empty()
        );
        assert!(
            reopened
                .list_ai_conversations("main")
                .unwrap()
                .iter()
                .any(|session| session.id == other.id)
        );
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn ai_header_secrets_are_write_only_preserved_by_id_and_removed() {
        let directory = std::env::temp_dir().join(format!("dssh-header-secrets-{}", timestamp()));
        let repository = ProfileRepository::initialize(&directory, "test.sqlite3").unwrap();
        let provider: AiProviderConfig = serde_json::from_value(serde_json::json!({
            "id":"headers", "label":"Gateway", "presetId":"custom", "baseUrl":"https://gateway.test/v1/", "model":"model", "apiKey":"api-secret",
            "extraHeaders":[{"id":"gateway", "name":"X-Gateway-Token", "value":"gateway-secret"}]
        })).unwrap();
        let mut saved = repository.save_ai_provider(provider).unwrap();
        assert!(saved.extra_headers[0].has_value);
        assert!(saved.extra_headers[0].value.is_none());
        assert!(
            !serde_json::to_string(&saved)
                .unwrap()
                .contains("gateway-secret")
        );
        let listed = repository.list_ai_providers().unwrap();
        assert!(listed[0].extra_headers[0].value.is_none());
        let config: String = repository
            .connection()
            .unwrap()
            .query_row(
                "SELECT config_json FROM ai_providers WHERE id = 'headers'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!config.contains("gateway-secret"));
        saved.extra_headers[0].name = "X-Renamed-Token".into();
        let mut draft = saved.clone();
        repository.resolve_ai_request_headers(&mut draft).unwrap();
        assert_eq!(
            draft.extra_headers[0].value.as_deref(),
            Some("gateway-secret")
        );
        repository.save_ai_provider(saved.clone()).unwrap();
        let loaded = repository.get_ai_provider("headers").unwrap();
        assert_eq!(loaded.extra_headers[0].name, "X-Renamed-Token");
        assert_eq!(
            loaded.extra_headers[0].value.as_deref(),
            Some("gateway-secret")
        );
        saved.extra_headers[0].value = Some("replacement-secret".into());
        repository.save_ai_provider(saved.clone()).unwrap();
        assert_eq!(
            repository.get_ai_provider("headers").unwrap().extra_headers[0]
                .value
                .as_deref(),
            Some("replacement-secret")
        );
        saved.extra_headers[0].value = Some("bad\r\nvalue".into());
        assert!(repository.save_ai_provider(saved.clone()).is_err());
        assert_eq!(
            repository.get_ai_provider("headers").unwrap().extra_headers[0]
                .value
                .as_deref(),
            Some("replacement-secret")
        );
        saved.extra_headers.clear();
        repository.save_ai_provider(saved.clone()).unwrap();
        assert!(
            repository
                .get_secret("ai.provider.headers.headers")
                .unwrap()
                .is_none()
        );
        assert_eq!(
            repository
                .get_secret("ai.provider.headers")
                .unwrap()
                .as_deref(),
            Some("api-secret")
        );
        saved.extra_headers = loaded.extra_headers;
        repository.save_ai_provider(saved).unwrap();
        repository.delete_ai_provider("headers").unwrap();
        assert!(
            repository
                .get_secret("ai.provider.headers.headers")
                .unwrap()
                .is_none()
        );
        let _ = std::fs::remove_dir_all(directory);
    }
}
