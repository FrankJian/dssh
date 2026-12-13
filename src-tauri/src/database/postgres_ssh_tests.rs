use crate::{
    database::manager::DatabaseManager,
    database::postgres::PostgresConnection,
    models::{
        database::{
            DatabaseConfig, DatabaseExportFormat, DatabasePasswordUpdate, DatabaseTarget,
            DatabaseTlsMode, OpenDatabaseSessionRequest, SaveDatabaseProfileRequest,
            StartDatabaseExportRequest,
        },
        ssh_profile::{AuthMethod, CreateSshProfileRequest, SshProfile},
    },
    ssh::{
        ChannelOwner, HostKeyVerifier, SshAuthPromptManager, SshConnectionDiagnostics,
        SshConnectionPool, run_ssh_command,
    },
    storage::ProfileRepository,
};
use russh::{Channel, ChannelId, server};
use russh_sftp::protocol::{
    Attrs, Data, File as SftpFile, FileAttributes, Handle, Name, OpenFlags, SftpHandle, SftpString,
    Status, StatusCode, Version,
};
use russh_sftp::server::Handler as SftpHandler;
use std::{
    collections::HashMap,
    process::Command,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::Duration,
};
use zeroize::Zeroizing;

struct Peer {
    authorized_key: russh::keys::PublicKey,
    database_port: u16,
    forwarded: Arc<AtomicUsize>,
    channels: Mutex<HashMap<ChannelId, Channel<server::Msg>>>,
    exec_started: Arc<AtomicBool>,
    exec_release: Arc<AtomicBool>,
}

impl server::Handler for Peer {
    type Error = russh::Error;

    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> Result<server::Auth, Self::Error> {
        Ok(
            if user == "dssh_synthetic" && password == "dssh_synthetic" {
                server::Auth::Accept
            } else {
                server::Auth::reject()
            },
        )
    }

    async fn subsystem_request(
        &mut self,
        channel: russh::ChannelId,
        name: &str,
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        if name != "sftp" {
            let _ = session.channel_failure(channel);
            return Ok(());
        }
        let Some(opened) = self.channels.lock().unwrap().remove(&channel) else {
            let _ = session.channel_failure(channel);
            return Ok(());
        };
        let _ = session.channel_success(channel);
        tokio::spawn(async move {
            russh_sftp::server::run(opened.into_stream(), MiniSftp::default()).await;
        });
        Ok(())
    }

    async fn exec_request(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        let command = String::from_utf8_lossy(data);
        let wait_for_export = command.contains("wait-for-export");
        session.channel_success(channel)?;
        let handle = session.handle();
        let started = self.exec_started.clone();
        let release = self.exec_release.clone();
        tokio::spawn(async move {
            started.store(true, Ordering::Release);
            while wait_for_export && !release.load(Ordering::Acquire) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            let _ = handle.data(channel, b"synthetic-terminal".to_vec()).await;
            let _ = handle.exit_status_request(channel, 0).await;
            let _ = handle.eof(channel).await;
            let _ = handle.close(channel).await;
        });
        Ok(())
    }

