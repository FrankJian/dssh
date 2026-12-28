//! Encrypted, in-memory SSH peers; no real hosts, credentials or host-key bypass.
use super::open_session_on_transport;
use russh::{Channel, client, server};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{Notify, RwLock};

struct DelayedServer {
    first_seen: Arc<Notify>,
    release_first: Arc<Notify>,
    channels: Vec<Channel<server::Msg>>,
}

impl server::Handler for DelayedServer {
    type Error = russh::Error;

    async fn auth_none(&mut self, _: &str) -> Result<server::Auth, Self::Error> {
        Ok(server::Auth::Accept)
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<server::Msg>,
        reply: server::ChannelOpenHandle,
        _: &mut server::Session,
    ) -> Result<(), Self::Error> {
        if self.channels.is_empty() {
            let gate = self.release_first.clone();
            tokio::spawn(async move {
                gate.notified().await;
                reply.accept().await;
            });
            self.first_seen.notify_one();
        } else {
            reply.accept().await;
        }
        self.channels.push(channel);
        Ok(())
    }
}

#[tokio::test]
async fn delayed_channel_does_not_serialize_other_channel_opens() {
    exercise_delayed_channel(false).await;
}

#[tokio::test]
async fn cancelling_channel_open_releases_transport_replacement_guard() {
    exercise_delayed_channel(true).await;
}

async fn connected_peer(
    first_seen: Arc<Notify>,
    release_first: Arc<Notify>,
) -> (
    client::Handle<super::SshClient>,
    tokio::task::JoinHandle<Result<(), russh::Error>>,
) {
    let key =
        russh::keys::PrivateKey::random(&mut rand::rng(), russh::keys::Algorithm::Ed25519).unwrap();
    let pinned = super::SshClient::test_pinned(key.public_key().clone());
    let config = Arc::new(server::Config {
        keys: vec![key],
        ..Default::default()
    });
    let handler = DelayedServer {
        first_seen,
        release_first,
        channels: vec![],
    };
    let (client_io, server_io) = tokio::io::duplex(256 * 1024);
    let server = tokio::spawn(async move {
        server::run_stream(config, server_io, handler)
            .await
            .unwrap()
            .await
    });
    let mut client = client::connect_stream(Arc::new(client::Config::default()), client_io, pinned)
        .await
        .unwrap();
    assert!(client.authenticate_none("fixture").await.unwrap().success());
    (client, server)
}

