//! Validates that a requested table-browse sort is a unique index (or the
//! SQLite rowid primary key). Only catalog metadata is inspected here; no user
//! values or executable SQL are involved.
use crate::models::{
    database::KnownDatabaseEngine, database_browse::DatabaseBrowseSort,
    database_catalog::DatabaseCatalogPage,
};
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Direction {
    Asc,
    Desc,
}

#[derive(Clone, Debug)]
struct KeyColumn {
    name: String,
    direction: Direction,
    nulls_first: bool,
}

#[derive(Default)]
struct IndexParts {
    unique: bool,
    valid: bool,
    partial: bool,
    expression_free: bool,
    visible: bool,
    malformed: bool,
    keys: Vec<(u32, KeyColumn)>,
}

fn text(page: &DatabaseCatalogPage, row: usize, column: usize) -> Option<&str> {
    let cell = page.rows.get(row)?.get(column)?;
    if cell.truncated {
        return None;
    }
    cell.text.as_deref()
}

fn truthy(value: Option<&str>) -> bool {
    matches!(
        value.map(str::to_ascii_lowercase).as_deref(),
        Some("1" | "t" | "true" | "yes")
    )
}

fn position(value: Option<&str>) -> Option<u32> {
    value.and_then(|value| value.parse().ok())
}

/// Column type and nullability, keyed by exact column name.
pub type ColumnInfo = HashMap<String, (String, bool)>;

/// Parses the cached columns page. Returns `None` when metadata is incomplete:
/// a truncated or unavailable page could silently make a nullable column look
/// required or hide a primary-key member.
pub fn column_info(
    engine: KnownDatabaseEngine,
    page: Option<&DatabaseCatalogPage>,
) -> Option<ColumnInfo> {
    let page = page.filter(|page| {
        page.status == crate::models::database_catalog::DatabaseCatalogStatus::Complete
    })?;
    let mut columns = HashMap::new();
    for row in 0..page.rows.len() {
        let name = text(page, row, 0)?;
        if name.is_empty() {
            return None;
        }
        let type_name = text(page, row, 2).unwrap_or_default();
        let not_null = match engine {
            KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb => {
                text(page, row, 3).is_some_and(|value| value.eq_ignore_ascii_case("NO"))
            }
            _ => truthy(text(page, row, 3)),
        };
        if columns
            .insert(name.to_owned(), (type_name.to_owned(), not_null))
            .is_some()
        {
            return None;
        }
    }
    Some(columns)
}

fn key_column(
    engine: KnownDatabaseEngine,
    column: Option<&str>,
    descending: Option<bool>,
) -> Option<KeyColumn> {
    let name = column.filter(|name| !name.is_empty())?;
    let descending = descending?;
    // PostgreSQL exposes both flags. SQLite/MySQL expose only ASC/DESC, whose
    // implicit NULL placement is ASC -> first, DESC -> last.
    let (direction, nulls_first) = if descending {
        (Direction::Desc, false)
    } else {
        (Direction::Asc, true)
    };
    let _ = engine;
    Some(KeyColumn {
        name: name.to_owned(),
        direction,
        nulls_first,
    })
}

