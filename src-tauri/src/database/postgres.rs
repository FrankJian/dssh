//! PostgreSQL transport. Dial addresses never replace the hostname used for TLS.
use super::bridge::DatabaseBridge;
use super::postgres_stream::{LimitedTls, PostgresStream, ProtocolState};
use crate::{
    error::{AppError, AppResult},
    models::{
        database::{
            DatabaseConfig, DatabaseTarget, DatabaseTls, DatabaseTlsMode, KnownDatabaseEngine,
        },
        ssh_profile::SshProfile,
    },
    ssh::SshConnectionPool,
};
use rustls::{
    ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme,
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    pki_types::{CertificateDer, ServerName, UnixTime, pem::PemObject},
};
use std::{sync::Arc, time::Duration};
use tokio::{io::AsyncReadExt, net::TcpStream, task::JoinHandle};
use tokio_postgres::{Client, Config, NoTls, config::SslMode, tls::MakeTlsConnect};
use tokio_postgres_rustls::MakeRustlsConnect;

pub struct PostgresConnection {
    server_version: String,
    pub client: Client,
    driver: JoinHandle<()>,
    transport_lost: tokio::sync::watch::Receiver<bool>,
    _bridge: Option<DatabaseBridge>,
    tls: Option<ClientConfig>,
    protocol: ProtocolState,
    host: String,
    dial_host: String,
    dial_port: u16,
}
impl Drop for PostgresConnection {
    fn drop(&mut self) {
        self.driver.abort();
    }
}
impl PostgresConnection {
    pub fn server_version(&self) -> &str {
        &self.server_version
    }
    /// Resolves when the protocol driver stops, which includes a server stop,
    /// socket loss or a rejected frame. Waiting on this avoids holding a task's
    /// credit through a consumer/transport timeout after the connection is gone.
    pub fn transport_lost(&self) -> tokio::sync::watch::Receiver<bool> {
        self.transport_lost.clone()
    }
    pub async fn connect(
        config: DatabaseConfig,
        password: Option<zeroize::Zeroizing<String>>,
        ssh_profile: Option<SshProfile>,
        pool: Option<SshConnectionPool>,
    ) -> AppResult<Self> {
        config.validate()?;
        if config.engine.known() != Some(KnownDatabaseEngine::Postgres) {
            return Err(AppError::new(
                "database_engine_unavailable",
                "此连接入口仅支持 PostgreSQL。",
            ));
        }
        let DatabaseTarget::Network {
            host,
            port,
            username,
            database,
            tls,
            schema,
            ssh_profile_id,
        } = &config.target
        else {
            return Err(connect_error());
        };
        let bridge = if let Some(id) = ssh_profile_id {
            let profile = ssh_profile
                .filter(|s| &s.id == id)
                .ok_or_else(|| AppError::new("database_ssh_missing", "引用的 SSH 配置已失效。"))?;
            Some(
                DatabaseBridge::open(
                    pool.ok_or_else(connect_error)?,
                    profile,
                    host.clone(),
                    *port,
                )
                .await?,
            )
        } else {
            None
        };
        let mut pg = Config::new();
        pg.host(host)
            .port(*port)
            .user(username)
            .dbname(if database.is_empty() {
                "postgres"
            } else {
                database
            })
            .application_name("Duo SSH")
            .connect_timeout(Duration::from_secs(15));
        let (dial_host, dial_port) = bridge
            .as_ref()
            .map(|b| ("127.0.0.1".to_string(), b.port))
            .unwrap_or((host.clone(), *port));
        if let Some(password) = &password {
            pg.password(password.as_bytes());
        }
        let tls_config = if tls.mode == DatabaseTlsMode::Disabled {
            None
        } else {
            Some(tls_config(tls).await?)
        };
        let stream = dial_tcp(dial_host.clone(), dial_port).await?;
        let protocol = ProtocolState::default();
        // The watch is set when the driver future resolves, whether it ended
        // normally (server sent EOF) or with an error. A dropped driver future
        // also means the transport can no longer be trusted.
        let (lost_tx, transport_lost) = tokio::sync::watch::channel(false);
        let (client, driver, server_version) = if let Some(tls) = &tls_config {
            pg.ssl_mode(SslMode::Require);
            let mut factory = MakeRustlsConnect::new(tls.clone());
            let connector = <MakeRustlsConnect as MakeTlsConnect<TcpStream>>::make_tls_connect(
                &mut factory,
                host,
            )
            .map_err(|_| connect_error())?;
            let (client, connection) = tokio::time::timeout(
                Duration::from_secs(15),
                pg.connect_raw(
                    stream,
                    LimitedTls {
                        connector,
                        state: protocol.clone(),
                    },
                ),
            )
            .await
            .map_err(|_| timeout_error())?
            .map_err(|_| connect_error())?;
            let version = connection
                .parameter("server_version")
                .filter(|v| v.len() <= 256)
                .unwrap_or("unknown")
                .to_owned();
            (
                client,
                tokio::spawn({
                    let lost_tx = lost_tx.clone();
                    async move {
                        let _ = connection.await;
                        lost_tx.send_replace(true);
                    }
                }),
                version,
            )
        } else {
            pg.ssl_mode(SslMode::Disable);
            let (client, connection) = tokio::time::timeout(
                Duration::from_secs(15),
                pg.connect_raw(PostgresStream::new(stream, protocol.clone()), NoTls),
            )
            .await
            .map_err(|_| timeout_error())?
            .map_err(|_| connect_error())?;
            let version = connection
                .parameter("server_version")
                .filter(|v| v.len() <= 256)
                .unwrap_or("unknown")
                .to_owned();
            (
                client,
                tokio::spawn({
                    let lost_tx = lost_tx.clone();
                    async move {
                        let _ = connection.await;
                        lost_tx.send_replace(true);
                    }
                }),
                version,
            )
        };
        let connection = Self {
            server_version,
            client,
            driver,
            transport_lost,
            _bridge: bridge,
            tls: tls_config,
            protocol,
            host: host.clone(),
            dial_host,
            dial_port,
        };
        tokio::time::timeout(
            Duration::from_secs(15),
            initialize(&connection.client, schema.as_deref(), config.read_only),
        )
        .await
        .map_err(|_| timeout_error())?
        .map_err(|_| connect_error())?;
        Ok(connection)
    }
    pub(super) async fn reset_reader(&self, schema: Option<&str>) -> AppResult<()> {
        self.client
            .batch_execute("DISCARD ALL")
            .await
            .map_err(|_| connect_error())?;
        self.client.clear_type_cache();
        initialize(&self.client, schema, true)
            .await
            .map_err(|_| connect_error())?;
        self.metadata().clear()
    }

