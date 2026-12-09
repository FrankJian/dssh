use crate::{
    app::AppState,
    error::{AppError, AppResult},
    models::database::*,
};
use tauri::{State, Webview};

fn unlocked(caller: &Webview, state: &AppState) -> AppResult<()> {
    crate::browser::trusted(caller)?;
    if state.app_lock.status()?.locked {
        return Err(AppError::new("app_locked", "应用已锁定，请先解锁。"));
    }
    Ok(())
}

#[tauri::command]
pub async fn database_list_profiles(
    caller: Webview,
    state: State<'_, AppState>,
) -> AppResult<Vec<DatabaseProfile>> {
    unlocked(&caller, &state)?;
    let profiles = state.database.profiles.clone();
    super::blocking(move || profiles.list()).await
}
#[tauri::command]
pub async fn database_save_profile(
    caller: Webview,
    state: State<'_, AppState>,
    request: SaveDatabaseProfileRequest,
) -> AppResult<SaveDatabaseProfileResult> {
    unlocked(&caller, &state)?;
    let profiles = state.database.profiles.clone();
    let result = super::blocking(move || profiles.save(request)).await?;
    state.database.invalidate_profile(&result.profile.id);
    Ok(result)
}
#[tauri::command]
pub async fn database_delete_profile(
    caller: Webview,
    state: State<'_, AppState>,
    id: String,
    expected_revision: String,
) -> AppResult<bool> {
    unlocked(&caller, &state)?;
    let profiles = state.database.profiles.clone();
    let profile_id = id.clone();
    let pending = super::blocking(move || profiles.delete(&id, &expected_revision)).await?;
    state.database.invalidate_profile(&profile_id);
    Ok(pending)
}
#[tauri::command]
pub async fn database_retry_credential_cleanup(
    caller: Webview,
    state: State<'_, AppState>,
) -> AppResult<bool> {
    unlocked(&caller, &state)?;
    let profiles = state.database.profiles.clone();
    super::blocking(move || profiles.retry_cleanup()).await
}
#[tauri::command]
pub async fn database_list_spaces(
    caller: Webview,
    state: State<'_, AppState>,
) -> AppResult<Vec<DatabaseSpace>> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.list_database_spaces()).await
}
#[tauri::command]
pub async fn database_save_space(
    caller: Webview,
    state: State<'_, AppState>,
    space: DatabaseSpace,
    position: u32,
) -> AppResult<()> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.save_database_space(&space, position)).await
}
#[tauri::command]
pub async fn database_delete_space(
    caller: Webview,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<()> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.delete_database_space(&id)).await
}
#[tauri::command]
pub async fn database_test_connection(
    caller: Webview,
    state: State<'_, AppState>,
    request: TestDatabaseConnectionRequest,
) -> AppResult<DatabaseConnectionTestResult> {
    unlocked(&caller, &state)?;
    state.database.test(request).await
}
#[tauri::command]
pub async fn database_open_session(
    caller: Webview,
    state: State<'_, AppState>,
    request: OpenDatabaseSessionRequest,
) -> AppResult<DatabaseSession> {
    unlocked(&caller, &state)?;
    state.database.open(caller.label(), request).await
}
#[tauri::command]
pub fn database_list_sessions(
    caller: Webview,
    state: State<'_, AppState>,
) -> AppResult<Vec<DatabaseSession>> {
    unlocked(&caller, &state)?;
    state.database.list(caller.label())
}
#[tauri::command]
pub fn database_get_session(
    caller: Webview,
    state: State<'_, AppState>,
    target: DatabaseQueryTarget,
) -> AppResult<DatabaseSession> {
    unlocked(&caller, &state)?;
    state.database.get(caller.label(), &target)
}
#[tauri::command]
pub fn database_close_session(
    caller: Webview,
    state: State<'_, AppState>,
    target: DatabaseQueryTarget,
) -> AppResult<()> {
    crate::browser::trusted(&caller)?;
    state.database.close(caller.label(), &target)
}