fn parse_index_parts(
    engine: KnownDatabaseEngine,
    page: &DatabaseCatalogPage,
    row: usize,
    parts: &mut IndexParts,
) {
    match engine {
        KnownDatabaseEngine::Sqlite => {
            // index_name,is_unique,origin,partial,position,column_name,
            // descending,collation,is_key
            parts.unique &= truthy(text(page, row, 1));
            parts.partial |= truthy(text(page, row, 3));
            parts.valid = true;
            parts.visible = true;
            let column = text(page, row, 5);
            parts.expression_free &= column.is_some();
            if truthy(text(page, row, 8)) && !truthy(text(page, row, 3)) {
                let descending = truthy(text(page, row, 6));
                let (Some(key), Some(position)) = (
                    key_column(engine, column, Some(descending)),
                    position(text(page, row, 4)),
                ) else {
                    parts.malformed = true;
                    return;
                };
                parts.keys.push((position, key));
            }
        }
        KnownDatabaseEngine::Postgres => {
            // index_name,is_unique,is_primary,is_valid,position,column_name,
            // is_key,descending,nulls_first,expression,predicate,definition
            parts.unique &= truthy(text(page, row, 1));
            parts.valid &= truthy(text(page, row, 3));
            parts.partial |= text(page, row, 10).is_some_and(|value| !value.is_empty());
            parts.expression_free &= text(page, row, 9).is_none_or(str::is_empty);
            parts.visible = true;
            if truthy(text(page, row, 6)) {
                let descending = truthy(text(page, row, 7));
                let nulls_first = truthy(text(page, row, 8));
                let (Some(name), Some(position)) = (
                    text(page, row, 5).filter(|name| !name.is_empty()),
                    position(text(page, row, 4)),
                ) else {
                    parts.malformed = true;
                    return;
                };
                parts.keys.push((
                    position,
                    KeyColumn {
                        name: name.to_owned(),
                        direction: if descending {
                            Direction::Desc
                        } else {
                            Direction::Asc
                        },
                        nulls_first,
                    },
                ));
            }
        }
        KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb => {
            // index_name,non_unique,position,column_name,direction,
            // prefix_length,kind,expression,visible|ignored
            parts.unique &= text(page, row, 1) == Some("0");
            parts.valid = true;
            parts.partial = false;
            parts.expression_free &= text(page, row, 7).is_none_or(str::is_empty);
            // information_schema.STATISTICS.IS_VISIBLE is YES/NO; a missing
            // value (older MariaDB) means the index is visible.
            parts.visible &=
                text(page, row, 8).is_none_or(|value| value.eq_ignore_ascii_case("YES"));
            if text(page, row, 5).is_some_and(|value| !value.is_empty()) {
                // Prefix parts cannot serve a full-value sort.
                parts.expression_free = false;
            }
            let descending = match text(page, row, 4) {
                Some(value) if value.eq_ignore_ascii_case("A") => Some(false),
                Some(value) if value.eq_ignore_ascii_case("D") => Some(true),
                _ => None,
            };
            let Some(key) = key_column(engine, text(page, row, 3), descending) else {
                parts.expression_free = false;
                return;
            };
            let Some(position) = position(text(page, row, 2)) else {
                parts.malformed = true;
                return;
            };
            parts.keys.push((position, key));
        }
    }
}

fn matches(keys: &[KeyColumn], sorts: &[DatabaseBrowseSort], columns: &ColumnInfo) -> bool {
    if keys.len() != sorts.len() || keys.is_empty() {
        return false;
    }
    let mut forward = true;
    let mut reverse = true;
    for (key, sort) in keys.iter().zip(sorts) {
        if key.name != sort.column {
            return false;
        }
        let not_null = columns
            .get(&key.name)
            .is_some_and(|(_, not_null)| *not_null);
        let wanted = match sort.direction {
            crate::models::database_browse::DatabaseBrowseDirection::Asc => Direction::Asc,
            crate::models::database_browse::DatabaseBrowseDirection::Desc => Direction::Desc,
        };
        let nulls_first = sort.nulls == crate::models::database_browse::DatabaseBrowseNulls::First;
        // When the key cannot contain NULL, both placements return the same
        // rows, so either request is safe. Otherwise the index ordering must
        // match exactly or the scan cannot follow the cursor.
        let nulls_ok = |index_nulls_first: bool, flip: bool| {
            not_null || nulls_first == (index_nulls_first ^ flip)
        };
        forward &= wanted == key.direction && nulls_ok(key.nulls_first, false);
        reverse &= wanted != key.direction && nulls_ok(key.nulls_first, true);
    }
    forward || reverse
}

