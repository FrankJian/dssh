//! Race only TCP sockets. Proxy negotiation, SSH verification and authentication
//! run once, after all losing attempts have been dropped.
use futures::{StreamExt, stream::FuturesUnordered};
use std::{collections::HashSet, io, net::SocketAddr, time::Duration};
use tokio::{
    net::{TcpStream, lookup_host},
    time::timeout,
};

const FALLBACK: Duration = Duration::from_millis(250);
const ADDRESS_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

pub(super) async fn connect(host: &str, port: u16) -> io::Result<TcpStream> {
    timeout(CONNECT_TIMEOUT, async {
        let addresses = lookup_host((host, port)).await?.collect();
        race(addresses, |addr| async move {
            timeout(ADDRESS_TIMEOUT, TcpStream::connect(addr)).await?
        })
        .await
    })
    .await?
}

async fn race<T, F: Future<Output = io::Result<T>>>(
    mut addresses: Vec<SocketAddr>,
    dial: impl Fn(SocketAddr) -> F,
) -> io::Result<T> {
    let mut seen = HashSet::new();
    addresses.retain(|addr| seen.insert(*addr));
    let Some(&first) = addresses.first() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "no socket addresses resolved",
        ));
    };
    // Preserve the resolver's preferred family, but don't queue every address
    // of that family ahead of the first usable alternative.
    if let Some(i) = addresses
        .iter()
        .position(|addr| addr.is_ipv4() != first.is_ipv4())
    {
        addresses[1..=i].rotate_right(1);
    }
    let mut remaining = addresses.into_iter().skip(1);
    let mut pending = FuturesUnordered::new();
    pending.push(dial(first));
    loop {
        let result = if pending.len() == 1 && remaining.len() > 0 {
            timeout(FALLBACK, pending.next()).await.ok().flatten()
        } else {
            pending.next().await
        };
        match result {
            Some(Ok(stream)) => return Ok(stream),
            Some(Err(error)) if pending.is_empty() && remaining.len() == 0 => return Err(error),
            _ => {
                if let Some(addr) = remaining.next() {
                    pending.push(dial(addr));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, future::pending};

    fn addresses() -> Vec<SocketAddr> {
        ["[::1]:22", "[::1]:22", "[::2]:22", "127.0.0.1:22"]
            .map(|s| s.parse().unwrap())
            .to_vec()
    }

    #[tokio::test]
    async fn fast_success_only_dials_once() {
        let calls = Cell::new(0);
        let winner = race(addresses(), |addr| {
            calls.set(calls.get() + 1);
            std::future::ready(Ok(addr))
        })
        .await
        .unwrap();
        assert_eq!(winner, addresses()[0]);
        assert_eq!(calls.get(), 1);
    }

    #[tokio::test]
    async fn stalled_first_address_falls_back_and_drops_loser() {
        let (tx, mut rx) = tokio::sync::mpsc::channel::<()>(1);
        let start = tokio::time::Instant::now();
        let winner = timeout(
            Duration::from_secs(2),
            race(addresses(), |addr| {
                let guard = tx.clone();
                async move {
                    let _guard = guard;
                    if addr.is_ipv6() {
                        pending().await
                    } else {
                        Ok(addr)
                    }
                }
            }),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(start.elapsed() >= FALLBACK);
        assert!(winner.is_ipv4());
        drop(tx);
        assert_eq!(
            rx.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Disconnected)
        );
    }

    #[tokio::test]
    async fn refused_addresses_advance_immediately_without_duplicates() {
        let calls = Cell::new(0);
        let error = timeout(
            FALLBACK,
            race(addresses(), |_| {
                calls.set(calls.get() + 1);
                std::future::ready(Err::<(), _>(io::Error::from(
                    io::ErrorKind::ConnectionRefused,
                )))
            }),
        )
        .await
        .unwrap()
        .unwrap_err();
        assert_eq!(calls.get(), 3);
        assert_eq!(error.kind(), io::ErrorKind::ConnectionRefused);
    }

    #[tokio::test]
    async fn at_most_two_stalled_attempts() {
        let calls = Cell::new(0);
        assert!(
            timeout(
                FALLBACK * 3,
                race(addresses(), |_| {
                    calls.set(calls.get() + 1);
                    pending::<io::Result<()>>()
                })
            )
            .await
            .is_err()
        );
        assert_eq!(calls.get(), 2);
    }
}