#[tokio::test]
async fn closed_idle_transport_is_removed_before_reuse() {
    let (client, server) = connected_peer(Arc::default(), Arc::default()).await;
    let profile = super::tests::profile();
    let pool = super::SshConnectionPool::test_authenticated(profile.clone(), client);
    let lease = pool
        .acquire(profile.clone(), super::ChannelOwner::Terminal)
        .await
        .unwrap();
    drop(lease);
    let lease = pool
        .acquire(profile, super::ChannelOwner::Terminal)
        .await
        .unwrap();
    assert!(!lease.is_closed().await);
    lease
        .entry
        .handle
        .read()
        .await
        .as_ref()
        .unwrap()
        .disconnect(russh::Disconnect::ByApplication, "", "English")
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        while !lease.is_closed().await {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    pool.evict_idle().await;
    assert_eq!(pool.inner.entries.lock().await.len(), 1);
    drop(lease);
    pool.evict_idle().await;
    assert!(pool.inner.entries.lock().await.is_empty());
    assert_eq!(pool.diagnostics().snapshot().transports_closed, 1);
    let _ = server.await.unwrap();
}

async fn exercise_delayed_channel(cancel_first: bool) {
    let first_seen = Arc::new(Notify::new());
    let release_first = Arc::new(Notify::new());
    let (client, server) = connected_peer(first_seen.clone(), release_first.clone()).await;
    let transport = Arc::new(RwLock::new(Some(client)));
    let first_transport = transport.clone();
    let first = tokio::spawn(async move { open_session_on_transport(&first_transport).await });
    tokio::time::timeout(Duration::from_secs(3), first_seen.notified())
        .await
        .unwrap();
    let started = Instant::now();
    let second = tokio::time::timeout(
        Duration::from_millis(500),
        open_session_on_transport(&transport),
    )
    .await;
    eprintln!(
        "second channel elapsed: {:?}; first reply still gated",
        started.elapsed()
    );
    assert!(
        second.is_ok(),
        "independent channel waited for the first server reply"
    );
    let second = second.unwrap().unwrap();
    assert!(!first.is_finished());
    assert!(
        transport.try_write().is_err(),
        "replacement must wait for in-flight channel opens"
    );
    assert!(
        !tokio::time::timeout(Duration::from_millis(500), transport.read())
            .await
            .unwrap()
            .as_ref()
            .unwrap()
            .is_closed()
    );
    if cancel_first {
        first.abort();
        assert!(first.await.unwrap_err().is_cancelled());
        assert!(
            transport.try_write().is_ok(),
            "cancelled open retained its guard"
        );
        release_first.notify_one();
    } else {
        release_first.notify_one();
        let first = tokio::time::timeout(Duration::from_secs(3), first)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_ne!(first.id(), second.id());
        first.close().await.unwrap();
    }
    second.close().await.unwrap();
    let client = tokio::time::timeout(Duration::from_secs(3), transport.write())
        .await
        .unwrap()
        .take()
        .unwrap();
    assert_eq!(
        open_session_on_transport(&transport)
            .await
            .unwrap_err()
            .code,
        "ssh_transport_unavailable"
    );
    client
        .disconnect(russh::Disconnect::ByApplication, "", "English")
        .await
        .unwrap();
    let result = tokio::time::timeout(Duration::from_secs(3), server)
        .await
        .unwrap()
        .unwrap();
    // The peer may try to flush its disconnect after the client has closed duplex IO.
    if let Err(error) = result {
        assert!(
            matches!(error, russh::Error::IO(ref io) if matches!(io.kind(), std::io::ErrorKind::BrokenPipe | std::io::ErrorKind::ConnectionReset)),
            "unexpected server failure: {error}"
        );
    }
}

#[tokio::test]
async fn selected_transport_survives_cleanup_before_ready_wait() {
    let (client, server) = connected_peer(Arc::default(), Arc::default()).await;
    let profile = super::tests::profile();
    let pool = super::SshConnectionPool::test_authenticated(profile.clone(), client);
    let key = super::ConnectionKey::from_profile(&profile);
    let (entry, lease, fresh) = pool
        .reserve_entry(&key, &profile, super::ChannelOwner::Terminal)
        .await;
    assert!(!fresh);
    // Cross the idle deadline after selection, before the caller polls readiness.
    *entry.last_released.lock().unwrap() = Instant::now() - Duration::from_secs(120);
    pool.evict_idle().await;
    assert!(Arc::ptr_eq(
        pool.inner.entries.lock().await.get(&key).unwrap(),
        &entry
    ));
    assert!(entry.wait_until_ready().await.is_ok());
    assert!(!lease.is_closed().await);
    assert_eq!(pool.diagnostics().snapshot().transports_closed, 0);
    drop(lease);
    // Cancellation / release must still allow subsequent idle eviction.
    *entry.last_released.lock().unwrap() = Instant::now() - Duration::from_secs(120);
    pool.evict_idle().await;
    assert!(pool.inner.entries.lock().await.is_empty());
    entry
        .handle
        .read()
        .await
        .as_ref()
        .unwrap()
        .disconnect(russh::Disconnect::ByApplication, "", "English")
        .await
        .unwrap();
    let _ = server.await.unwrap();
}

#[tokio::test]
async fn cancelled_acquire_releases_its_pending_reservation() {
    let (client, server) = connected_peer(Arc::default(), Arc::default()).await;
    let profile = super::tests::profile();
    let pool = super::SshConnectionPool::test_authenticated(profile.clone(), client);
    let key = super::ConnectionKey::from_profile(&profile);
    let entry = pool.inner.entries.lock().await.get(&key).unwrap().clone();
    entry.set_state(super::EntryState::Reconnecting).await;
    let waiting_pool = pool.clone();
    let pending = tokio::spawn(async move {
        waiting_pool
            .acquire(profile, super::ChannelOwner::Terminal)
            .await
    });
    tokio::time::timeout(Duration::from_secs(3), async {
        while entry.leases.load(std::sync::atomic::Ordering::Acquire) == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    pending.abort();
    assert!(matches!(pending.await, Err(error) if error.is_cancelled()));
    assert_eq!(entry.leases.load(std::sync::atomic::Ordering::Acquire), 0);
    entry
        .handle
        .read()
        .await
        .as_ref()
        .unwrap()
        .disconnect(russh::Disconnect::ByApplication, "", "English")
        .await
        .unwrap();
    let _ = server.await.unwrap();
}

struct SessionLimitServer {
    limit: usize,
    channels: Vec<Channel<server::Msg>>,
}

impl server::Handler for SessionLimitServer {
    type Error = russh::Error;

    async fn auth_none(&mut self, _: &str) -> Result<server::Auth, Self::Error> {
        Ok(server::Auth::Accept)
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<server::Msg>,
        reply: server::ChannelOpenHandle,
        _: &mut server::Session,
    ) -> Result<(), Self::Error> {
        if self.channels.len() >= self.limit {
            reply
                .reject(russh::ChannelOpenFailure::AdministrativelyProhibited)
                .await;
        } else {
            reply.accept().await;
            self.channels.push(channel);
        }
        Ok(())
    }

    async fn pty_request(
        &mut self,
        channel: russh::ChannelId,
        _: &str,
        _: u32,
        _: u32,
        _: u32,
        _: u32,
        _: &[(russh::Pty, u32)],
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)
    }

    async fn shell_request(
        &mut self,
        channel: russh::ChannelId,
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        session.data(channel, b"fixture ready".to_vec())
    }

    async fn data(
        &mut self,
        channel: russh::ChannelId,
        data: &[u8],
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        session.data(channel, data.to_vec())?;
        Ok(())
    }
}

async fn timed_peer(limit: usize) -> (client::Handle<super::SshClient>, Duration, Duration) {
    let key =
        russh::keys::PrivateKey::random(&mut rand::rng(), russh::keys::Algorithm::Ed25519).unwrap();
    let pinned = super::SshClient::test_pinned(key.public_key().clone());
    let config = Arc::new(server::Config {
        keys: vec![key],
        ..Default::default()
    });
    let (client_io, server_io) = tokio::io::duplex(256 * 1024);
    tokio::spawn(async move {
        let _ = server::run_stream(
            config,
            server_io,
            SessionLimitServer {
                limit,
                channels: vec![],
            },
        )
        .await
        .unwrap()
        .await;
    });
    let start = Instant::now();
    let mut client = client::connect_stream(Arc::new(client::Config::default()), client_io, pinned)
        .await
        .unwrap();
    let handshake = start.elapsed();
    let start = Instant::now();
    assert!(client.authenticate_none("fixture").await.unwrap().success());
    (client, handshake, start.elapsed())
}

async fn limited_pool(limit: usize, profile: super::SshProfile) -> super::SshConnectionPool {
    super::SshConnectionPool::test_authenticated(profile, timed_peer(limit).await.0)
}

#[tokio::test]
async fn eleventh_terminal_uses_new_transport_and_keeps_ten_existing_channels() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let profile = super::tests::profile();
    let pool = limited_pool(10, profile.clone()).await;
    let mut existing = vec![];
    for _ in 0..10 {
        let lease = pool
            .acquire(profile.clone(), super::ChannelOwner::Terminal)
            .await
            .unwrap();
        let (channel, guard) = lease.open_session_channel().await.unwrap();
        existing.push((lease, channel.into_stream(), guard));
    }
    let lease = pool
        .acquire(profile.clone(), super::ChannelOwner::Terminal)
        .await
        .unwrap();
    let replacement_pool = limited_pool(10, profile.clone()).await;
    let (replacement, channel, guard) = lease
        .open_terminal_channel_with(|| {
            replacement_pool.acquire(profile, super::ChannelOwner::Terminal)
        })
        .await
        .unwrap();
    assert!(pool.inner.entries.lock().await.is_empty());
    assert!(!replacement.is_closed().await);
    let mut stream = channel.into_stream();
    for (_, stream, _) in &mut existing {
        stream.write_all(b"ok").await.unwrap();
        let mut reply = [0; 2];
        tokio::time::timeout(Duration::from_secs(3), stream.read_exact(&mut reply))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&reply, b"ok");
    }
    stream.write_all(b"new").await.unwrap();
    let mut reply = [0; 3];
    tokio::time::timeout(Duration::from_secs(3), stream.read_exact(&mut reply))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(&reply, b"new");
    drop(existing);
    assert_eq!(pool.diagnostics().snapshot().transports_closed, 1);
    drop((guard, stream, replacement));
}

