use super::*;
use rusqlite::{
    config::DbConfig,
    hooks::{AuthAction, AuthContext, Authorization},
    limits::Limit,
};
use std::path::Path;
pub(super) fn allowed_path(path: &Path, protected: &Path) -> AppResult<PathBuf> {
    let path = std::fs::canonicalize(path).map_err(|_| {
        AppError::new(
            "database_sqlite_file_missing",
            "请选择已经存在的 SQLite 文件，不会自动创建文件。",
        )
    })?;
    let protected = std::fs::canonicalize(protected).map_err(|_| unavailable())?;
    if !path.is_file()
        || protected
            .parent()
            .is_some_and(|root| path.starts_with(root))
        || same_file::is_same_file(&path, &protected).map_err(|_| unavailable())?
    {
        return Err(AppError::new(
            "database_sqlite_private_file",
            "不能通过数据库工作区打开应用内部配置文件。",
        ));
    }
    Ok(path)
}
pub(super) fn open_connection(
    path: &Path,
    protected: &Path,
    shared: &Arc<Shared>,
    readonly: bool,
) -> AppResult<Connection> {
    let path = allowed_path(path, protected)?;
    let flags = (if readonly {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    }) | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let mut connection = Connection::open_with_flags(path, flags).map_err(sqlite_error)?;
    connection
        .busy_timeout(Duration::from_secs(2))
        .map_err(sqlite_error)?;
    for (limit, value) in [
        (Limit::SQLITE_LIMIT_LENGTH, 8 * 1024 * 1024),
        (Limit::SQLITE_LIMIT_SQL_LENGTH, 2 * 1024 * 1024),
        (Limit::SQLITE_LIMIT_COLUMN, 4096),
        (Limit::SQLITE_LIMIT_VDBE_OP, 100_000),
        (Limit::SQLITE_LIMIT_ATTACHED, 8),
        (Limit::SQLITE_LIMIT_WORKER_THREADS, 0),
    ] {
        connection.set_limit(limit, value).map_err(sqlite_error)?;
    }
    connection
        .set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)
        .map_err(sqlite_error)?;
    connection.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA cache_size=-2048; PRAGMA mmap_size=0; PRAGMA temp_store=FILE;").map_err(sqlite_error)?;
    connection
        .pragma_update(None, "query_only", readonly)
        .map_err(sqlite_error)?;
    connection
        .query_row("PRAGMA schema_version", [], |row| row.get::<_, i64>(0))
        .map_err(sqlite_error)?;
    let state = shared.clone();
    connection
        .progress_handler(
            20,
            Some(move || {
                if state.closing.load(Ordering::Acquire)
                    || state.epoch.load(Ordering::Acquire) != state.expected.load(Ordering::Acquire)
                {
                    return true;
                }
                state.work_units.fetch_add(20, Ordering::Relaxed);
                if heap_used() <= 0 || heap_used() as u64 > state.heap_limit.load(Ordering::Acquire)
                {
                    state.heap_exceeded.store(true, Ordering::Release);
                    return true;
                }
                // SQL execution also has the manager's cancellation-aware 120s deadline.
                false
            }),
        )
        .map_err(sqlite_error)?;
    let state = shared.clone();
    let protected = protected.to_path_buf();
    connection
        .authorizer(Some(move |context: AuthContext<'_>| {
            if state.internal.load(Ordering::Acquire) {
                return Authorization::Allow;
            }
            let readonly = state.readonly.load(Ordering::Acquire);
            match context.action {
                AuthAction::Unknown { .. } => Authorization::Deny,
                AuthAction::Pragma {
                    pragma_name,
                    pragma_value: Some(_),
                } if [
                    "query_only",
                    "writable_schema",
                    "trusted_schema",
                    "cache_size",
                    "default_cache_size",
                    "cache_spill",
                    "temp_store_directory",
                    "data_store_directory",
                    "temp_store",
                    "mmap_size",
                    "busy_timeout",
                    "soft_heap_limit",
                    "hard_heap_limit",
                    "threads",
                ]
                .iter()
                .any(|name| pragma_name.eq_ignore_ascii_case(name)) =>
                {
                    Authorization::Deny
                }
                // These catalog PRAGMAs only inspect structure, including their table argument.
                AuthAction::Pragma { pragma_name, .. }
                    if [
                        "table_info",
                        "table_xinfo",
                        "index_list",
                        "index_info",
                        "index_xinfo",
                        "foreign_key_list",
                    ]
                    .iter()
                    .any(|name| pragma_name.eq_ignore_ascii_case(name)) =>
                {
                    Authorization::Allow
                }
                AuthAction::Function { function_name }
                    if function_name.eq_ignore_ascii_case("load_extension") =>
                {
                    Authorization::Deny
                }
                AuthAction::Attach { filename } => {
                    if readonly {
                        Authorization::Deny
                    } else if filename.is_empty() || filename == ":memory:" {
                        Authorization::Allow
                    } else {
                        let path = PathBuf::from(filename);
                        let resolved = if path.is_absolute() {
                            path
                        } else {
                            std::env::current_dir().unwrap_or_default().join(path)
                        };
                        if allowed_path(&resolved, &protected).is_ok() {
                            Authorization::Allow
                        } else {
                            Authorization::Deny
                        }
                    }
                }
                AuthAction::Transaction {
                    operation: rusqlite::hooks::TransactionOperation::Rollback,
                } => Authorization::Allow,
                AuthAction::Select
                | AuthAction::Read { .. }
                | AuthAction::Function { .. }
                | AuthAction::Recursive => Authorization::Allow,
                AuthAction::Pragma {
                    pragma_value: None, ..
                } => Authorization::Allow,
                _ => {
                    if readonly {
                        Authorization::Deny
                    } else {
                        Authorization::Allow
                    }
                }
            }
        }))
        .map_err(sqlite_error)?;
    if heap_used() <= 0 || heap_used() > HEAP_GUARD_BYTES {
        return Err(AppError::new(
            "database_result_limit",
            "SQLite 本机执行内存超过保护预算。",
        ));
    }
    Ok(connection)
}
