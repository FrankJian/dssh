import { Channel } from "@tauri-apps/api/core";
import { invokeCommand } from "./tauri.ts";
import type { DatabaseProfile, DatabaseSession, DatabaseQueryTarget, SaveDatabaseProfileRequest, SaveDatabaseProfileResult, TestDatabaseConnectionRequest, DatabaseConnectionTestResult, OpenDatabaseSessionRequest } from "../models/database.ts";

export const listDatabaseProfiles = () => invokeCommand<DatabaseProfile[]>("database_list_profiles");
export const saveDatabaseProfile = (request: SaveDatabaseProfileRequest) => invokeCommand<SaveDatabaseProfileResult>("database_save_profile", { request });
export const deleteDatabaseProfile = (id: string, expectedRevision: string) => invokeCommand<boolean>("database_delete_profile", { id, expectedRevision });
export const retryDatabaseCredentialCleanup = () => invokeCommand<boolean>("database_retry_credential_cleanup");
export const testDatabaseConnection = (request: TestDatabaseConnectionRequest) => invokeCommand<DatabaseConnectionTestResult>("database_test_connection", { request });
export const openDatabaseSession = (request: OpenDatabaseSessionRequest) => invokeCommand<DatabaseSession>("database_open_session", { request });
export const listDatabaseSessions = () => invokeCommand<DatabaseSession[]>("database_list_sessions");
export const getDatabaseSession = (target: DatabaseQueryTarget) => invokeCommand<DatabaseSession>("database_get_session", { target });
export const closeDatabaseSession = (target: DatabaseQueryTarget) => invokeCommand<void>("database_close_session", { target });

export async function executeDatabaseQuery(request: import("../models/database.ts").ExecuteDatabaseQueryRequest, onEvent: (event: import("../models/database.ts").DatabaseQueryEvent) => void) {
  const events = new Channel<import("../models/database.ts").DatabaseQueryEvent>(onEvent);
  return invokeCommand<import("../models/database.ts").DatabaseQuerySubscription>("database_execute_query", { request, events });
}
// Callers may pass a full subscription. Rust rejects response-only fields,
// including ownerWindow, because ownership comes from the invoking WebView.
function queryControl({ queryId, sessionGeneration, subscriptionGeneration }: import("../models/database.ts").DatabaseQueryControl) {
  return { queryId, sessionGeneration, subscriptionGeneration };
}

// ACKs are cumulative. Concurrent WebView2 invocations can arrive out of order,
// causing a later ACK to release the credit for an earlier one before it arrives.
const pendingAcks = new Map<string, Promise<void>>();
export function acknowledgeDatabaseBatch(ack: import("../models/database.ts").DatabaseBatchAck) {
  const query = queryControl(ack.query);
  const key = JSON.stringify(query);
  const payload = { query, resultSetId: ack.resultSetId, sequence: ack.sequence };
  const send = () => invokeCommand<void>("database_acknowledge_batch", { ack: payload });
  const previous = pendingAcks.get(key);
  const current = previous ? previous.then(send) : send();
  pendingAcks.set(key, current);
  return current.finally(() => {
    if (pendingAcks.get(key) === current) pendingAcks.delete(key);
  });
}
export const cancelDatabaseQuery = (query: import("../models/database.ts").DatabaseQueryControl) =>
  invokeCommand<boolean>("database_cancel_query", { query: queryControl(query) });
export const rollbackAndCloseDatabaseSession = (target: import("../models/database.ts").DatabaseQueryTarget) => invokeCommand<import("../models/database.ts").DatabaseRollbackCloseResult>("database_rollback_and_close", {target});

export const getDatabaseDiagnostics = () => invokeCommand<import("../models/database.ts").DatabaseDiagnostics>("database_diagnostics");

export const listDatabaseCapabilities = () => invokeCommand<import("../models/database.ts").DatabaseEngineInfo[]>("database_list_capabilities");
export const getDatabaseCapabilities = (target: DatabaseQueryTarget) => invokeCommand<import("../models/database.ts").DatabaseEngineInfo>("database_get_capabilities", { target });

export const listSavedDatabaseQueries=(request:import('../models/database.ts').DatabaseLibraryRequest)=>invokeCommand<import('../models/database.ts').DatabaseLibraryPage<import('../models/database.ts').SavedDatabaseQuerySummary>>('database_list_saved_queries',{request});
export const getSavedDatabaseQuery=(id:string)=>invokeCommand<import('../models/database.ts').SavedDatabaseQuery>('database_get_saved_query',{id});
export const saveDatabaseQuery=(query:import('../models/database.ts').SavedDatabaseQuery)=>invokeCommand<void>('database_save_query',{query});
export const deleteSavedDatabaseQuery=(id:string)=>invokeCommand<void>('database_delete_saved_query',{id});
export const listDatabaseHistory=(request:import('../models/database.ts').DatabaseLibraryRequest)=>invokeCommand<import('../models/database.ts').DatabaseLibraryPage<import('../models/database.ts').DatabaseHistorySummary>>('database_list_history',{request});
export const getDatabaseHistoryEntry=(id:string)=>invokeCommand<import('../models/database.ts').DatabaseHistoryEntry>('database_get_history_entry',{id});
export const clearDatabaseHistory=()=>invokeCommand<void>('database_clear_history');
export const getDatabaseSqlHistoryEnabled=()=>invokeCommand<boolean>('database_get_sql_history_enabled');
export const setDatabaseSqlHistoryEnabled=(enabled:boolean)=>invokeCommand<void>('database_set_sql_history_enabled',{enabled});

