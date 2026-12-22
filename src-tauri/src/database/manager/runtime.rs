use super::*;
use crate::database::{flow::QueryFlow, safety::classify, session_policy::ExecutionPolicy};
use std::{
    sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    time::Duration,
};
use tokio::{sync::watch, task::AbortHandle};

struct QueryScript {
    sql: String,
    grid: Option<crate::database::grid_edit::GridEditPlan>,
}

pub(super) struct Control {
    profile_id: String,
    history_permit: AppResult<crate::storage::database_history::DatabaseHistoryPermit>,
    identity: DatabaseQuerySubscription,
    flow: QueryFlow,
    cancel: watch::Sender<bool>,
    finished: AtomicBool,
    progress: Arc<AtomicU64>,
    started: Instant,
    emit: Arc<dyn Fn(DatabaseQueryEvent) -> AppResult<()> + Send + Sync>,
    audit: Option<super::audit::ExecutionAudit>,
}
pub(super) struct RunningQuery {
    control: Arc<Control>,
    abort: AbortHandle,
}
impl RunningQuery {
    pub(super) fn diagnostics(&self) -> AppResult<DatabaseQueryDiagnostics> {
        self.control.flow.diagnostics()
    }

    pub(super) fn invalidate(&self) {
        self.invalidate_with(
            "database_profile_changed",
            "配置已变化，当前会话已关闭；运行结果未知，请检查数据库状态。",
        );
    }
    pub(super) fn invalidate_with(&self, code: &str, message: &str) {
        let control = &self.control;
        if !control.finished.swap(true, Ordering::AcqRel) {
            // Wake the worker immediately. Without this, a sleep/resume or
            // disconnect could leave the run future waiting for the transport
            // deadline before it releases session resources.
            control.cancel.send_replace(true);
            let _ = (control.emit)(DatabaseQueryEvent {
                query: control.identity.clone(),
                body: DatabaseQueryEventBody::Finished {
                    outcome: DatabaseQueryOutcome::Unknown,
                    rows_read: control.progress.load(Ordering::Acquire).to_string(),
                    elapsed_micros: control.started.elapsed().as_micros().to_string(),
                    truncation: None,
                    transaction_state: DatabaseTransactionState::Unknown,
                    failure: Some(DatabaseFailure {
                        code: code.into(),
                        message: message.into(),
                    }),
                },
            });
        }
    }
}
impl Drop for RunningQuery {
    fn drop(&mut self) {
        self.abort.abort();
        let _ = self.control.flow.close();
    }
}
impl DatabaseManager {
    pub async fn execute(
        &self,
        owner: String,
        request: ExecuteDatabaseQueryRequest,
        emit: Arc<dyn Fn(DatabaseQueryEvent) -> AppResult<()> + Send + Sync>,
    ) -> AppResult<DatabaseQuerySubscription> {
        self.execute_internal(owner, request, emit, None).await
    }
    pub(super) async fn execute_internal(
        &self,
        owner: String,
        request: ExecuteDatabaseQueryRequest,
        emit: Arc<dyn Fn(DatabaseQueryEvent) -> AppResult<()> + Send + Sync>,
        grid: Option<crate::database::grid_edit::GridEditPlan>,
    ) -> AppResult<DatabaseQuerySubscription> {
        let engine = self.engine(&owner, &request.target)?;
        let sql = request.sql;
        let history_repository = self.repository.clone();
        let sql = background(move || {
            let classification = classify(engine, &sql)?;
            Ok((
                sql,
                classification,
                history_repository.database_history_permit(),
            ))
        })
        .await?;
        let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
        if sessions.values().filter(|e| e.active.is_some()).count() >= 8 {
            return Err(AppError::new(
                "database_query_limit",
                "同时运行的数据库任务已达上限。",
            ));
        }
        let entry = sessions
            .get_mut(&request.target.session_id)
            .filter(|e| owns(&e.info, &owner, &request.target.session_generation))
            .ok_or_else(changed)?;
        if entry.handoff.is_some() {
            return Err(AppError::new(
                "database_handoff_pending",
                "数据库标签正在等待移窗交接；请稍候或取消移窗后再执行。",
            ));
        }
        if entry.active.is_some() {
            return Err(AppError::new(
                "database_session_busy",
                "当前会话仍在处理上一次任务，请等待完成。",
            ));
        }
        if entry.info.status == DatabaseSessionStatus::Invalidated
            || entry.connection.as_ref().is_none_or(|c| c.is_closed())
        {
            return Err(changed());
        }
        if entry.info.status != DatabaseSessionStatus::Ready {
            return Err(AppError::new(
                "database_session_busy",
                "当前会话仍在连接或等待就绪，请稍后重试。",
            ));
        }
        let connection = entry
            .connection
            .as_ref()
            .filter(|c| !c.is_closed())
            .ok_or_else(changed)?
            .clone();
        if grid.is_some() && connection.transaction_state() != DatabaseTransactionState::Idle {
            return Err(crate::database::grid_edit::invalid(
                "请先结束当前事务再提交表格更改。",
            ));
        }
        let policy = entry.gate.as_ref().ok_or_else(changed)?.consume(&sql.1);
        let audit = if policy.writable || policy.rollback {
            Some(super::audit::ExecutionAudit::new(
                self.repository.clone(),
                entry.info.profile_id.clone(),
                policy.clone(),
                self.audit_warning.clone(),
            ))
        } else {
            None
        };
        let identity = DatabaseQuerySubscription {
            query_id: format!("query-{:032x}", rand::random::<u128>()),
            session_id: entry.info.id.clone(),
            session_generation: entry.info.generation.clone(),
            subscription_generation: format!("{:032x}", rand::random::<u128>()),
            owner_window: owner,
        };
        let (cancel, receiver) = watch::channel(false);
        let control = Arc::new(Control {
            profile_id: entry.info.profile_id.clone(),
            history_permit: sql.2,
            identity: identity.clone(),
            flow: QueryFlow::new(identity.clone()),
            cancel,
            finished: AtomicBool::new(false),
            progress: Arc::new(AtomicU64::new(0)),
            started: Instant::now(),
            emit: emit.clone(),
            audit,
        });
        let manager = self.clone();
        let task_control = control.clone();
        let worker = tokio::spawn(async move {
            manager
                .run_query(
                    connection,
                    QueryScript { sql: sql.0, grid },
                    task_control,
                    receiver,
                    emit,
                    policy,
                )
                .await;
        });
        entry.info.status = DatabaseSessionStatus::Running;
        entry.active = Some(RunningQuery {
            control,
            abort: worker.abort_handle(),
        });
        Ok(identity)
    }
    pub fn acknowledge(&self, owner: &str, ack: &DatabaseBatchAck) -> AppResult<()> {
        let sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let control = find_control(&sessions, owner, &ack.query)?;
        control.flow.acknowledge(owner, ack)?;
        Ok(())
    }
    pub fn cancel_query(&self, owner: &str, query: &DatabaseQueryControl) -> AppResult<bool> {
        let mut sessions = self.sessions.lock().map_err(|_| manager_error())?;
        let control = find_control(&sessions, owner, query)?;
        if control.finished.load(Ordering::Acquire) {
            return Ok(false);
        }
        control.cancel.send_replace(true);
        if let Some(entry) = sessions.get_mut(&control.identity.session_id) {
            entry.info.status = DatabaseSessionStatus::Cancelling;
        }
        Ok(true)
    }
    async fn run_query(
        &self,
        connection: Arc<DatabaseConnection>,
        script: QueryScript,
        control: Arc<Control>,
        mut cancel: watch::Receiver<bool>,
        emit: Arc<dyn Fn(DatabaseQueryEvent) -> AppResult<()> + Send + Sync>,
        policy: ExecutionPolicy,
    ) {
        let QueryScript { sql, grid } = script;
        let is_grid = grid.is_some();
        let started = Instant::now();
        // Capture consent before sending SQL. The initial row is conservatively
        // unknown if this worker is aborted; finishing only updates that row.
        let repository = self.repository.clone();
        let history_profile = control.profile_id.clone();
        let history_sql = if control
            .history_permit
            .as_ref()
            .is_ok_and(|permit| permit.stores_sql())
        {
            sql.clone()
        } else {
            String::new()
        };
        let history = match &control.history_permit {
            Ok(permit) => {
                let permit = permit.clone();
                background(move || {
                    repository.begin_database_history_with_permit(
                        &history_profile,
                        &history_sql,
                        &permit,
                    )
                })
                .await
            }
            Err(_) => Err(AppError::new(
                "database_history_store",
                "查询历史保存失败。",
            )),
        };
        let control_bytes = AtomicUsize::new(0);
        let send = |body: DatabaseQueryEventBody| {
            if !matches!(
                &body,
                DatabaseQueryEventBody::Batch { .. } | DatabaseQueryEventBody::Finished { .. }
            ) {
                let bytes = serde_json::to_vec(&body)
                    .map_err(|_| manager_error())?
                    .len();
                if control_bytes.fetch_add(bytes, Ordering::AcqRel) + bytes > 1024 * 1024 {
                    return Err(AppError::new(
                        "database_message_limit",
                        "结果元数据和消息超过预算，请缩小执行范围。",
                    ));
                }
            }
            emit(DatabaseQueryEvent {
                query: control.identity.clone(),
                body,
            })
        };

        let mut summary = None;
        let mut failure = None;
        let mut outcome = DatabaseQueryOutcome::Done;
        let mut reusable = true;
        let run = async {
            send(DatabaseQueryEventBody::Started {})?;
            if let Some(audit) = &control.audit
                && let Err(error) = audit.sent().await
            {
                if policy.rollback {
                    self.mark_audit_incomplete(&control.identity.session_id);
                } else {
                    return Err(error);
                }
            }
            if let Some(plan) = grid {
                return crate::database::grid_edit::run(
                    &connection,
                    plan,
                    &control.flow,
                    &self.budget,
                    control.progress.clone(),
                    &control.identity,
                    &send,
                )
                .await;
            }
            connection
                .run(
                    sql,
                    policy.rollback,
                    &control.flow,
                    &self.budget,
                    control.progress.clone(),
                    &send,
                )
                .await
        };
        // A transport loss is a terminal condition even when no consumer is
        // acknowledging batches. Without this arm a stopped server would leave
        // the task waiting for the 15s consumer window and another 5s timeout.
        let transports = connection.transport_lost();
        let mut transport_lost = transports.clone();
        // A watch created with `false` filters out its initial value. Use
        // `wait_for` so both a normal driver exit and a lost socket wake us.
        let watches_transport = transports.is_some();
        // A lost driver must abort any credit wait inside `run`, not only the
        // outer select. This mirrors `finish()`, but is triggered by transport.
        let flow_finished = control.flow.clone_finished_sender();
        let flow_transport = transports.clone();
        let transport_flow = tokio::spawn(async move {
            if let Some(mut watch) = flow_transport {
                let _ = watch.changed().await;
                flow_finished.send_replace(true);
            }
        });
        let result = tokio::select! {
            biased;
            _=cancel.changed()=>Err(AppError::new("database_query_cancel_requested","已请求取消。")),
            _=async {
                if let Some(watch) = transport_lost.as_mut() {
                    let _ = watch.wait_for(|lost| *lost).await;
                }
            }, if watches_transport=>Err(transport_error()),
            result=tokio::time::timeout(Duration::from_secs(120),run)=>result.unwrap_or_else(|_|Err(AppError::new("database_query_deadline","查询超过客户端执行时限。"))),
        };
        transport_flow.abort();
        match result {
            Ok(value) => summary = Some(value),
            Err(error) => {
                // Wake any in-progress batch wait. The run future has already
                // been dropped, so this only releases flow waiters and cannot
                // interfere with a successor query.
                control.flow.finish();
                // Flush alone is not an acknowledgement. cancel() waits for the control
                // socket EOF; only then is a no-op sent behind the original response.
                // A known transport loss cannot be canceled or fenced: skip
                // the dial that would otherwise wait for another timeout.
                let cleanup = if error.code == "database_transport_lost" {
                    Ok(Err(AppError::new(
                        error.code.clone(),
                        error.message.clone(),
                    )))
                } else {
                    tokio::time::timeout(Duration::from_secs(10), async {
                        connection.cancel().await?;
                        connection.fence().await?;
                        if is_grid {
                            connection.rollback().await?;
                        }
                        Ok(())
                    })
                    .await
                };
                reusable = matches!(cleanup, Ok(Ok(()))) && !connection.is_closed();
                outcome = if !reusable
                    || (is_grid
                        && matches!(
                            error.code.as_str(),
                            "database_query_cancel_requested"
                                | "database_query_deadline"
                                | "database_consumer_gone"
                                | "database_transport_lost"
                        )) {
                    DatabaseQueryOutcome::Unknown
                } else if *cancel.borrow() || error.code == "database_query_cancelled" {
                    DatabaseQueryOutcome::Cancelled
                } else {
                    DatabaseQueryOutcome::Failed
                };
                let cleanup_message = match &cleanup {
                    Ok(Err(cleanup_error)) => Some(cleanup_error.message.as_str()),
                    Err(_) => Some("无法在期限内确认服务端停止，会话已隔离。"),
                    _ => None,
                };
                failure = Some(DatabaseFailure {
                    code: error.code,
                    message: cleanup_message
                        .map(|message| format!("{} {message}", error.message))
                        .unwrap_or(error.message),
                });
            }
        }
        let actual_context = if reusable
            && policy.writable
            && matches!(
                connection.transaction_state(),
                DatabaseTransactionState::Idle | DatabaseTransactionState::Open
            ) {
            match tokio::time::timeout(Duration::from_secs(5), connection.execution_context()).await
            {
                Ok(Ok(context)) => Some(context),
                _ => {
                    reusable = false;
                    failure.get_or_insert(DatabaseFailure {
                        code: "database_context_unverified".into(),
                        message: "SQL 已结束，但会话状态无法确认；不会自动重试。".into(),
                    });
                    None
                }
            }
        } else {
            None
        };
        let transaction = if reusable {
            connection.transaction_state()
        } else {
            DatabaseTransactionState::Unknown
        };
        if let Some(audit) = &control.audit
            && audit.finish(outcome).await.is_err()
        {
            self.mark_audit_incomplete(&control.identity.session_id);
            if let Some(failure) = &mut failure {
                failure
                    .message
                    .push_str(" 操作记录不完整，SQL 不会自动重试。");
            } else {
                failure = Some(DatabaseFailure {
                    code: "database_audit_incomplete".into(),
                    message: "执行已结束，但操作记录不完整，SQL 不会自动重试。".into(),
                });
            }
        }
        let history_ok = match history {
            Ok(Some(id)) => {
                let repository = self.repository.clone();
                let elapsed = started.elapsed().as_micros().min(u128::from(u64::MAX)) as u64;
                background(move || repository.finish_database_history(id, outcome, elapsed))
                    .await
                    .is_ok()
            }
            Ok(None) => true,
            Err(_) => false,
        };
        if !history_ok {
            if let Some(failure) = &mut failure {
                failure
                    .message
                    .push_str(" 查询历史保存失败，SQL 不会自动重试。");
            } else {
                failure = Some(DatabaseFailure {
                    code: "database_history_store".into(),
                    message: "SQL 已结束，但查询历史保存失败；SQL 不会自动重试。".into(),
                });
            }
        }
        if let Ok(mut sessions) = self.sessions.lock()
            && let Some(entry) = sessions
                .get_mut(&control.identity.session_id)
                .filter(|entry| {
                    owns(
                        &entry.info,
                        &control.identity.owner_window,
                        &control.identity.session_generation,
                    )
                })
            && let Some(gate) = entry.gate.as_mut()
            && let Some(context) = actual_context
        {
            gate.update_context(context);
        }
        let first_terminal = !control.finished.swap(true, Ordering::AcqRel);
        if first_terminal {
            let _ = send(DatabaseQueryEventBody::Finished {
                outcome,
                rows_read: summary
                    .as_ref()
                    .map(|v| v.rows_read)
                    .unwrap_or_else(|| control.progress.load(Ordering::Acquire))
                    .to_string(),
                elapsed_micros: started.elapsed().as_micros().to_string(),
                truncation: summary.and_then(|v| v.truncation),
                transaction_state: transaction,
                failure,
            });
        }
        // Finished is independent of batch credit. Retain credit until acknowledged;
        // an absent consumer cannot create an unlimited queue by starting successors.
        // Bound post-stop retention below the 10s resource reclamation target.
        let deadline = Instant::now() + Duration::from_secs(5);
        while control.flow.pending().unwrap_or(1) > 0 && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        if control.flow.pending().unwrap_or(1) > 0 {
            reusable = false;
        }
        if let Ok(mut sessions) = self.sessions.lock()
            && let Some(entry) = sessions.get_mut(&control.identity.session_id)
            && entry
                .active
                .as_ref()
                .is_some_and(|q| q.control.identity == control.identity)
        {
            entry.info.transaction_state = transaction;
            entry.info.status = if reusable {
                DatabaseSessionStatus::Ready
            } else {
                DatabaseSessionStatus::Invalidated
            };
            if !reusable {
                entry.connection = None;
                entry.catalog_owner = CatalogOwner::default();
                entry.catalog_password = None;
            }
            // Dropping the AbortHandle wrapper aborts this worker after the final
            // synchronous state update; it cannot abort any successor task.
            entry.active = None;
        }
    }
}