    /// The caller must fence completion before allowing the successor statement.
    pub async fn cancel(&self) -> AppResult<()> {
        if self.client.is_closed() {
            return Err(connect_error());
        }
        let token = self.client.cancel_token();
        let stream = super::cancel_stream::CancelStream::new(
            dial_tcp(self.dial_host.clone(), self.dial_port).await?,
        );
        if let Some(tls) = &self.tls {
            let mut factory = MakeRustlsConnect::new(tls.clone());
            let connector = <MakeRustlsConnect as MakeTlsConnect<
                super::cancel_stream::CancelStream<TcpStream>,
            >>::make_tls_connect(&mut factory, &self.host)
            .map_err(|_| cancel_error())?;
            tokio::time::timeout(
                Duration::from_secs(5),
                token.cancel_query_raw(stream, connector),
            )
            .await
            .map_err(|_| cancel_error())?
            .map_err(|_| cancel_error())
        } else {
            tokio::time::timeout(
                Duration::from_secs(5),
                token.cancel_query_raw(stream, NoTls),
            )
            .await
            .map_err(|_| cancel_error())?
            .map_err(|_| cancel_error())
        }
    }
    /// A verified engine boundary and the actual target are observed together;
    /// neither result is inferred from the configured default schema.
    pub fn access_policy(
        &self,
        writable: bool,
    ) -> futures::future::BoxFuture<'_, AppResult<crate::models::database::DatabaseExecutionContext>>
    {
        Box::pin(async move {
            use crate::models::database::DatabaseTransactionState;
            if self.transaction_state() == DatabaseTransactionState::Unknown {
                return Err(connect_error());
            }
            if self.transaction_state() == DatabaseTransactionState::Idle {
                self.client
                    .batch_execute(if writable {
                        "SET default_transaction_read_only=off"
                    } else {
                        "SET default_transaction_read_only=on"
                    })
                    .await
                    .map_err(super::postgres_query::pg_error)?;
            }
            if writable {
                return self.execution_context().await;
            }
            let rows=self.client.simple_query(concat!("SHOW transaction_read_only; ","SELECT pg_catalog.current_database(), CURRENT_USER::text, pg_catalog.current_schema(), pg_catalog.current_setting('search_path')")).await.map_err(super::postgres_query::pg_error)?;
            self.metadata().clear()?;
            if !rows.iter().any(|message|matches!(message,tokio_postgres::SimpleQueryMessage::Row(row) if row.len()==1 && row.get(0)==Some("on"))) {return Err(AppError::new("database_read_only_unverified","无法确认数据库只读约束，请先回滚现有事务。"));}
            read_execution_context(&rows)
        })
    }
    pub fn execution_context(
        &self,
    ) -> futures::future::BoxFuture<'_, AppResult<crate::models::database::DatabaseExecutionContext>>
    {
        Box::pin(async move {
            let rows=self.client.simple_query("SELECT pg_catalog.current_database(), CURRENT_USER::text, pg_catalog.current_schema(), pg_catalog.current_setting('search_path')").await.map_err(super::postgres_query::pg_error)?;
            self.metadata().clear()?;
            read_execution_context(&rows)
        })
    }
    pub fn metadata(&self) -> &super::postgres_metadata::MetadataQueue {
        &self.protocol.1
    }
    pub fn transaction_state(&self) -> crate::models::database::DatabaseTransactionState {
        if self.client.is_closed() {
            crate::models::database::DatabaseTransactionState::Unknown
        } else {
            self.protocol.transaction()
        }
    }
}