#[tokio::test]
async fn first_channel_refusal_does_not_start_another_login() {
    let profile = super::tests::profile();
    let pool = limited_pool(0, profile.clone()).await;
    let lease = pool
        .acquire(profile, super::ChannelOwner::Terminal)
        .await
        .unwrap();
    let result = lease
        .open_terminal_channel_with(|| async { panic!("must not retry an empty transport") })
        .await;
    assert!(matches!(result, Err(error) if error.code == "ssh_channel_open_rejected"));
    assert_eq!(pool.inner.entries.lock().await.len(), 1);
}

#[tokio::test]
async fn jumpserver_and_replacement_refusals_do_not_loop() {
    for jumpserver in [false, true] {
        let mut profile = super::tests::profile();
        if jumpserver {
            profile.id = "jms:synthetic".into();
        }
        let pool = limited_pool(1, profile.clone()).await;
        let first = pool
            .acquire(profile.clone(), super::ChannelOwner::Terminal)
            .await
            .unwrap();
        let (channel, guard) = first.open_session_channel().await.unwrap();
        let next = pool
            .acquire(profile.clone(), super::ChannelOwner::Terminal)
            .await
            .unwrap();
        let fallback = limited_pool(0, profile.clone()).await;
        let called = std::sync::atomic::AtomicBool::new(false);
        let result = next
            .open_terminal_channel_with(|| async {
                called.store(true, std::sync::atomic::Ordering::Release);
                fallback
                    .acquire(profile, super::ChannelOwner::Terminal)
                    .await
            })
            .await;
        assert!(matches!(result, Err(error) if error.code == "ssh_channel_open_rejected"));
        assert_eq!(
            called.load(std::sync::atomic::Ordering::Acquire),
            !jumpserver
        );
        assert!(!first.is_closed().await);
        drop((channel, guard, first));
    }
}

