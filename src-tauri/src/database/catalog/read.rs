use super::CatalogPlan;
use crate::{
    database::{connection::DatabaseConnection, flow::FlowBudget, limited_read::read_rows},
    error::{AppError, AppResult},
    models::database_catalog::*,
};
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
    let mut c = match read_rows(connection, sql, budget, plan.limit + 1, Default::default()).await {
        Err(error) if error.code == "database_permission" => {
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
        result => result?,
    };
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