#[tauri::command]
pub async fn database_execute_query(
    caller: Webview,
    state: State<'_, AppState>,
    request: ExecuteDatabaseQueryRequest,
    events: tauri::ipc::Channel<DatabaseQueryEvent>,
) -> AppResult<DatabaseQuerySubscription> {
    unlocked(&caller, &state)?;
    state
        .database
        .execute(
            caller.label().to_owned(),
            request,
            std::sync::Arc::new(move |event| {
                events
                    .send(event)
                    .map_err(|_| AppError::new("database_consumer_gone", "结果页面已关闭。"))
            }),
        )
        .await
}
#[tauri::command]
pub fn database_acknowledge_batch(
    caller: Webview,
    state: State<'_, AppState>,
    ack: DatabaseBatchAck,
) -> AppResult<()> {
    crate::browser::trusted(&caller)?;
    state.database.acknowledge(caller.label(), &ack)
}
#[tauri::command]
pub fn database_cancel_query(
    caller: Webview,
    state: State<'_, AppState>,
    query: DatabaseQueryControl,
) -> AppResult<bool> {
    crate::browser::trusted(&caller)?;
    state.database.cancel_query(caller.label(), &query)
}

#[tauri::command]
pub async fn database_prepare_approval(
    caller: Webview,
    state: State<'_, AppState>,
    request: PrepareDatabaseApprovalRequest,
) -> AppResult<Option<DatabaseProductionApproval>> {
    unlocked(&caller, &state)?;
    state
        .database
        .prepare_approval(caller.label(), request)
        .await
}
#[tauri::command]
pub async fn database_confirm_approval(
    caller: Webview,
    state: State<'_, AppState>,
    request: ConfirmDatabaseApprovalRequest,
) -> AppResult<()> {
    unlocked(&caller, &state)?;
    state
        .database
        .confirm_approval(caller.label(), request)
        .await
}
#[tauri::command]
pub fn database_discard_approval(
    caller: Webview,
    state: State<'_, AppState>,
    target: DatabaseQueryTarget,
    approval_id: String,
) -> AppResult<()> {
    crate::browser::trusted(&caller)?;
    state
        .database
        .discard_approval(caller.label(), &target, &approval_id)
}
#[tauri::command]
pub fn database_production_status(
    caller: Webview,
    state: State<'_, AppState>,
    target: DatabaseQueryTarget,
) -> AppResult<DatabaseProductionStatus> {
    unlocked(&caller, &state)?;
    state.database.production_status(caller.label(), &target)
}
#[tauri::command]
pub async fn database_relock(
    caller: Webview,
    state: State<'_, AppState>,
    target: DatabaseQueryTarget,
) -> AppResult<()> {
    crate::browser::trusted(&caller)?;
    state.database.relock(caller.label(), &target).await
}

#[tauri::command]
pub async fn database_rollback_and_close(
    caller: Webview,
    state: State<'_, AppState>,
    target: DatabaseQueryTarget,
) -> AppResult<DatabaseRollbackCloseResult> {
    crate::browser::trusted(&caller)?;
    state
        .database
        .rollback_and_close(caller.label(), target)
        .await
}

#[tauri::command]
pub fn database_diagnostics(
    caller: Webview,
    state: State<'_, AppState>,
) -> AppResult<DatabaseDiagnostics> {
    unlocked(&caller, &state)?;
    state.database.diagnostics(caller.label())
}

#[tauri::command]
pub fn database_list_capabilities(
    caller: Webview,
    state: State<'_, AppState>,
) -> AppResult<Vec<DatabaseEngineInfo>> {
    unlocked(&caller, &state)?;
    Ok(crate::database::capabilities::catalog())
}
#[tauri::command]
pub fn database_get_capabilities(
    caller: Webview,
    state: State<'_, AppState>,
    target: DatabaseQueryTarget,
) -> AppResult<DatabaseEngineInfo> {
    unlocked(&caller, &state)?;
    state.database.engine_info(caller.label(), &target)
}

