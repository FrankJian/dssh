use crate::{
    error::{AppError, AppResult},
    models::{database::KnownDatabaseEngine, database_catalog::*},
};

pub struct CatalogPlan {
    pub sql: Option<String>,
    pub exists: Option<String>,
    pub directory: bool,
    pub limit: usize,
}
fn hex(text: &str) -> String {
    text.as_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
fn literal(engine: KnownDatabaseEngine, text: &str) -> String {
    let bytes = hex(text);
    match engine {
        KnownDatabaseEngine::Postgres => {
            format!("pg_catalog.convert_from(pg_catalog.decode('{bytes}','hex'),'UTF8')")
        }
        KnownDatabaseEngine::Sqlite => format!("CAST(X'{bytes}' AS TEXT)"),
        _ => format!("CONVERT(X'{bytes}' USING utf8mb4)"),
    }
}
fn ident(engine: KnownDatabaseEngine, text: &str) -> String {
    if matches!(
        engine,
        KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb
    ) {
        format!("`{}`", text.replace('`', "``"))
    } else {
        format!("\"{}\"", text.replace('"', "\"\""))
    }
}
impl CatalogPlan {
    pub fn build(engine: KnownDatabaseEngine, query: &DatabaseCatalogQuery) -> AppResult<Self> {
        query.validate()?;
        use DatabaseCatalogSection::*;
        if engine == KnownDatabaseEngine::Sqlite
            && !matches!(query.section, Databases | Schemas | Collations)
            && query.schema.as_deref() != Some("main")
        {
            return Err(AppError::new(
                "database_catalog_scope",
                "SQLite 结构查询仅针对配置文件的 main 数据库。",
            ));
        }
        let directory = matches!(query.section, Databases | Schemas | Collations | Objects);
        let s = literal(engine, query.schema.as_deref().unwrap_or(""));
        let t = literal(engine, query.object.as_deref().unwrap_or(""));
        let n = usize::from(query.limit) + 1;
        let index_extra = if engine == KnownDatabaseEngine::Mysql {
            "EXPRESSION AS expression,IS_VISIBLE AS visible"
        } else {
            "NULL AS expression,IGNORED AS ignored"
        };
        let base=match engine {
   KnownDatabaseEngine::Sqlite=>match query.section {
    Databases|Schemas=>Some("SELECT 'main' AS name".into()),
    Collations=>None,
    Objects=>{if query.schema.as_deref()!=Some("main"){return Err(AppError::new("database_catalog_scope","SQLite 结构查询仅针对配置文件的 main 数据库。"));}Some("SELECT name,type AS kind FROM main.sqlite_schema WHERE type IN ('table','view') AND name NOT GLOB 'sqlite_*'".into())},
    Columns=>Some(format!("SELECT name,CAST(cid AS TEXT) AS ordinal,type,CAST(\"notnull\" AS TEXT) AS not_null,dflt_value AS default_value,CAST(pk AS TEXT) AS primary_position,CAST(hidden AS TEXT) AS hidden FROM pragma_table_xinfo({t},{s}) ORDER BY cid LIMIT {n}")),
    Indexes=>Some(format!("SELECT l.name AS index_name,CAST(l.\"unique\" AS TEXT) AS is_unique,l.origin,CAST(l.partial AS TEXT) AS partial,CAST(x.seqno AS TEXT) AS position,x.name AS column_name,CAST(x.desc AS TEXT) AS descending,x.coll AS collation,CAST(x.key AS TEXT) AS is_key FROM pragma_index_list({t},{s}) AS l JOIN pragma_index_xinfo(l.name,{s}) AS x ORDER BY l.name,x.seqno LIMIT {n}")),
    ForeignKeys=>Some(format!("SELECT CAST(id AS TEXT) AS constraint_id,CAST(seq AS TEXT) AS position,\"from\" AS column_name,\"table\" AS target_table,\"to\" AS target_column,on_update,on_delete,\"match\" FROM pragma_foreign_key_list({t},{s}) ORDER BY id,seq LIMIT {n}")),
    Ddl=>{if query.schema.as_deref()!=Some("main"){return Err(AppError::new("database_catalog_scope","SQLite 结构查询仅针对 main 数据库。"));}Some(format!("SELECT name,type AS kind,sql AS definition FROM main.sqlite_schema WHERE name={t} AND type IN ('table','view') LIMIT 1"))},
   },
   KnownDatabaseEngine::Postgres=>match query.section {
    Collations=>None,
    Databases=>Some("SELECT datname::text AS name FROM pg_catalog.pg_database WHERE datallowconn AND pg_catalog.has_database_privilege(oid,'CONNECT')".into()),
    Schemas=>Some("SELECT nspname::text AS name FROM pg_catalog.pg_namespace WHERE nspname NOT LIKE 'pg_temp_%' AND nspname NOT LIKE 'pg_toast%' AND pg_catalog.has_schema_privilege(oid,'USAGE')".into()),
    Objects=>Some(format!("SELECT c.relname::text AS name,CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materializedView' WHEN 'f' THEN 'foreignTable' ELSE 'table' END AS kind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname={s} AND c.relkind IN ('r','p','v','m','f') AND pg_catalog.has_table_privilege(c.oid,'SELECT')")),
    Columns=>Some(format!("SELECT a.attname::text AS name,a.attnum::text AS ordinal,pg_catalog.format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull::text AS not_null,pg_catalog.pg_get_expr(d.adbin,d.adrelid) AS default_value,a.attidentity::text AS identity,a.attgenerated::text AS generated FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE ns.nspname={s} AND c.relname={t} AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum LIMIT {n}")),
    Indexes=>Some(format!("SELECT i.relname::text AS index_name,x.indisunique::text AS is_unique,x.indisprimary::text AS is_primary,x.indisvalid::text AS is_valid,(p.idx+1)::text AS position,a.attname::text AS column_name,(p.idx<x.indnkeyatts)::text AS is_key,((x.indoption[p.idx]&1)=1)::text AS descending,((x.indoption[p.idx]&2)=2)::text AS nulls_first,pg_catalog.pg_get_indexdef(x.indexrelid,p.idx+1,true) AS expression,pg_catalog.pg_get_expr(x.indpred,x.indrelid) AS predicate,pg_catalog.pg_get_indexdef(x.indexrelid) AS definition FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class c ON c.oid=x.indrelid JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace JOIN pg_catalog.pg_class i ON i.oid=x.indexrelid CROSS JOIN LATERAL pg_catalog.generate_subscripts(x.indkey,1) AS p(idx) LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=x.indkey[p.idx] WHERE ns.nspname={s} AND c.relname={t} ORDER BY i.relname COLLATE \"C\",p.idx LIMIT {n}")),
    ForeignKeys=>Some(format!("SELECT k.conname::text AS constraint_name,p.pos::text AS position,a.attname::text AS column_name,tn.nspname::text AS target_schema,tc.relname::text AS target_table,ta.attname::text AS target_column,k.convalidated::text AS validated FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace JOIN pg_catalog.pg_class tc ON tc.oid=k.confrelid JOIN pg_catalog.pg_namespace tn ON tn.oid=tc.relnamespace CROSS JOIN LATERAL pg_catalog.generate_subscripts(k.conkey,1) AS p(pos) JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.conkey[p.pos] JOIN pg_catalog.pg_attribute ta ON ta.attrelid=tc.oid AND ta.attnum=k.confkey[p.pos] WHERE k.contype='f' AND ns.nspname={s} AND c.relname={t} ORDER BY k.conname COLLATE \"C\",p.pos LIMIT {n}")),
    // PostgreSQL has no built-in full CREATE TABLE renderer. Never synthesize an incomplete DDL.
    Ddl=>None,
   },
   KnownDatabaseEngine::Mysql|KnownDatabaseEngine::Mariadb=>match query.section {
    Databases|Schemas=>Some("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA".into()),
    Collations=>Some("SELECT DISTINCT COLLATION_NAME AS name FROM information_schema.COLLATIONS".into()),
    Objects=>Some(format!("SELECT TABLE_NAME AS name,CASE TABLE_TYPE WHEN 'VIEW' THEN 'view' ELSE 'table' END AS kind FROM information_schema.TABLES WHERE BINARY TABLE_SCHEMA=BINARY {s}")),
    Columns=>Some(format!("SELECT COLUMN_NAME AS name,CAST(ORDINAL_POSITION AS CHAR) AS ordinal,COLUMN_TYPE AS type,IS_NULLABLE AS nullable,COLUMN_DEFAULT AS default_value,COLUMN_KEY AS column_key,EXTRA AS extra,GENERATION_EXPRESSION AS `generated` FROM information_schema.COLUMNS WHERE BINARY TABLE_SCHEMA=BINARY {s} AND BINARY TABLE_NAME=BINARY {t} ORDER BY ORDINAL_POSITION LIMIT {n}")),
    Indexes=>Some(format!("SELECT INDEX_NAME AS index_name,CAST(NON_UNIQUE AS CHAR) AS non_unique,CAST(SEQ_IN_INDEX AS CHAR) AS position,COLUMN_NAME AS column_name,COLLATION AS direction,CAST(SUB_PART AS CHAR) AS prefix_length,INDEX_TYPE AS kind,{index_extra} FROM information_schema.STATISTICS WHERE BINARY TABLE_SCHEMA=BINARY {s} AND BINARY TABLE_NAME=BINARY {t} ORDER BY INDEX_NAME,SEQ_IN_INDEX LIMIT {n}")),
    ForeignKeys=>Some(format!("SELECT CONSTRAINT_NAME AS constraint_name,CAST(ORDINAL_POSITION AS CHAR) AS position,COLUMN_NAME AS column_name,REFERENCED_TABLE_SCHEMA AS target_schema,REFERENCED_TABLE_NAME AS target_table,REFERENCED_COLUMN_NAME AS target_column FROM information_schema.KEY_COLUMN_USAGE WHERE BINARY TABLE_SCHEMA=BINARY {s} AND BINARY TABLE_NAME=BINARY {t} AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME,ORDINAL_POSITION LIMIT {n}")),
    Ddl=>Some(format!("SHOW CREATE TABLE {}.{}",ident(engine,query.schema.as_deref().unwrap_or("")),ident(engine,query.object.as_deref().unwrap_or("")))),
   },
  };
        let sql=base.map(|base|if directory {
   let name=match engine{KnownDatabaseEngine::Postgres=>"name COLLATE \"C\"",KnownDatabaseEngine::Sqlite=>"name COLLATE BINARY",_=>"BINARY name"};
   let after=literal(engine,query.after.as_deref().unwrap_or(""));let search=literal(engine,&query.search);
   let filter=match engine{KnownDatabaseEngine::Postgres=>format!("pg_catalog.strpos(name,{search})>0"),KnownDatabaseEngine::Sqlite=>format!("instr(name,{search})>0"),_=>format!("LOCATE(BINARY {search},BINARY name)>0")};
   format!("SELECT * FROM ({base}) AS catalog WHERE {name}>{after} AND {filter} ORDER BY {name} LIMIT {n}")
  }else{base});
        let exists = if directory {
            None
        } else {
            Some(match engine {
                KnownDatabaseEngine::Sqlite => format!(
                    "SELECT name FROM main.sqlite_schema WHERE name={t} AND type IN ('table','view') LIMIT 1"
                ),
                KnownDatabaseEngine::Postgres => format!(
                    "SELECT c.relname::text AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname={s} AND c.relname={t} AND c.relkind IN ('r','p','v','m','f') LIMIT 1"
                ),
                _ => format!(
                    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE BINARY TABLE_SCHEMA=BINARY {s} AND BINARY TABLE_NAME=BINARY {t} LIMIT 1"
                ),
            })
        };
        Ok(Self {
            sql,
            exists,
            directory,
            limit: usize::from(query.limit),
        })
    }
}
