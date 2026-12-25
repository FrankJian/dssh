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
