//! Engine dispatch keeps ownership, approvals, credit and lifecycle in the manager.
use super::{
    flow::{FlowBudget, QueryFlow},
    postgres::PostgresConnection,
    query_output::QuerySummary,
};
use crate::{
    error::{AppError, AppResult},
    models::{database::*, ssh_profile::SshProfile},
    ssh::SshConnectionPool,
};
use std::sync::atomic::AtomicU64;
use zeroize::Zeroizing;

pub enum DatabaseConnection {
    Postgres(Box<PostgresConnection>),
    Sqlite(super::sqlite::SqliteConnection),
    Mysql(Box<super::mysql::MysqlConnection>),
}
impl DatabaseConnection {
    pub fn engine_info(&self, engine: DatabaseEngine) -> DatabaseEngineInfo {
        if let Self::Mysql(connection) = self {
            return connection.engine_info(engine);
        }
        let mut info = super::capabilities::info(engine);
        info.server_version = Some(match self {
            Self::Postgres(connection) => connection.server_version().to_owned(),
            Self::Sqlite(_) => rusqlite::version().to_owned(),
            Self::Mysql(_) => unreachable!(),
        });
        info
    }

    pub async fn connect(
        config: DatabaseConfig,
        password: Option<Zeroizing<String>>,
        ssh: Option<SshProfile>,
        pool: Option<SshConnectionPool>,
        protected: std::path::PathBuf,
    ) -> AppResult<Self> {
        match config.engine.known() {
            Some(KnownDatabaseEngine::Postgres) => Ok(Self::Postgres(Box::new(
                PostgresConnection::connect(config, password, ssh, pool).await?,
            ))),
            Some(KnownDatabaseEngine::Mysql | KnownDatabaseEngine::Mariadb) => {
                Ok(Self::Mysql(Box::new(
                    super::mysql::MysqlConnection::connect(config, password, ssh, pool).await?,
                )))
            }
            Some(KnownDatabaseEngine::Sqlite) => {
                if password.is_some() || ssh.is_some() {
                    return Err(AppError::new(
                        "database_sqlite_credentials",
                        "SQLite 文件连接不接受网络密码或 SSH 路由。",
                    ));
                }
                Ok(Self::Sqlite(
                    super::sqlite::SqliteConnection::connect(config, protected).await?,
                ))
            }
            _ => Err(AppError::new(
                "database_engine_unavailable",
                "该数据库引擎尚不可用，配置已保留。",
            )),
        }
    }

