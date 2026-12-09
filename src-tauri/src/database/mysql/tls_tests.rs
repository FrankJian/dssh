use super::*;
#[tokio::test]
#[ignore = "requires explicit synthetic MySQL/MariaDB TLS ports and public CA"]
async fn synthetic_mysql_and_mariadb_tls_verify_ca_and_real_hostname() {
    let ca = std::env::var("DSSH_DATABASE_MYSQL_TEST_CA").expect("set synthetic public CA path");
    for (engine, variable) in [
        ("mysql", "DSSH_DATABASE_MYSQL_TEST_PORT"),
        ("mariadb", "DSSH_DATABASE_MARIADB_TEST_PORT"),
    ] {
        let port = std::env::var(variable).unwrap().parse().unwrap();
        let mut config = crate::database::postgres::tests::synthetic_config(port);
        config.engine = DatabaseEngine(engine.into());
        if let DatabaseTarget::Network { host, tls, .. } = &mut config.target {
            *host = "localhost".into();
            tls.mode = DatabaseTlsMode::VerifyFull;
            tls.ca_file = Some(ca.clone());
        }
        let open = |config| {
            MysqlConnection::connect(
                config,
                Some(Zeroizing::new("dssh_synthetic".into())),
                None,
                None,
            )
        };
        // Strip the server's SSL capability from a real greeting. TLS-required
        // clients must close before sending an authentication response.
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let proxy_port = listener.local_addr().unwrap().port();
        let proxy = tokio::spawn(async move {
            let (mut client, _) = listener.accept().await.unwrap();
            let mut server = tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port))
                .await
                .unwrap();
            let mut header = [0u8; 4];
            server.read_exact(&mut header).await.unwrap();
            let length =
                header[0] as usize + ((header[1] as usize) << 8) + ((header[2] as usize) << 16);
            assert!(length < 65536);
            let mut greeting = vec![0; length];
            server.read_exact(&mut greeting).await.unwrap();
            let version_end = 1 + greeting[1..].iter().position(|b| *b == 0).unwrap();
            let capabilities = version_end + 1 + 4 + 8 + 1;
            greeting[capabilities + 1] &= !0x08;
            client.write_all(&header).await.unwrap();
            client.write_all(&greeting).await.unwrap();
            let mut response = [0; 4];
            let read = tokio::time::timeout(Duration::from_secs(2), client.read(&mut response))
                .await
                .unwrap()
                .unwrap_or(0);
            assert_eq!(
                read, 0,
                "TLS client sent a plaintext authentication response"
            );
        });
        let mut downgraded = config.clone();
        if let DatabaseTarget::Network { port, .. } = &mut downgraded.target {
            *port = proxy_port;
        }
        assert!(open(downgraded).await.is_err());
        proxy.await.unwrap();
        let connection = open(config.clone()).await.unwrap();
        assert_eq!(
            connection.transaction_state(),
            DatabaseTransactionState::Idle
        );
        drop(connection);
        let mut wrong = config.clone();
        if let DatabaseTarget::Network { host, .. } = &mut wrong.target {
            *host = "127.0.0.1".into();
        }
        assert!(open(wrong.clone()).await.is_err());
        if let DatabaseTarget::Network { tls, .. } = &mut wrong.target {
            tls.mode = DatabaseTlsMode::EncryptedUnverified;
            tls.ca_file = None;
        }
        assert!(open(wrong).await.is_ok());
        if let DatabaseTarget::Network { tls, .. } = &mut config.target {
            tls.ca_file = None;
        }
        assert!(open(config.clone()).await.is_err());
        if let DatabaseTarget::Network { tls, .. } = &mut config.target {
            tls.mode = DatabaseTlsMode::Disabled;
        }
        assert!(open(config.clone()).await.is_ok());
        config.engine = DatabaseEngine(
            if engine == "mysql" {
                "mariadb"
            } else {
                "mysql"
            }
            .into(),
        );
        assert!(open(config).await.is_err());
    }
}