    async fn auth_publickey(
        &mut self,
        user: &str,
        key: server::VerifiedPublicKey<'_>,
    ) -> Result<server::Auth, Self::Error> {
        Ok(
            if user == "dssh_synthetic" && key.public_key == &self.authorized_key {
                server::Auth::Accept
            } else {
                server::Auth::reject()
            },
        )
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<server::Msg>,
        reply: server::ChannelOpenHandle,
        _: &mut server::Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        self.channels.lock().unwrap().insert(channel.id(), channel);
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
        if port != u32::from(self.database_port) || !matches!(host, "localhost" | "127.0.0.1") {
            return Ok(());
        }
        self.forwarded.fetch_add(1, Ordering::AcqRel);
        reply.accept().await;
        let port = self.database_port;
        tokio::spawn(async move {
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

fn ok_status(id: u32) -> Status {
    Status {
        id,
        status_code: StatusCode::Ok,
        error_message: String::new(),
        language_tag: String::new(),
    }
}

/// Minimal in-memory SFTP subsystem. It implements exactly the file
/// operations this test drives, over the real russh-sftp wire protocol.
#[derive(Default)]
struct MiniSftp {
    files: HashMap<String, Vec<u8>>,
    handles: HashMap<SftpHandle, (String, Vec<u8>, OpenFlags)>,
}

impl SftpHandler for MiniSftp {
    type Error = StatusCode;

    fn unimplemented(&self) -> StatusCode {
        StatusCode::OpUnsupported
    }

    async fn init(&mut self, _: u32, _: HashMap<String, String>) -> Result<Version, StatusCode> {
        Ok(Version::new())
    }

    async fn open(
        &mut self,
        id: u32,
        filename: SftpString,
        pflags: OpenFlags,
        _: FileAttributes,
    ) -> Result<Handle, StatusCode> {
        let path = filename;
        let mut data = if pflags.contains(OpenFlags::TRUNCATE) {
            Vec::new()
        } else {
            self.files.get(&path).cloned().unwrap_or_default()
        };
        if !pflags.contains(OpenFlags::WRITE) && !self.files.contains_key(&path) {
            return Err(StatusCode::NoSuchFile);
        }
        if pflags.contains(OpenFlags::APPEND) {
            data = self.files.get(&path).cloned().unwrap_or_default();
        }
        let handle = SftpHandle::from(format!("{id}"));
        self.handles.insert(handle.clone(), (path, data, pflags));
        Ok(Handle { id, handle })
    }

    async fn close(&mut self, id: u32, handle: SftpHandle) -> Result<Status, StatusCode> {
        let Some((path, data, flags)) = self.handles.remove(&handle) else {
            return Err(StatusCode::Failure);
        };
        if flags.contains(OpenFlags::WRITE) {
            self.files.insert(path, data);
        }
        Ok(ok_status(id))
    }

    async fn write(
        &mut self,
        id: u32,
        handle: SftpHandle,
        offset: u64,
        data: Vec<u8>,
    ) -> Result<Status, StatusCode> {
        let Some((_, contents, _)) = self.handles.get_mut(&handle) else {
            return Err(StatusCode::Failure);
        };
        let start = usize::try_from(offset).map_err(|_| StatusCode::Failure)?;
        let end = start.checked_add(data.len()).ok_or(StatusCode::Failure)?;
        if contents.len() < end {
            contents.resize(end, 0);
        }
        contents[start..end].copy_from_slice(&data);
        Ok(ok_status(id))
    }

    async fn read(
        &mut self,
        id: u32,
        handle: SftpHandle,
        offset: u64,
        len: u32,
    ) -> Result<Data, StatusCode> {
        let Some((_, contents, _)) = self.handles.get(&handle) else {
            return Err(StatusCode::Failure);
        };
        let start = usize::try_from(offset).map_err(|_| StatusCode::Failure)?;
        if start >= contents.len() {
            return Err(StatusCode::Eof);
        }
        let end = start.saturating_add(len as usize).min(contents.len());
        Ok(Data {
            id,
            data: contents[start..end].to_vec(),
        })
    }

    async fn lstat(&mut self, id: u32, path: SftpString) -> Result<Attrs, StatusCode> {
        let data = self.files.get(&path).ok_or(StatusCode::NoSuchFile)?;
        let mut attrs = FileAttributes::empty();
        attrs.size = Some(data.len() as u64);
        attrs.permissions = Some(0o100644);
        Ok(Attrs { id, attrs })
    }

    async fn stat(&mut self, id: u32, path: SftpString) -> Result<Attrs, StatusCode> {
        self.lstat(id, path).await
    }

    async fn fstat(&mut self, id: u32, handle: SftpHandle) -> Result<Attrs, StatusCode> {
        let (_, data, _) = self.handles.get(&handle).ok_or(StatusCode::Failure)?;
        let mut attrs = FileAttributes::empty();
        attrs.size = Some(data.len() as u64);
        attrs.permissions = Some(0o100644);
        Ok(Attrs { id, attrs })
    }

    async fn realpath(&mut self, id: u32, path: SftpString) -> Result<Name, StatusCode> {
        Ok(Name {
            id,
            files: vec![SftpFile::dummy(path)],
        })
    }
}

struct Browser {
    events: crate::ssh::HostKeyTestObserver,
    port: u16,
    key: russh::keys::PrivateKey,
    forwarded: Arc<AtomicUsize>,
    exec_started: Arc<AtomicBool>,
    exec_release: Arc<AtomicBool>,
    server: tokio::task::JoinHandle<()>,
}

impl Browser {
    async fn start(database_port: u16) -> Self {
        let key =
            russh::keys::PrivateKey::random(&mut rand::rng(), russh::keys::Algorithm::Ed25519)
                .unwrap();
        let public = key.public_key().clone();
        let config = Arc::new(server::Config {
            keys: vec![key.clone()],
            ..Default::default()
        });
        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let forwarded = Arc::new(AtomicUsize::new(0));
        let exec_started = Arc::new(AtomicBool::new(false));
        let exec_release = Arc::new(AtomicBool::new(false));
        let observed = forwarded.clone();
        let observed_started = exec_started.clone();
        let observed_release = exec_release.clone();
        let server = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    return;
                };
                let config = config.clone();
                let public = public.clone();
                let forwarded = observed.clone();
                let exec_started = observed_started.clone();
                let exec_release = observed_release.clone();
                tokio::spawn(async move {
                    let _ = server::run_stream(
                        config,
                        stream,
                        Peer {
                            authorized_key: public,
                            database_port,
                            forwarded,
                            channels: Mutex::new(HashMap::new()),
                            exec_started,
                            exec_release,
                        },
                    )
                    .await;
                });
            }
        });
        Self {
            events: Default::default(),
            port,
            key,
            forwarded,
            exec_started,
            exec_release,
            server,
        }
    }

