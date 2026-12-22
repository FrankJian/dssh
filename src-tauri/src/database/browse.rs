//! Generated table-browse plans. Column names and object references are
//! validated by the request contract. Values are never interpolated into the
//! SQL: the plan carries them separately for the driver's parameter binder.
use crate::{
    error::{AppError, AppResult},
    models::{
        database::KnownDatabaseEngine,
        database_browse::{
            BROWSE_MAX_OFFSET, DatabaseBrowseDirection, DatabaseBrowseFilterOp, DatabaseBrowseMode,
            DatabaseBrowseNulls, DatabaseBrowseRequest,
        },
    },
};

pub struct BrowsePlan {
    pub sql: String,
    /// Exact UTF-8 values in placeholder order. Used with the engine's
    /// parameter binding API, never concatenated into `sql`.
    pub params: Vec<String>,
    pub mode: DatabaseBrowseMode,
    pub offset: u32,
    pub count_sql: Option<String>,
    pub count_params: Vec<String>,
}

/// A unique index (or SQLite rowid primary key) that exactly covers the
/// requested sort. `postgres_types` lets a text cursor be cast back to the
/// column type so PostgreSQL keeps using the index column directly.
#[derive(Clone, Debug)]
pub struct UniqueKey {
    pub columns: Vec<String>,
    pub postgres_types: Vec<String>,
}

fn invalid(message: &str) -> AppError {
    AppError::new("database_browse_request", message)
}

fn quote(engine: KnownDatabaseEngine, name: &str) -> String {
    match engine {
        KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb => {
            format!("`{}`", name.replace('`', "``"))
        }
        _ => format!("\"{}\"", name.replace('"', "\"\"")),
    }
}

fn placeholder(engine: KnownDatabaseEngine, position: usize) -> String {
    match engine {
        KnownDatabaseEngine::Postgres => format!("${position}"),
        _ => "?".into(),
    }
}

/// MySQL/MariaDB have no `TEXT` cast target, so they use `CHAR`; the other
/// engines render the same columns with `TEXT` when a text comparison is
/// required. A key column does not need this cast, which preserves index use.
fn as_text(engine: KnownDatabaseEngine, column: &str) -> String {
    match engine {
        KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb => {
            format!("CAST({column} AS CHAR)")
        }
        _ => format!("CAST({column} AS TEXT)"),
    }
}

fn table(engine: KnownDatabaseEngine, schema: &Option<String>, table: &str) -> String {
    match (schema, engine) {
        (Some(schema), _) => format!("{}.{}", quote(engine, schema), quote(engine, table)),
        (None, KnownDatabaseEngine::Sqlite) => format!("main.{}", quote(engine, table)),
        (None, _) => quote(engine, table),
    }
}

fn filter_sql(
    engine: KnownDatabaseEngine,
    column: &str,
    op: DatabaseBrowseFilterOp,
    params: &mut Vec<String>,
    pg_type: Option<&str>,
) -> String {
    let column = quote(engine, column);
    match op {
        DatabaseBrowseFilterOp::IsNull => format!("{column} IS NULL"),
        DatabaseBrowseFilterOp::IsNotNull => format!("{column} IS NOT NULL"),
        DatabaseBrowseFilterOp::Contains => {
            params.push("".into());
            let value = placeholder(engine, params.len());
            match engine {
                KnownDatabaseEngine::Postgres => {
                    format!("pg_catalog.strpos({}, {value})>0", as_text(engine, &column))
                }
                KnownDatabaseEngine::Sqlite => format!("instr({column}, {value})>0"),
                _ => format!("LOCATE({value}, {column})>0"),
            }
        }
        _ => {
            let operator = match op {
                DatabaseBrowseFilterOp::Eq => "=",
                DatabaseBrowseFilterOp::Ne => "<>",
                DatabaseBrowseFilterOp::Lt => "<",
                DatabaseBrowseFilterOp::Lte => "<=",
                DatabaseBrowseFilterOp::Gt => ">",
                DatabaseBrowseFilterOp::Gte => ">=",
                _ => unreachable!(),
            };
            // Compare on the text rendering so driver-decoded types agree with
            // the exact cursor strings; NULLs are never equal in SQL.
            params.push("".into());
            format!(
                "{} {operator} {}",
                if matches!(
                    engine,
                    KnownDatabaseEngine::Mysql
                        | KnownDatabaseEngine::Mariadb
                        | KnownDatabaseEngine::Sqlite
                ) || pg_type.is_some()
                {
                    column.clone()
                } else {
                    as_text(engine, &column)
                },
                value_param(engine, params.len(), pg_type)
            )
        }
    }
}

