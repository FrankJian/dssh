use super::CatalogPlan;
use crate::{
    database::{
        connection::DatabaseConnection,
        flow::{FlowBudget, QueryFlow},
    },
    error::{AppError, AppResult},
    models::{database::*, database_catalog::*},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::sync::{Mutex, atomic::AtomicU64};
const MAX_BYTES: usize = 1024 * 1024;
#[derive(Default)]
struct Collected {
    columns: Vec<String>,
    rows: Vec<Vec<DatabaseCatalogCell>>,
    bytes: usize,
    truncated: bool,
}
fn invalid() -> AppError {
    AppError::new("database_catalog_result", "结构查询结果无效或超过限制。")
}
impl Collected {
    fn push(&mut self, batch: DatabaseBatch, limit: usize) -> AppResult<()> {
        let count = batch.row_count as usize;
        if count > 500 || batch.columns.len() != self.columns.len() {
            return Err(invalid());
        }
        // Decode one bounded driver batch, never a whole table or catalog.
        let mut data = Vec::with_capacity(batch.columns.len());
        for column in &batch.columns {
            if column.data.len() > MAX_BYTES * 2
                || column.ends.len() != count
                || column.nulls.len() != count.div_ceil(8)
                || column.truncated.len() != count.div_ceil(8)
            {
                return Err(invalid());
            }
            let bytes = STANDARD.decode(&column.data).map_err(|_| invalid())?;
            if bytes.len() > MAX_BYTES
                || column.ends.last().copied().unwrap_or(0) as usize != bytes.len()
            {
                return Err(invalid());
            }
            data.push(bytes);
        }
        for row in 0..count {
            if self.rows.len() >= limit {
                self.truncated = true;
                break;
            }
            let mut cells = Vec::with_capacity(batch.columns.len());
            let mut size = 2usize;
            for (index, column) in batch.columns.iter().enumerate() {
                let start = if row == 0 {
                    0
                } else {
                    column.ends[row - 1] as usize
                };
                let end = column.ends[row] as usize;
                let bytes = data[index]
                    .get(start..end)
                    .filter(|b| b.len() <= 4096)
                    .ok_or_else(invalid)?;
                let is_null = column.nulls[row / 8] & (1 << (row % 8)) != 0;
                let truncated = column.truncated[row / 8] & (1 << (row % 8)) != 0;
                if column.value_kind == DatabaseValueKind::Binary && !is_null {
                    return Err(invalid());
                }
                let text = if is_null {
                    None
                } else {
                    Some(
                        std::str::from_utf8(bytes)
                            .map_err(|_| invalid())?
                            .to_owned(),
                    )
                };
                self.truncated |= truncated;
                let cell = DatabaseCatalogCell { text, truncated };
                size += serde_json::to_vec(&cell).map_err(|_| invalid())?.len() + 1;
                cells.push(cell);
            }
            if self.bytes + size > MAX_BYTES {
                self.truncated = true;
                break;
            }
            self.bytes += size;
            self.rows.push(cells);
        }
        Ok(())
    }
}
/// The caller supplies a dedicated connection and drops it after this request, including on timeout.
pub async fn read(
    connection: &DatabaseConnection,
    mut plan: CatalogPlan,
    budget: &FlowBudget,
    version: String,
) -> AppResult<DatabaseCatalogPage> {
    tokio::time::timeout(std::time::Duration::from_secs(10),async{
        if let Some(sql)=plan.exists.take(){
            let found=read_once(connection,CatalogPlan{sql:Some(sql),exists:None,directory:false,limit:1},budget,version.clone()).await?;
            if found.status==DatabaseCatalogStatus::PermissionRequired{return Ok(found);}
            if found.rows.is_empty(){return Ok(DatabaseCatalogPage{cache_version:version.clone(),status:DatabaseCatalogStatus::Unavailable,columns:vec![],rows:vec![],next:None,visible_only:true,note:Some("对象已不存在或当前账号不可见，请刷新目录；不能据此认定没有列、索引或外键。".into())});}
        }
        read_once(connection,plan,budget,version).await
    }).await.map_err(|_|AppError::new("database_catalog_timeout","结构查询超时，请缩小范围或稍后重试。"))?
}
async fn read_once(
    connection: &DatabaseConnection,
    plan: CatalogPlan,
    budget: &FlowBudget,
    version: String,
) -> AppResult<DatabaseCatalogPage> {
    let Some(sql) = plan.sql else {
        return Ok(DatabaseCatalogPage {
            cache_version: version,
            status: DatabaseCatalogStatus::Unsupported,
            columns: vec![],
            rows: vec![],
            next: None,
            visible_only: true,
            note: Some(
                if plan.directory {
                    "此引擎未提供服务器级排序规则目录。"
                } else {
                    "此引擎没有可保真读取的完整对象 DDL；列、索引和外键可分别查看。"
                }
                .into(),
            ),
        });
    };
    let identity = DatabaseQuerySubscription {
        query_id: "catalog".into(),
        session_id: "catalog".into(),
        session_generation: "catalog".into(),
        subscription_generation: "catalog".into(),
        owner_window: "catalog".into(),
    };
    let flow = QueryFlow::new(identity);
    let collected = Mutex::new(Collected::default());
    let emit = |body| {
        match body {
            DatabaseQueryEventBody::Columns { columns, .. } => {
                let mut c = collected.lock().map_err(|_| invalid())?;
                if !c.columns.is_empty()
                    || columns.is_empty()
                    || columns.len() > 32
                    || columns.iter().any(|column| column.name.len() > 128)
                {
                    return Err(invalid());
                }
                c.columns = columns.into_iter().map(|col| col.name).collect();
                c.bytes = serde_json::to_vec(&c.columns).map_err(|_| invalid())?.len() + 512;
            }
            DatabaseQueryEventBody::Batch {
                result_set_id,
                sequence,
                batch,
            } => {
                collected
                    .lock()
                    .map_err(|_| invalid())?
                    .push(batch, plan.limit + 1)?;
                flow.acknowledge(
                    "catalog",
                    &DatabaseBatchAck {
                        query: DatabaseQueryControl {
                            query_id: "catalog".into(),
                            session_generation: "catalog".into(),
                            subscription_generation: "catalog".into(),
                        },
                        result_set_id,
                        sequence,
                    },
                )?;
            }
            _ => {}
        }
        Ok(())
    };
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        connection.run(
            sql,
            false,
            &flow,
            budget,
            std::sync::Arc::new(AtomicU64::new(0)),
            &emit,
        ),
    )
    .await;
    flow.close()?;
    let mut c = collected.into_inner().map_err(|_| invalid())?;
    let summary = match result {
        Err(_) => {
            return Err(AppError::new(
                "database_catalog_timeout",
                "结构查询超时，请缩小范围或稍后重试。",
            ));
        }
        Ok(Err(error)) if error.code == "database_permission" => {
            return Ok(DatabaseCatalogPage {
                cache_version: version,
                status: DatabaseCatalogStatus::PermissionRequired,
                columns: vec![],
                rows: vec![],
                next: None,
                visible_only: true,
                note: Some("当前账号没有读取此结构的权限。".into()),
            });
        }
        Ok(value) => value?,
    };
    c.truncated |= summary.truncation.is_some();
    let more = c.rows.len() > plan.limit;
    c.rows.truncate(plan.limit);
    let next = if more && plan.directory {
        c.rows
            .last()
            .and_then(|r| r.first())
            .filter(|cell| !cell.truncated)
            .and_then(|cell| cell.text.clone())
            .filter(|name| name.len() <= 1024 && !name.chars().any(char::is_control))
    } else {
        None
    };
    let note = if more && plan.directory && next.is_none() {
        Some("后续游标超出可支持的对象标识范围，请缩小搜索。".into())
    } else {
        None
    };
    Ok(DatabaseCatalogPage {
        cache_version: version,
        status: if more || c.truncated {
            DatabaseCatalogStatus::Truncated
        } else {
            DatabaseCatalogStatus::Complete
        },
        columns: c.columns,
        rows: c.rows,
        next,
        visible_only: true,
        note,
    })
}