export async function getDatabaseCatalog(request:import('../models/databaseCatalog.ts').DatabaseCatalogRequest){
 const {parseDatabaseCatalogPage}=await import('../database/catalogContract.ts');
 return parseDatabaseCatalogPage(await invokeCommand<unknown>('database_catalog',{request}));
}

export async function browseDatabaseTable(request:import('../models/databaseBrowse.ts').DatabaseBrowseRequest,browseId?:string){
 const {parseDatabaseBrowseRequest,parseDatabaseBrowsePage}=await import('../database/browseContract.ts');
 return parseDatabaseBrowsePage(await invokeCommand<unknown>('database_browse',{request:parseDatabaseBrowseRequest(request),browseId:browseId??null}));
}
export const cancelDatabaseBrowse=(sessionId:string,browseId:string)=>invokeCommand<boolean>('database_cancel_browse',{sessionId,browseId});
export const getDatabaseBrowseState=(profileId:string)=>invokeCommand<import('../models/databaseBrowse.ts').DatabaseBrowseTarget|null>('database_browse_state',{profileId});
export const saveDatabaseBrowseState=(profileId:string,schema:string|null,table:string)=>invokeCommand<void>('database_save_browse_state',{profileId,schema,table});

// Export tasks are keyed by an opaque ID and scoped to the calling WebView.
export const beginDatabaseExport=(path:string,overwrite:boolean)=>invokeCommand<string>('database_export_begin',{path,overwrite});
export const appendDatabaseExport=(exportId:string,data:string)=>invokeCommand<number>('database_export_append',{exportId,data});
export const finishDatabaseExport=(exportId:string)=>invokeCommand<number>('database_export_finish',{exportId});
export const commitDatabaseExport=(exportId:string)=>invokeCommand<number>('database_export_commit',{exportId});
export const cancelDatabaseExport=(exportId:string)=>invokeCommand<boolean>('database_export_cancel',{exportId});
export const startFullDatabaseExport=(request:import('../models/database.ts').StartDatabaseExportRequest)=>invokeCommand<import('../models/database.ts').DatabaseExportJob>('database_export_start_full',{request});
export const getFullDatabaseExportStatus=(exportId:string)=>invokeCommand<import('../models/database.ts').DatabaseExportJob>('database_export_status',{exportId});
export const cancelFullDatabaseExport=(exportId:string)=>invokeCommand<boolean>('database_export_cancel_full',{exportId});

export const prepareDatabaseHandoff=(target:import('../models/database.ts').DatabaseQueryTarget,snapshot:string)=>invokeCommand<import('../models/database.ts').DatabaseSessionHandoff>('database_handoff_prepare',{target,snapshot});
export const claimDatabaseHandoff=(handoffId:string)=>invokeCommand<import('../models/database.ts').DatabaseSessionHandoff>('database_handoff_claim',{handoffId});
export const commitDatabaseHandoff=(handoffId:string)=>invokeCommand<import('../models/database.ts').DatabaseSession>('database_handoff_commit',{handoffId});
export const abortDatabaseHandoff=(handoffId:string)=>invokeCommand<void>('database_handoff_abort',{handoffId});
export const getDatabaseHandoffStatus=(handoffId:string)=>invokeCommand<import('../models/database.ts').DatabaseHandoffStatus>('database_handoff_status',{handoffId});

export const getDatabaseHandoffSnapshot=(handoffId:string)=>invokeCommand<string>('database_handoff_snapshot',{handoffId});

export const prepareDatabaseGridEdit=(request:import('../models/databaseEdit').GridEditRequest)=>invokeCommand<string>('database_prepare_grid_edit',{request});
export async function executeDatabaseGridEdit(request:import('../models/databaseEdit').GridEditRequest,onEvent:(event:import('../models/database').DatabaseQueryEvent)=>void){
 const events=new Channel<import('../models/database').DatabaseQueryEvent>(onEvent);
 return invokeCommand<import('../models/database').DatabaseQuerySubscription>('database_execute_grid_edit',{request,events});
}

export const getDatabaseExecutionContext=(target:DatabaseQueryTarget)=>invokeCommand<import("../models/database").DatabaseExecutionContext>("database_execution_context",{target});