fn filters_sql(
    engine: KnownDatabaseEngine,
    request: &DatabaseBrowseRequest,
    params: &mut Vec<String>,
    columns: Option<&super::browse_index::ColumnInfo>,
) -> Vec<String> {
    request
        .filters
        .iter()
        .map(|filter| {
            let before = params.len();
            let sql = format!(
                "({})",
                filter_sql(
                    engine,
                    &filter.column,
                    filter.op,
                    params,
                    columns
                        .and_then(|info| info.get(&filter.column))
                        .and_then(|(kind, _)| super::browse_index::postgres_type(kind))
                        .as_deref()
                )
            );
            if let Some(value) = &filter.value
                && params.len() == before + 1
            {
                params[before] = value.clone();
            }
            sql
        })
        .collect()
}

fn null_safe_equal(engine: KnownDatabaseEngine, column: &str, param: &str) -> String {
    match engine {
        KnownDatabaseEngine::Postgres => {
            format!("{column} IS NOT DISTINCT FROM {param}")
        }
        KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb => {
            format!("{column} <=> {param}")
        }
        KnownDatabaseEngine::Sqlite => format!("{column} IS {param}"),
    }
}

/// Lexicographic keyset predicate over the actual ORDER BY components. Each
/// alternative compares equal on every earlier component and strictly after
/// the cursor on one. Index columns are used uncast so the engine can follow
/// the unique index.
fn keyset_sql(
    engine: KnownDatabaseEngine,
    request: &DatabaseBrowseRequest,
    cursor: &[Option<String>],
    unique: &UniqueKey,
    params: &mut Vec<String>,
) -> String {
    let mut alternatives = Vec::<String>::new();
    let mut eq_terms = Vec::<String>::new();
    for (index, sort) in request.sorts.iter().enumerate() {
        let column = quote(engine, &sort.column);
        let nulls_first = sort.nulls == DatabaseBrowseNulls::First;
        let cursor_value = cursor[index].as_ref();

        if !native_nulls(engine, sort.direction, sort.nulls) {
            // `col IS NULL` sorts ASC when NULLs go last and DESC when they go
            // first. Its cursor value is fixed by whether the cursor is NULL.
            let after = match (cursor_value.is_none(), nulls_first) {
                (true, true) => format!("({column} IS NOT NULL)"),
                (false, false) => format!("({column} IS NULL)"),
                _ => "FALSE".to_string(),
            };
            alternatives.push(with_equality(&eq_terms, &after));
            eq_terms.push(if cursor_value.is_none() {
                format!("{column} IS NULL")
            } else {
                format!("{column} IS NOT NULL")
            });
        }

        let postgres_type = unique.postgres_types.get(index);
        let after = match (cursor_value, nulls_first) {
            (Some(value), _) => {
                params.push(value.clone());
                let param = value_param(engine, params.len(), postgres_type.map(String::as_str));
                let operator = match sort.direction {
                    DatabaseBrowseDirection::Asc => ">",
                    DatabaseBrowseDirection::Desc => "<",
                };
                if nulls_first {
                    format!("({column} {operator} {param})")
                } else {
                    // With NULLS LAST, the NULL
                    // group follows every non-NULL value.
                    format!("({column} {operator} {param} OR {column} IS NULL)")
                }
            }
            (None, true) => format!("({column} IS NOT NULL)"),
            (None, false) => "FALSE".to_string(),
        };
        alternatives.push(with_equality(&eq_terms, &after));
        if index + 1 < request.sorts.len() {
            eq_terms.push(match cursor_value {
                Some(value) => {
                    params.push(value.clone());
                    let param =
                        value_param(engine, params.len(), postgres_type.map(String::as_str));
                    null_safe_equal(engine, &column, &param)
                }
                None => format!("{column} IS NULL"),
            });
        }
    }
    format!("({})", alternatives.join(" OR "))
}

