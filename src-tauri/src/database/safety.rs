//! SQL classification is conservative assistance, never a replacement for engine permissions.
use crate::{
    error::{AppError, AppResult},
    models::database::{DatabaseSqlRisk, KnownDatabaseEngine},
};
use sqlparser::{
    ast::{Expr, Query, Select, Statement, TableFactor, Visit, Visitor},
    dialect::{Dialect, MySqlDialect, PostgreSqlDialect, SQLiteDialect},
    parser::Parser,
};
use std::ops::ControlFlow;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SqlIntent {
    Read,
    Write,
    Destructive,
    Rollback,
    Unknown,
}
#[derive(Clone, Debug)]
pub struct SqlClassification {
    pub intent: SqlIntent,
    pub statement_count: usize,
    pub reads_only: bool,
    pub risks: Vec<DatabaseSqlRisk>,
}

pub fn classify(engine: KnownDatabaseEngine, sql: &str) -> AppResult<SqlClassification> {
    if sql.is_empty() || sql.len() > 2 * 1024 * 1024 {
        return Err(AppError::new(
            "database_sql_limit",
            "SQL 为空或超过 2 MiB 上限。",
        ));
    }
    // Network engines can change string escaping per session. Until that mode
    // is part of the parser contract, never auto-approve ambiguous backslashes.
    if engine != KnownDatabaseEngine::Sqlite && sql.contains('\\') {
        return Ok(SqlClassification {
            intent: SqlIntent::Unknown,
            statement_count: 0,
            reads_only: false,
            risks: vec![DatabaseSqlRisk::UnknownStatement],
        });
    }
    // MySQL/MariaDB executable comments can contain server-executed tokens
    // that a generic parser treats as comments. Never approve them as reads.
    if matches!(
        engine,
        KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb
    ) && (sql.contains("/*!")
        || sql
            .as_bytes()
            .windows(4)
            .any(|b| b[0] == b'/' && b[1] == b'*' && matches!(b[2], b'm' | b'M') && b[3] == b'!'))
    {
        return Ok(SqlClassification {
            intent: SqlIntent::Unknown,
            statement_count: 0,
            reads_only: false,
            risks: vec![DatabaseSqlRisk::UnknownStatement],
        });
    }
    let dialect: &dyn Dialect = match engine {
        KnownDatabaseEngine::Postgres => &PostgreSqlDialect {},
        KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb => &MySqlDialect {},
        KnownDatabaseEngine::Sqlite => &SQLiteDialect {},
    };
    let Ok(statements) = Parser::parse_sql(dialect, sql) else {
        return Ok(SqlClassification {
            intent: SqlIntent::Unknown,
            statement_count: 0,
            reads_only: false,
            risks: vec![DatabaseSqlRisk::UnknownStatement],
        });
    };
    if statements.is_empty() {
        return Err(AppError::new("database_sql_empty", "没有可执行语句。"));
    }
    if statements.len() > 1000 {
        return Err(AppError::new(
            "database_sql_limit",
            "单次脚本语句过多，请缩小执行范围。",
        ));
    }
    let intents: Vec<_> = statements
        .iter()
        .map(|statement| intent(statement, engine))
        .collect();
    let reads_only = intents.iter().all(|i| *i == SqlIntent::Read);
    let intent = if intents.contains(&SqlIntent::Unknown) {
        SqlIntent::Unknown
    } else if intents.contains(&SqlIntent::Destructive) {
        SqlIntent::Destructive
    } else if intents.contains(&SqlIntent::Write)
        || (intents.contains(&SqlIntent::Rollback) && intents.len() != 1)
    {
        SqlIntent::Write
    } else if intents == [SqlIntent::Rollback] {
        SqlIntent::Rollback
    } else {
        SqlIntent::Read
    };
    let mut risks = RiskVisitor(Vec::new());
    for statement in &statements {
        let _ = statement.visit(&mut risks);
    }
    if intent == SqlIntent::Unknown {
        risks.add(DatabaseSqlRisk::UnknownStatement);
    }
    if statements.len() > 1 {
        risks.add(DatabaseSqlRisk::MultipleStatements);
    }
    Ok(SqlClassification {
        intent,
        statement_count: statements.len(),
        reads_only,
        risks: risks.0,
    })
}

