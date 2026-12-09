import type { DatabaseProfile, DatabaseCapabilities, DatabaseSession, DatabaseQueryEvent, DatabaseBatchAck, DatabaseQuerySubscription } from "../models/database.ts";

const query = {
  queryId: "query-synthetic-1", sessionId: "session-synthetic-1", sessionGeneration: "9007199254740993",
  subscriptionGeneration: "2", ownerWindow: "main",
} satisfies DatabaseQuerySubscription;

/** Typed source of the shared Rust/TS ABI golden. Contains synthetic public data only. */
export const databaseContractFixture = {
  profile: {
    id: "profile-synthetic-1", revision: "9007199254740993",
    config: { name: "Synthetic", engine: "postgres", environment: "production", target: {
      kind: "network", host: "database.example.test", port: 5432, username: "synthetic",
      database: "fixture", schema: "public", tls: { mode: "verifyFull", caFile: null }, sshProfileId: "ssh-synthetic-1",
    } },
    hasPassword: false, unavailableReason: null, createdAt: "2026-12-07T00:00:00Z", updatedAt: "2026-12-07T00:00:00Z",
  } satisfies DatabaseProfile,
  capabilities: {
    engine: "postgres", available: true, supportsSsh: true, supportsCancel: true, supportsReadOnly: true,
    supportsKeysetPaging: true, supportsExplain: true, supportsExplainAnalyze: true, unavailableReason: null,
  } satisfies DatabaseCapabilities,
  session: {
    id: query.sessionId, profileId: "profile-synthetic-1", profileRevision: "9007199254740993",
    generation: query.sessionGeneration, ownerWindow: "main", status: "ready", transactionState: "idle", productionLocked: true,
  } satisfies DatabaseSession,
  events: [
    { query, body: { kind: "queued" } },
    { query, body: { kind: "started" } },
    { query, body: { kind: "columns", resultSetId: "1", columns: [
      { name: "id", typeName: "int8", nullable: true, origin: { schema: "public", table: "fixture", column: "id" } },
    ] } },
    { query, body: { kind: "batch", resultSetId: "1", sequence: "9007199254740993", batch: {
      rowCount: 3, columns: [{ valueKind: "integer", data: "OTAwNzE5OTI1NDc0MDk5Mw==", ends: [16, 16, 16], nulls: [2], truncated: [0] }],
    } } },
    { query, body: { kind: "affected", statementIndex: 1, rowsAffected: "9007199254740993" } },
    { query, body: { kind: "message", statementIndex: 1, message: "合成消息" } },
    { query, body: { kind: "finished", outcome: "done", rowsRead: "3", elapsedMicros: "123456",
      truncation: null, transactionState: "idle", failure: null } },
    { query, body: { kind: "finished", outcome: "unknown", rowsRead: "0", elapsedMicros: "123456",
      truncation: "byteLimit", transactionState: "unknown", failure: { code: "database_connection_lost", message: "连接已断开，执行结果未知。" } } },
  ] satisfies DatabaseQueryEvent[],
  ack: { query: { queryId: query.queryId, sessionGeneration: query.sessionGeneration, subscriptionGeneration: "2" }, resultSetId: "1", sequence: "9007199254740993" } satisfies DatabaseBatchAck,
};
