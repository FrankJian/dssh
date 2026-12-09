//! The catalog describes implemented driver paths, not release acceptance.
use crate::models::database::*;
pub fn catalog() -> Vec<DatabaseEngineInfo> {
    ["postgres", "mysql", "mariadb", "sqlite"]
        .into_iter()
        .map(|engine| info(DatabaseEngine(engine.into())))
        .collect()
}
pub fn info(engine: DatabaseEngine) -> DatabaseEngineInfo {
    let known = engine.known();
    let available = known.is_some();
    let mysql = matches!(
        known,
        Some(KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb)
    );
    let sqlite = known == Some(KnownDatabaseEngine::Sqlite);
    let minimum_version = match known {
        Some(KnownDatabaseEngine::Mysql) => Some("8.0+".into()),
        Some(KnownDatabaseEngine::Mariadb) => Some("10.6+".into()),
        _ => None,
    };
    let mut limitations = Vec::new();
    if available {
        limitations.push("只读策略不能阻止任意扩展或外部系统副作用，请使用最小权限账号。".into());
    }
    if mysql {
        limitations
            .push("取消需要读取本会话连接属性的权限；无法确认时隔离会话并报告结果未知。".into());
        limitations.push("DDL 可自动提交，非事务表的修改可能无法回滚。".into());
        limitations.push("取消权限在连接时检测；后续取消仍重新核对身份与权限。".into());
    }
    if sqlite {
        limitations.push("仅打开已存在的普通 SQLite 文件，不支持 SQLCipher 密码。".into());
        limitations.push("文件权限、锁竞争或不可中断的系统调用可能限制写入和取消。".into());
    }
    DatabaseEngineInfo {
        capabilities: DatabaseCapabilities {
            engine,
            available,
            supports_ssh: available && !sqlite,
            supports_cancel: available,
            supports_read_only: available,
            supports_keyset_paging: true,
            supports_explain: available,
            supports_explain_analyze: available && !sqlite,
            unavailable_reason: (!available)
                .then(|| "此版本不支持该数据库引擎，原配置保留。".into()),
        },
        minimum_version,
        server_version: None,
        cancellation: if !available {
            DatabaseCancellationSupport::Unavailable
        } else if mysql {
            DatabaseCancellationSupport::Unchecked
        } else {
            DatabaseCancellationSupport::Available
        },
        limitations,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_advertises_implemented_generated_browse_but_not_unknown_engines() {
        let list = catalog();
        assert_eq!(list.len(), 4);
        for info in &list {
            assert!(info.capabilities.available);
            assert!(info.capabilities.supports_keyset_paging);
            assert!(info.server_version.is_none());
        }
        assert!(!list[3].capabilities.supports_ssh);
        assert!(!list[3].capabilities.supports_explain_analyze);
        let future = info(DatabaseEngine("future-engine".into()));
        assert!(!future.capabilities.available);
        assert!(!future.capabilities.supports_cancel);
        assert_eq!(future.capabilities.engine.0, "future-engine");
    }
}