fn intent(statement: &Statement, engine: KnownDatabaseEngine) -> SqlIntent {
    match statement {
        Statement::Query(_) => {
            let mut visitor = ReadVisitor {
                intent: SqlIntent::Read,
                engine,
            };
            let _ = statement.visit(&mut visitor);
            visitor.intent
        }
        // Options can enable ANALYZE; do not infer safety from a false top-level flag.
        Statement::Explain {
            analyze: false,
            options: None,
            statement,
            ..
        } => {
            let mut visitor = PlanFunctions {
                engine,
                unknown: false,
            };
            let _ = statement.visit(&mut visitor);
            if visitor.unknown {
                SqlIntent::Unknown
            } else {
                SqlIntent::Read
            }
        }
        Statement::Explain {
            analyze: true,
            statement,
            ..
        } => intent(statement, engine),
        Statement::Rollback {
            chain: false,
            savepoint: None,
        } => SqlIntent::Rollback,
        Statement::Insert(_) => SqlIntent::Write,
        Statement::Update(_)
        | Statement::Delete(_)
        | Statement::Drop { .. }
        | Statement::Truncate(_) => SqlIntent::Destructive,
        _ => SqlIntent::Unknown,
    }
}
struct RiskVisitor(Vec<DatabaseSqlRisk>);
impl RiskVisitor {
    fn add(&mut self, risk: DatabaseSqlRisk) {
        if !self.0.contains(&risk) {
            self.0.push(risk);
        }
    }
}
impl Visitor for RiskVisitor {
    type Break = ();
    fn pre_visit_statement(&mut self, statement: &Statement) -> ControlFlow<()> {
        match statement {
            Statement::Update(update) if update.selection.is_none() => {
                self.add(DatabaseSqlRisk::MissingWhere)
            }
            Statement::Delete(delete) if delete.selection.is_none() => {
                self.add(DatabaseSqlRisk::MissingWhere)
            }
            Statement::Drop { .. } | Statement::Truncate(_) | Statement::AlterTable(_) => {
                self.add(DatabaseSqlRisk::DestructiveDdl)
            }
            Statement::Explain { analyze: true, .. }
            | Statement::Explain {
                options: Some(_), ..
            } => self.add(DatabaseSqlRisk::ExecutesAnalysis),
            _ => {}
        }
        ControlFlow::Continue(())
    }
}
struct ReadVisitor {
    intent: SqlIntent,
    engine: KnownDatabaseEngine,
}
impl Visitor for ReadVisitor {
    type Break = ();
    fn pre_visit_statement(&mut self, statement: &Statement) -> ControlFlow<()> {
        if !matches!(statement, Statement::Query(_)) {
            self.intent = SqlIntent::Write;
        }
        ControlFlow::Continue(())
    }
    fn pre_visit_query(&mut self, query: &Query) -> ControlFlow<()> {
        if !query.locks.is_empty() {
            self.intent = SqlIntent::Write;
        }
        ControlFlow::Continue(())
    }
    fn pre_visit_select(&mut self, select: &Select) -> ControlFlow<()> {
        if select.into.is_some() {
            self.intent = SqlIntent::Write;
        }
        ControlFlow::Continue(())
    }
    fn pre_visit_table_factor(&mut self, table: &TableFactor) -> ControlFlow<()> {
        if matches!(
            table,
            TableFactor::Function { .. }
                | TableFactor::TableFunction { .. }
                | TableFactor::Table { args: Some(_), .. }
        ) && self.intent == SqlIntent::Read
        {
            self.intent = SqlIntent::Unknown;
        }
        ControlFlow::Continue(())
    }
    fn pre_visit_expr(&mut self, expr: &Expr) -> ControlFlow<()> {
        if matches!(
            expr,
            Expr::Cast {
                data_type: sqlparser::ast::DataType::Custom(..),
                ..
            }
        ) && self.intent == SqlIntent::Read
        {
            self.intent = SqlIntent::Unknown;
        }

        if let Expr::Function(function) = expr {
            // Only explicitly known non-writing built-ins qualify for automatic read preview.
            // Qualified/custom functions require approval even when their SQL starts with SELECT.
            let name = function.name.to_string().to_ascii_lowercase();
            if !read_builtin(self.engine, &name) && self.intent == SqlIntent::Read {
                self.intent = SqlIntent::Unknown;
            }
        }
        ControlFlow::Continue(())
    }
}