    fn verifier(&self, directory: &std::path::Path) -> Arc<HostKeyVerifier> {
        Arc::new(HostKeyVerifier::initialize_test(
            directory,
            self.events.clone(),
        ))
    }

    fn profile(&self, private_key: bool, updated_at: &str) -> SshProfile {
        self.key_profile(private_key, updated_at, None)
    }

    fn key_profile(
        &self,
        private_key: bool,
        updated_at: &str,
        passphrase: Option<&str>,
    ) -> SshProfile {
        SshProfile {
            credential_id: None,
            credential_revision: None,
            connection_type: Default::default(),
            id: "synthetic-openssh".into(),
            name: "Synthetic OpenSSH".into(),
            folder: String::new(),
            host: "localhost".into(),
            port: self.port,
            username: "dssh_synthetic".into(),
            auth_method: if private_key {
                AuthMethod::PrivateKey {
                    key_data: Some(self.key.to_openssh(Default::default()).unwrap().to_string()),
                    key_name: Some("synthetic".into()),
                    passphrase_ref: passphrase.map(str::to_string),
                }
            } else {
                AuthMethod::Password {
                    secret_ref: Some("dssh_synthetic".into()),
                }
            },
            proxy: None,
            description: None,
            favorite: false,
            icon: "ssh".into(),
            tags: vec![],
            created_at: "1".into(),
            updated_at: updated_at.into(),
        }
    }
}

fn config(port: u16, ca: &str, tls: DatabaseTlsMode) -> DatabaseConfig {
    let mut config = crate::database::postgres::tests::synthetic_config(port);
    if let DatabaseTarget::Network {
        host,
        tls: target_tls,
        ssh_profile_id,
        ..
    } = &mut config.target
    {
        *host = "localhost".into();
        target_tls.mode = tls;
        target_tls.ca_file = (tls == DatabaseTlsMode::VerifyFull).then(|| ca.to_string());
        *ssh_profile_id = Some("synthetic-openssh".into());
    }
    config.read_only = false;
    config
}

fn fingerprint(key: &russh::keys::PublicKey) -> String {
    key.fingerprint(russh::keys::ssh_key::HashAlg::Sha256)
        .to_string()
}

