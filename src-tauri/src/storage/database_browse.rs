//! The last explicitly browsed object per connection. References only: no SQL,
//! filters, sort order, rows or credentials are persisted here.
use super::ProfileRepository;
use crate::error::{AppError, AppResult};
use rusqlite::OptionalExtension;

fn error<T>(_: T) -> AppError {
    AppError::new(
        "database_browse_store",
        "表浏览位置无法读取或保存，请重新选择对象。",
    )
}

fn valid_name(value: &str) -> bool {
    !value.is_empty() && value.len() <= 1024 && !value.chars().any(char::is_control)
}

impl ProfileRepository {
    pub fn database_browse_state(
        &self,
        profile_id: &str,
    ) -> AppResult<Option<(Option<String>, String)>> {
        if !valid_name(profile_id) {
            return Err(error("invalid profile id"));
        }
        self.connection()
            .map_err(error)?
            .query_row(
                "SELECT schema_name,table_name FROM database_browse_state WHERE profile_id=?1",
                [profile_id],
                |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(error)
    }

    pub fn save_database_browse_state(
        &self,
        profile_id: &str,
        schema: Option<&str>,
        table: &str,
    ) -> AppResult<()> {
        if !valid_name(profile_id)
            || !valid_name(table)
            || schema.is_some_and(|value| !valid_name(value))
        {
            return Err(error("invalid browse state"));
        }
        let connection = self.connection().map_err(error)?;
        let exists: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM database_profiles WHERE id=?1)",
                [profile_id],
                |row| row.get(0),
            )
            .map_err(error)?;
        if !exists {
            return Err(error("unknown profile"));
        }
        connection
            .execute(
                "INSERT INTO database_browse_state (profile_id,schema_name,table_name,updated_at) VALUES (?1,?2,?3,unixepoch()) ON CONFLICT(profile_id) DO UPDATE SET schema_name=excluded.schema_name,table_name=excluded.table_name,updated_at=excluded.updated_at",
                rusqlite::params![profile_id, schema, table],
            )
            .map_err(error)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::database::DatabaseProfile;

    fn fixture() -> (tempfile::TempDir, ProfileRepository, String) {
        let dir = tempfile::tempdir().unwrap();
        let repo = ProfileRepository::initialize(dir.path(), "test.sqlite").unwrap();
        let value: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/database-contract.json"
        ))
        .unwrap();
        let profile: DatabaseProfile = serde_json::from_value(value["profile"].clone()).unwrap();
        let profile = repo
            .save_database_config(None, None, &profile.config, None)
            .unwrap();
        (dir, repo, profile.id)
    }

    #[test]
    fn browse_state_roundtrips_schema_and_never_stores_query_state() {
        let (_dir, repo, profile) = fixture();
        assert_eq!(repo.database_browse_state(&profile).unwrap(), None);
        repo.save_database_browse_state(&profile, Some("public"), "orders")
            .unwrap();
        repo.save_database_browse_state(&profile, None, "events")
            .unwrap();
        assert_eq!(
            repo.database_browse_state(&profile).unwrap(),
            Some((None, "events".into()))
        );
        let connection = repo.connection().unwrap();
        let columns: Vec<String> = connection
            .prepare("SELECT name FROM pragma_table_info('database_browse_state')")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            columns,
            ["profile_id", "schema_name", "table_name", "updated_at"]
        );
        drop(connection);
        assert!(
            repo.save_database_browse_state("missing", None, "orders")
                .is_err()
        );
        assert!(repo.save_database_browse_state(&profile, None, "").is_err());
        assert!(
            repo.save_database_browse_state(&profile, Some("bad\nschema"), "orders")
                .is_err()
        );
    }

    #[test]
    fn deleting_a_profile_removes_only_its_browse_state() {
        let (_dir, repo, profile) = fixture();
        repo.save_database_browse_state(&profile, Some("public"), "orders")
            .unwrap();
        let revision = repo.get_database_profile(&profile).unwrap().revision;
        repo.delete_database_config(&profile, &revision).unwrap();
        assert_eq!(repo.database_browse_state(&profile).unwrap(), None);
    }
}