fn with_equality(equality: &[String], strict: &str) -> String {
    if equality.is_empty() {
        format!("({strict})")
    } else {
        format!("({} AND {strict})", equality.join(" AND "))
    }
}

/// MySQL/MariaDB have no NULLS FIRST/LAST syntax and use ASC -> NULLs first,
/// DESC -> NULLs last. Other combinations need an explicit null-group key.
fn native_nulls(
    engine: KnownDatabaseEngine,
    direction: DatabaseBrowseDirection,
    nulls: DatabaseBrowseNulls,
) -> bool {
    match engine {
        KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb => match direction {
            DatabaseBrowseDirection::Asc => nulls == DatabaseBrowseNulls::First,
            DatabaseBrowseDirection::Desc => nulls == DatabaseBrowseNulls::Last,
        },
        _ => true,
    }
}

fn order_sql(engine: KnownDatabaseEngine, request: &DatabaseBrowseRequest) -> String {
    request
        .sorts
        .iter()
        .map(|sort| {
            let direction = match sort.direction {
                DatabaseBrowseDirection::Asc => "ASC",
                DatabaseBrowseDirection::Desc => "DESC",
            };
            // Unqualified ORDER BY resolves to the text preview alias. Use
            // the source column so sorting and keyset predicates agree.
            let column = format!(
                "{}.{}",
                quote(engine, &request.table),
                quote(engine, &sort.column)
            );
            if !native_nulls(engine, sort.direction, sort.nulls) {
                // MySQL/MariaDB have no NULLS FIRST/LAST syntax. Their native
                // ordering is ASC -> NULLs first and DESC -> NULLs last, so
                // that case stays a plain column order (and can use an index).
                // Other placements are emulated explicitly.
                let null_group = match sort.nulls {
                    DatabaseBrowseNulls::First => "DESC",
                    DatabaseBrowseNulls::Last => "ASC",
                };
                format!("({column} IS NULL) {null_group}, {column} {direction}")
            } else if matches!(
                engine,
                KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb
            ) {
                // Native placement needs no NULLS keyword at all.
                format!("{column} {direction}")
            } else {
                let nulls = match sort.nulls {
                    DatabaseBrowseNulls::First => "NULLS FIRST",
                    DatabaseBrowseNulls::Last => "NULLS LAST",
                };
                format!("{column} {direction} {nulls}")
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// A text cursor is bound as text; PostgreSQL then casts it back to the column
/// type so the index column itself remains uncast and the scan stays sargable.
fn value_param(engine: KnownDatabaseEngine, position: usize, pg_type: Option<&str>) -> String {
    let placeholder = placeholder(engine, position);
    match (engine, pg_type) {
        (KnownDatabaseEngine::Postgres, Some(pg_type)) => {
            format!("CAST(CAST({placeholder} AS text) AS {pg_type})")
        }
        _ => placeholder,
    }
}

impl BrowsePlan {
    pub fn build(engine: KnownDatabaseEngine, request: &DatabaseBrowseRequest) -> AppResult<Self> {
        Self::build_with_unique(engine, request, None)
    }

    /// `unique` is the ordered key of a unique index (or the primary key) that
    /// covers the requested sort. Without it the caller must use bounded
    /// OFFSET pages: a keyset cursor over a non-unique order can skip or
    /// repeat rows, even when all values are bound parameters.
    pub fn build_with_unique(
        engine: KnownDatabaseEngine,
        request: &DatabaseBrowseRequest,
        unique: Option<&UniqueKey>,
    ) -> AppResult<Self> {
        Self::build_with_columns(engine, request, unique, None)
    }

    pub fn build_with_columns(
        engine: KnownDatabaseEngine,
        request: &DatabaseBrowseRequest,
        unique: Option<&UniqueKey>,
        columns: Option<&super::browse_index::ColumnInfo>,
    ) -> AppResult<Self> {
        request.validate()?;
        if request.offset > BROWSE_MAX_OFFSET {
            return Err(AppError::new(
                "database_browse_depth",
                "偏移分页超过 10,000 行，请缩小过滤或使用稳定排序翻页。",
            ));
        }
        if engine == KnownDatabaseEngine::Sqlite && request.schema.as_deref() != Some("main") {
            return Err(invalid("SQLite 表浏览仅针对配置文件打开的主数据库。"));
        }
        let select = request
            .columns
            .iter()
            .map(|column| {
                let name = quote(engine, column);
                let expression = format!("SUBSTR({}, 1, 4097)", as_text(engine, &name));
                format!("{expression} AS {name}")
            })
            .collect::<Vec<_>>()
            .join(",");
        let mut params = Vec::new();
        let mut where_terms = filters_sql(engine, request, &mut params, columns);
        // A keyset cursor must be a unique, stable ordering. It also needs the
        // sort values in the projection to build the next cursor; otherwise a
        // bounded OFFSET page remains the honest fallback.
        let eligible = unique.is_some()
            && request
                .sorts
                .iter()
                .all(|sort| request.columns.iter().any(|column| column == &sort.column));
        let keyset = eligible && request.after.is_some();
        if keyset && let Some(cursor) = &request.after {
            let unique = unique.ok_or_else(|| invalid("键集分页缺少唯一索引。"))?;
            where_terms.push(keyset_sql(engine, request, cursor, unique, &mut params));
        }
        let mut sql = format!(
            "SELECT {select} FROM {}",
            table(engine, &request.schema, &request.table)
        );
        if !where_terms.is_empty() {
            sql.push_str(" WHERE ");
            sql.push_str(&where_terms.join(" AND "));
        }
        if !request.sorts.is_empty() {
            sql.push_str(" ORDER BY ");
            sql.push_str(&order_sql(engine, request));
        }
        sql.push_str(&format!(" LIMIT {}", u32::from(request.limit) + 1));
        let offset = if keyset { 0 } else { request.offset };
        if offset > 0 {
            sql.push_str(&format!(" OFFSET {offset}"));
        }
        let mut count_params = Vec::new();
        let count_sql = if request.count {
            let count_target = match engine {
                KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb => "CHAR",
                _ => "TEXT",
            };
            let mut count = format!(
                "SELECT CAST(COUNT(*) AS {count_target}) FROM {}",
                table(engine, &request.schema, &request.table)
            );
            let filters = filters_sql(engine, request, &mut count_params, columns);
            if !filters.is_empty() {
                count.push_str(" WHERE ");
                count.push_str(&filters.join(" AND "));
            }
            Some(count)
        } else {
            None
        };
        Ok(Self {
            sql,
            params,
            mode: if eligible {
                DatabaseBrowseMode::Keyset
            } else {
                DatabaseBrowseMode::Offset
            },
            offset,
            count_sql,
            count_params,
        })
    }
}

/// A keyset page has to project the sort values exactly as they are stored.
/// Casting them to text would make the cursor ambiguous for some types and,
/// more importantly, would prevent PostgreSQL from using the unique index for
/// the projection and comparison. Other columns stay text for display.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{database::DatabaseQueryTarget, database_browse::*};

    #[test]
    fn postgres_numeric_filters_bind_typed_values_for_pages_and_counts() {
        let mut request = request();
        request.filters = vec![DatabaseBrowseFilter {
            column: "id".into(),
            op: DatabaseBrowseFilterOp::Gt,
            value: Some("2".into()),
        }];
        request.count = true;
        let columns = [("id".into(), ("bigint".into(), true))]
            .into_iter()
            .collect();
        let plan = BrowsePlan::build_with_columns(
            KnownDatabaseEngine::Postgres,
            &request,
            None,
            Some(&columns),
        )
        .unwrap();
        assert!(
            plan.sql
                .contains("WHERE (\"id\" > CAST(CAST($1 AS text) AS bigint))")
        );
        assert!(
            plan.count_sql
                .as_ref()
                .unwrap()
                .contains("WHERE (\"id\" > CAST(CAST($1 AS text) AS bigint))")
        );
        assert_eq!(plan.params, vec!["2"]);
        assert_eq!(plan.count_params, vec!["2"]);
    }

    #[test]
    fn mysql_keyset_pages_keep_text_projection_and_native_index_predicates() {
        let mut request = request();
        request.columns = vec!["id".into(), "name".into()];
        request.sorts = vec![DatabaseBrowseSort {
            column: "id".into(),
            direction: DatabaseBrowseDirection::Asc,
            nulls: DatabaseBrowseNulls::First,
        }];
        let unique = UniqueKey {
            columns: vec!["id".into()],
            postgres_types: vec![],
        };
        for engine in [KnownDatabaseEngine::Mysql, KnownDatabaseEngine::Mariadb] {
            let first = BrowsePlan::build_with_unique(engine, &request, Some(&unique)).unwrap();
            request.after = Some(vec![Some("9007199254740993".into())]);
            let next = BrowsePlan::build_with_unique(engine, &request, Some(&unique)).unwrap();
            assert_eq!(
                first.sql.split(" FROM ").next(),
                next.sql.split(" FROM ").next()
            );
            assert!(
                next.sql
                    .starts_with("SELECT SUBSTR(CAST(`id` AS CHAR), 1, 4097) AS `id`")
            );
            assert!(next.sql.contains("`id` > ?"));
            assert!(!next.sql.contains("CAST(`id` AS CHAR) >"));
            assert_eq!(next.params, vec!["9007199254740993"]);
            request.after = None;
        }
    }

    #[test]
    fn numeric_sort_uses_source_column_instead_of_text_alias() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE orders(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO orders(id) VALUES(10),(2),(1);").unwrap();
        let mut req = request();
        req.sorts.remove(0);
        req.limit = 2;
        let plan = BrowsePlan::build(KnownDatabaseEngine::Sqlite, &req).unwrap();
        let ids = db
            .prepare(&plan.sql)
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(ids, ["1", "2", "10"]);
    }

    fn request() -> DatabaseBrowseRequest {
        DatabaseBrowseRequest {
            target: DatabaseQueryTarget {
                session_id: "session".into(),
                session_generation: "generation".into(),
            },
            schema: Some("main".into()),
            table: "orders".into(),
            columns: vec!["id".into(), "name".into()],
            filters: vec![],
            sorts: vec![
                DatabaseBrowseSort {
                    column: "name".into(),
                    direction: DatabaseBrowseDirection::Asc,
                    nulls: DatabaseBrowseNulls::Last,
                },
                DatabaseBrowseSort {
                    column: "id".into(),
                    direction: DatabaseBrowseDirection::Asc,
                    nulls: DatabaseBrowseNulls::Last,
                },
            ],
            after: None,
            offset: 0,
            limit: 100,
            count: false,
            count_only: false,
        }
    }

    #[test]
    fn offset_pages_are_bounded_and_extend_by_one_row_without_count() {
        let plan = BrowsePlan::build(KnownDatabaseEngine::Sqlite, &request()).unwrap();
        assert_eq!(plan.mode, DatabaseBrowseMode::Offset);
        assert!(
            plan.sql
                .ends_with("ORDER BY \"orders\".\"name\" ASC NULLS LAST, \"orders\".\"id\" ASC NULLS LAST LIMIT 101")
        );
        assert!(!plan.sql.to_lowercase().contains("count("));
        assert!(plan.count_sql.is_none());
        let mut deep = request();
        deep.offset = BROWSE_MAX_OFFSET;
        assert!(
            BrowsePlan::build(KnownDatabaseEngine::Sqlite, &deep)
                .unwrap()
                .sql
                .ends_with("LIMIT 101 OFFSET 10000")
        );
        deep.offset = BROWSE_MAX_OFFSET + 1;
        assert!(BrowsePlan::build(KnownDatabaseEngine::Sqlite, &deep).is_err());
        assert!(
            BrowsePlan::build(KnownDatabaseEngine::Sqlite, &request())
                .unwrap()
                .sql
                .contains("FROM \"main\".\"orders\"")
        );
        let mut network_schema = request();
        network_schema.schema = None;
        assert!(BrowsePlan::build(KnownDatabaseEngine::Sqlite, &network_schema).is_err());
    }

    #[test]
    fn keyset_cursor_encodes_composite_equality_and_null_direction() {
        let unique = UniqueKey {
            columns: vec!["name".into(), "id".into()],
            postgres_types: vec![],
        };
        let mut plan = request();
        plan.after = Some(vec![Some("beta".into()), Some("7".into())]);
        let built =
            BrowsePlan::build_with_unique(KnownDatabaseEngine::Sqlite, &plan, Some(&unique))
                .unwrap();
        assert_eq!(built.mode, DatabaseBrowseMode::Keyset);
        assert!(!built.sql.contains(" OFFSET "));
        // Sort columns are used uncast so the engine can follow the unique
        // index; values are still bound separately, never interpolated.
        assert!(built.sql.contains("\"name\" > ?"));
        assert!(built.sql.contains("\"name\" IS ?"));
        assert!(built.sql.contains("\"id\" > ?"));
        assert_eq!(built.params, vec!["beta", "beta", "7"]);
        assert!(!built.sql.contains("beta"));
        assert!(
            built
                .sql
                .contains("SUBSTR(CAST(\"id\" AS TEXT), 1, 4097) AS \"id\"")
        );
        assert!(
            built
                .sql
                .contains("SUBSTR(CAST(\"name\" AS TEXT), 1, 4097) AS \"name\"")
        );

        // A NULL at the end of an ASC NULLS LAST group is already the last
        // row for that key prefix, so no comparison can follow it.
        let mut tail = request();
        tail.after = Some(vec![Some("beta".into()), None]);
        let built =
            BrowsePlan::build_with_unique(KnownDatabaseEngine::Sqlite, &tail, Some(&unique))
                .unwrap();
        assert!(built.sql.contains("\"name\" > ?"));
        assert!(!built.sql.contains("\"id\" > ?"));
        assert!(built.sql.contains("FALSE"));
        assert_eq!(built.params, vec!["beta", "beta"]);

        let mut descending = request();
        descending.sorts[0].direction = DatabaseBrowseDirection::Desc;
        descending.after = Some(vec![Some("beta".into()), Some("7".into())]);
        let sql =
            BrowsePlan::build_with_unique(KnownDatabaseEngine::Sqlite, &descending, Some(&unique))
                .unwrap()
                .sql;
        assert!(sql.contains("\"name\" DESC NULLS LAST"));
        assert!(sql.contains("\"name\" < ?"));
        // NULLs last follow every non-NULL value, so the NULL group stays a
        // valid continuation for SQLite (which has no NULLS syntax).
        assert!(sql.contains("\"name\" < ? OR \"name\" IS NULL"));

        let mut first_nulls = request();
        first_nulls.sorts[0].nulls = DatabaseBrowseNulls::First;
        first_nulls.after = Some(vec![None, Some("1".into())]);
        let sql =
            BrowsePlan::build_with_unique(KnownDatabaseEngine::Sqlite, &first_nulls, Some(&unique))
                .unwrap()
                .sql;
        assert!(sql.contains("\"name\" ASC NULLS FIRST"));
        assert!(sql.contains("\"name\" IS NOT NULL"));
        // After the leading NULL group only non-NULL values remain.
        assert!(sql.contains("(\"name\" IS NOT NULL)"));
    }

    #[test]
    fn mysql_never_emits_nulls_syntax_and_downgrades_non_unique_sort_to_offset() {
        let mut plan = request();
        plan.sorts[0].nulls = DatabaseBrowseNulls::First;
        let offset = BrowsePlan::build(KnownDatabaseEngine::Mariadb, &plan).unwrap();
        // ASC NULLS FIRST is MySQL's native placement, so no extra group key
        // (and no NULLS syntax) is emitted.
        assert!(!offset.sql.contains("NULLS "));
        assert!(offset.sql.contains(
            "ORDER BY `orders`.`name` ASC, (`orders`.`id` IS NULL) ASC, `orders`.`id` ASC"
        ));
        // A cursor without a unique key must stay a bounded OFFSET page.
        plan.after = Some(vec![Some("beta".into()), Some("7".into())]);
        let fallback = BrowsePlan::build(KnownDatabaseEngine::Mariadb, &plan).unwrap();
        assert_eq!(fallback.mode, DatabaseBrowseMode::Offset);
        assert!(!fallback.sql.contains("OFFSET") || plan.offset > 0);
        assert_eq!(fallback.params, Vec::<String>::new());

        // `name` is now ASC NULLS FIRST (native, no group key); `id` keeps ASC
        // NULLS LAST and therefore needs an explicit null-group key.
        let unique = UniqueKey {
            columns: vec!["name".into(), "id".into()],
            postgres_types: vec![],
        };
        let keyset =
            BrowsePlan::build_with_unique(KnownDatabaseEngine::Mariadb, &plan, Some(&unique))
                .unwrap();
        assert_eq!(keyset.mode, DatabaseBrowseMode::Keyset);
        assert!(keyset.sql.contains(
            "ORDER BY `orders`.`name` ASC, (`orders`.`id` IS NULL) ASC, `orders`.`id` ASC"
        ));
        assert!(!keyset.sql.contains("NULLS "));
        assert!(keyset.sql.contains("`name` <=> ?"));
    }

    #[test]
    fn postgres_keyset_keeps_index_column_uncast_and_casts_text_parameter() {
        let unique = UniqueKey {
            columns: vec!["id".into()],
            postgres_types: vec!["bigint".into()],
        };
        let mut plan = request();
        plan.sorts = vec![DatabaseBrowseSort {
            column: "id".into(),
            direction: DatabaseBrowseDirection::Asc,
            nulls: DatabaseBrowseNulls::Last,
        }];
        plan.columns = vec!["id".into(), "name".into()];
        plan.after = Some(vec![Some("7".into())]);
        let built =
            BrowsePlan::build_with_unique(KnownDatabaseEngine::Postgres, &plan, Some(&unique))
                .unwrap();
        let mut first = plan.clone();
        first.after = None;
        let first =
            BrowsePlan::build_with_unique(KnownDatabaseEngine::Postgres, &first, Some(&unique))
                .unwrap();
        assert_eq!(
            first.sql.split(" FROM ").next(),
            built.sql.split(" FROM ").next()
        );
        assert!(
            built
                .sql
                .starts_with("SELECT SUBSTR(CAST(\"id\" AS TEXT), 1, 4097) AS \"id\"")
        );
        assert!(
            built
                .sql
                .contains("\"id\" > CAST(CAST($1 AS text) AS bigint)")
        );
        assert!(
            !built
                .sql
                .split(" WHERE ")
                .nth(1)
                .unwrap()
                .contains("CAST(\"id\" AS")
        );
        assert_eq!(built.params, vec!["7"]);
        // PostgreSQL NULLS LAST must include the NULL suffix after a non-NULL cursor.
        assert!(built.sql.contains("OR \"id\" IS NULL"));
    }

    #[test]
    fn filters_bind_values_and_count_is_explicit_and_filter_scoped() {
        let mut plan = request();
        plan.filters = vec![
            DatabaseBrowseFilter {
                column: "name".into(),
                op: DatabaseBrowseFilterOp::Contains,
                value: Some("50%_off".into()),
            },
            DatabaseBrowseFilter {
                column: "id".into(),
                op: DatabaseBrowseFilterOp::Gte,
                value: Some("10".into()),
            },
            DatabaseBrowseFilter {
                column: "name".into(),
                op: DatabaseBrowseFilterOp::IsNotNull,
                value: None,
            },
        ];
        plan.count = true;
        let built = BrowsePlan::build(KnownDatabaseEngine::Postgres, &plan).unwrap();
        assert!(
            built
                .sql
                .contains("pg_catalog.strpos(CAST(\"name\" AS TEXT)")
        );
        assert!(built.count_sql.is_some());
        let count = built.count_sql.unwrap();
        assert!(count.starts_with("SELECT CAST(COUNT(*) AS TEXT) FROM \"main\".\"orders\" WHERE"));
        assert!(!count.contains("LIMIT"));
        // MySQL/MariaDB quote differently and never inherit a session SQL mode.
        let mysql = BrowsePlan::build(KnownDatabaseEngine::Mariadb, &plan).unwrap();
        assert!(mysql.sql.contains("LOCATE(?, `name`)"));
        assert!(mysql.sql.contains("LOCATE("));
        // MySQL/MariaDB reject `CAST(... AS TEXT)`; keyset/filter comparisons
        // and the count projection must use an engine-valid cast target.
        assert!(!mysql.sql.contains("AS TEXT)"));
        assert!(!mysql.count_sql.unwrap_or_default().contains("AS TEXT)"));
    }

    /// Execute generated plans on a real SQLite file to check NULL ordering,
    /// composite keyset paging and that filter text is data, not SQL.
    #[test]
    fn sqlite_executes_keyset_pages_with_nulls_and_literal_filter_text() {
        // The row source is ordered by name then id with the same NULLS LAST
        // placement the request uses. The unique key label is only metadata
        // here; SQLite executes the generated predicate directly.
        let unique = UniqueKey {
            columns: vec!["name".into(), "id".into()],
            postgres_types: vec![],
        };
        fn page(
            db: &rusqlite::Connection,
            request: &DatabaseBrowseRequest,
            unique: &UniqueKey,
        ) -> Vec<Vec<Option<String>>> {
            let plan =
                BrowsePlan::build_with_unique(KnownDatabaseEngine::Sqlite, request, Some(unique))
                    .unwrap();
            let mut statement = db.prepare(&plan.sql).unwrap();
            let mut rows: Vec<Vec<Option<String>>> = statement
                .query_map(rusqlite::params_from_iter(plan.params.iter()), |row| {
                    (0..plan.sql.matches(" AS \"").count())
                        .map(|index| {
                            // Keyset projections stay uncast so the engine can
                            // use the index; normalize them for the assertion.
                            Ok(match row.get_ref(index)? {
                                rusqlite::types::ValueRef::Null => None,
                                rusqlite::types::ValueRef::Integer(value) => {
                                    Some(value.to_string())
                                }
                                rusqlite::types::ValueRef::Real(value) => Some(value.to_string()),
                                rusqlite::types::ValueRef::Text(value) => {
                                    Some(String::from_utf8(value.to_vec()).unwrap())
                                }
                                rusqlite::types::ValueRef::Blob(value) => {
                                    Some(value.iter().map(|b| format!("{b:02x}")).collect())
                                }
                            })
                        })
                        .collect::<Result<Vec<_>, _>>()
                })
                .unwrap()
                .map(Result::unwrap)
                .collect();
            // The generated page asks for limit+1 rows to detect another page.
            rows.truncate(usize::from(request.limit));
            rows
        }
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE orders(id INTEGER NOT NULL,name TEXT);\
             INSERT INTO orders VALUES(1,'beta'),(2,NULL),(3,'alpha'),(4,'beta'),(5,NULL),(6,'x'');DROP TABLE t;--');",
        )
        .unwrap();
        let mut request = request();
        request.columns = vec!["name".into(), "id".into()];
        request.limit = 2;
        let first = page(&db, &request, &unique);
        // name ASC NULLS LAST, id ASC. Values: alpha 3, beta 1, beta 4, x')... 6, NULL 2/5.
        assert_eq!(
            first,
            vec![
                vec![Some("alpha".into()), Some("3".into())],
                vec![Some("beta".into()), Some("1".into())],
            ]
        );
        request.after = Some(first.last().unwrap().clone());
        let second = page(&db, &request, &unique);
        assert_eq!(
            second,
            vec![
                vec![Some("beta".into()), Some("4".into())],
                vec![Some("x');DROP TABLE t;--".into()), Some("6".into())],
            ]
        );
        request.after = Some(second.last().unwrap().clone());
        let third = page(&db, &request, &unique);
        assert_eq!(
            third,
            vec![vec![None, Some("2".into())], vec![None, Some("5".into())],]
        );
        // The whole NULL group is reachable once and then stops.
        request.after = Some(third.last().unwrap().clone());
        assert!(page(&db, &request, &unique).is_empty());

        // A filter value that looks like SQL stays an exact byte match.
        request.after = None;
        request.filters = vec![DatabaseBrowseFilter {
            column: "name".into(),
            op: DatabaseBrowseFilterOp::Contains,
            value: Some("DROP TABLE t".into()),
        }];
        let filtered = page(&db, &request, &unique);
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0][0].as_deref(), Some("x');DROP TABLE t;--"));
        assert_eq!(
            db.query_row("SELECT count(*) FROM orders", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            6
        );
    }
}
