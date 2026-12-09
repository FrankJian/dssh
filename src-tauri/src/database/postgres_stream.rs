//! Reject oversized PostgreSQL frames before the driver's decoder can reserve them.
use super::postgres_metadata::{DESCRIPTION_BYTES, MetadataQueue};
use crate::models::database::DatabaseTransactionState;
use std::{
    future::Future,
    io,
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
    },
    task::{Context, Poll},
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio_postgres::tls::{ChannelBinding, TlsConnect, TlsStream};

pub const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
#[derive(Clone, Default)]
pub struct ProtocolState(Arc<AtomicU8>, pub MetadataQueue);
impl ProtocolState {
    pub fn transaction(&self) -> DatabaseTransactionState {
        match self.0.load(Ordering::Acquire) {
            b'I' => DatabaseTransactionState::Idle,
            b'T' => DatabaseTransactionState::Open,
            b'E' => DatabaseTransactionState::Failed,
            _ => DatabaseTransactionState::Unknown,
        }
    }
}

pub struct PostgresStream<S> {
    inner: S,
    state: ProtocolState,
    header: [u8; 5],
    read: usize,
    delivered: usize,
    remaining: usize,
    failed: bool,
    description: Vec<u8>,
}
impl<S> PostgresStream<S> {
    pub fn new(inner: S, state: ProtocolState) -> Self {
        Self {
            inner,
            state,
            header: [0; 5],
            read: 0,
            delivered: 0,
            remaining: 0,
            failed: false,
            description: Vec::new(),
        }
    }
}
impl<S: AsyncRead + Unpin> AsyncRead for PostgresStream<S> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if buf.remaining() == 0 {
            return Poll::Ready(Ok(()));
        }
        if this.failed {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "database frame rejected",
            )));
        }
        while this.read < 5 {
            let mut header = ReadBuf::new(&mut this.header[this.read..]);
            match Pin::new(&mut this.inner).poll_read(cx, &mut header) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(Err(e)) => return Poll::Ready(Err(e)),
                Poll::Ready(Ok(())) => {
                    let n = header.filled().len();
                    if n == 0 {
                        return Poll::Ready(if this.read == 0 {
                            Ok(())
                        } else {
                            Err(io::ErrorKind::UnexpectedEof.into())
                        });
                    }
                    this.read += n;
                }
            }
        }
        if this.delivered == 0 {
            let length = u32::from_be_bytes(this.header[1..5].try_into().unwrap()) as usize;
            if !(4..=MAX_FRAME_BYTES).contains(&length) {
                this.failed = true;
                return Poll::Ready(Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "database frame exceeds limit",
                )));
            }
            this.remaining = length - 4;
            if this.header[0] == b'T' && this.remaining > DESCRIPTION_BYTES {
                this.failed = true;
                return Poll::Ready(Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "database columns exceed limit",
                )));
            }
            this.description.clear();
        }
        if this.delivered < 5 {
            let n = (5 - this.delivered).min(buf.remaining());
            buf.put_slice(&this.header[this.delivered..this.delivered + n]);
            this.delivered += n;
            if this.delivered == 5 && this.remaining == 0 {
                this.read = 0;
                this.delivered = 0;
            }
            return Poll::Ready(Ok(()));
        }
        let mut scratch = [0u8; 8192];
        let n = this.remaining.min(buf.remaining()).min(scratch.len());
        let mut input = ReadBuf::new(&mut scratch[..n]);
        match Pin::new(&mut this.inner).poll_read(cx, &mut input) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Err(e)) => Poll::Ready(Err(e)),
            Poll::Ready(Ok(())) => {
                let bytes = input.filled();
                if bytes.is_empty() {
                    return Poll::Ready(Err(io::ErrorKind::UnexpectedEof.into()));
                }
                if this.header[0] == b'Z' && this.remaining == 1 && bytes.len() == 1 {
                    this.state.0.store(bytes[0], Ordering::Release);
                }
                if this.header[0] == b'T' {
                    this.description.extend_from_slice(bytes);
                    if bytes.len() == this.remaining
                        && this.state.1.push(&this.description).is_err()
                    {
                        this.failed = true;
                        return Poll::Ready(Err(io::Error::new(
                            io::ErrorKind::InvalidData,
                            "database columns rejected",
                        )));
                    }
                }
                this.remaining -= bytes.len();
                buf.put_slice(bytes);
                if this.remaining == 0 {
                    this.read = 0;
                    this.delivered = 0;
                }
                Poll::Ready(Ok(()))
            }
        }
    }
}
impl<S: AsyncWrite + Unpin> AsyncWrite for PostgresStream<S> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().inner).poll_write(cx, buf)
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_flush(cx)
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().inner).poll_shutdown(cx)
    }
}
impl<S: TlsStream + Unpin> TlsStream for PostgresStream<S> {
    fn channel_binding(&self) -> ChannelBinding {
        self.inner.channel_binding()
    }
}

pub struct LimitedTls<C> {
    pub connector: C,
    pub state: ProtocolState,
}
impl<S, C> TlsConnect<S> for LimitedTls<C>
where
    S: Send + 'static,
    C: TlsConnect<S> + Send + 'static,
    C::Future: Send + 'static,
    C::Stream: Send + Unpin + 'static,
    C::Error: Send + 'static,
{
    type Stream = PostgresStream<C::Stream>;
    type Error = C::Error;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Stream, Self::Error>> + Send>>;
    fn connect(self, stream: S) -> Self::Future {
        let future = self.connector.connect(stream);
        let state = self.state;
        Box::pin(async move { Ok(PostgresStream::new(future.await?, state)) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    #[tokio::test]
    async fn oversized_header_is_rejected_without_reading_or_allocating_the_body() {
        let (mut producer, consumer) = tokio::io::duplex(16);
        producer
            .write_all(&[b'D', 0x7f, 0xff, 0xff, 0xff])
            .await
            .unwrap();
        let mut stream = PostgresStream::new(consumer, ProtocolState::default());
        let mut one = [0u8; 1];
        assert_eq!(
            stream.read(&mut one).await.unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }
    #[tokio::test]
    async fn fragmented_frames_preserve_bytes_and_report_transaction_state() {
        let (mut producer, consumer) = tokio::io::duplex(16);
        let state = ProtocolState::default();
        let bytes = vec![
            b'Z', 0, 0, 0, 5, b'T', b'C', 0, 0, 0, 4, b'Z', 0, 0, 0, 5, b'I',
        ];
        let expected = bytes.clone();
        let writer = tokio::spawn(async move {
            for b in bytes {
                producer.write_all(&[b]).await.unwrap();
            }
        });
        let mut stream = PostgresStream::new(consumer, state.clone());
        let mut actual = Vec::new();
        stream.read_to_end(&mut actual).await.unwrap();
        writer.await.unwrap();
        assert_eq!(actual, expected);
        assert_eq!(state.transaction(), DatabaseTransactionState::Idle);
    }
}
