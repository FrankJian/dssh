use crate::{
    error::{AppError, AppResult},
    models::ssh_profile::SshProfile,
    ssh::{ChannelOwner, SshConnectionPool},
};
use std::sync::Arc;
use tokio::{
    net::TcpListener,
    sync::Semaphore,
    task::{JoinHandle, JoinSet},
};

/// One private loopback endpoint for a database session and its cancellation connection.
/// Dropping the listener task drops its JoinSet and every owned SSH channel.
pub struct DatabaseBridge {
    pub port: u16,
    #[cfg(test)]
    local_addr: std::net::SocketAddr,
    task: JoinHandle<()>,
}
impl Drop for DatabaseBridge {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl DatabaseBridge {
    pub async fn open(
        pool: SshConnectionPool,
        profile: SshProfile,
        host: String,
        port: u16,
    ) -> AppResult<Self> {
        let lease = Arc::new(pool.acquire(profile, ChannelOwner::Database).await?);
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|_| failed())?;
        let local_addr = listener.local_addr().map_err(|_| failed())?;
        let local_port = local_addr.port();
        let task = tokio::spawn(async move {
            let slots = Arc::new(Semaphore::new(2));
            let mut tasks = JoinSet::new();
            loop {
                tokio::select! {
                    finished=tasks.join_next(),if !tasks.is_empty()=> { let _=finished; }
                    accepted=listener.accept()=> {
                        let Ok((mut inbound,peer))=accepted else {break;};
                        let Ok(permit)=slots.clone().try_acquire_owned() else {drop(inbound);continue;};
                        let lease=lease.clone();let host=host.clone();
                        tasks.spawn(async move {
                            let _permit=permit;
                            let channel=tokio::time::timeout(std::time::Duration::from_secs(15),lease.open_direct_tcpip_channel(host,port.into(),peer.ip().to_string(),peer.port().into())).await;
                            let Ok(Ok((channel,_channel_lease)))=channel else {return;};
                            let mut stream=channel.into_stream();
                            let _=tokio::io::copy_bidirectional(&mut inbound,&mut stream).await;
                        });
                    }
                }
            }
        });
        Ok(Self {
            port: local_port,
            #[cfg(test)]
            local_addr,
            task,
        })
    }
}
fn failed() -> AppError {
    AppError::new("database_bridge", "无法建立数据库本机隧道端点。")
}

#[cfg(test)]
impl DatabaseBridge {
    pub fn test_local_addr(&self) -> std::net::SocketAddr {
        self.local_addr
    }
}
