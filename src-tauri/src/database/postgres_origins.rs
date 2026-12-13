//! Resolve real OID/attribute origins before streaming a simple table projection.
//! No query is issued while a RowDescription/row stream is being consumed.
use super::{postgres::PostgresConnection, postgres_metadata::PgColumn};
use crate::models::database::{DatabaseColumn, DatabaseColumnOrigin, DatabaseTransactionState};
use sqlparser::{
    dialect::PostgreSqlDialect,
    tokenizer::{Token, Tokenizer},
};
use std::collections::HashMap;

fn simple_projection(sql: &str) -> bool {
    if sql.len() > 64 * 1024 {
        return false;
    }
    let Ok(tokens) = Tokenizer::new(&PostgreSqlDialect {}, sql).tokenize() else {
        return false;
    };
    let tokens: Vec<_> = tokens
        .into_iter()
        .filter(|token| !matches!(token, Token::Whitespace(_)))
        .collect();
    let keyword = |index: usize, name: &str| matches!(tokens.get(index),Some(Token::Word(word))if word.quote_style.is_none()&&word.value.eq_ignore_ascii_case(name));
    if !keyword(0, "select") {
        return false;
    }
    let mut i = 1;
    if matches!(tokens.get(i), Some(Token::Mul)) {
        i += 1;
    } else {
        loop {
            if !matches!(tokens.get(i), Some(Token::Word(_))) {
                return false;
            }
            i += 1;
            if !matches!(tokens.get(i), Some(Token::Comma)) {
                break;
            }
            i += 1;
        }
    }
    if !keyword(i, "from") {
        return false;
    }
    i += 1;
    if !matches!(tokens.get(i), Some(Token::Word(_))) {
        return false;
    }
    i += 1;
    if matches!(tokens.get(i), Some(Token::Period)) {
        i += 1;
        if !matches!(tokens.get(i), Some(Token::Word(_))) {
            return false;
        }
        i += 1;
    }
    if matches!(tokens.get(i), Some(Token::SemiColon)) {
        i += 1;
    }
    i == tokens.len()
}
pub async fn resolve(
    connection: &PostgresConnection,
    sql: &str,
) -> HashMap<(u32, i16), DatabaseColumnOrigin> {
    if connection.transaction_state() != DatabaseTransactionState::Idle || !simple_projection(sql) {
        return HashMap::new();
    }
    async fn describe(
        connection: &PostgresConnection,
        sql: &str,
    ) -> Option<HashMap<(u32, i16), DatabaseColumnOrigin>> {
        let statement = connection.client.prepare(sql).await.ok()?;
        let columns = statement.columns();
        if columns.is_empty() || columns.len() > 200 {
            return None;
        }
        let oid = columns.first()?.table_oid()?;
        if columns
            .iter()
            .any(|column| column.table_oid() != Some(oid) || column.column_id().is_none())
        {
            return None;
        }
        let attributes = columns
            .iter()
            .filter_map(|column| column.column_id())
            .collect::<Vec<_>>();
        let rows=connection.client.query("SELECT a.attnum,ns.nspname::text,c.relname::text,a.attname::text FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace WHERE a.attrelid=$1::oid AND a.attnum=ANY($2::int2[]) AND a.attnum>0 AND NOT a.attisdropped LIMIT 201",&[&oid,&attributes]).await.ok()?;
        let mut bytes = 0usize;
        let mut origins = HashMap::new();
        for row in rows {
            let attribute: i16 = row.try_get(0).ok()?;
            let schema: String = row.try_get(1).ok()?;
            let table: String = row.try_get(2).ok()?;
            let column: String = row.try_get(3).ok()?;
            bytes += schema.len() + table.len() + column.len();
            if bytes > 128 * 1024 {
                return None;
            }
            origins.insert(
                (oid, attribute),
                DatabaseColumnOrigin {
                    schema,
                    table,
                    column,
                },
            );
        }
        Some(origins)
    }
    describe(connection, sql).await.unwrap_or_default()
}
pub fn public(
    column: &PgColumn,
    origins: &HashMap<(u32, i16), DatabaseColumnOrigin>,
) -> DatabaseColumn {
    let mut result = column.public();
    result.origin = origins
        .get(&(column.table_oid, column.attribute))
        .filter(|origin| origin.column == column.name)
        .cloned();
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_simple_projections_are_described() {
        for sql in [
            "SELECT * FROM users;",
            "select id, name from \"public\".\"users\"",
        ] {
            assert!(simple_projection(sql));
        }
        for sql in [
            "SELECT dangerous() FROM users",
            "SELECT * FROM users WHERE dangerous()",
            "SELECT * FROM users; DELETE FROM users",
            "SELECT * FROM users JOIN other USING(id)",
            "WITH c AS (SELECT * FROM users) SELECT * FROM c",
            "SELECT * FROM users ORDER BY dangerous()",
        ] {
            assert!(!simple_projection(sql));
        }
    }
}