#[tauri::command]
pub async fn database_list_saved_queries(
    caller: Webview,
    state: State<'_, AppState>,
    request: DatabaseLibraryRequest,
) -> AppResult<DatabaseLibraryPage<SavedDatabaseQuerySummary>> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.database_saved_query_page(&request)).await
}

#[tauri::command]
pub async fn database_get_saved_query(
    caller: Webview,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<SavedDatabaseQuery> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.get_saved_database_query(&id)).await
}

#[tauri::command]
pub async fn database_save_query(
    caller: Webview,
    state: State<'_, AppState>,
    query: SavedDatabaseQuery,
) -> AppResult<()> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.save_database_query(&query)).await
}

#[tauri::command]
pub async fn database_delete_saved_query(
    caller: Webview,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<()> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.delete_saved_database_query(&id)).await
}

#[tauri::command]
pub async fn database_list_history(
    caller: Webview,
    state: State<'_, AppState>,
    request: DatabaseLibraryRequest,
) -> AppResult<DatabaseLibraryPage<DatabaseHistorySummary>> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.database_history_page(&request)).await
}

#[tauri::command]
pub async fn database_get_history_entry(
    caller: Webview,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<DatabaseHistoryEntry> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.get_database_history_entry(&id)).await
}

#[tauri::command]
pub async fn database_clear_history(caller: Webview, state: State<'_, AppState>) -> AppResult<()> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.clear_database_history()).await
}

#[tauri::command]
pub async fn database_get_sql_history_enabled(
    caller: Webview,
    state: State<'_, AppState>,
) -> AppResult<bool> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.database_sql_history_enabled()).await
}

#[tauri::command]
pub async fn database_set_sql_history_enabled(
    caller: Webview,
    state: State<'_, AppState>,
    enabled: bool,
) -> AppResult<()> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.set_database_sql_history_enabled(enabled)).await
}

#[tauri::command]
pub async fn database_catalog(
    caller: Webview,
    state: State<'_, AppState>,
    request: crate::models::database_catalog::DatabaseCatalogRequest,
) -> AppResult<crate::models::database_catalog::DatabaseCatalogPage> {
    unlocked(&caller, &state)?;
    state.database.catalog(caller.label(), request).await
}

#[tauri::command]
pub fn database_handoff_prepare(
    caller: Webview,
    state: State<'_, AppState>,
    target: DatabaseQueryTarget,
) -> AppResult<DatabaseSessionHandoff> {
    crate::browser::trusted(&caller)?;
    let target_window = format!("detached-database-{}", crate::workspace::next_window_id());
    state
        .database
        .prepare_session_handoff(caller.label(), &target, &target_window)
}

#[tauri::command]
pub fn database_handoff_claim(
    caller: Webview,
    state: State<'_, AppState>,
    handoff_id: String,
) -> AppResult<DatabaseSessionHandoff> {
    crate::browser::trusted(&caller)?;
    state
        .database
        .claim_session_handoff(caller.label(), &handoff_id)
}

#[tauri::command]
pub fn database_handoff_commit(
    caller: Webview,
    state: State<'_, AppState>,
    handoff_id: String,
) -> AppResult<DatabaseSession> {
    crate::browser::trusted(&caller)?;
    state
        .database
        .commit_session_handoff(caller.label(), &handoff_id)
}

#[tauri::command]
pub fn database_handoff_abort(
    caller: Webview,
    state: State<'_, AppState>,
    handoff_id: String,
) -> AppResult<()> {
    crate::browser::trusted(&caller)?;
    state
        .database
        .abort_session_handoff(caller.label(), &handoff_id)
}

#[tauri::command]
pub fn database_handoff_status(
    caller: Webview,
    state: State<'_, AppState>,
    handoff_id: String,
) -> AppResult<DatabaseHandoffStatus> {
    crate::browser::trusted(&caller)?;
    state.database.handoff_status(caller.label(), &handoff_id)
}