fn read_execution_context(
    rows: &[tokio_postgres::SimpleQueryMessage],
) -> AppResult<crate::models::database::DatabaseExecutionContext> {
    let row = rows
        .iter()
        .find_map(|message| match message {
            tokio_postgres::SimpleQueryMessage::Row(row) if row.len() == 4 => Some(row),
            _ => None,
        })
        .ok_or_else(connect_error)?;
    if (0..4).any(|index| row.get(index).is_some_and(|value| value.len() > 8192)) {
        return Err(AppError::new(
            "database_context_limit",
            "实际会话上下文超过安全展示预算，请重新连接。",
        ));
    }
    Ok(crate::models::database::DatabaseExecutionContext {
        database: row.get(0).ok_or_else(connect_error)?.into(),
        current_user: row.get(1).ok_or_else(connect_error)?.into(),
        current_schema: row.get(2).map(String::from),
        search_path: row.get(3).ok_or_else(connect_error)?.into(),
    })
}
async fn dial_tcp(host: String, port: u16) -> AppResult<TcpStream> {
    let stream = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect((host, port)))
        .await
        .map_err(|_| timeout_error())?
        .map_err(|_| connect_error())?;
    stream.set_nodelay(true).map_err(|_| connect_error())?;
    Ok(stream)
}
fn initialize<'a>(
    client: &'a Client,
    schema: Option<&'a str>,
    read_only: bool,
) -> futures::future::BoxFuture<'a, Result<(), tokio_postgres::Error>> {
    Box::pin(async move {
        client
            .batch_execute("SET statement_timeout = 30000")
            .await?;
        if read_only {
            client
                .batch_execute("SET default_transaction_read_only = on")
                .await?;
        }
        if let Some(schema) = schema {
            let quoted = format!("\"{}\"", schema.replace('"', "\"\""));
            client
                .batch_execute(&format!("SET search_path TO {quoted}"))
                .await?;
        }
        Ok(())
    })
}

