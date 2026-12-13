//! Bounded metadata only. Requests contain object references, never executable SQL.
use super::database::DatabaseQueryTarget;
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseCatalogSection {
    Databases,
    Schemas,
    Collations,
    Objects,
    Columns,
    Indexes,
    ForeignKeys,
    Ddl,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseCatalogQuery {
    pub section: DatabaseCatalogSection,
    pub schema: Option<String>,
    pub object: Option<String>,
    pub search: String,
    pub after: Option<String>,
    pub limit: u16,
}
impl DatabaseCatalogQuery {
    pub fn validate(&self) -> AppResult<()> {
        use DatabaseCatalogSection::*;
        let name = |s: &str| {
            !s.is_empty() && s.len() <= 1024 && !s.chars().any(|c| c == '\0' || c.is_control())
        };
        let directory = matches!(self.section, Databases | Schemas | Collations | Objects);
        if self.limit == 0
            || self.limit > 200
            || self.search.len() > 256
            || self.search.chars().any(char::is_control)
            || self.schema.as_deref().is_some_and(|s| !name(s))
            || self.object.as_deref().is_some_and(|s| !name(s))
            || self.after.as_deref().is_some_and(|s| !name(s))
            || (matches!(self.section, Databases | Schemas | Collations)
                && (self.schema.is_some() || self.object.is_some()))
            || (self.section == Objects && (self.schema.is_none() || self.object.is_some()))
            || (!directory
                && (self.schema.is_none()
                    || self.object.is_none()
                    || self.after.is_some()
                    || !self.search.is_empty()))
        {
            return Err(AppError::new(
                "database_catalog_request",
                "结构查询范围或页大小无效。",
            ));
        }
        Ok(())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseCatalogRequest {
    pub target: DatabaseQueryTarget,
    pub query: DatabaseCatalogQuery,
    pub refresh: bool,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DatabaseCatalogStatus {
    Complete,
    Truncated,
    PermissionRequired,
    Unsupported,
    Unavailable,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseCatalogCell {
    pub text: Option<String>,
    pub truncated: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DatabaseCatalogPage {
    pub cache_version: String,
    pub status: DatabaseCatalogStatus,
    /// Stable aliases supplied by the internal query plan, not arbitrary user SQL.
    pub columns: Vec<String>,
    pub rows: Vec<Vec<DatabaseCatalogCell>>,
    pub next: Option<String>,
    /// Catalogs expose only objects visible to the authenticated metadata connection.
    pub visible_only: bool,
    pub note: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_contract_golden_is_strict_camel_case_and_preserves_composite_order() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/database-catalog.json"
        ))
        .unwrap();
        let query: DatabaseCatalogQuery = serde_json::from_value(fixture["query"].clone()).unwrap();
        query.validate().unwrap();
        assert_eq!(serde_json::to_value(query).unwrap(), fixture["query"]);
        let page: DatabaseCatalogPage = serde_json::from_value(fixture["page"].clone()).unwrap();
        assert_eq!(page.rows[0][2].text.as_deref(), Some("a"));
        assert_eq!(page.rows[1][2].text.as_deref(), Some("b"));
        assert_eq!(serde_json::to_value(page).unwrap(), fixture["page"]);
        let mut invalid = fixture["query"].clone();
        invalid["sql"] = "synthetic".into();
        assert!(serde_json::from_value::<DatabaseCatalogQuery>(invalid).is_err());
        let mut invalid = fixture["page"].clone();
        invalid["password"] = "synthetic".into();
        assert!(serde_json::from_value::<DatabaseCatalogPage>(invalid).is_err());
    }
}
