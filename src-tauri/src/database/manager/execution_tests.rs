use super::*;
use std::time::Duration;
use tokio::sync::Notify;

pub(super) async fn execute(
    manager: &DatabaseManager,
    session: &DatabaseSession,
    sql: &str,
    _approval: Option<String>,
) -> AppResult<Vec<DatabaseQueryEvent>> {
    execute_observed(manager, session, sql, None, None).await
}
async fn execute_observed(
    manager: &DatabaseManager,
    session: &DatabaseSession,
    sql: &str,
    _approval: Option<String>,
    observed: Option<Arc<Notify>>,
) -> AppResult<Vec<DatabaseQueryEvent>> {
    let events = Arc::new(Mutex::new(Vec::new()));
    let finished = Arc::new(Notify::new());
    let received = events.clone();
    let notify = finished.clone();
    let acknowledger = manager.clone();
    let identity = manager
        .execute(
            session.owner_window.clone(),
            ExecuteDatabaseQueryRequest {
                target: target(session),
                sql: sql.into(),

            },
            Arc::new(move |event| {
                if let DatabaseQueryEventBody::Batch {
                    result_set_id,
                    sequence,
                    ..
                } = &event.body
                {
                    acknowledger.acknowledge(
                        &event.query.owner_window,
                        &DatabaseBatchAck {
                            query: DatabaseQueryControl {
                                query_id: event.query.query_id.clone(),
                                session_generation: event.query.session_generation.clone(),
                                subscription_generation: event
                                    .query
                                    .subscription_generation
                                    .clone(),
                            },
                            result_set_id: result_set_id.clone(),
                            sequence: sequence.clone(),
                        },
                    )?;
                }
                if matches!(&event.body,DatabaseQueryEventBody::Affected {rows_affected,..} if rows_affected=="1") && let Some(observed)=&observed {observed.notify_one();}
                let done = matches!(&event.body, DatabaseQueryEventBody::Finished { .. });
                received.lock().unwrap().push(event);
                if done {
                    notify.notify_one();
                }
                Ok(())
            }),
        )
        .await?;
    tokio::time::timeout(Duration::from_secs(15), finished.notified())
        .await
        .unwrap();
    for _ in 0..1000 {
        if manager
            .get(&identity.owner_window, &target(session))?
            .status
            != DatabaseSessionStatus::Running
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    let result = events.lock().unwrap().clone();
    Ok(result)
}
pub(super) fn target(session: &DatabaseSession) -> DatabaseQueryTarget {
    DatabaseQueryTarget {
        session_id: session.id.clone(),
        session_generation: session.generation.clone(),
    }
}
pub(super) fn terminal(events: &[DatabaseQueryEvent]) -> &DatabaseQueryEventBody {
    &events.last().unwrap().body
}