fn transport_error() -> AppError {
    AppError::new(
        "database_transport_lost",
        "数据库连接已中断；当前结果未知，不会自动重放 SQL。",
    )
}

fn find_control(
    sessions: &HashMap<String, Entry>,
    owner: &str,
    query: &DatabaseQueryControl,
) -> AppResult<Arc<Control>> {
    sessions
        .values()
        .filter_map(|e| e.active.as_ref())
        .map(|q| q.control.clone())
        .find(|c| {
            c.identity.owner_window == owner
                && c.identity.query_id == query.query_id
                && c.identity.session_generation == query.session_generation
                && c.identity.subscription_generation == query.subscription_generation
        })
        .ok_or_else(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn control_checks_owner_generations_and_profile_invalidation_finishes_once() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../tests/fixtures/database-contract.json"
        ))
        .unwrap();
        let info: DatabaseSession = serde_json::from_value(fixture["session"].clone()).unwrap();
        let identity = DatabaseQuerySubscription {
            query_id: "q".into(),
            session_id: info.id.clone(),
            session_generation: info.generation.clone(),
            subscription_generation: "v".into(),
            owner_window: info.owner_window.clone(),
        };
        let events = Arc::new(Mutex::new(Vec::new()));
        let capture = events.clone();
        let (cancel, _receiver) = watch::channel(false);
        let control = Arc::new(Control {
            profile_id: "synthetic-profile".into(),
            history_permit: Err(manager_error()),
            identity: identity.clone(),
            flow: QueryFlow::new(identity),
            cancel,
            finished: AtomicBool::new(false),
            progress: Arc::new(AtomicU64::new(7)),
            started: Instant::now(),
            audit: None,
            emit: Arc::new(move |event| {
                capture.lock().unwrap().push(event);
                Ok(())
            }),
        });
        let worker = tokio::spawn(std::future::pending::<()>());
        let budget = crate::database::flow::FlowBudget::default();
        control.flow.try_send(&budget, "1", 128).unwrap().unwrap();
        let mut sessions = HashMap::new();
        sessions.insert(
            info.id.clone(),
            Entry {
                catalog_password: None,
                catalog_owner: CatalogOwner::default(),
                info: info.clone(),
                connection: None,
                gate: None,
                browse: None,
                browse_id: None,
                handoff: None,
                active: Some(RunningQuery {
                    control: control.clone(),
                    abort: worker.abort_handle(),
                }),
            },
        );
        let request = DatabaseQueryControl {
            query_id: "q".into(),
            session_generation: info.generation.clone(),
            subscription_generation: "v".into(),
        };
        assert!(find_control(&sessions, &info.owner_window, &request).is_ok());
        assert!(find_control(&sessions, "other", &request).is_err());
        let mut stale = request.clone();
        stale.subscription_generation = "old".into();
        assert!(find_control(&sessions, &info.owner_window, &stale).is_err());
        let query = sessions[&info.id].active.as_ref().unwrap();
        query.invalidate();
        query.invalidate();
        {
            let events = events.lock().unwrap();
            assert_eq!(events.len(), 1);
            assert!(
                matches!(&events[0].body,DatabaseQueryEventBody::Finished {outcome:DatabaseQueryOutcome::Unknown,rows_read,..} if rows_read=="7")
            );
        }
        sessions.remove(&info.id);
        assert!(worker.await.unwrap_err().is_cancelled());
        assert_eq!(control.flow.pending().unwrap(), 0);
        assert!(find_control(&sessions, &info.owner_window, &request).is_err());
    }
}
