use super::*;
use crate::{
    database::flow::QueryFlow,
    models::ssh_profile::{AuthMethod, SshProfile},
    ssh::{ChannelOwner, session_manager::SshClient},
};
use russh::{Channel, client, server};
use std::sync::{
    Mutex as StdMutex,
    atomic::{AtomicU64, AtomicUsize},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

struct Peer {
    port: u16,
    active: Arc<AtomicUsize>,
    routes: Arc<StdMutex<Vec<(String, u32)>>>,
}
struct Active(Arc<AtomicUsize>);
impl Drop for Active {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}
impl server::Handler for Peer {
    type Error = russh::Error;
    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> Result<server::Auth, Self::Error> {
        Ok(if user == "synthetic" && password == "dssh_synthetic" {
            server::Auth::Accept
        } else {
            server::Auth::reject()
        })
    }
    async fn channel_open_session(
        &mut self,
        channel: Channel<server::Msg>,
        reply: server::ChannelOpenHandle,
        _: &mut server::Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        self.active.fetch_add(1, Ordering::AcqRel);
        let active = Active(self.active.clone());
        tokio::spawn(async move {
            let _active = active;
            let mut stream = channel.into_stream();
            let mut bytes = [0; 64];
            while let Ok(count) = stream.read(&mut bytes).await {
                if count == 0 {
                    break;
                }
                if stream.write_all(&bytes[..count]).await.is_err() {
                    break;
                }
            }
        });
        Ok(())
    }
    #[allow(clippy::too_many_arguments)]
    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<server::Msg>,
        host: &str,
        port: u32,
        _: &str,
        _: u32,
        reply: server::ChannelOpenHandle,
        _: &mut server::Session,
    ) -> Result<(), Self::Error> {
        if port != u32::from(self.port) || !matches!(host, "localhost" | "127.0.0.1") {
            return Ok(());
        }
        self.routes.lock().unwrap().push((host.into(), port));
        reply.accept().await;
        self.active.fetch_add(1, Ordering::AcqRel);
        let active = Active(self.active.clone());
        let port = self.port;
        tokio::spawn(async move {
            let _active = active;
            let Ok(mut target) =
                tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).await
            else {
                return;
            };
            let mut source = channel.into_stream();
            let _ = tokio::io::copy_bidirectional(&mut source, &mut target).await;
        });
        Ok(())
    }
}
async fn run(connection: &MysqlConnection, sql: &str) -> AppResult<QuerySummary> {
    let identity = DatabaseQuerySubscription {
        query_id: "synthetic".into(),
        session_id: "native".into(),
        session_generation: "generation".into(),
        subscription_generation: "subscription".into(),
        owner_window: "synthetic-owner".into(),
    };
    let flow = QueryFlow::new(identity.clone());
    let budget = FlowBudget::default();
    let emit = |body| {
        if let DatabaseQueryEventBody::Batch {
            result_set_id,
            sequence,
            ..
        } = body
        {
            flow.acknowledge(
                &identity.owner_window,
                &DatabaseBatchAck {
                    query: DatabaseQueryControl {
                        query_id: identity.query_id.clone(),
                        session_generation: identity.session_generation.clone(),
                        subscription_generation: identity.subscription_generation.clone(),
                    },
                    result_set_id,
                    sequence,
                },
            )?;
        }
        Ok(())
    };
    connection
        .run(
            sql.into(),
            false,
            &flow,
            &budget,
            Arc::new(AtomicU64::new(0)),
            &emit,
        )
        .await
}
async fn wait_sleep(probe: &mut Conn, ids: &[u32]) {
    tokio::time::timeout(Duration::from_secs(5),async{loop{let mut ready=true;for id in ids{let count:Option<u64>=probe.exec_first("SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE ID=? AND INFO='SELECT SLEEP(30)'",(id,)).await.unwrap();ready&=count==Some(1);}if ready{break;}tokio::time::sleep(Duration::from_millis(5)).await;}}).await.unwrap();
}
#[tokio::test]
#[ignore = "requires synthetic MySQL/MariaDB TLS ports and public CA"]
async fn synthetic_mysql_and_mariadb_ssh_bridge_pins_tls_cancels_and_reclaims_only_its_channels() {
    let ca = std::env::var("DSSH_DATABASE_MYSQL_TEST_CA").unwrap();
    for (engine, variable) in [
        ("mysql", "DSSH_DATABASE_MYSQL_TEST_PORT"),
        ("mariadb", "DSSH_DATABASE_MARIADB_TEST_PORT"),
    ] {
        let port = std::env::var(variable).unwrap().parse().unwrap();
        let key =
            russh::keys::PrivateKey::random(&mut rand::rng(), russh::keys::Algorithm::Ed25519)
                .unwrap();
        let pinned = SshClient::test_pinned(key.public_key().clone());
        let active = Arc::new(AtomicUsize::new(0));
        let routes = Arc::new(StdMutex::new(Vec::new()));
        let peer = Peer {
            port,
            active: active.clone(),
            routes: routes.clone(),
        };
        let config = Arc::new(server::Config {
            keys: vec![key],
            ..Default::default()
        });
        let (client_io, server_io) = tokio::io::duplex(256 * 1024);
        let server = tokio::spawn(async move {
            server::run_stream(config, server_io, peer)
                .await
                .unwrap()
                .await
        });
        let mut handle =
            client::connect_stream(Arc::new(client::Config::default()), client_io, pinned)
                .await
                .unwrap();
        assert!(
            handle
                .authenticate_password("synthetic", "dssh_synthetic")
                .await
                .unwrap()
                .success()
        );
        let profile = SshProfile {
            credential_id: None,
            credential_revision: None,
            connection_type: Default::default(),
            id: "synthetic-ssh".into(),
            name: "Synthetic SSH".into(),
            folder: String::new(),
            host: "synthetic.invalid".into(),
            port: 22,
            username: "synthetic".into(),
            auth_method: AuthMethod::Password { secret_ref: None },
            proxy: None,
            description: None,
            favorite: false,
            icon: "ssh".into(),
            tags: vec![],
            created_at: "1".into(),
            updated_at: "1".into(),
        };
        let pool = SshConnectionPool::test_authenticated(profile.clone(), handle);
        let other = pool
            .acquire(profile.clone(), ChannelOwner::Terminal)
            .await
            .unwrap();
        let (channel, channel_guard) = other.open_session_channel().await.unwrap();
        let mut other_stream = channel.into_stream();
        other_stream.write_all(b"before").await.unwrap();
        let mut bytes = [0; 6];
        other_stream.read_exact(&mut bytes).await.unwrap();
        assert_eq!(&bytes, b"before");
        let mut config = crate::database::postgres::tests::synthetic_config(port);
        config.engine = DatabaseEngine(engine.into());
        config.environment = DatabaseEnvironment::Development;
        if let DatabaseTarget::Network {
            host,
            tls,
            ssh_profile_id,
            ..
        } = &mut config.target
        {
            *host = "localhost".into();
            tls.mode = DatabaseTlsMode::VerifyFull;
            tls.ca_file = Some(ca.clone());
            *ssh_profile_id = Some(profile.id.clone());
        }
        let open = |config| {
            MysqlConnection::connect(
                config,
                Some(Zeroizing::new("dssh_synthetic".into())),
                Some(profile.clone()),
                Some(pool.clone()),
            )
        };
        let a = open(config.clone()).await.unwrap();
        let b = open(config.clone()).await.unwrap();
        let addr = a.test_bridge_addr().unwrap();
        assert!(addr.ip().is_loopback());
        assert_eq!(addr.ip(), std::net::Ipv4Addr::LOCALHOST);
        let mut probe = Conn::new(
            OptsBuilder::default()
                .ip_or_hostname("127.0.0.1")
                .tcp_port(port)
                .user(Some("dssh_synthetic"))
                .pass(Some("dssh_synthetic"))
                .prefer_socket(false),
        )
        .await
        .unwrap();
        let control = async {
            wait_sleep(&mut probe, &[a.id, b.id]).await;
            let actual:Option<String>=probe.exec_first("SELECT ATTR_VALUE FROM performance_schema.session_connect_attrs WHERE PROCESSLIST_ID=? AND ATTR_NAME='_duo_session'",(a.id,)).await.unwrap();
            assert_eq!(actual.as_deref(), Some(a.token.as_str()));

            assert_eq!(
                a.test_cancel_other_thread(b.id).await.err().unwrap().code,
                "database_cancel_identity"
            );
            wait_sleep(&mut probe, &[a.id, b.id]).await;
            let (a_cancel, b_cancel) = tokio::join!(a.cancel(), b.cancel());
            a_cancel.unwrap();
            b_cancel.unwrap();
        };
        let (a_result, b_result, ()) = tokio::join!(
            run(&a, "SELECT SLEEP(30)"),
            run(&b, "SELECT SLEEP(30)"),
            control
        );
        for result in [a_result, b_result] {
            assert!(result.is_ok() || result.err().unwrap().code == "database_query_cancelled");
        }
        a.fence().await.unwrap();
        b.fence().await.unwrap();
        assert_eq!(run(&a, "SELECT 42").await.unwrap().rows_read, 1);
        // Control sockets are short-lived. Once closed, one spare raw socket
        // fills the bridge's second slot; a third cannot consume an SSH channel.
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let snapshot = pool.diagnostics().snapshot();
                if snapshot.channels_opened - snapshot.channels_closed == 3 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        let mut spare = tokio::net::TcpStream::connect(addr).await.unwrap();
        let mut greeting = [0; 4];
        spare.read_exact(&mut greeting).await.unwrap();
        let before = pool.diagnostics().snapshot().channels_opened;
        let mut third = tokio::net::TcpStream::connect(addr).await.unwrap();
        let mut byte = [0; 1];
        let read = tokio::time::timeout(Duration::from_secs(2), third.read(&mut byte))
            .await
            .unwrap();
        assert!(read.is_err() || read.unwrap() == 0);
        assert_eq!(pool.diagnostics().snapshot().channels_opened, before);
        drop(third);
        drop(spare);
        let mut wrong = config.clone();
        if let DatabaseTarget::Network { host, .. } = &mut wrong.target {
            *host = "127.0.0.1".into();
        }
        assert!(open(wrong).await.is_err());
        drop(a);
        drop(b);
        probe.disconnect().await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let snapshot = pool.diagnostics().snapshot();
                if snapshot.channels_opened - snapshot.channels_closed == 1
                    && active.load(Ordering::Acquire) == 1
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert!(tokio::net::TcpStream::connect(addr).await.is_err());
        other_stream.write_all(b"after!").await.unwrap();
        other_stream.read_exact(&mut bytes).await.unwrap();
        assert_eq!(&bytes, b"after!");
        other_stream.shutdown().await.unwrap();
        drop(other_stream);
        drop(channel_guard);
        drop(other);
        tokio::time::timeout(Duration::from_secs(3), async {
            while active.load(Ordering::Acquire) > 0 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert!(
            routes
                .lock()
                .unwrap()
                .iter()
                .any(|(host, _)| host == "localhost")
        );
        drop(pool);
        server.abort();
    }
}