fn test_profile(fixture: &Browser, private_key: bool, updated_at: &str) -> SshProfile {
    fixture.profile(private_key, updated_at)
}

fn rss_kib() -> u64 {
    let output = Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .expect("sample process RSS");
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .expect("parse RSS")
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

async fn wait_for_export(
    manager: &DatabaseManager,
    id: &str,
) -> crate::models::database::DatabaseExportJob {
    let deadline = std::time::Instant::now() + Duration::from_secs(120);
    loop {
        let status = manager.full_export_status("window-a", id).unwrap();
        if status.done || status.message.is_some() {
            return status;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "export did not reach a terminal state"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

#[tokio::test]
#[ignore = "requires explicit synthetic PostgreSQL loopback port and public CA"]
async fn synthetic_postgres_over_ssh_tofu_password_key_change_and_tls_name() {
    let port = std::env::var("DSSH_DATABASE_TEST_PORT")
        .expect("set synthetic loopback PostgreSQL port")
        .parse::<u16>()
        .unwrap();
    let ca = std::env::var("DSSH_DATABASE_TLS_TEST_CA").expect("set synthetic CA path");
    let fixture = Browser::start(port).await;
    let directory = tempfile::tempdir().unwrap();
    let verifier = fixture.verifier(directory.path());
    let pool = SshConnectionPool::test_services(
        verifier.clone(),
        Arc::new(SshAuthPromptManager::new_for_test()),
        Arc::new(SshConnectionDiagnostics::default()),
    );

    let task = tokio::spawn({
        let pool = pool.clone();
        let profile = fixture.profile(false, "1");
        async move {
            pool.acquire(profile, ChannelOwner::Database)
                .await
                .map(drop)
        }
    });
    let prompt = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Some(event) = fixture
                .events
                .lock()
                .unwrap()
                .iter()
                .find(|event| event.event == crate::ssh::host_keys::HOSTKEY_PROMPT_EVENT)
                .cloned()
            {
                break serde_json::from_str::<serde_json::Value>(&event.payload).unwrap();
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    let prompt = prompt.unwrap();
    assert_eq!(prompt["host"], "localhost");
    assert_eq!(prompt["port"], fixture.port);
    assert_eq!(prompt["fingerprint"], fingerprint(fixture.key.public_key()));
    verifier.respond(prompt["promptId"].as_str().unwrap(), true);
    let connected = tokio::time::timeout(Duration::from_secs(15), task)
        .await
        .expect("ssh handshake did not finish")
        .expect("ssh task panicked");
    connected.unwrap();
    let trusted: std::collections::HashMap<String, String> =
        serde_json::from_slice(&std::fs::read(directory.path().join("known_hosts.json")).unwrap())
            .unwrap();
    assert_eq!(
        trusted.get(&format!("localhost:{}", fixture.port)),
        Some(&fingerprint(fixture.key.public_key()))
    );

    // A second acquire reuses the trusted fingerprint without a prompt.
    let lease = pool
        .acquire(fixture.profile(false, "1"), ChannelOwner::Database)
        .await
        .unwrap();
    drop(lease);
    assert!(
        fixture
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|event| event.event == "ssh://hostkey-prompt")
            .count()
            == 1
    );

    // Turning a valid TOFU record into a different presented key is refused.
    let mut known: std::collections::HashMap<String, String> =
        serde_json::from_slice(&std::fs::read(directory.path().join("known_hosts.json")).unwrap())
            .unwrap();
    known.insert(
        format!("localhost:{}", fixture.port),
        "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".into(),
    );
    std::fs::write(
        directory.path().join("known_hosts.json"),
        serde_json::to_vec(&known).unwrap(),
    )
    .unwrap();
    let verifier = fixture.verifier(directory.path());
    let pool = SshConnectionPool::test_services(
        verifier,
        Arc::new(SshAuthPromptManager::new_for_test()),
        Arc::new(SshConnectionDiagnostics::default()),
    );
    let changed_profile = fixture.profile(false, "2");
    let changed_pool = pool.clone();
    let changed_task = tokio::spawn(async move {
        changed_pool
            .acquire(changed_profile, ChannelOwner::Database)
            .await
    });
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let events = fixture.events.lock().unwrap().clone();
            if events
                .iter()
                .any(|event| event.event == "ssh://hostkey-changed")
            {
                break;
            }
            if changed_task.is_finished() {
                let _ = changed_task.await.unwrap();
                panic!("changed key did not emit an event");
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    drop(pool);
    known.insert(
        format!("localhost:{}", fixture.port),
        fingerprint(fixture.key.public_key()),
    );
    std::fs::write(
        directory.path().join("known_hosts.json"),
        serde_json::to_vec(&known).unwrap(),
    )
    .unwrap();

    // The real SSH transport accepts public-key authentication as well.
    let key_pool = SshConnectionPool::test_services(
        fixture.verifier(directory.path()),
        Arc::new(SshAuthPromptManager::new_for_test()),
        Arc::new(SshConnectionDiagnostics::default()),
    );
    key_pool
        .acquire(fixture.profile(true, "4"), ChannelOwner::Database)
        .await
        .unwrap();
    let mut wrong_key = test_profile(&fixture, true, "5");
    if let AuthMethod::PrivateKey {
        key_data,
        passphrase_ref,
        ..
    } = &mut wrong_key.auth_method
    {
        *key_data = Some("not a private key".into());
        *passphrase_ref = Some("wrong-synthetic-passphrase".into());
    }
    assert!(
        key_pool
            .acquire(wrong_key, ChannelOwner::Database)
            .await
            .is_err()
    );
    let mut wrong_password = fixture.profile(false, "8");
    if let AuthMethod::Password { secret_ref } = &mut wrong_password.auth_method {
        *secret_ref = Some("wrong-synthetic-password".into());
    }
    assert!(
        key_pool
            .acquire(wrong_password, ChannelOwner::Database)
            .await
            .is_err()
    );

    let password_config = config(port, &ca, DatabaseTlsMode::VerifyFull);
    let connection = PostgresConnection::connect(
        password_config.clone(),
        Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
        Some(fixture.profile(false, "3")),
        Some(key_pool.clone()),
    )
    .await
    .unwrap();
    assert_eq!(
        connection.server_version().split_whitespace().next(),
        Some("17.12")
    );
    drop(connection);
    assert!(fixture.forwarded.load(Ordering::Acquire) > 0);

    // The shared pool alone can also reach PostgreSQL through the private
    // loopback bridge with key authentication.
    let password_config = config(port, &ca, DatabaseTlsMode::VerifyFull);
    let key_connection = PostgresConnection::connect(
        password_config.clone(),
        Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
        Some(fixture.profile(true, "6")),
        Some(key_pool.clone()),
    )
    .await
    .unwrap();
    drop(key_connection);

    // TLS still verifies the logical database hostname, not the loopback bridge.
    let mut wrong_name = password_config.clone();
    if let DatabaseTarget::Network { host, .. } = &mut wrong_name.target {
        *host = "127.0.0.1".into();
    }
    assert!(
        PostgresConnection::connect(
            wrong_name,
            Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
            Some(fixture.profile(false, "3")),
            Some(key_pool.clone()),
        )
        .await
        .is_err()
    );

    // A target that no SSH peer route can reach must fail rather than fall
    // back to a direct connection.
    let mut unreachable = password_config.clone();
    if let DatabaseTarget::Network { port, .. } = &mut unreachable.target {
        *port = port.wrapping_add(1);
    }
    assert!(
        PostgresConnection::connect(
            unreachable,
            Some(zeroize::Zeroizing::new("dssh_synthetic".into())),
            Some(fixture.profile(false, "7")),
            Some(key_pool.clone()),
        )
        .await
        .is_err()
    );
    assert!(fixture.forwarded.load(Ordering::Acquire) >= 3);

    fixture.server.abort();
}

#[tokio::test]
#[ignore = "requires explicit synthetic PostgreSQL loopback port and public CA"]
async fn synthetic_large_export_runs_beside_exec_and_sftp_over_one_ssh_pool() {
    let port = std::env::var("DSSH_DATABASE_TEST_PORT")
        .expect("set synthetic loopback PostgreSQL port")
        .parse::<u16>()
        .unwrap();
    let ca = std::env::var("DSSH_DATABASE_TLS_TEST_CA").expect("set synthetic CA path");
    let fixture = Browser::start(port).await;
    let directory = tempfile::tempdir().unwrap();
    let repository = ProfileRepository::initialize(directory.path(), "config.sqlite").unwrap();
    let verifier = fixture.verifier(directory.path());
    let pool = SshConnectionPool::test_services(
        verifier.clone(),
        Arc::new(SshAuthPromptManager::new_for_test()),
        Arc::new(SshConnectionDiagnostics::default()),
    );

    let ssh = repository
        .create_profile(CreateSshProfileRequest {
            connection_type: Default::default(),
            name: "synthetic-openssh".into(),
            folder: String::new(),
            host: "localhost".into(),
            port: fixture.port,
            username: "dssh_synthetic".into(),
            auth_method: Some(AuthMethod::Password {
                secret_ref: Some("dssh_synthetic".into()),
            }),
            credential_id: None,
            new_credential: None,
            key_file_path: None,
            proxy: None,
            description: None,
            favorite: false,
            icon: "ssh".into(),
            tags: vec![],
        })
        .unwrap();

    let mut database_config = config(port, &ca, DatabaseTlsMode::VerifyFull);
    database_config.name = "Synthetic Export PostgreSQL".into();
    if let DatabaseTarget::Network { ssh_profile_id, .. } = &mut database_config.target {
        *ssh_profile_id = Some(ssh.id.clone());
    }
    let manager = DatabaseManager::new(repository.clone(), pool.clone());
    let profile = manager
        .profiles
        .save(SaveDatabaseProfileRequest {
            id: None,
            expected_revision: None,
            config: database_config,
            password: DatabasePasswordUpdate::Replace {
                value: Zeroizing::new("dssh_synthetic".into()),
            },
        })
        .unwrap()
        .profile;

    // One host-key decision applies to every channel consumer of this pool.
    let opening = tokio::spawn({
        let manager = manager.clone();
        let profile = profile.clone();
        async move {
            manager
                .open(
                    "window-a",
                    OpenDatabaseSessionRequest {
                        database: None,
                        source_session: None,
                        profile_id: profile.id.clone(),
                        expected_revision: profile.revision.clone(),
                        password: None,
                    },
                )
                .await
        }
    });
    let prompt = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Some(event) = fixture
                .events
                .lock()
                .unwrap()
                .iter()
                .find(|event| event.event == crate::ssh::host_keys::HOSTKEY_PROMPT_EVENT)
                .cloned()
            {
                break serde_json::from_str::<serde_json::Value>(&event.payload).unwrap();
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    verifier.respond(prompt["promptId"].as_str().unwrap(), true);
    let session = tokio::time::timeout(Duration::from_secs(15), opening)
        .await
        .unwrap()
        .unwrap()
        .unwrap();

    // Build a large but synthetic table directly on the real PostgreSQL.
    let mut direct_config = config(port, &ca, DatabaseTlsMode::VerifyFull);
    if let DatabaseTarget::Network { ssh_profile_id, .. } = &mut direct_config.target {
        *ssh_profile_id = Some(ssh.id.clone());
    }
    let direct = PostgresConnection::connect(
        direct_config,
        Some(Zeroizing::new("dssh_synthetic".into())),
        Some(ssh.clone()),
        Some(pool.clone()),
    )
    .await
    .unwrap();
    direct
        .client
        .simple_query(
            "CREATE TABLE IF NOT EXISTS dssh_export_load (\
                id bigint PRIMARY KEY, name text, score numeric(12,2))",
        )
        .await
        .unwrap();
    direct
        .client
        .simple_query("TRUNCATE dssh_export_load")
        .await
        .unwrap();
    direct
        .client
        .simple_query(
            "INSERT INTO dssh_export_load \
             SELECT i, 'row-' || i, (i % 1000)::numeric / 10 \
             FROM generate_series(1, 500000) AS i",
        )
        .await
        .unwrap();
    drop(direct);

    let target = directory.path().join("full.csv");
    std::fs::write(&target, b"previous-contents").unwrap();
    let target_path = target.to_string_lossy().into_owned();
    let rss_before = rss_kib();
    let peak = Arc::new(AtomicU64::new(rss_before));
    let sampler = tokio::spawn({
        let peak = peak.clone();
        async move {
            loop {
                let sample = rss_kib();
                peak.fetch_max(sample, Ordering::AcqRel);
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
    });
    fixture.exec_release.store(false, Ordering::Release);
    let job = manager
        .start_full_export(
            "window-a",
            StartDatabaseExportRequest {
                target: crate::models::database::DatabaseQueryTarget {
                    session_id: session.id.clone(),
                    session_generation: session.generation.clone(),
                },
                sql: "SELECT id, name, score FROM dssh_export_load ORDER BY id".into(),
                format: DatabaseExportFormat::Csv,
                path: target_path,
                overwrite: true,
            },
        )
        .await
        .unwrap();

    // The exec channel blocks inside the SSH peer until the export finishes,
    // proving both channels progress on the same transport concurrently.
    let terminal = tokio::spawn({
        let pool = pool.clone();
        let ssh = ssh.clone();
        async move { run_ssh_command(ssh, "wait-for-export".into(), 30, &pool).await }
    });
    let exec_until = std::time::Instant::now() + Duration::from_secs(10);
    while !fixture.exec_started.load(Ordering::Acquire) {
        assert!(std::time::Instant::now() < exec_until);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    // A real SFTP subsystem session on the same shared transport.
    let sftp_transport = pool.acquire(ssh.clone(), ChannelOwner::Sftp).await.unwrap();
    let (channel, _sftp_channel) = sftp_transport.open_session_channel().await.unwrap();
    channel.request_subsystem(true, "sftp").await.unwrap();
    let sftp = russh_sftp::client::SftpSession::new(channel.into_stream())
        .await
        .unwrap();
    let payload = b"synthetic-sftp-concurrent-payload".to_vec();
    sftp.write("/transfer.bin", &payload).await.unwrap();
    assert_eq!(sftp.read("/transfer.bin").await.unwrap(), payload);
    assert_eq!(
        sftp.metadata("/transfer.bin").await.unwrap().size,
        Some(payload.len() as u64)
    );

    let export = wait_for_export(&manager, &job.id).await;
    sampler.abort();
    assert!(export.message.is_none(), "{:?}", export.message);
    assert_eq!(export.rows, "500000");
    let bytes = std::fs::read(&target).unwrap();
    assert_eq!(bytes.split(|byte| *byte == b'\n').count() - 1, 500_001);
    assert!(bytes.starts_with(b"id,name,score\r\n1,row-1,0.10\r\n"));
    assert!(bytes.ends_with(b"500000,row-500000,0.00\r\n"));
    assert_eq!(export.bytes, bytes.len().to_string());
    let digest = sha256_hex(&bytes);
    assert_eq!(digest.len(), 64);

    fixture.exec_release.store(true, Ordering::Release);
    let terminal = tokio::time::timeout(Duration::from_secs(10), terminal)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(terminal.exit_code, Some(0));
    assert_eq!(terminal.stdout, "synthetic-terminal");
    assert!(!terminal.timed_out);
    sftp.close().await.unwrap();

    let diagnostics = pool.diagnostics().snapshot();
    assert!(diagnostics.channels_by_owner.database >= 2);
    assert!(diagnostics.channels_by_owner.exec >= 1);
    assert!(diagnostics.channels_by_owner.sftp >= 1);
    assert!(
        fixture
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|event| event.event == "ssh://hostkey-prompt")
            .count()
            == 1
    );

    // Cancel a second export mid-stream: the old destination must survive and
    // the sibling staged file must be removed.
    let preserved = directory.path().join("cancelled.csv");
    std::fs::write(&preserved, b"keep-me").unwrap();
    let cancelled = manager
        .start_full_export(
            "window-a",
            StartDatabaseExportRequest {
                target: crate::models::database::DatabaseQueryTarget {
                    session_id: session.id.clone(),
                    session_generation: session.generation.clone(),
                },
                sql: "SELECT id, name, score FROM dssh_export_load ORDER BY id".into(),
                format: DatabaseExportFormat::Csv,
                path: preserved.to_string_lossy().into_owned(),
                overwrite: true,
            },
        )
        .await
        .unwrap();
    assert!(
        manager
            .cancel_full_export("window-a", &cancelled.id)
            .unwrap()
    );
    let cancelled_status = wait_for_export(&manager, &cancelled.id).await;
    assert!(cancelled_status.cancelled);
    let preserved_contents = std::fs::read(&preserved).unwrap();
    assert_eq!(preserved_contents.len(), 7);
    assert_eq!(&preserved_contents, b"keep-me");
    assert!(!directory.path().read_dir().unwrap().any(|entry| {
        entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".duo-ssh-export-")
    }));

    let rss_after = rss_kib();
    let peak_rss = peak.load(Ordering::Acquire);
    assert!(
        peak_rss.saturating_sub(rss_before) < 512 * 1024,
        "RSS grew by {} KiB",
        peak_rss.saturating_sub(rss_before)
    );
    println!(
        "export rows={} bytes={} sha256={} rss_kib_before={rss_before} rss_kib_peak={peak_rss} rss_kib_after={rss_after}",
        export.rows, export.bytes, digest
    );

    fixture.server.abort();
}

#[tokio::test]
async fn closing_one_database_owner_keeps_other_windows_and_exec_on_the_shared_transport() {
    let fixture = Browser::start(0).await;
    let directory = tempfile::tempdir().unwrap();
    let verifier = fixture.verifier(directory.path());
    let diagnostics = Arc::new(SshConnectionDiagnostics::default());
    let pool = SshConnectionPool::test_services(
        verifier.clone(),
        Arc::new(SshAuthPromptManager::new_for_test()),
        diagnostics.clone(),
    );
    let profile = fixture.profile(false, "1");

    // Two database bridges behave like two windows' sessions: each holds its
    // own channel lease on the same authenticated transport.
    let opening = tokio::spawn({
        let pool = pool.clone();
        let profile = profile.clone();
        async move {
            crate::database::bridge::DatabaseBridge::open(pool, profile, "127.0.0.1".into(), 5432)
                .await
        }
    });
    let prompt = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Some(event) = fixture
                .events
                .lock()
                .unwrap()
                .iter()
                .find(|event| event.event == crate::ssh::host_keys::HOSTKEY_PROMPT_EVENT)
                .cloned()
            {
                break serde_json::from_str::<serde_json::Value>(&event.payload).unwrap();
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    verifier.respond(prompt["promptId"].as_str().unwrap(), true);
    let first = tokio::time::timeout(Duration::from_secs(15), opening)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let second = crate::database::bridge::DatabaseBridge::open(
        pool.clone(),
        profile.clone(),
        "127.0.0.1".into(),
        5432,
    )
    .await
    .unwrap();

    // An exec command shares the same transport while both database channels
    // are alive.
    let output = run_ssh_command(profile.clone(), "echo".into(), 10, &pool)
        .await
        .unwrap();
    assert_eq!(output.stdout, "synthetic-terminal");
    assert_eq!(diagnostics.snapshot().transports_opened, 1);

    // Destroying one window's database bridge releases only its channel lease;
    // the other bridge and a later exec command keep using the same transport.
    drop(first);
    let output = run_ssh_command(profile.clone(), "echo".into(), 10, &pool)
        .await
        .unwrap();
    assert_eq!(output.stdout, "synthetic-terminal");
    drop(second);
    let output = run_ssh_command(profile, "echo".into(), 10, &pool)
        .await
        .unwrap();
    assert_eq!(output.stdout, "synthetic-terminal");
    assert_eq!(diagnostics.snapshot().transports_opened, 1);
    fixture.server.abort();
}
