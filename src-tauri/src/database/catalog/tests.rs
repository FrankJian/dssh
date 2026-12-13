use super::*;
use crate::{
    database::{connection::DatabaseConnection, flow::FlowBudget},
    models::{database::*, database_catalog::*},
};
fn query(section: DatabaseCatalogSection) -> DatabaseCatalogQuery {
    DatabaseCatalogQuery {
        section,
        schema: Some("main".into()),
        object: Some("child".into()),
        search: String::new(),
        after: None,
        limit: 100,
    }
}
#[test]
fn collations_use_server_scope_and_bounded_name_order() {
    let mut q = query(DatabaseCatalogSection::Collations);
    q.object = None;
    assert!(q.validate().is_err());
    q.schema = None;
    q.after = Some("ascii_bin".into());
    q.search = "ascii".into();
    for engine in [KnownDatabaseEngine::Mysql, KnownDatabaseEngine::Mariadb] {
        let plan = CatalogPlan::build(engine, &q).unwrap();
        assert!(plan.directory);
        assert!(plan.exists.is_none());
        let sql = plan.sql.unwrap();
        assert!(
            sql.contains(
                "SELECT DISTINCT COLLATION_NAME AS name FROM information_schema.COLLATIONS"
            )
        );
        assert!(sql.contains("WHERE BINARY name>CONVERT(X'61736369695f62696e' USING utf8mb4)"));
        assert!(sql.ends_with("ORDER BY BINARY name LIMIT 101"));
    }
    for engine in [KnownDatabaseEngine::Sqlite, KnownDatabaseEngine::Postgres] {
        let plan = CatalogPlan::build(engine, &q).unwrap();
        assert!(plan.sql.is_none());
        assert!(plan.exists.is_none());
    }
}

