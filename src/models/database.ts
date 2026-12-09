/** Public IPC contracts. Never add password/secretRef to returned profiles. */
export type KnownDatabaseEngine = "postgres" | "mysql" | "mariadb" | "sqlite";
// Unknown identifiers are retained for compatibility, never treated as a default engine.
export type DatabaseEngine = KnownDatabaseEngine | (string & {});
export type DatabaseEnvironment = "local" | "development" | "staging" | "production";
export type DatabaseTlsMode = "verifyFull" | "encryptedUnverified" | "disabled";
export interface DatabaseTls { mode: DatabaseTlsMode; caFile: string | null }
export type DatabaseTarget =
  | { kind: "network"; host: string; port: number; username: string; database: string; schema: string | null; tls: DatabaseTls; sshProfileId: string | null }
  | { kind: "file"; path: string };
export interface DatabaseConfig { name: string; engine: DatabaseEngine; environment: DatabaseEnvironment; target: DatabaseTarget }
export interface DatabaseProfile {
  id: string;
  revision: string;
  config: DatabaseConfig;
  hasPassword: boolean;
  unavailableReason: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface DatabaseSpace { id: string; name: string; color: string; icon: string; profileIds: string[] }
export interface SavedDatabaseQuery { id: string; spaceId: string; profileId: string; name: string; sql: string }
export interface DatabaseHistoryEntry { id: string; profileId: string; createdAt: string; outcome: DatabaseQueryOutcome; elapsedMicros: string; sql: string | null }
/** Input only: never keep in a profile, global store, diagnostic, or response. */
export type DatabasePasswordUpdate = { action: "keep" } | { action: "clear" } | { action: "replace"; value: string };
export interface SaveDatabaseProfileRequest {
  id: string | null;
  expectedRevision: string | null;
  config: DatabaseConfig;
  password: DatabasePasswordUpdate;
}
export interface SaveDatabaseProfileResult { profile: DatabaseProfile; credentialCleanupPending: boolean }
export interface OpenDatabaseSessionRequest { profileId: string; expectedRevision: string; password: string | null }
export interface TestDatabaseConnectionRequest { config: DatabaseConfig; password: string | null; profileId: string | null; expectedRevision: string | null }
export interface DatabaseConnectionTestResult { elapsedMicros: string; tlsVerified: boolean; tunneled: boolean }
export interface DatabaseCapabilities {
  engine: DatabaseEngine;
  available: boolean;
  supportsSsh: boolean;
  supportsCancel: boolean;
  supportsReadOnly: boolean;
  supportsKeysetPaging: boolean;
  supportsExplain: boolean;
  supportsExplainAnalyze: boolean;
  unavailableReason: string | null;
}
export type DatabaseCancellationSupport = "available" | "permissionRequired" | "unchecked" | "unavailable";
export interface DatabaseEngineInfo {
  capabilities: DatabaseCapabilities;
  minimumVersion: string | null;
  serverVersion: string | null;
  cancellation: DatabaseCancellationSupport;
  limitations: string[];
}
export type DatabaseTransactionState = "idle" | "open" | "failed" | "possible" | "unknown";
export type DatabaseSessionStatus = "connecting" | "ready" | "running" | "cancelling" | "invalidated" | "closed";
/** Single-use logical ownership transfer; never carries SQL or credentials. */
export interface DatabaseSessionHandoff {
 id:string;
 sourceWindow:string;
 targetWindow:string;
 session:DatabaseSession;
 expiresInSeconds:number;
}
export type DatabaseHandoffState="prepared"|"claimed"|"committed"|"expired"|"missing";
export interface DatabaseHandoffStatus { state:DatabaseHandoffState }
export interface DatabaseSession {
  id: string;
  profileId: string;
  profileRevision: string;
  generation: string;
  /** Response metadata; request authorization comes from the calling WebView. */
  ownerWindow: string;
  status: DatabaseSessionStatus;
  transactionState: DatabaseTransactionState;
  productionLocked: boolean;
}
export interface DatabaseQueryTarget { sessionId: string; sessionGeneration: string }
export interface ExecuteDatabaseQueryRequest { target: DatabaseQueryTarget; sql: string; approvalId: string | null }
export interface DatabaseQuerySubscription {
  queryId: string;
  sessionId: string;
  sessionGeneration: string;
  subscriptionGeneration: string;
  ownerWindow: string;
}
export interface DatabaseQueryControl { queryId: string; sessionGeneration: string; subscriptionGeneration: string }
export interface DatabaseBatchAck { query: DatabaseQueryControl; resultSetId: string; sequence: string }
export interface DatabaseColumnOrigin { schema: string; table: string; column: string }
export interface DatabaseColumn { name: string; typeName: string; nullable: boolean | null; origin: DatabaseColumnOrigin | null }
export type DatabaseValueKind = "text" | "binary" | "integer" | "decimal" | "boolean" | "dateTime" | "json";
export interface DatabaseBatchColumn {
  valueKind: DatabaseValueKind;
  /** Base64 packed bytes; ends are UTF-8/binary byte offsets, not JS character indexes. */
  data: string;
  ends: number[];
  /** Packed bytes, low bit first. */
  nulls: number[];
  truncated: number[];
}
export interface DatabaseBatch { rowCount: number; columns: DatabaseBatchColumn[] }
export interface DatabaseFailure { code: string; message: string }
export type DatabaseQueryOutcome = "done" | "failed" | "cancelled" | "unknown";
export type DatabaseTruncationReason = "rowLimit" | "byteLimit" | "valueLimit";
export type DatabaseQueryEventBody =
  | { kind: "queued" }
  | { kind: "started" }
  | { kind: "columns"; resultSetId: string; columns: DatabaseColumn[] }
  | { kind: "batch"; resultSetId: string; sequence: string; batch: DatabaseBatch }
  | { kind: "affected"; statementIndex: number; rowsAffected: string }
  | { kind: "message"; statementIndex: number; message: string }
  | { kind: "finished"; outcome: DatabaseQueryOutcome; rowsRead: string; elapsedMicros: string; truncation: DatabaseTruncationReason | null; transactionState: DatabaseTransactionState; failure: DatabaseFailure | null };
export interface DatabaseQueryEvent { query: DatabaseQuerySubscription; body: DatabaseQueryEventBody }

export function knownDatabaseEngine(engine: DatabaseEngine): KnownDatabaseEngine | null {
  switch (engine) {
    case "postgres": return "postgres";
    case "mysql": return "mysql";
    case "mariadb": return "mariadb";
    case "sqlite": return "sqlite";
    default: return null;
  }
}

export type DatabaseUnlockScope = {kind:"once"} | {kind:"timed"; seconds:number} | {kind:"current"};
export type DatabaseSqlRisk = "missingWhere" | "destructiveDdl" | "unknownStatement" | "multipleStatements" | "writeTransaction" | "executesAnalysis";
export interface DatabaseProductionApproval {
  approvalId:string; target:DatabaseQueryTarget; profileId:string; profileRevision:string; config:DatabaseConfig;
  sql:string; statementCount:number; risks:DatabaseSqlRisk[]; expiresInSeconds:number; unlockRequired:boolean; context:DatabaseExecutionContext;
}
export interface DatabaseProductionStatus {production:boolean; locked:boolean; remainingSeconds:number|null; writeTransaction:boolean; auditIncomplete:boolean; context:DatabaseExecutionContext}
export interface PrepareDatabaseApprovalRequest {target:DatabaseQueryTarget; sql:string}
export interface ConfirmDatabaseApprovalRequest {target:DatabaseQueryTarget; approvalId:string; connectionName:string; scope:DatabaseUnlockScope}
export interface DatabaseRollbackCloseResult {rollbackConfirmed:boolean; auditIncomplete:boolean}
export interface DatabaseExecutionContext {database:string; currentUser:string; currentSchema:string|null; searchPath:string}

export interface DatabaseBudgetUsage {usedBytes:number;limitBytes:number}
export interface DatabaseQueryDiagnostics {queryId:string;sessionId:string;pendingBatches:number;pendingBytes:number}
export interface DatabaseMetadataDiagnostics {sessionId:string;pendingDescriptions:number;pendingBytes:number}
export interface DatabaseDiagnostics {applicationInFlight:DatabaseBudgetUsage;applicationConstruction:DatabaseBudgetUsage;maxFrameBytes:number;ownerSessionCount:number;ownerActiveQueries:number;applicationConnectionTests:number;queries:DatabaseQueryDiagnostics[];metadata:DatabaseMetadataDiagnostics[]}

/** Metadata-only local library indexes; SQL is fetched only on explicit open. */
export interface DatabaseLibraryRequest { profileId:string|null; spaceId:string|null; search:string; cursor:string|null; limit:number }
export interface DatabaseLibraryPage<T> { items:T[]; nextCursor:string|null }
export interface SavedDatabaseQuerySummary { id:string; spaceId:string; profileId:string; name:string }
export interface DatabaseHistorySummary { id:string; profileId:string; createdAt:string; outcome:DatabaseQueryOutcome; elapsedMicros:string; hasSql:boolean }

export type DatabaseExportFormat = "csv" | "jsonl";
/** Called only by the frontend after it fills a backend staging file. */
export type DatabaseExportPhase = "loading" | "writing" | "done" | "cancelled" | "failed";

/** Explicit full-result export; the backend re-runs one read-only statement. */
export interface StartDatabaseExportRequest {
  target: DatabaseQueryTarget;
  sql: string;
  format: DatabaseExportFormat;
  path: string;
  overwrite: boolean;
}
export interface DatabaseExportJob {
  id: string;
  rows: string;
  bytes: string;
  done: boolean;
  cancelled: boolean;
  message: string | null;
}