/// Measures the client transport boundary, excluding WebView rendering and network RTT.
#[tokio::test]
#[ignore = "manual in-memory SSH timing baseline"]
async fn ssh_first_output_baseline() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut samples = [const { Vec::<Duration>::new() }; 4];
    for _ in 0..30 {
        let row = tokio::time::timeout(Duration::from_secs(10), async {
            let (client, handshake, auth) = timed_peer(8).await;
            let mut streams = Vec::new();
            let mut first = Duration::ZERO;
            for index in 0..8 {
                let start = Instant::now();
                let channel = client.channel_open_session().await.unwrap();
                channel
                    .request_pty(true, "xterm-256color", 80, 24, 0, 0, &[])
                    .await
                    .unwrap();
                channel.request_shell(true).await.unwrap();
                let mut stream = channel.into_stream();
                let mut banner = [0; 13];
                stream.read_exact(&mut banner).await.unwrap();
                if index == 0 {
                    first = start.elapsed();
                }
                assert_eq!(&banner, b"fixture ready");
                streams.push(stream);
            }
            let batch = Instant::now();
            for (i, stream) in streams.iter_mut().enumerate() {
                stream.write_all(&[i as u8; 1024]).await.unwrap();
            }
            for (i, stream) in streams.iter_mut().enumerate() {
                let mut bytes = [0; 1024];
                stream.read_exact(&mut bytes).await.unwrap();
                assert_eq!(bytes, [i as u8; 1024]);
            }
            [handshake, auth, first, batch.elapsed()]
        })
        .await
        .unwrap();
        for (column, value) in samples.iter_mut().zip(row) {
            column.push(value);
        }
    }
    for (label, mut column) in ["handshake", "auth", "channel_to_output", "eight_echoes"]
        .into_iter()
        .zip(samples)
    {
        column.sort_unstable();
        println!("{label} n=30 p50={:?} p95={:?}", column[14], column[28]);
    }
}