/// Returns the ordered unique key that exactly covers `sorts`, if one exists.
/// Partial, expression, prefix and invisible indexes are rejected because they
/// cannot order a full-value keyset scan.
pub fn unique_key(
    engine: KnownDatabaseEngine,
    indexes: Option<&DatabaseCatalogPage>,
    columns: Option<&ColumnInfo>,
    sorts: &[DatabaseBrowseSort],
) -> Option<Vec<String>> {
    let columns = columns?;
    let indexes = indexes.filter(|page| {
        page.status == crate::models::database_catalog::DatabaseCatalogStatus::Complete
    });
    let Some(indexes) = indexes else {
        return sqlite_rowid_key(engine, columns, sorts);
    };
    let mut grouped: HashMap<&str, IndexParts> = HashMap::new();
    for row in 0..indexes.rows.len() {
        let Some(name) = text(indexes, row, 0) else {
            continue;
        };
        let parts = grouped.entry(name).or_insert_with(|| IndexParts {
            unique: true,
            valid: true,
            partial: false,
            expression_free: true,
            visible: true,
            malformed: false,
            keys: Vec::new(),
        });
        parse_index_parts(engine, indexes, row, parts);
    }
    for parts in grouped.into_values() {
        if parts.malformed
            || !parts.unique
            || !parts.valid
            || parts.partial
            || !parts.expression_free
            || !parts.visible
        {
            continue;
        }
        let mut keys = parts.keys;
        keys.sort_by_key(|(position, _)| *position);
        let keys = keys.into_iter().map(|(_, key)| key).collect::<Vec<_>>();
        if matches(&keys, sorts, columns)
            && keys.iter().all(|key| {
                let Some((type_name, _)) = columns.get(&key.name) else {
                    return false;
                };
                types_usable(engine, type_name)
            })
        {
            return Some(keys.into_iter().map(|key| key.name).collect());
        }
    }
    sqlite_rowid_key(engine, columns, sorts)
}

fn types_usable(engine: KnownDatabaseEngine, type_name: &str) -> bool {
    match engine {
        // MySQL binds text and lets the column type coerce it. PostgreSQL needs
        // a castable type name, and SQLite needs a declared affinity so a text
        // cursor comparison follows the same order as the index.
        KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb => true,
        KnownDatabaseEngine::Postgres => postgres_type(type_name).is_some(),
        KnownDatabaseEngine::Sqlite => !type_name.trim().is_empty(),
    }
}

/// `INTEGER PRIMARY KEY` is the rowid and has no entry in `pragma_index_list`.
/// It is nevertheless a unique ascending key, and its values are never NULL.
fn sqlite_rowid_key(
    engine: KnownDatabaseEngine,
    columns: &ColumnInfo,
    sorts: &[DatabaseBrowseSort],
) -> Option<Vec<String>> {
    if engine != KnownDatabaseEngine::Sqlite || sorts.len() != 1 {
        return None;
    }
    let (name, (type_name, _)) = columns.get_key_value(&sorts[0].column)?;
    if !type_name.eq_ignore_ascii_case("INTEGER") {
        return None;
    }
    Some(vec![name.clone()])
}

