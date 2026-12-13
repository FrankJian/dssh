//! Bounded, parameter-bound grid mutations with readable SQL previews.
use crate::{
    error::{AppError, AppResult},
    models::database::*,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GridField {
    pub column: String,
    pub value: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GridChange {
    pub kind: GridChangeKind,
    pub values: Vec<GridField>,
    pub original: Vec<GridField>,
}
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GridChangeKind {
    Insert,
    Update,
    Delete,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GridEditRequest {
    pub target: DatabaseQueryTarget,
    pub schema: String,
    pub table: String,
    pub changes: Vec<GridChange>,
}
pub struct EditColumn {
    pub name: String,
    pub pg_type: Option<String>,
    pub generated: bool,
}
pub struct EditStatement {
    pub sql: String,
    pub params: Vec<Option<String>>,
}
pub struct GridEditPlan {
    pub engine: KnownDatabaseEngine,
    pub table: String,
    pub review_sql: String,
    pub statements: Vec<EditStatement>,
}
pub fn invalid(message: &str) -> AppError {
    AppError::new("database_grid_edit", message)
}
fn quote(engine: KnownDatabaseEngine, value: &str) -> String {
    if matches!(
        engine,
        KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb
    ) {
        format!("`{}`", value.replace('`', "``"))
    } else {
        format!("\"{}\"", value.replace('"', "\"\""))
    }
}
impl GridEditRequest {
    pub fn validate(&self) -> AppResult<()> {
        if self.schema.is_empty()
            || self.table.is_empty()
            || [&self.schema, &self.table]
                .iter()
                .any(|v| v.len() > 1024 || v.contains('\0'))
            || self.changes.is_empty()
            || self.changes.len() > 100
        {
            return Err(invalid("每次提交 1 至 100 行，且须指定实际数据库与表。"));
        }
        let mut bytes = 0usize;
        for change in &self.changes {
            for fields in [&change.values, &change.original] {
                let mut names = HashSet::new();
                if fields.len() > 200 {
                    return Err(invalid("编辑列超过 200 列。"));
                }
                for field in fields {
                    if field.column.is_empty()
                        || field.column.len() > 1024
                        || field.column.contains('\0')
                        || !names.insert(&field.column)
                    {
                        return Err(invalid("编辑列无效或重复。"));
                    }
                    bytes = bytes.saturating_add(
                        field.column.len() + field.value.as_ref().map_or(0, String::len),
                    );
                }
            }
        }
        if bytes > 1024 * 1024 {
            return Err(invalid("待提交数据超过 1 MiB。"));
        }
        Ok(())
    }
}
pub fn build(
    engine: KnownDatabaseEngine,
    request: &GridEditRequest,
    columns: &[EditColumn],
    primary: &[String],
) -> AppResult<GridEditPlan> {
    request.validate()?;
    if primary.is_empty() {
        return Err(invalid("表缺少可验证的主键，无法安全编辑。"));
    }
    let known: HashMap<_, _> = columns.iter().map(|col| (col.name.as_str(), col)).collect();
    let table = format!(
        "{}.{}",
        quote(engine, &request.schema),
        quote(engine, &request.table)
    );
    let mut statements = Vec::new();
    for change in &request.changes {
        let mut params = Vec::new();
        let mut bind = |field: &GridField, write: bool| -> AppResult<String> {
            let col = known
                .get(field.column.as_str())
                .ok_or_else(|| invalid("表结构已变化，请重新加载结果。"))?;
            if write && col.generated {
                return Err(invalid("生成列不能直接写入。"));
            }
            if engine == KnownDatabaseEngine::Postgres
                && field
                    .value
                    .as_ref()
                    .is_some_and(|value| value.contains('\0'))
            {
                return Err(invalid("PostgreSQL 文本值不能包含零字节。"));
            }
            params.push(field.value.clone());
            Ok(if engine == KnownDatabaseEngine::Postgres {
                {
                    format!(
                        "CAST(CAST(${} AS TEXT) AS {})",
                        params.len(),
                        col.pg_type
                            .as_deref()
                            .ok_or_else(|| invalid("该列类型暂不支持参数化编辑。"))?
                    )
                }
            } else {
                "?".into()
            })
        };
        let mut values = Vec::new();
        for field in &change.values {
            let value = bind(field, true)?;
            values.push((quote(engine, &field.column), value));
        }
        let where_clause = if change.kind != GridChangeKind::Insert {
            if change.original.is_empty()
                || primary.iter().any(|name| {
                    !change
                        .original
                        .iter()
                        .any(|field| &field.column == name && field.value.is_some())
                })
            {
                return Err(invalid("原始结果未包含完整、非空的主键。"));
            }
            let mut predicates = Vec::new();
            if engine != KnownDatabaseEngine::Postgres {
                for key in primary {
                    let field = change
                        .original
                        .iter()
                        .find(|field| &field.column == key)
                        .ok_or_else(|| invalid("主键已变化。"))?;
                    let value = bind(field, false)?;
                    predicates.push(format!("{} = {value}", quote(engine, key)));
                }
            }
            for field in &change.original {
                let value = bind(field, false)?;
                let name = quote(engine, &field.column);
                predicates.push(match engine {
                    KnownDatabaseEngine::Postgres => {
                        if known.get(field.column.as_str()).and_then(|column|column.pg_type.as_deref())==Some("json") {
                            format!("CAST({name} AS JSONB) IS NOT DISTINCT FROM CAST(CAST({value} AS TEXT) AS JSONB)")
                        }else{format!("{name} IS NOT DISTINCT FROM {value}")}
                    }
                    KnownDatabaseEngine::Sqlite => format!("CAST({name} AS TEXT) IS {value}"),
                    _ => format!("CAST({name} AS BINARY) <=> CAST({value} AS BINARY)"),
                });
            }
            format!(" WHERE {}", predicates.join(" AND "))
        } else {
            if !change.original.is_empty() {
                return Err(invalid("新增行不能携带原始行。"));
            }
            String::new()
        };
        let sql = match change.kind {
            GridChangeKind::Insert if values.is_empty() => match engine {
                KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb => {
                    format!("INSERT INTO {table} () VALUES ()")
                }
                _ => format!("INSERT INTO {table} DEFAULT VALUES"),
            },
            GridChangeKind::Insert => format!(
                "INSERT INTO {table} ({}) VALUES ({})",
                values
                    .iter()
                    .map(|v| v.0.as_str())
                    .collect::<Vec<_>>()
                    .join(", "),
                values
                    .iter()
                    .map(|v| v.1.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            GridChangeKind::Update => {
                if values.is_empty() {
                    return Err(invalid("没有需要修改的值。"));
                }
                format!(
                    "UPDATE {table} SET {}{where_clause}",
                    values
                        .iter()
                        .map(|(name, value)| format!("{name} = {value}"))
                        .collect::<Vec<_>>()
                        .join(", ")
                )
            }
            GridChangeKind::Delete => {
                if !values.is_empty() {
                    return Err(invalid("删除行不能携带修改值。"));
                }
                format!("DELETE FROM {table}{where_clause}")
            }
        };
        statements.push(EditStatement { sql, params });
    }
    let review_sql = format!(
        "BEGIN;\n\n{};\n\nCOMMIT;",
        statements
            .iter()
            .map(|statement| display_statement(engine, statement))
            .collect::<Vec<_>>()
            .join(";\n\n")
    );
    Ok(GridEditPlan {
        engine,
        table,
        review_sql,
        statements,
    })
}

/// An owned transaction ensures an optimistic conflict rolls back the entire batch.
/// The runtime owns cancellation, transport fencing and rollback on dropped futures.
pub async fn run(
    connection: &super::connection::DatabaseConnection,
    plan: GridEditPlan,
    flow: &super::flow::QueryFlow,
    budget: &super::flow::FlowBudget,
    progress: std::sync::Arc<std::sync::atomic::AtomicU64>,
    identity: &DatabaseQuerySubscription,
    emit: &(dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
) -> AppResult<super::query_output::QuerySummary> {
    use std::sync::Mutex;
    let silent = |_: DatabaseQueryEventBody| Ok(());
    connection
        .run_bound(
            "BEGIN".into(),
            vec![],
            flow,
            budget,
            progress.clone(),
            &silent,
        )
        .await?;
    let mut counts = Vec::new();
    let result = async {
        if matches!(
            plan.engine,
            KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb
        ) {
            // Acquire a table metadata lock for this transaction before checking
            // the engine on the same physical connection. DDL cannot switch the
            // table to a non-transactional engine between this check and writes.
            connection
                .run_bound(
                    format!("SELECT 1 FROM {} LIMIT 0", plan.table),
                    vec![],
                    flow,
                    budget,
                    progress.clone(),
                    &silent,
                )
                .await?;
            let transactional = std::sync::atomic::AtomicBool::new(false);
            let inspect = |event: DatabaseQueryEventBody| {
                if let DatabaseQueryEventBody::Batch { batch, .. } = event {
                    use base64::Engine;
                    if let Some(column) = batch
                        .columns
                        .get(1)
                        .filter(|col| col.truncated.iter().all(|flag| *flag == 0))
                    {
                        let bytes = base64::engine::general_purpose::STANDARD
                            .decode(&column.data)
                            .map_err(|_| invalid("无法验证存储引擎。"))?;
                        if let Ok(ddl) = std::str::from_utf8(&bytes) {
                            transactional.store(
                                innodb_definition(ddl),
                                std::sync::atomic::Ordering::Release,
                            );
                        }
                    }
                }
                Ok(())
            };
            let metadata_flow = super::flow::QueryFlow::new(identity.clone());
            let metadata_result = connection
                .run_bound(
                    format!("SHOW CREATE TABLE {}", plan.table),
                    vec![],
                    &metadata_flow,
                    budget,
                    progress.clone(),
                    &inspect,
                )
                .await;
            metadata_flow.close()?;
            metadata_result?;
            if !transactional.load(std::sync::atomic::Ordering::Acquire) {
                return Err(invalid("存储引擎已变化，表格写入需要 InnoDB。"));
            }
        }
        for statement in plan.statements {
            let count = Mutex::new(None);
            let observe = |event: DatabaseQueryEventBody| {
                if let DatabaseQueryEventBody::Affected { rows_affected, .. } = event {
                    *count.lock().map_err(|_| invalid("无法核对写入结果。"))? = Some(rows_affected);
                }
                Ok(())
            };
            connection
                .run_bound(
                    statement.sql,
                    statement.params,
                    flow,
                    budget,
                    progress.clone(),
                    &observe,
                )
                .await?;
            let count = count
                .into_inner()
                .map_err(|_| invalid("无法核对写入结果。"))?;
            if count.as_deref() != Some("1") {
                return Err(invalid(
                    "原始行已变化或写入结果不唯一，本批更改已回滚，请刷新后重试。",
                ));
            }
            counts.push("1".to_owned());
        }
        connection
            .run_bound(
                "COMMIT".into(),
                vec![],
                flow,
                budget,
                progress.clone(),
                &silent,
            )
            .await?;
        Ok(())
    }
    .await;
    if let Err(error) = result {
        connection.rollback().await?;
        return Err(error);
    }
    for (index, rows_affected) in counts.into_iter().enumerate() {
        emit(DatabaseQueryEventBody::Affected {
            statement_index: index as u32,
            rows_affected,
        })?;
    }
    Ok(super::query_output::QuerySummary {
        rows_read: 0,
        truncation: None,
    })
}

/// Read the real engine option after the column list, ignoring quoted comments.
pub fn innodb_definition(sql: &str) -> bool {
    use sqlparser::{
        dialect::MySqlDialect,
        tokenizer::{Token, Tokenizer},
    };
    let Ok(tokens) = Tokenizer::new(&MySqlDialect {}, sql).tokenize() else {
        return false;
    };
    let tokens: Vec<_> = tokens
        .into_iter()
        .filter(|token| !matches!(token, Token::Whitespace(_)))
        .collect();
    let mut depth = 0usize;
    for (index, token) in tokens.iter().enumerate() {
        match token {
            Token::LParen => depth += 1,
            Token::RParen => depth = depth.saturating_sub(1),
            Token::Word(word)
                if depth == 0
                    && word.quote_style.is_none()
                    && word.value.eq_ignore_ascii_case("engine") =>
            {
                return matches!(tokens.get(index + 1), Some(Token::Eq))
                    && matches!(tokens.get(index+2),Some(Token::Word(value))if value.quote_style.is_none()&&value.value.eq_ignore_ascii_case("innodb"));
            }
            _ => {}
        }
    }
    false
}

/// A readable rendering of the same SQL and bind values. Execution always uses params.
fn display_literal(engine: KnownDatabaseEngine, value: &Option<String>) -> String {
    let Some(value) = value else {
        return "NULL".into();
    };
    if value.contains('\0')
        || (matches!(
            engine,
            KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb
        ) && value.contains('\\'))
    {
        let hex = value
            .as_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        return if matches!(
            engine,
            KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb
        ) {
            format!("CONVERT(X'{hex}' USING utf8mb4)")
        } else if engine == KnownDatabaseEngine::Postgres {
            format!("convert_from(decode('{hex}', 'hex'), 'UTF8')")
        } else {
            format!("CAST(X'{hex}' AS TEXT)")
        };
    }
    let escaped = value.replace('\'', "''");
    if engine == KnownDatabaseEngine::Postgres {
        format!("E'{}'", escaped.replace('\\', "\\\\"))
    } else {
        format!("'{escaped}'")
    }
}
fn display_statement(engine: KnownDatabaseEngine, statement: &EditStatement) -> String {
    let chars = statement.sql.chars().collect::<Vec<_>>();
    let mut i = 0;
    let mut next = 0;
    let mut quote = None;
    let mut output = String::new();
    let formats = [
        (" SET ", "\nSET "),
        (" WHERE ", "\nWHERE "),
        (" AND ", "\n  AND "),
        (" VALUES ", "\nVALUES "),
    ]
    .map(|(key, value)| (key.chars().collect::<Vec<_>>(), value));
    while i < chars.len() {
        let c = chars[i];
        if let Some(delimiter) = quote {
            output.push(c);
            if c == delimiter {
                if chars.get(i + 1) == Some(&delimiter) {
                    output.push(delimiter);
                    i += 1;
                } else {
                    quote = None;
                }
            }
            i += 1;
            continue;
        }
        if c == '\'' || c == '"' || c == '`' {
            quote = Some(c);
            output.push(c);
            i += 1;
            continue;
        }
        let mut formatted = false;
        for (token, replacement) in &formats {
            if chars[i..].starts_with(token) {
                output.push_str(replacement);
                i += token.len();
                formatted = true;
                break;
            }
        }
        if formatted {
            continue;
        }
        if c == '?' && engine != KnownDatabaseEngine::Postgres {
            output.push_str(&display_literal(engine, &statement.params[next]));
            next += 1;
            i += 1;
            continue;
        }
        if c == '$' && engine == KnownDatabaseEngine::Postgres {
            let start = i + 1;
            let mut end = start;
            while end < chars.len() && chars[end].is_ascii_digit() {
                end += 1;
            }
            if end > start {
                let number = chars[start..end]
                    .iter()
                    .collect::<String>()
                    .parse::<usize>()
                    .unwrap_or(0);
                if number > 0 && number <= statement.params.len() {
                    output.push_str(&display_literal(engine, &statement.params[number - 1]));
                    i = end;
                    continue;
                }
            }
        }
        output.push(c);
        i += 1;
    }
    output
}

#[cfg(test)]
mod preview_tests {
    use super::*;
    #[test]
    fn literal_previews_preserve_identifiers_values_and_original_bindings() {
        let statement = EditStatement {
            sql: "UPDATE `WHERE ?` SET `a AND b` = ? WHERE `id` = ? AND `old` <=> ?".into(),
            params: vec![Some("O'Reilly".into()), Some("9".into()), None],
        };
        let preview = display_statement(KnownDatabaseEngine::Mysql, &statement);
        assert_eq!(
            preview,
            "UPDATE `WHERE ?`\nSET `a AND b` = 'O''Reilly'\nWHERE `id` = '9'\n  AND `old` <=> NULL"
        );
        assert_eq!(statement.params[0].as_deref(), Some("O'Reilly"));
        assert!(statement.sql.contains("= ?"));
        let pg = EditStatement {
            sql: "UPDATE \"$1\" SET \"value\"=CAST($1 AS TEXT) WHERE \"id\"=$2".into(),
            params: vec![Some("a\\b'c".into()), None],
        };
        assert!(
            display_statement(KnownDatabaseEngine::Postgres, &pg).contains(
                "UPDATE \"$1\"\nSET \"value\"=CAST(E'a\\\\b''c' AS TEXT)\nWHERE \"id\"=NULL"
            )
        );
        assert_eq!(
            display_literal(KnownDatabaseEngine::Mysql, &Some("a\\b".into())),
            "CONVERT(X'615c62' USING utf8mb4)"
        );
    }
    #[test]
    fn nul_text_is_rejected_before_postgres_preview_but_preserved_for_sqlite() {
        let request:GridEditRequest=serde_json::from_value(serde_json::json!({"target":{"sessionId":"synthetic","sessionGeneration":"1"},"schema":"main","table":"sample","changes":[{"kind":"insert","values":[{"column":"id","value":"a\0b"}],"original":[]}]})).unwrap();
        let columns = [EditColumn {
            name: "id".into(),
            pg_type: Some("pg_catalog.text".into()),
            generated: false,
        }];
        let primary = ["id".into()];
        assert!(
            build(KnownDatabaseEngine::Postgres, &request, &columns, &primary)
                .err()
                .unwrap()
                .message
                .contains("零字节")
        );
        assert!(
            build(KnownDatabaseEngine::Sqlite, &request, &columns, &primary)
                .unwrap()
                .review_sql
                .contains("CAST(X'610062' AS TEXT)")
        );
    }
}