    pub fn is_closed(&self) -> bool {
        match self {
            Self::Postgres(connection) => connection.client.is_closed(),
            Self::Sqlite(connection) => connection.is_closed(),
            Self::Mysql(connection) => connection.is_closed(),
        }
    }
    pub fn transport_lost(&self) -> Option<tokio::sync::watch::Receiver<bool>> {
        match self {
            Self::Postgres(connection) => Some(connection.transport_lost()),
            Self::Sqlite(_) | Self::Mysql(_) => None,
        }
    }
    pub fn transaction_state(&self) -> DatabaseTransactionState {
        match self {
            Self::Postgres(connection) => connection.transaction_state(),
            Self::Sqlite(connection) => connection.transaction_state(),
            Self::Mysql(connection) => connection.transaction_state(),
        }
    }
    pub async fn cancel(&self) -> AppResult<()> {
        match self {
            Self::Postgres(connection) => connection.cancel().await,
            Self::Sqlite(connection) => connection.cancel().await,
            Self::Mysql(connection) => connection.cancel().await,
        }
    }
    pub async fn fence(&self) -> AppResult<()> {
        match self {
            Self::Postgres(connection) => connection
                .client
                .batch_execute("")
                .await
                .map_err(super::postgres_query::pg_error),
            Self::Sqlite(connection) => connection.fence().await,
            Self::Mysql(connection) => connection.fence().await,
        }
    }
    pub async fn rollback(&self) -> AppResult<()> {
        match self {
            Self::Postgres(connection) => connection
                .client
                .batch_execute("ROLLBACK")
                .await
                .map_err(super::postgres_query::pg_error),
            Self::Sqlite(connection) => connection.rollback().await,
            Self::Mysql(connection) => connection.rollback().await,
        }
    }
    pub async fn execution_context(&self) -> AppResult<DatabaseExecutionContext> {
        match self {
            Self::Postgres(connection) => connection.execution_context().await,
            Self::Sqlite(connection) => connection.execution_context().await,
            Self::Mysql(connection) => connection.execution_context().await,
        }
    }
    pub async fn production_policy(&self, writable: bool) -> AppResult<DatabaseExecutionContext> {
        match self {
            Self::Postgres(connection) => connection.production_policy(writable).await,
            Self::Sqlite(connection) => connection.production_policy(writable).await,
            Self::Mysql(connection) => connection.production_policy(writable).await,
        }
    }
    pub fn metadata_usage(&self) -> AppResult<(u32, u32)> {
        match self {
            Self::Postgres(connection) => connection.metadata().diagnostics(),
            Self::Sqlite(_) | Self::Mysql(_) => Ok((0, 0)),
        }
    }
    pub async fn run(
        &self,
        sql: String,
        rollback: bool,
        flow: &QueryFlow,
        budget: &FlowBudget,
        progress: std::sync::Arc<AtomicU64>,
        emit: &(dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
    ) -> AppResult<QuerySummary> {
        match self {
            Self::Postgres(connection) => {
                super::postgres_query::run(connection, &sql, flow, budget, &progress, emit).await
            }
            Self::Sqlite(connection) => connection.run(sql, flow, budget, progress, emit).await,
            Self::Mysql(connection) => {
                connection
                    .run(sql, rollback, flow, budget, progress, emit)
                    .await
            }
        }
    }
    /// Executes one internally generated statement with bound text parameters.
    pub async fn run_bound(
        &self,
        sql: String,
        params: Vec<Option<String>>,
        flow: &QueryFlow,
        budget: &FlowBudget,
        progress: std::sync::Arc<AtomicU64>,
        emit: &(dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
    ) -> AppResult<QuerySummary> {
        match self {
            Self::Postgres(connection) => {
                super::postgres_query::run_bound(
                    connection, &sql, &params, flow, budget, &progress, emit,
                )
                .await
            }
            Self::Sqlite(connection) => {
                connection
                    .run_bound(sql, params, flow, budget, progress, emit)
                    .await
            }
            Self::Mysql(connection) => {
                connection
                    .run_bound(sql, params, flow, budget, progress, emit)
                    .await
            }
        }
    }

    /// Same execution path as `run`, with caller-supplied output limits. The
    /// full-result export uses this to stream past the interactive preview cap;
    /// SQL and policy handling stay identical.
    #[allow(clippy::too_many_arguments)]
    pub async fn run_with_output(
        &self,
        sql: String,
        rollback: bool,
        flow: &super::flow::QueryFlow,
        budget: &super::flow::FlowBudget,
        progress: std::sync::Arc<AtomicU64>,
        emit: &(dyn Fn(DatabaseQueryEventBody) -> AppResult<()> + Send + Sync),
        limits: super::query_output::OutputLimits,
    ) -> AppResult<super::query_output::QuerySummary> {
        match self {
            Self::Postgres(connection) => {
                super::postgres_query::run_with_limits(
                    connection, &sql, flow, budget, &progress, emit, limits,
                )
                .await
            }
            Self::Sqlite(connection) => {
                connection
                    .run_with_limits(sql, flow, budget, progress, emit, limits)
                    .await
            }
            Self::Mysql(connection) => {
                connection
                    .run_with_limits(sql, rollback, flow, budget, progress, emit, limits)
                    .await
            }
        }
    }
    #[cfg(test)]
    pub fn as_sqlite(&self) -> &super::sqlite::SqliteConnection {
        match self {
            Self::Sqlite(connection) => connection,
            _ => panic!("expected SQLite test fixture"),
        }
    }
    #[cfg(test)]
    pub fn as_postgres(&self) -> &PostgresConnection {
        match self {
            Self::Postgres(connection) => connection,
            _ => panic!("expected a PostgreSQL test fixture"),
        }
    }
}