fn read_builtin(engine: KnownDatabaseEngine, name: &str) -> bool {
    matches!(
        name,
        "count"
            | "sum"
            | "min"
            | "max"
            | "avg"
            | "coalesce"
            | "nullif"
            | "lower"
            | "upper"
            | "length"
            | "substring"
            | "trim"
            | "round"
            | "abs"
    ) || match engine {
        KnownDatabaseEngine::Postgres => matches!(
            name,
            "char_length"
                | "concat"
                | "now"
                | "date_trunc"
                | "to_char"
                | "json_build_object"
                | "json_agg"
        ),
        KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb => {
            matches!(name, "char_length" | "concat" | "now")
        }
        KnownDatabaseEngine::Sqlite => matches!(
            name,
            "date" | "time" | "datetime" | "strftime" | "julianday" | "unixepoch"
        ),
    }
}
struct PlanFunctions {
    engine: KnownDatabaseEngine,
    unknown: bool,
}
impl Visitor for PlanFunctions {
    type Break = ();
    fn pre_visit_expr(&mut self, expr: &Expr) -> ControlFlow<()> {
        if matches!(
            expr,
            Expr::Cast {
                data_type: sqlparser::ast::DataType::Custom(..),
                ..
            }
        ) {
            self.unknown = true;
        }
        if let Expr::Function(function) = expr
            && !read_builtin(self.engine, &function.name.to_string().to_ascii_lowercase())
        {
            self.unknown = true;
        }
        ControlFlow::Continue(())
    }
    fn pre_visit_table_factor(&mut self, table: &TableFactor) -> ControlFlow<()> {
        if matches!(
            table,
            TableFactor::Function { .. }
                | TableFactor::TableFunction { .. }
                | TableFactor::Table { args: Some(_), .. }
        ) {
            self.unknown = true;
        }
        ControlFlow::Continue(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn check(sql: &str) -> SqlClassification {
        classify(KnownDatabaseEngine::Postgres, sql).unwrap()
    }
    #[test]
    fn nested_writes_locks_and_unknown_functions_are_not_reads() {
        for sql in [
            "WITH gone AS (DELETE FROM t RETURNING *) SELECT * FROM gone",
            "SELECT * INTO new_table FROM old_table",
            "SELECT * FROM t FOR UPDATE",
            "SELECT nextval('sequence')",
            "SELECT custom_function()",
            "SELECT * FROM custom_function()",
            "SELECT * FROM LATERAL custom_function()",
            "EXPLAIN (ANALYZE true) DELETE FROM t",
        ] {
            assert!(!check(sql).reads_only, "{sql}");
        }
        for sql in [
            "SELECT 1",
            "SELECT count(*) FROM t",
            "SELECT '; delete from t' /* DROP */",
            "WITH x AS (SELECT 1) SELECT * FROM x",
        ] {
            assert!(check(sql).reads_only, "{sql}");
        }
    }
    #[test]
    fn raw_script_is_classified_without_regenerating_or_splitting_literals() {
        assert_eq!(
            check("SELECT ';'; -- keep comment\n SELECT $$a;b$$").statement_count,
            2
        );
        assert_eq!(check("ROLLBACK").intent, SqlIntent::Rollback);
        assert_eq!(
            check("ROLLBACK; DELETE FROM t").intent,
            SqlIntent::Destructive
        );
        assert_eq!(check("EXPLAIN SELECT * FROM t").intent, SqlIntent::Read);
        assert_eq!(
            check("SET default_transaction_read_only=off").intent,
            SqlIntent::Unknown
        );
        assert_eq!(check("BEGIN; SELECT 1; COMMIT").intent, SqlIntent::Unknown);
        assert!(classify(KnownDatabaseEngine::Postgres, "-- comment only").is_err());
    }
}

#[cfg(test)]
mod mysql_executable_comment_tests {
    use super::*;
    #[test]
    fn executable_comments_cannot_hide_engine_protection_changes() {
        for engine in [KnownDatabaseEngine::Mysql, KnownDatabaseEngine::Mariadb] {
            for sql in [
                "/*! SET SESSION TRANSACTION READ WRITE */; SELECT 1",
                "/*M!100100 SET SESSION tx_read_only=0 */;SELECT 1",
                "SELECT /*! SQL_NO_CACHE */ 1",
            ] {
                let classification = classify(engine, sql).unwrap();
                assert_eq!(classification.intent, SqlIntent::Unknown);
                assert!(!classification.reads_only);
            }
            assert!(
                classify(engine, "/* ordinary comment */ SELECT 1")
                    .unwrap()
                    .reads_only
            );
        }
    }
}

#[cfg(test)]
mod engine_function_tests {
    use super::*;
    #[test]
    fn builtin_lists_and_plan_functions_are_engine_specific() {
        assert!(
            classify(
                KnownDatabaseEngine::Postgres,
                "SELECT to_char(now(),'YYYY')"
            )
            .unwrap()
            .reads_only
        );
        for engine in [
            KnownDatabaseEngine::Mysql,
            KnownDatabaseEngine::Mariadb,
            KnownDatabaseEngine::Sqlite,
        ] {
            assert!(!classify(engine, "SELECT to_char(1)").unwrap().reads_only);
            assert!(
                !classify(engine, "EXPLAIN SELECT to_char(1)")
                    .unwrap()
                    .reads_only
            );
            assert!(
                !classify(engine, "EXPLAIN SELECT custom_function()")
                    .unwrap()
                    .reads_only
            );
            assert!(
                classify(engine, "EXPLAIN SELECT count(*) FROM sample")
                    .unwrap()
                    .reads_only
            );
        }
    }
}

#[cfg(test)]
mod string_mode_tests {
    use super::*;
    #[test]
    fn unverified_network_string_modes_cannot_turn_comments_into_hidden_statements() {
        for engine in [
            KnownDatabaseEngine::Postgres,
            KnownDatabaseEngine::Mysql,
            KnownDatabaseEngine::Mariadb,
        ] {
            assert!(!classify(engine,"SELECT 'a\\'; -- '; COMMIT; SET SESSION TRANSACTION READ WRITE; INSERT INTO sample VALUES(1);\n").unwrap().reads_only);
            assert!(
                classify(engine, "SELECT 'ordinary literal'")
                    .unwrap()
                    .reads_only
            );
        }
    }
}