/// PostgreSQL `format_type` output is server-supplied, but still restricted to
/// the characters that can appear in a type expression. Rejecting anything else
/// keeps a malformed catalog value from changing the generated statement.
pub fn postgres_type(type_name: &str) -> Option<String> {
    let value = type_name.trim();
    if value.is_empty()
        || value.len() > 128
        || !value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || " _.\"()[],+-".contains(c))
    {
        return None;
    }
    Some(value.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::database_browse::{
        DatabaseBrowseDirection, DatabaseBrowseNulls, DatabaseBrowseSort,
    };
    use crate::models::database_catalog::{DatabaseCatalogCell, DatabaseCatalogStatus};

    fn page(rows: Vec<Vec<Option<&str>>>) -> DatabaseCatalogPage {
        DatabaseCatalogPage {
            cache_version: "1".into(),
            status: DatabaseCatalogStatus::Complete,
            columns: vec![],
            rows: rows
                .into_iter()
                .map(|row| {
                    row.into_iter()
                        .map(|text| DatabaseCatalogCell {
                            text: text.map(str::to_owned),
                            truncated: false,
                        })
                        .collect()
                })
                .collect(),
            next: None,
            visible_only: true,
            note: None,
        }
    }

    fn sorts(
        values: &[(&str, DatabaseBrowseDirection, DatabaseBrowseNulls)],
    ) -> Vec<DatabaseBrowseSort> {
        values
            .iter()
            .map(|(column, direction, nulls)| DatabaseBrowseSort {
                column: (*column).into(),
                direction: *direction,
                nulls: *nulls,
            })
            .collect()
    }

    fn columns(values: &[(&str, &str, bool)]) -> ColumnInfo {
        values
            .iter()
            .map(|(name, ty, not_null)| ((*name).to_owned(), ((*ty).to_owned(), *not_null)))
            .collect()
    }

    #[test]
    fn postgres_uses_full_unique_index_and_can_scan_in_reverse() {
        let index = page(vec![
            vec![
                Some("orders_key"),
                Some("true"),
                Some("false"),
                Some("true"),
                Some("1"),
                Some("tenant"),
                Some("true"),
                Some("false"),
                Some("false"),
                Some(""),
                Some(""),
                Some(""),
            ],
            vec![
                Some("orders_key"),
                Some("true"),
                Some("false"),
                Some("true"),
                Some("2"),
                Some("id"),
                Some("true"),
                Some("false"),
                Some("false"),
                Some(""),
                Some(""),
                Some(""),
            ],
        ]);
        let columns = columns(&[("tenant", "text", true), ("id", "bigint", true)]);
        let forward = sorts(&[
            (
                "tenant",
                DatabaseBrowseDirection::Asc,
                DatabaseBrowseNulls::Last,
            ),
            (
                "id",
                DatabaseBrowseDirection::Asc,
                DatabaseBrowseNulls::Last,
            ),
        ]);
        assert_eq!(
            unique_key(
                KnownDatabaseEngine::Postgres,
                Some(&index),
                Some(&columns),
                &forward
            ),
            Some(vec!["tenant".into(), "id".into()])
        );
        let reversed = sorts(&[
            (
                "tenant",
                DatabaseBrowseDirection::Desc,
                DatabaseBrowseNulls::First,
            ),
            (
                "id",
                DatabaseBrowseDirection::Desc,
                DatabaseBrowseNulls::First,
            ),
        ]);
        assert_eq!(
            unique_key(
                KnownDatabaseEngine::Postgres,
                Some(&index),
                Some(&columns),
                &reversed
            ),
            Some(vec!["tenant".into(), "id".into()])
        );
        // Mixed directions cannot use this index.
        let mixed = sorts(&[
            (
                "tenant",
                DatabaseBrowseDirection::Asc,
                DatabaseBrowseNulls::Last,
            ),
            (
                "id",
                DatabaseBrowseDirection::Desc,
                DatabaseBrowseNulls::First,
            ),
        ]);
        assert_eq!(
            unique_key(
                KnownDatabaseEngine::Postgres,
                Some(&index),
                Some(&columns),
                &mixed
            ),
            None
        );
        // A shorter sort is not unique and must fall back to OFFSET.
        assert_eq!(
            unique_key(
                KnownDatabaseEngine::Postgres,
                Some(&index),
                Some(&columns),
                &sorts(&[(
                    "tenant",
                    DatabaseBrowseDirection::Asc,
                    DatabaseBrowseNulls::Last
                )])
            ),
            None
        );
    }

    #[test]
    fn partial_expression_prefix_and_invisible_indexes_are_rejected() {
        let partial = page(vec![vec![
            Some("partial_key"),
            Some("true"),
            Some("false"),
            Some("true"),
            Some("1"),
            Some("id"),
            Some("true"),
            Some("false"),
            Some("false"),
            Some(""),
            Some("id > 10"),
            Some(""),
        ]]);
        let expression = page(vec![vec![
            Some("expr_key"),
            Some("true"),
            Some("false"),
            Some("true"),
            Some("1"),
            Some(""),
            Some("true"),
            Some("false"),
            Some("false"),
            Some("lower(id)"),
            Some(""),
            Some(""),
        ]]);
        let column_map = columns(&[("id", "bigint", true)]);
        let wanted = sorts(&[(
            "id",
            DatabaseBrowseDirection::Asc,
            DatabaseBrowseNulls::Last,
        )]);
        for index in [&partial, &expression] {
            assert_eq!(
                unique_key(
                    KnownDatabaseEngine::Postgres,
                    Some(index),
                    Some(&column_map),
                    &wanted
                ),
                None
            );
        }
        let prefix = page(vec![vec![
            Some("prefix_key"),
            Some("0"),
            Some("1"),
            Some("name"),
            Some("A"),
            Some("4"),
            Some("BTREE"),
            Some(""),
            Some("YES"),
        ]]);
        let name_columns = columns(&[("name", "varchar(255)", true)]);
        assert_eq!(
            unique_key(
                KnownDatabaseEngine::Mysql,
                Some(&prefix),
                Some(&name_columns),
                &sorts(&[(
                    "name",
                    DatabaseBrowseDirection::Asc,
                    DatabaseBrowseNulls::Last
                )])
            ),
            None
        );
        let invisible = page(vec![vec![
            Some("hidden_key"),
            Some("0"),
            Some("1"),
            Some("name"),
            Some("A"),
            Some(""),
            Some("BTREE"),
            Some(""),
            Some("NO"),
        ]]);
        assert_eq!(
            unique_key(
                KnownDatabaseEngine::Mysql,
                Some(&invisible),
                Some(&name_columns),
                &sorts(&[(
                    "name",
                    DatabaseBrowseDirection::Asc,
                    DatabaseBrowseNulls::Last
                )])
            ),
            None
        );
    }

    #[test]
    fn sqlite_requires_declared_affinity_and_supports_rowid_primary_key() {
        let index = page(vec![vec![
            Some("by_name"),
            Some("true"),
            Some("u"),
            Some("0"),
            Some("0"),
            Some("name"),
            Some("0"),
            Some("BINARY"),
            Some("1"),
        ]]);
        let typed = columns(&[("name", "TEXT", true)]);
        assert_eq!(
            unique_key(
                KnownDatabaseEngine::Sqlite,
                Some(&index),
                Some(&typed),
                &sorts(&[(
                    "name",
                    DatabaseBrowseDirection::Asc,
                    DatabaseBrowseNulls::Last
                )])
            ),
            Some(vec!["name".into()])
        );
        let untyped = columns(&[("name", "", true)]);
        assert_eq!(
            unique_key(
                KnownDatabaseEngine::Sqlite,
                Some(&index),
                Some(&untyped),
                &sorts(&[(
                    "name",
                    DatabaseBrowseDirection::Asc,
                    DatabaseBrowseNulls::Last
                )])
            ),
            None
        );
        let rowid = columns(&[("id", "INTEGER", true), ("value", "TEXT", false)]);
        assert_eq!(
            unique_key(
                KnownDatabaseEngine::Sqlite,
                None,
                Some(&rowid),
                &sorts(&[(
                    "id",
                    DatabaseBrowseDirection::Desc,
                    DatabaseBrowseNulls::Last
                )])
            ),
            Some(vec!["id".into()])
        );
        // A non-INTEGER declared primary key has an autoindex; without one in
        // the metadata there is no proof of uniqueness.
        let text_pk = columns(&[("code", "TEXT", true)]);
        assert_eq!(
            unique_key(
                KnownDatabaseEngine::Sqlite,
                None,
                Some(&text_pk),
                &sorts(&[(
                    "code",
                    DatabaseBrowseDirection::Asc,
                    DatabaseBrowseNulls::Last
                )])
            ),
            None
        );
    }
}