pub async fn tls_config(tls: &DatabaseTls) -> AppResult<ClientConfig> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|_| connect_error())?;
    if tls.mode == DatabaseTlsMode::EncryptedUnverified {
        return Ok(builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(ExplicitlyUnverified { provider }))
            .with_no_client_auth());
    }
    let mut roots = RootCertStore::empty();
    if let Some(path) = &tls.ca_file {
        let file = tokio::fs::File::open(path).await.map_err(|_| ca_error())?;
        let mut pem = Vec::new();
        file.take(1024 * 1024 + 1)
            .read_to_end(&mut pem)
            .await
            .map_err(|_| ca_error())?;
        if pem.len() > 1024 * 1024 {
            return Err(ca_error());
        }
        for cert in CertificateDer::pem_slice_iter(&pem) {
            roots
                .add(cert.map_err(|_| ca_error())?)
                .map_err(|_| ca_error())?;
        }
    } else {
        let native = tauri::async_runtime::spawn_blocking(rustls_native_certs::load_native_certs)
            .await
            .map_err(|_| ca_error())?;
        for cert in native.certs {
            let _ = roots.add(cert);
        }
    }
    if roots.is_empty() {
        return Err(ca_error());
    }
    Ok(builder.with_root_certificates(roots).with_no_client_auth())
}

#[derive(Debug)]
struct ExplicitlyUnverified {
    provider: Arc<rustls::crypto::CryptoProvider>,
}
impl ServerCertVerifier for ExplicitlyUnverified {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            signature,
            &self.provider.signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            signature,
            &self.provider.signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}
