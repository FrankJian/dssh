//! Generated table-browse contracts. Requests carry object references, column
//! names and literal filter values; they never carry executable user SQL.
use super::database::DatabaseQueryTarget;
use super::database_catalog::DatabaseCatalogCell;
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};

pub const BROWSE_MAX_OFFSET: u32 = 10_000;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseBrowseDirection {
    Asc,
    Desc,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseBrowseNulls {
    First,
    Last,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseBrowseFilterOp {
    Eq,
    Ne,
    Lt,
    Lte,
    Gt,
    Gte,
    Contains,
    IsNull,
    IsNotNull,
}

impl DatabaseBrowseFilterOp {
    fn needs_value(self) -> bool {
        !matches!(self, Self::IsNull | Self::IsNotNull)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseBrowseFilter {
    pub column: String,
    pub op: DatabaseBrowseFilterOp,
    /// Omitted only for `isNull` / `isNotNull`; bounded to 4 KiB.
    pub value: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseBrowseSort {
    pub column: String,
    pub direction: DatabaseBrowseDirection,
    pub nulls: DatabaseBrowseNulls,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseBrowseRequest {
    pub target: DatabaseQueryTarget,
    pub schema: Option<String>,
    pub table: String,
    /// Explicit selected columns; an empty list would hide schema drift.
    pub columns: Vec<String>,
    pub filters: Vec<DatabaseBrowseFilter>,
    /// Sort order including a unique tiebreak column; required for both modes.
    pub sorts: Vec<DatabaseBrowseSort>,
    /// Keyset cursor matching `sorts`; `None` values are SQL NULLs.
    pub after: Option<Vec<Option<String>>>,
    /// Only used when `after` is absent; capped at 10,000 rows.
    pub offset: u32,
    pub limit: u16,
    /// Explicit, cancellable-by-budget full count; never implicit.
    pub count: bool,
    #[serde(default)]
    pub count_only: bool,
}

fn name(value: &str) -> bool {
    !value.is_empty() && value.len() <= 1024 && !value.chars().any(char::is_control)
}

fn value(value: Option<&String>) -> AppResult<()> {
    match value {
        Some(value) if value.len() > 4096 || value.contains('\0') => Err(AppError::new(
            "database_browse_request",
            "过滤值超过 4 KiB 或包含不允许的字符。",
        )),
        _ => Ok(()),
    }
}

impl DatabaseBrowseRequest {
    pub fn validate(&self) -> AppResult<()> {
        if !name(&self.table)
            || self.schema.as_deref().is_some_and(|s| !name(s))
            || self.columns.is_empty()
            || self.columns.len() > 512
            || self.columns.iter().any(|c| !name(c))
            || self.filters.len() > 64
            || (self.sorts.is_empty() && self.after.is_some())
            || (self.count_only && (!self.count || self.after.is_some() || self.offset != 0))
            || self.sorts.len() > 8
            || !(1..=500).contains(&self.limit)
            || self.offset > BROWSE_MAX_OFFSET
            || self
                .after
                .as_ref()
                .is_some_and(|v| v.len() != self.sorts.len())
        {
            return Err(AppError::new(
                "database_browse_request",
                "表浏览的列、排序或分页范围无效。",
            ));
        }
        let mut seen = std::collections::HashSet::new();
        if self.columns.iter().any(|c| !seen.insert(c)) {
            return Err(AppError::new(
                "database_browse_request",
                "表浏览不能重复选择同一列。",
            ));
        }
        for filter in &self.filters {
            if !name(&filter.column)
                || (filter.op.needs_value() != filter.value.is_some())
                || filter
                    .value
                    .as_ref()
                    .is_some_and(|_| value(filter.value.as_ref()).is_err())
            {
                return Err(AppError::new(
                    "database_browse_request",
                    "表浏览过滤条件无效。",
                ));
            }
        }
        let sorted: std::collections::HashSet<_> =
            self.sorts.iter().map(|s| s.column.as_str()).collect();
        if sorted.len() != self.sorts.len() || self.sorts.iter().any(|s| !name(&s.column)) {
            return Err(AppError::new(
                "database_browse_request",
                "表浏览排序必须使用互不重复的有效列。",
            ));
        }
        if self
            .after
            .as_ref()
            .is_some_and(|values| values.iter().any(|v| value(v.as_ref()).is_err()))
        {
            return Err(AppError::new("database_browse_request", "分页游标无效。"));
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseBrowseMode {
    Keyset,
    Offset,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseBrowseTarget {
    pub schema: Option<String>,
    pub table: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseBrowsePage {
    pub statements: Vec<DatabaseBrowseStatement>,
    pub mode: DatabaseBrowseMode,
    /// Offset of the first row when in offset mode; zero for keyset pages.
    pub offset: u32,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<DatabaseCatalogCell>>,
    /// Whether at least one additional row was observed beyond this page.
    pub has_more: bool,
    /// Cursor for the next page; only present when an extra row was observed.
    pub next: Option<Vec<Option<String>>>,
    /// Exact count only when the caller explicitly requested it.
    pub count: Option<String>,
    /// This is a live page, not a consistent snapshot.
    pub live: bool,
    pub note: Option<String>,
}

/// Actual generated, parameterized statements. Returned only to their owner;
/// never written to the layout store, ordinary logs or query history.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseBrowseStatement {
    pub sql: String,
    pub parameters: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> DatabaseBrowseRequest {
        DatabaseBrowseRequest {
            target: DatabaseQueryTarget {
                session_id: "session".into(),
                session_generation: "generation".into(),
            },
            schema: Some("public".into()),
            table: "orders".into(),
            columns: vec!["id".into(), "name".into()],
            filters: vec![],
            sorts: vec![DatabaseBrowseSort {
                column: "id".into(),
                direction: DatabaseBrowseDirection::Asc,
                nulls: DatabaseBrowseNulls::Last,
            }],
            after: None,
            offset: 0,
            limit: 100,
            count: false,
            count_only: false,
        }
    }

    #[test]
    fn browse_request_strictly_validates_limits_cursor_shape_and_unknown_fields() {
        request().validate().unwrap();
        for mutate in [
            |r: &mut DatabaseBrowseRequest| r.columns.clear(),
            |r: &mut DatabaseBrowseRequest| r.columns = vec!["id".into(), "id".into()],
            |r: &mut DatabaseBrowseRequest| {
                r.sorts.clear();
                r.after = Some(vec![]);
            },
            |r: &mut DatabaseBrowseRequest| r.count_only = true,
            |r: &mut DatabaseBrowseRequest| r.limit = 0,
            |r: &mut DatabaseBrowseRequest| r.limit = 501,
            |r: &mut DatabaseBrowseRequest| r.offset = BROWSE_MAX_OFFSET + 1,
            |r: &mut DatabaseBrowseRequest| r.after = Some(vec![]),
            |r: &mut DatabaseBrowseRequest| r.after = Some(vec![Some("x".repeat(4097))]),
            |r: &mut DatabaseBrowseRequest| {
                r.filters = vec![DatabaseBrowseFilter {
                    column: "id".into(),
                    op: DatabaseBrowseFilterOp::IsNull,
                    value: Some("x".into()),
                }]
            },
        ] {
            let mut invalid = request();
            mutate(&mut invalid);
            assert!(invalid.validate().is_err());
        }
        let json = serde_json::to_value(request()).unwrap();
        assert_eq!(json["limit"], 100);
        let mut extra = json.clone();
        extra["sql"] = "synthetic".into();
        assert!(serde_json::from_value::<DatabaseBrowseRequest>(extra).is_err());
    }
}
