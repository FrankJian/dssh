//! PostgreSQL closes the cancellation socket after handling its request. Wait for
//! that EOF before a session can be fenced and reused, rather than only flushing.
use std::{
    io,
    pin::Pin,
    task::{Context, Poll},
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
pub struct CancelStream<S> {
    inner: S,
    shutdown: bool,
    drained: usize,
}
impl<S> CancelStream<S> {
    pub fn new(inner: S) -> Self {
        Self {
            inner,
            shutdown: false,
            drained: 0,
        }
    }
}
impl<S: AsyncRead + Unpin> AsyncRead for CancelStream<S> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_read(cx, buf)
    }
}
impl<S: AsyncRead + AsyncWrite + Unpin> AsyncWrite for CancelStream<S> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().inner).poll_write(cx, bytes)
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_flush(cx)
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if !this.shutdown {
            match Pin::new(&mut this.inner).poll_shutdown(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(Err(e)) => return Poll::Ready(Err(e)),
                Poll::Ready(Ok(())) => this.shutdown = true,
            }
        }
        let mut scratch = [0u8; 1024];
        let mut buf = ReadBuf::new(&mut scratch);
        match Pin::new(&mut this.inner).poll_read(cx, &mut buf) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Err(e)) => Poll::Ready(Err(e)),
            Poll::Ready(Ok(())) if buf.filled().is_empty() => Poll::Ready(Ok(())),
            Poll::Ready(Ok(())) => {
                this.drained += buf.filled().len();
                if this.drained > 64 * 1024 {
                    return Poll::Ready(Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "cancellation response exceeds limit",
                    )));
                }
                cx.waker().wake_by_ref();
                Poll::Pending
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    #[tokio::test]
    async fn shutdown_waits_for_peer_eof_and_remains_cancelable() {
        let (client, mut server) = tokio::io::duplex(32);
        let mut client = CancelStream::new(client);
        client.write_all(b"cancel").await.unwrap();
        let task = tokio::spawn(async move { client.shutdown().await });
        let mut request = Vec::new();
        server.read_to_end(&mut request).await.unwrap();
        assert_eq!(request, b"cancel");
        assert!(!task.is_finished());
        drop(server);
        task.await.unwrap().unwrap();
    }
}
