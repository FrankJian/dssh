//! Public database IPC contracts. Credentials are write-only and never part of a profile.
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

/// Preserve an engine identifier from a newer application without treating it as supported.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(transparent)]
pub struct DatabaseEngine(pub String);

impl DatabaseEngine {
    pub fn known(&self) -> Option<KnownDatabaseEngine> {
        match self.0.as_str() {
            "postgres" => Some(KnownDatabaseEngine::Postgres),
            "mysql" => Some(KnownDatabaseEngine::Mysql),
            "mariadb" => Some(KnownDatabaseEngine::Mariadb),
            "sqlite" => Some(KnownDatabaseEngine::Sqlite),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KnownDatabaseEngine {
    Postgres,
    Mysql,
    Mariadb,
    Sqlite,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseEnvironment {
    #[default]
    Local,
    Development,
    Staging,
    Production,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseTlsMode {
    #[default]
    VerifyFull,
    EncryptedUnverified,
    Disabled,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseTls {
    pub mode: DatabaseTlsMode,
    pub ca_file: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum DatabaseTarget {
    Network {
        host: String,
        port: u16,
        username: String,
        database: String,
        schema: Option<String>,
        tls: DatabaseTls,
        ssh_profile_id: Option<String>,
    },
    File {
        path: String,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseConfig {
    pub name: String,
    pub engine: DatabaseEngine,
    pub environment: DatabaseEnvironment,
    pub target: DatabaseTarget,
}

impl DatabaseConfig {
    pub fn validate(&self) -> crate::error::AppResult<()> {
        let invalid = || {
            crate::error::AppError::new(
                "database_invalid_config",
                "数据库配置无效或包含不适用字段。",
            )
        };
        if self.name.trim().is_empty()
            || self.name.len() > 256
            || self.name.chars().any(char::is_control)
        {
            return Err(invalid());
        }
        match (&self.target, self.engine.known()) {
            (DatabaseTarget::File { path }, Some(KnownDatabaseEngine::Sqlite)) => {
                if path.len() > 4096
                    || !std::path::Path::new(path).is_absolute()
                    || path.contains('\0')
                {
                    return Err(invalid());
                }
            }
            (
                DatabaseTarget::Network {
                    host,
                    port,
                    username,
                    database,
                    schema,
                    tls,
                    ssh_profile_id,
                },
                Some(
                    KnownDatabaseEngine::Postgres
                    | KnownDatabaseEngine::Mysql
                    | KnownDatabaseEngine::Mariadb,
                ),
            ) => {
                if host.is_empty()
                    || host.len() > 253
                    || *port == 0
                    || host
                        .chars()
                        .any(|c| c.is_whitespace() || "/\\@?#[]".contains(c))
                    || (host.contains(':') && host.parse::<std::net::Ipv6Addr>().is_err())
                    || host.starts_with('-')
                    || username.is_empty()
                    || database.is_empty()
                {
                    return Err(invalid());
                }
                for value in [
                    Some(username),
                    Some(database),
                    schema.as_ref(),
                    tls.ca_file.as_ref(),
                    ssh_profile_id.as_ref(),
                ]
                .into_iter()
                .flatten()
                {
                    if value.len() > 4096 || value.chars().any(char::is_control) {
                        return Err(invalid());
                    }
                }
                if ssh_profile_id
                    .as_ref()
                    .is_some_and(|id| id.is_empty() || id.starts_with("jms:"))
                {
                    return Err(invalid());
                }
                if tls.mode != DatabaseTlsMode::VerifyFull && tls.ca_file.is_some() {
                    return Err(invalid());
                }
            }
            _ => return Err(invalid()),
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseSpace {
    pub id: String,
    pub name: String,
    pub color: String,
    pub icon: String,
    pub profile_ids: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedDatabaseQuery {
    pub id: String,
    pub space_id: String,
    pub profile_id: String,
    pub name: String,
    pub sql: String,
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseHistoryEntry {
    pub id: String,
    pub profile_id: String,
    pub created_at: String,
    pub outcome: DatabaseQueryOutcome,
    pub elapsed_micros: String,
    pub sql: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseProfile {
    pub id: String,
    /// Opaque revision, never a JavaScript number or user-supplied timestamp.
    pub revision: String,
    pub config: DatabaseConfig,
    pub has_password: bool,
    pub unavailable_reason: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Intentionally neither Serialize, Debug nor Clone.
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum DatabasePasswordUpdate {
    Keep {},
    Clear {},
    Replace { value: Zeroizing<String> },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveDatabaseProfileRequest {
    pub id: Option<String>,
    pub expected_revision: Option<String>,
    pub config: DatabaseConfig,
    pub password: DatabasePasswordUpdate,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDatabaseProfileResult {
    pub profile: DatabaseProfile,
    pub credential_cleanup_pending: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenDatabaseSessionRequest {
    pub profile_id: String,
    pub expected_revision: String,
    pub password: Option<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TestDatabaseConnectionRequest {
    pub config: DatabaseConfig,
    pub password: Option<Zeroizing<String>>,
    pub profile_id: Option<String>,
    pub expected_revision: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseConnectionTestResult {
    pub elapsed_micros: String,
    pub tls_verified: bool,
    pub tunneled: bool,
}

/// Explicit user-triggered full export. The SQL is re-executed on a dedicated
/// read-only connection; it is never reused from the interactive transaction.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseExportFormat {
    Csv,
    Jsonl,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartDatabaseExportRequest {
    pub target: DatabaseQueryTarget,
    pub sql: String,
    pub format: DatabaseExportFormat,
    pub path: String,
    pub overwrite: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseExportJob {
    pub id: String,
    pub rows: String,
    pub bytes: String,
    pub done: bool,
    pub cancelled: bool,
    pub message: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseCapabilities {
    pub engine: DatabaseEngine,
    pub available: bool,
    pub supports_ssh: bool,
    pub supports_cancel: bool,
    pub supports_read_only: bool,
    pub supports_keyset_paging: bool,
    pub supports_explain: bool,
    pub supports_explain_analyze: bool,
    pub unavailable_reason: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseCancellationSupport {
    Available,
    PermissionRequired,
    Unchecked,
    Unavailable,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseEngineInfo {
    pub capabilities: DatabaseCapabilities,
    pub minimum_version: Option<String>,
    pub server_version: Option<String>,
    pub cancellation: DatabaseCancellationSupport,
    pub limitations: Vec<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseTransactionState {
    Idle,
    Open,
    Failed,
    Possible,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseSessionStatus {
    Connecting,
    Ready,
    Running,
    Cancelling,
    Invalidated,
    Closed,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseSession {
    pub id: String,
    pub profile_id: String,
    pub profile_revision: String,
    pub generation: String,
    /// Response metadata only. Commands derive the owner from the invoking WebView.
    pub owner_window: String,
    pub status: DatabaseSessionStatus,
    pub transaction_state: DatabaseTransactionState,
    pub production_locked: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseQueryTarget {
    pub session_id: String,
    pub session_generation: String,
}

/// Contains SQL and therefore deliberately has no Debug/Serialize implementation.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecuteDatabaseQueryRequest {
    pub target: DatabaseQueryTarget,
    pub sql: String,
    pub approval_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseQuerySubscription {
    pub query_id: String,
    pub session_id: String,
    pub session_generation: String,
    pub subscription_generation: String,
    pub owner_window: String,
}

/// No owner field: it is validated against the caller, not accepted from JavaScript.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseQueryControl {
    pub query_id: String,
    pub session_generation: String,
    pub subscription_generation: String,
}

/// A prepared, single-use ownership transfer for an idle database session.
/// The token is bound to the source webview, session generation and current
/// profile revision; it never carries SQL, credentials or authorizations.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseSessionHandoff {
    pub id: String,
    pub source_window: String,
    pub target_window: String,
    pub session: DatabaseSession,
    pub expires_in_seconds: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseHandoffState {
    Prepared,
    Claimed,
    Committed,
    Expired,
    Missing,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseHandoffStatus {
    pub state: DatabaseHandoffState,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseBatchAck {
    pub query: DatabaseQueryControl,
    pub result_set_id: String,
    /// Decimal sequence string keeps all u64 positions exact across IPC.
    pub sequence: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseColumnOrigin {
    pub schema: String,
    pub table: String,
    pub column: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseColumn {
    pub name: String,
    pub type_name: String,
    pub nullable: Option<bool>,
    pub origin: Option<DatabaseColumnOrigin>,
}

/// Cells are formatted losslessly by the driver. No floats travel over the wire.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseValueKind {
    Text,
    Binary,
    Integer,
    Decimal,
    Boolean,
    DateTime,
    Json,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseBatchColumn {
    pub value_kind: DatabaseValueKind,
    /// Base64 of the packed byte buffer, including binary values without UTF-8 conversion.
    pub data: String,
    /// Each cell's exclusive end offset, in bytes; NULL/empty cells may repeat an end.
    pub ends: Vec<u32>,
    /// Packed bytes, low bit first. NULL is distinct from an empty cell.
    pub nulls: Vec<u8>,
    pub truncated: Vec<u8>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseBatch {
    pub row_count: u32,
    pub columns: Vec<DatabaseBatchColumn>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseFailure {
    pub code: String,
    /// Sanitized user-facing text. Never raw SQL, connection strings or driver errors.
    pub message: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseQueryOutcome {
    Done,
    Failed,
    Cancelled,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseTruncationReason {
    RowLimit,
    ByteLimit,
    ValueLimit,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum DatabaseQueryEventBody {
    Queued {},
    Started {},
    Columns {
        result_set_id: String,
        columns: Vec<DatabaseColumn>,
    },
    Batch {
        result_set_id: String,
        sequence: String,
        batch: DatabaseBatch,
    },
    Affected {
        statement_index: u32,
        rows_affected: String,
    },
    Message {
        statement_index: u32,
        message: String,
    },
    Finished {
        outcome: DatabaseQueryOutcome,
        rows_read: String,
        elapsed_micros: String,
        truncation: Option<DatabaseTruncationReason>,
        transaction_state: DatabaseTransactionState,
        failure: Option<DatabaseFailure>,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseQueryEvent {
    pub query: DatabaseQuerySubscription,
    pub body: DatabaseQueryEventBody,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseBudgetUsage {
    pub used_bytes: u32,
    pub limit_bytes: u32,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseQueryDiagnostics {
    pub query_id: String,
    pub session_id: String,
    pub pending_batches: u32,
    pub pending_bytes: u32,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseMetadataDiagnostics {
    pub session_id: String,
    pub pending_descriptions: u32,
    pub pending_bytes: u32,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseDiagnostics {
    pub application_in_flight: DatabaseBudgetUsage,
    pub application_construction: DatabaseBudgetUsage,
    pub max_frame_bytes: u32,
    pub owner_session_count: u32,
    pub owner_active_queries: u32,
    pub application_connection_tests: u32,
    pub queries: Vec<DatabaseQueryDiagnostics>,
    pub metadata: Vec<DatabaseMetadataDiagnostics>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn diagnostic_golden_is_exact_and_rejects_sql_fields() {
        let value: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/database-diagnostics.json"
        ))
        .unwrap();
        let typed: DatabaseDiagnostics = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(typed).unwrap(), value);
        let mut forged = value;
        forged["queries"][0]["sql"] = serde_json::json!("must not be a diagnostic field");
        assert!(serde_json::from_value::<DatabaseDiagnostics>(forged).is_err());
    }
    #[derive(Deserialize, Serialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct ContractFixture {
        profile: DatabaseProfile,
        capabilities: DatabaseCapabilities,
        session: DatabaseSession,
        events: Vec<DatabaseQueryEvent>,
        ack: DatabaseBatchAck,
    }

    #[test]
    fn typescript_golden_round_trips_without_casing_or_precision_loss() {
        let fixture = include_str!("../../../tests/fixtures/database-contract.json");
        let expected: Value = serde_json::from_str(fixture).unwrap();
        let typed: ContractFixture = serde_json::from_str(fixture).unwrap();
        assert_eq!(serde_json::to_value(&typed).unwrap(), expected);
        let mut profile = typed.profile;
        profile.config.engine = DatabaseEngine("future-engine".into());
        let decoded: DatabaseProfile =
            serde_json::from_value(serde_json::to_value(&profile).unwrap()).unwrap();
        assert_eq!(decoded.config.engine.0, "future-engine");
        assert_eq!(decoded.config.engine.known(), None);
    }

    #[test]
    fn password_input_is_strict_and_not_part_of_public_profiles() {
        let password: DatabasePasswordUpdate = serde_json::from_value(json!({
            "action": "replace", "value": "synthetic-input"
        }))
        .unwrap();
        assert!(matches!(password, DatabasePasswordUpdate::Replace { .. }));
        assert!(
            serde_json::from_value::<DatabasePasswordUpdate>(json!({
                "action": "keep", "value": "unexpected"
            }))
            .is_err()
        );
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/database-contract.json"
        ))
        .unwrap();
        for key in ["password", "secretRef", "privateKey"] {
            let mut profile = fixture["profile"].clone();
            profile[key] = json!("unexpected");
            assert!(serde_json::from_value::<DatabaseProfile>(profile).is_err());
        }
    }

    #[test]
    fn owner_cannot_be_supplied_in_control_requests() {
        let control = json!({
            "queryId": "query-1", "sessionGeneration": "1", "subscriptionGeneration": "1"
        });
        assert!(serde_json::from_value::<DatabaseQueryControl>(control.clone()).is_ok());
        let mut forged = control;
        forged["ownerWindow"] = json!("another-window");
        assert!(serde_json::from_value::<DatabaseQueryControl>(forged).is_err());
    }

    #[test]
    fn unknown_engine_is_not_silently_mapped_to_postgres() {
        for (id, engine) in [
            ("postgres", KnownDatabaseEngine::Postgres),
            ("mysql", KnownDatabaseEngine::Mysql),
            ("mariadb", KnownDatabaseEngine::Mariadb),
            ("sqlite", KnownDatabaseEngine::Sqlite),
        ] {
            assert_eq!(DatabaseEngine(id.into()).known(), Some(engine));
        }
        assert!(DatabaseEngine("Postgres".into()).known().is_none());
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum DatabaseUnlockScope {
    Once {},
    Timed { seconds: u32 },
    Current {},
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseSqlRisk {
    MissingWhere,
    DestructiveDdl,
    UnknownStatement,
    MultipleStatements,
    WriteTransaction,
    ExecutesAnalysis,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseProductionApproval {
    pub approval_id: String,
    pub target: DatabaseQueryTarget,
    pub profile_id: String,
    pub profile_revision: String,
    pub config: DatabaseConfig,
    pub sql: String,
    pub statement_count: u32,
    pub risks: Vec<DatabaseSqlRisk>,
    pub expires_in_seconds: u32,
    pub unlock_required: bool,
    pub context: DatabaseExecutionContext,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseProductionStatus {
    pub production: bool,
    pub locked: bool,
    pub remaining_seconds: Option<u32>,
    pub write_transaction: bool,
    pub audit_incomplete: bool,
    pub context: DatabaseExecutionContext,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PrepareDatabaseApprovalRequest {
    pub target: DatabaseQueryTarget,
    pub sql: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfirmDatabaseApprovalRequest {
    pub target: DatabaseQueryTarget,
    pub approval_id: String,
    pub connection_name: String,
    pub scope: DatabaseUnlockScope,
}

#[cfg(test)]
mod production_contract_tests {
    use super::*;
    #[derive(Deserialize)]
    struct Fixture {
        approval: DatabaseProductionApproval,
        status: DatabaseProductionStatus,
        confirmation: ConfirmDatabaseApprovalRequest,
        scopes: Vec<DatabaseUnlockScope>,
    }
    #[test]
    fn shared_production_contract_and_strict_caller_inputs() {
        let golden: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/database-production-contract.json"
        ))
        .unwrap();
        let fixture: Fixture = serde_json::from_value(golden.clone()).unwrap();
        assert_eq!(
            serde_json::to_value(fixture.approval).unwrap(),
            golden["approval"]
        );
        assert_eq!(
            serde_json::to_value(fixture.status).unwrap(),
            golden["status"]
        );
        assert_eq!(
            serde_json::to_value(fixture.scopes).unwrap(),
            golden["scopes"]
        );
        assert_eq!(fixture.confirmation.connection_name, "Synthetic");
        let mut forged = golden["confirmation"].clone();
        forged["ownerWindow"] = serde_json::json!("other");
        assert!(serde_json::from_value::<ConfirmDatabaseApprovalRequest>(forged).is_err());
        assert!(
            serde_json::from_value::<DatabaseUnlockScope>(
                serde_json::json!({"kind":"timed","seconds":-1})
            )
            .is_err()
        );
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseRollbackCloseResult {
    pub rollback_confirmed: bool,
    pub audit_incomplete: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseExecutionContext {
    pub database: String,
    pub current_user: String,
    pub current_schema: Option<String>,
    pub search_path: String,
}

#[cfg(test)]
mod capability_contract_tests {
    use super::*;
    #[test]
    fn engine_capability_golden_is_strict_and_contains_no_target_or_credentials() {
        let expected: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/database-capabilities.json"
        ))
        .unwrap();
        let values: Vec<DatabaseEngineInfo> = serde_json::from_value(expected.clone()).unwrap();
        assert_eq!(serde_json::to_value(&values).unwrap(), expected);
        assert_eq!(crate::database::capabilities::catalog(), values[..4]);
        assert_eq!(
            crate::database::capabilities::info(DatabaseEngine("future-engine".into())),
            values[4]
        );
        for key in ["password", "secretRef", "ownerWindow", "target", "sql"] {
            let mut forged = expected[0].clone();
            forged[key] = serde_json::json!("forged");
            assert!(serde_json::from_value::<DatabaseEngineInfo>(forged).is_err());
        }
    }
}

/// Local library indexes never contain SQL or values. Bodies require an explicit read.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseLibraryRequest {
    pub profile_id: Option<String>,
    pub space_id: Option<String>,
    pub search: String,
    pub cursor: Option<String>,
    pub limit: u16,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseLibraryPage<T> {
    pub items: Vec<T>,
    pub next_cursor: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedDatabaseQuerySummary {
    pub id: String,
    pub space_id: String,
    pub profile_id: String,
    pub name: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseHistorySummary {
    pub id: String,
    pub profile_id: String,
    pub created_at: String,
    pub outcome: DatabaseQueryOutcome,
    pub elapsed_micros: String,
    pub has_sql: bool,
}