#[tauri::command]
pub async fn database_browse(
    caller: Webview,
    state: State<'_, AppState>,
    request: crate::models::database_browse::DatabaseBrowseRequest,
    browse_id: Option<String>,
) -> AppResult<crate::models::database_browse::DatabaseBrowsePage> {
    unlocked(&caller, &state)?;
    state
        .database
        .browse_with_cancel(caller.label(), request, browse_id)
        .await
}

#[tauri::command]
pub fn database_cancel_browse(
    caller: Webview,
    state: State<'_, AppState>,
    session_id: String,
    browse_id: String,
) -> AppResult<bool> {
    crate::browser::trusted(&caller)?;
    state
        .database
        .cancel_browse(caller.label(), &session_id, &browse_id)
}

#[tauri::command]
pub async fn database_browse_state(
    caller: Webview,
    state: State<'_, AppState>,
    profile_id: String,
) -> AppResult<Option<crate::models::database_browse::DatabaseBrowseTarget>> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.database_browse_state(&profile_id))
        .await
        .map(|state| {
            state.map(
                |(schema, table)| crate::models::database_browse::DatabaseBrowseTarget {
                    schema,
                    table,
                },
            )
        })
}

#[tauri::command]
pub async fn database_save_browse_state(
    caller: Webview,
    state: State<'_, AppState>,
    profile_id: String,
    schema: Option<String>,
    table: String,
) -> AppResult<()> {
    unlocked(&caller, &state)?;
    let repo = state.profiles.clone();
    super::blocking(move || repo.save_database_browse_state(&profile_id, schema.as_deref(), &table))
        .await
}

#[tauri::command]
pub fn database_export_begin(
    caller: Webview,
    state: State<'_, AppState>,
    path: String,
    overwrite: bool,
) -> AppResult<String> {
    unlocked(&caller, &state)?;
    state
        .database
        .begin_export(caller.label(), &path, overwrite)
}

#[tauri::command]
pub fn database_export_append(
    caller: Webview,
    state: State<'_, AppState>,
    export_id: String,
    data: String,
) -> AppResult<u64> {
    unlocked(&caller, &state)?;
    if data.len() > 4 * 1024 * 1024 {
        return Err(AppError::new(
            "database_export_chunk",
            "导出分块超过 4 MiB 上限。",
        ));
    }
    state
        .database
        .append_export(caller.label(), &export_id, data.as_bytes())
}

#[tauri::command]
pub fn database_export_finish(
    caller: Webview,
    state: State<'_, AppState>,
    export_id: String,
) -> AppResult<u64> {
    unlocked(&caller, &state)?;
    state.database.finish_export(caller.label(), &export_id)
}

#[tauri::command]
pub fn database_export_commit(
    caller: Webview,
    state: State<'_, AppState>,
    export_id: String,
) -> AppResult<u64> {
    unlocked(&caller, &state)?;
    state.database.commit_export(caller.label(), &export_id)
}

#[tauri::command]
pub fn database_export_cancel(
    caller: Webview,
    state: State<'_, AppState>,
    export_id: String,
) -> AppResult<bool> {
    crate::browser::trusted(&caller)?;
    state.database.cancel_export(caller.label(), &export_id)
}

#[tauri::command]
pub async fn database_export_start_full(
    caller: Webview,
    state: State<'_, AppState>,
    request: StartDatabaseExportRequest,
) -> AppResult<DatabaseExportJob> {
    unlocked(&caller, &state)?;
    state
        .database
        .start_full_export(caller.label(), request)
        .await
}

#[tauri::command]
pub fn database_export_status(
    caller: Webview,
    state: State<'_, AppState>,
    export_id: String,
) -> AppResult<DatabaseExportJob> {
    unlocked(&caller, &state)?;
    state
        .database
        .full_export_status(caller.label(), &export_id)
}

#[tauri::command]
pub fn database_export_cancel_full(
    caller: Webview,
    state: State<'_, AppState>,
    export_id: String,
) -> AppResult<bool> {
    crate::browser::trusted(&caller)?;
    state
        .database
        .cancel_full_export(caller.label(), &export_id)
}