fn connect_error() -> AppError {
    AppError::new(
        "database_connect_failed",
        "数据库连接或认证失败，请检查目标、TLS 和账户配置。",
    )
}
fn timeout_error() -> AppError {
    AppError::new(
        "database_connect_timeout",
        "数据库连接超时，请检查网络和目标状态。",
    )
}
fn ca_error() -> AppError {
    AppError::new(
        "database_ca_invalid",
        "无法读取有效的 CA 证书；请使用不超过 1 MiB 的 PEM 证书文件。",
    )
}
fn cancel_error() -> AppError {
    AppError::new(
        "database_cancel_failed",
        "无法确认查询已停止；请关闭该数据库会话后重新连接。",
    )
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    #[tokio::test]
    async fn invalid_custom_ca_fails_closed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ca.pem");
        std::fs::write(&path, b"not a certificate").unwrap();
        assert!(
            tls_config(&DatabaseTls {
                mode: DatabaseTlsMode::VerifyFull,
                ca_file: Some(path.to_string_lossy().into())
            })
            .await
            .is_err()
        );
    }

    pub(crate) fn synthetic_config(port: u16) -> DatabaseConfig {
        DatabaseConfig {
            name: "Synthetic PostgreSQL".into(),
            engine: crate::models::database::DatabaseEngine("postgres".into()),
            read_only: true,
            target: DatabaseTarget::Network {
                host: "127.0.0.1".into(),
                port,
                username: "dssh_synthetic".into(),
                database: "dssh_synthetic".into(),
                schema: None,
                tls: DatabaseTls {
                    mode: DatabaseTlsMode::Disabled,
                    ca_file: None,
                },
                ssh_profile_id: None,
            },
        }
    }

    #[tokio::test]
    #[ignore = "requires explicit synthetic TLS PostgreSQL port and public CA"]
    async fn synthetic_tls_verifies_ca_hostname_and_cancel_eof() {
        let port = std::env::var("DSSH_DATABASE_TLS_TEST_PORT")
            .expect("set TLS synthetic loopback port")
            .parse()
            .unwrap();
        let ca = std::env::var("DSSH_DATABASE_TLS_TEST_CA").expect("set public synthetic CA path");
        let mut config = synthetic_config(port);
        if let DatabaseTarget::Network { host, tls, .. } = &mut config.target {
            *host = "localhost".into();
            tls.mode = DatabaseTlsMode::VerifyFull;
            tls.ca_file = Some(ca);
        }
        let connect = |config| SelfFixture::connect(config);
        let connection = connect(config.clone()).await.unwrap();
        let (query, cancel) = tokio::join!(
            connection.client.simple_query("SELECT pg_sleep(30)"),
            async {
                tokio::time::sleep(Duration::from_millis(100)).await;
                connection.cancel().await
            }
        );
        cancel.unwrap();
        assert_eq!(query.unwrap_err().code().map(|c| c.code()), Some("57014"));
        connection.client.batch_execute("").await.unwrap();
        connection.client.simple_query("SELECT 1").await.unwrap();
        drop(connection);
        let mut wrong_name = config.clone();
        if let DatabaseTarget::Network { host, .. } = &mut wrong_name.target {
            *host = "127.0.0.1".into();
        }
        assert!(connect(wrong_name.clone()).await.is_err());
        if let DatabaseTarget::Network { tls, .. } = &mut wrong_name.target {
            tls.mode = DatabaseTlsMode::EncryptedUnverified;
            tls.ca_file = None;
        }
        assert!(connect(wrong_name).await.is_ok());
        if let DatabaseTarget::Network { tls, .. } = &mut config.target {
            tls.ca_file = None;
        }
        assert!(connect(config).await.is_err());
    }
    struct SelfFixture;
    impl SelfFixture {
        async fn connect(config: DatabaseConfig) -> AppResult<PostgresConnection> {
            PostgresConnection::connect(
                config,
                Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
                None,
                None,
            )
            .await
        }
    }

    #[tokio::test]
    #[ignore = "requires explicitly configured local synthetic PostgreSQL; never uses saved profiles"]
    async fn synthetic_postgres_connect_read_only_cancel_and_no_tls_downgrade() {
        let port = std::env::var("DSSH_DATABASE_TEST_PORT")
            .expect("set synthetic loopback PostgreSQL port")
            .parse::<u16>()
            .unwrap();
        let config = synthetic_config(port);
        let connection = PostgresConnection::connect(
            config.clone(),
            Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
            None,
            None,
        )
        .await
        .unwrap();
        connection
            .client
            .batch_execute("SET search_path TO pg_catalog; SET default_transaction_read_only=off")
            .await
            .unwrap();
        connection.reset_reader(Some("public")).await.unwrap();
        assert_eq!(
            connection
                .client
                .query_one("SHOW search_path", &[])
                .await
                .unwrap()
                .get::<_, String>(0),
            "public"
        );
        let rows = connection
            .client
            .simple_query("SHOW default_transaction_read_only")
            .await
            .unwrap();
        assert_eq!(
            connection.transaction_state(),
            crate::models::database::DatabaseTransactionState::Idle
        );
        connection.client.batch_execute("BEGIN").await.unwrap();
        assert_eq!(
            connection.transaction_state(),
            crate::models::database::DatabaseTransactionState::Open
        );
        connection.client.batch_execute("ROLLBACK").await.unwrap();
        assert_eq!(
            connection.transaction_state(),
            crate::models::database::DatabaseTransactionState::Idle
        );
        assert!(rows.iter().any(|row|matches!(row,tokio_postgres::SimpleQueryMessage::Row(row) if row.get(0)==Some("on"))));
        let rejected = connection
            .client
            .batch_execute("CREATE TABLE dssh_should_not_exist (id int)")
            .await
            .unwrap_err();
        assert_eq!(rejected.code().map(|c| c.code()), Some("25006"));
        let (query, cancel) = tokio::join!(
            connection.client.simple_query("SELECT pg_sleep(30)"),
            async {
                tokio::time::sleep(Duration::from_millis(150)).await;
                connection.cancel().await
            }
        );
        cancel.unwrap();
        assert_eq!(query.unwrap_err().code().map(|c| c.code()), Some("57014"));
        assert!(connection.client.simple_query("SELECT 9007199254740993::bigint::text").await.unwrap().iter().any(|row|matches!(row,tokio_postgres::SimpleQueryMessage::Row(row) if row.get(0)==Some("9007199254740993"))));
        drop(connection);
        let mut strict = config;
        if let DatabaseTarget::Network { tls, .. } = &mut strict.target {
            tls.mode = DatabaseTlsMode::VerifyFull;
        }
        assert!(
            PostgresConnection::connect(
                strict,
                Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
                None,
                None
            )
            .await
            .is_err()
        );
    }
}