#[test]
fn sqlite_large_catalog_pages_and_structure_do_not_scan_user_rows() {
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE parent(a INT,b INT,PRIMARY KEY(a,b)) WITHOUT ROWID;CREATE TABLE child(id INTEGER PRIMARY KEY,a INT,b INT,computed INT GENERATED ALWAYS AS (a+b) STORED,FOREIGN KEY(a,b) REFERENCES parent(a,b));CREATE INDEX child_ab ON child(a DESC,b) WHERE a IS NOT NULL;CREATE VIEW visible_view AS SELECT id,a FROM child;CREATE TABLE sentinel(value TEXT);").unwrap();
    let tx = db.unchecked_transaction().unwrap();
    for i in 0..2500 {
        tx.execute_batch(&format!(
            "CREATE TABLE table_{i:04}(id INTEGER PRIMARY KEY,value TEXT)"
        ))
        .unwrap();
    }
    tx.commit().unwrap();
    let mut q = query(DatabaseCatalogSection::Objects);
    q.object = None;
    q.limit = 73;
    let mut names = Vec::new();
    loop {
        let plan = CatalogPlan::build(KnownDatabaseEngine::Sqlite, &q).unwrap();
        let mut statement = db.prepare(plan.sql.as_ref().unwrap()).unwrap();
        let page = statement
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .map(Result::unwrap)
            .collect::<Vec<_>>();
        let more = page.len() > 73;
        let kept = page.into_iter().take(73).collect::<Vec<_>>();
        names.extend(kept.iter().cloned());
        if !more {
            break;
        }
        q.after = kept.last().cloned();
    }
    assert_eq!(names.len(), 2504);
    let unique = names.iter().collect::<std::collections::HashSet<_>>();
    assert_eq!(unique.len(), names.len());
    assert!(names.windows(2).all(|w| w[0] < w[1]));
    for section in [
        DatabaseCatalogSection::Columns,
        DatabaseCatalogSection::Indexes,
        DatabaseCatalogSection::ForeignKeys,
        DatabaseCatalogSection::Ddl,
    ] {
        let plan = CatalogPlan::build(KnownDatabaseEngine::Sqlite, &query(section)).unwrap();
        let mut s = db.prepare(plan.sql.as_ref().unwrap()).unwrap();
        let count = s.query_map([], |_| Ok(())).unwrap().count();
        assert!(count > 0, "{section:?}");
        if section == DatabaseCatalogSection::ForeignKeys {
            assert_eq!(count, 2);
        }
    }
    let malicious = "odd'\\\";DROP TABLE sentinel;--中🙂";
    db.execute_batch(&format!(
        "CREATE TABLE \"{}\"(id INT)",
        malicious.replace('"', "\"\"")
    ))
    .unwrap();
    let mut q = query(DatabaseCatalogSection::Columns);
    q.object = Some(malicious.into());
    let plan = CatalogPlan::build(KnownDatabaseEngine::Sqlite, &q).unwrap();
    assert_eq!(
        db.prepare(plan.sql.as_ref().unwrap())
            .unwrap()
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .map(Result::unwrap)
            .collect::<Vec<_>>(),
        vec!["id"]
    );
    db.execute("INSERT INTO sentinel VALUES ('still exists')", [])
        .unwrap();
}
#[tokio::test]
async fn sqlite_native_read_connection_preserves_composite_keys_and_marks_ddl_preview() {
    let directory = tempfile::tempdir().unwrap();
    let private = directory.path().join("private");
    std::fs::create_dir(&private).unwrap();
    let protected = private.join("app.sqlite");
    drop(rusqlite::Connection::open(&protected).unwrap());
    let path = directory.path().join("fixture.sqlite");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE parent(a INT,b INT,PRIMARY KEY(a,b));CREATE TABLE child(id INT,a INT,b INT,FOREIGN KEY(a,b) REFERENCES parent(a,b));CREATE INDEX child_a ON child(a DESC);").unwrap();
    db.execute_batch(&format!(
        "CREATE TABLE large_ddl(value TEXT DEFAULT '{}')",
        "x".repeat(5000)
    ))
    .unwrap();
    let connection = DatabaseConnection::connect(
        DatabaseConfig {
            name: "synthetic".into(),
            engine: DatabaseEngine("sqlite".into()),
            read_only: true,
            target: DatabaseTarget::File {
                path: path.to_string_lossy().into_owned(),
            },
        },
        None,
        None,
        None,
        protected,
    )
    .await
    .unwrap();
    let budget = FlowBudget::default();
    for section in [
        DatabaseCatalogSection::Columns,
        DatabaseCatalogSection::Indexes,
        DatabaseCatalogSection::ForeignKeys,
        DatabaseCatalogSection::Ddl,
    ] {
        let page = read::read(
            &connection,
            CatalogPlan::build(KnownDatabaseEngine::Sqlite, &query(section)).unwrap(),
            &budget,
            "v1".into(),
        )
        .await
        .unwrap();
        assert_eq!(page.status, DatabaseCatalogStatus::Complete);
        assert!(!page.rows.is_empty());
        if section == DatabaseCatalogSection::ForeignKeys {
            assert_eq!(page.rows.len(), 2);
            assert_eq!(page.rows[0][2].text.as_deref(), Some("a"));
            assert_eq!(page.rows[0][4].text.as_deref(), Some("a"));
            assert_eq!(page.rows[1][2].text.as_deref(), Some("b"));
            assert_eq!(page.rows[1][4].text.as_deref(), Some("b"));
        }
    }
    let mut q = query(DatabaseCatalogSection::Ddl);
    q.object = Some("large_ddl".into());
    let page = read::read(
        &connection,
        CatalogPlan::build(KnownDatabaseEngine::Sqlite, &q).unwrap(),
        &budget,
        "v2".into(),
    )
    .await
    .unwrap();
    assert_eq!(page.status, DatabaseCatalogStatus::Truncated);
    assert!(page.rows[0].iter().any(|c| c.truncated));
    assert_eq!(budget.build_bytes(), 0);
    let mut missing = query(DatabaseCatalogSection::ForeignKeys);
    missing.object = Some("absent_table".into());
    let page = read::read(
        &connection,
        CatalogPlan::build(KnownDatabaseEngine::Sqlite, &missing).unwrap(),
        &budget,
        "v3".into(),
    )
    .await
    .unwrap();
    assert_eq!(page.status, DatabaseCatalogStatus::Unavailable);
    assert!(page.rows.is_empty());
}
#[test]
fn metadata_inputs_are_bounded_and_sql_never_contains_raw_names_or_search() {
    for engine in [
        KnownDatabaseEngine::Postgres,
        KnownDatabaseEngine::Mysql,
        KnownDatabaseEngine::Mariadb,
        KnownDatabaseEngine::Sqlite,
    ] {
        let mut q = query(DatabaseCatalogSection::Objects);
        q.object = None;
        q.search = "'%_\\中;--".into();
        q.after = Some("z'\\;DROP TABLE x;--".into());
        let plan = CatalogPlan::build(engine, &q).unwrap();
        let sql = plan.sql.unwrap();
        assert!(!sql.contains(&q.search));
        assert!(!sql.contains(q.after.as_ref().unwrap()));
        assert!(sql.ends_with("LIMIT 101"));
        q.limit = 201;
        assert!(CatalogPlan::build(engine, &q).is_err());
    }
    let mut q = query(DatabaseCatalogSection::Columns);
    q.after = Some("deep".into());
    assert!(q.validate().is_err());
    q.after = None;
    q.schema = Some("attached".into());
    assert!(CatalogPlan::build(KnownDatabaseEngine::Sqlite, &q).is_err());
}
