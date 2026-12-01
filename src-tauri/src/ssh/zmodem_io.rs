use std::time::{Duration, Instant, SystemTime};

use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt, BufReader},
};

use crate::error::{AppError, AppResult};

pub(super) const BUFFER_BYTES: usize = 64 * 1024;

/// A bounded wire queue whose consumer advances without shifting the remaining packet.
#[derive(Default)]
pub(super) struct WireBuffer {
    bytes: Vec<u8>,
    start: usize,
}

impl From<Vec<u8>> for WireBuffer {
    fn from(bytes: Vec<u8>) -> Self {
        Self { bytes, start: 0 }
    }
}

impl WireBuffer {
    pub fn as_slice(&self) -> &[u8] {
        &self.bytes[self.start..]
    }
    pub fn len(&self) -> usize {
        self.bytes.len() - self.start
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    pub fn extend_from_slice(&mut self, bytes: &[u8]) {
        if self.start != 0 {
            self.bytes.copy_within(self.start.., 0);
            self.bytes.truncate(self.len());
            self.start = 0;
        }
        self.bytes.extend_from_slice(bytes);
    }
    pub fn consume(&mut self, count: usize) {
        debug_assert!(count <= self.len());
        self.start += count;
        if self.start == self.bytes.len() {
            self.bytes.clear();
            self.start = 0;
        }
    }
}

// This is a checked wire-format conversion, not an application file-size policy.
pub(super) fn protocol_size(size: u64) -> AppResult<u32> {
    u32::try_from(size).map_err(|_| {
        AppError::new(
            "zmodem_file_size_unsupported",
            "当前 ZMODEM 引擎无法表示此文件的大小，请通过 SFTP 传输。",
        )
    })
}

/// Keep protocol-sized reads in memory; seek only on an actual peer rewind.
pub(super) struct UploadReader {
    reader: BufReader<File>,
    size: u64,
    modified: Option<SystemTime>,
    position: u64,
    validated: Option<Instant>,
}

impl UploadReader {
    pub fn new(file: File, size: u64, modified: Option<SystemTime>) -> Self {
        Self {
            reader: BufReader::with_capacity(BUFFER_BYTES, file),
            size,
            modified,
            position: 0,
            validated: None,
        }
    }

    pub async fn validate(&mut self) -> AppResult<()> {
        let metadata = self
            .reader
            .get_ref()
            .metadata()
            .await
            .map_err(|_| AppError::new("zmodem_file_read_error", "无法读取上传文件状态。"))?;
        if metadata.len() != self.size
            || self
                .modified
                .is_some_and(|modified| metadata.modified().ok() != Some(modified))
        {
            return Err(AppError::new(
                "zmodem_file_changed",
                "文件在传输过程中发生变化，请重新选择。",
            ));
        }
        self.validated = Some(Instant::now());
        Ok(())
    }

    pub async fn read_at(&mut self, offset: u64, max_len: usize) -> AppResult<Vec<u8>> {
        if offset > self.size {
            return Err(AppError::new(
                "zmodem_protocol_error",
                "远端请求的文件偏移超出文件大小。",
            ));
        }
        if self
            .validated
            .is_none_or(|last| last.elapsed() >= Duration::from_millis(250))
        {
            self.validate().await?;
        }
        if self.position != offset {
            self.reader
                .seek(std::io::SeekFrom::Start(offset))
                .await
                .map_err(|_| AppError::new("zmodem_file_read_error", "无法定位上传文件。"))?;
        }
        let len = max_len.min(16 * 1024).min((self.size - offset) as usize);
        let mut bytes = vec![0; len];
        let read = self
            .reader
            .read(&mut bytes)
            .await
            .map_err(|_| AppError::new("zmodem_file_read_error", "读取上传文件失败。"))?;
        if read == 0 && offset < self.size {
            return Err(AppError::new(
                "zmodem_file_read_error",
                "读取文件时意外到达末尾。",
            ));
        }
        self.position = offset + read as u64;
        bytes.truncate(read);
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAX_FILE_BYTES: u64 = u32::MAX as u64;

    #[test]
    fn wire_buffer_preserves_partial_headers_tail_and_reuses_storage() {
        let mut buffer = WireBuffer::from(b"header-data-tail".to_vec());
        let pointer = buffer.bytes.as_ptr();
        buffer.consume(7);
        assert_eq!(buffer.as_slice(), b"data-tail");
        assert_eq!(buffer.bytes.as_ptr(), pointer);
        assert_eq!(buffer.start, 7);
        buffer.extend_from_slice(b"-next");
        assert_eq!(buffer.as_slice(), b"data-tail-next");
        assert_eq!(buffer.start, 0);
        buffer.consume(buffer.len());
        assert!(buffer.is_empty());
        assert_eq!(buffer.bytes.len(), 0);
        for _ in 0..4096 {
            buffer.extend_from_slice(b"frame");
            buffer.consume(5);
        }
        assert!(buffer.bytes.capacity() <= 32);
    }

    #[test]
    #[ignore = "manual copy-overhead benchmark, not a network throughput measurement"]
    fn benchmark_download_wire_consumption() {
        use std::hint::black_box;
        let packet = vec![42; 64 * 1024];
        let mut old = Vec::new();
        let mut old_sum = 0u64;
        let start = Instant::now();
        for _ in 0..2048 {
            old.extend_from_slice(&packet);
            while !old.is_empty() {
                old_sum += u64::from(black_box(old[0]));
                old.drain(..1024.min(old.len()));
            }
        }
        let old_time = start.elapsed();
        let mut queue = WireBuffer::default();
        let mut sum = 0u64;
        let start = Instant::now();
        for _ in 0..2048 {
            queue.extend_from_slice(&packet);
            while !queue.is_empty() {
                sum += u64::from(black_box(queue.as_slice()[0]));
                queue.consume(1024.min(queue.len()));
            }
        }
        let new_time = start.elapsed();
        assert_eq!(sum, old_sum);
        eprintln!(
            "128 MiB wire queue / 1 KiB consumption: drain={old_time:?}, cursor={new_time:?}"
        );
    }

    #[test]
    fn sizes_above_three_gib_are_not_artificially_limited() {
        assert!(protocol_size(512 * 1024 * 1024 + 1).is_ok());
        assert!(protocol_size(3 * 1024 * 1024 * 1024).is_ok());
        assert!(protocol_size(3 * 1024 * 1024 * 1024 + 1).is_ok());
        assert_eq!(protocol_size(MAX_FILE_BYTES).unwrap(), u32::MAX);
        assert!(protocol_size(MAX_FILE_BYTES + 1).is_err());
    }

    #[test]
    fn protocol_preserves_large_unsigned_positions_and_eof() {
        use zmodem2::{Action, Event, FileInfo, Position, Receiver, Sender};
        for offset in [
            512 * 1024 * 1024 + 1,
            2 * 1024 * 1024 * 1024 + 1,
            MAX_FILE_BYTES as u32 - 7,
        ] {
            let mut sender = Sender::new().unwrap();
            sender
                .start_file(FileInfo::new(
                    b"large.bin",
                    Some(Position::new(MAX_FILE_BYTES as u32)),
                ))
                .unwrap();
            let mut receiver = Receiver::with_flow_control(0, true).unwrap();
            receiver.set_manual_file_accept(true);
            let mut to_sender = Vec::new();
            let mut to_receiver = Vec::new();
            let mut saw_read = false;
            let mut saw_eof = false;
            for _ in 0..500 {
                match sender.poll() {
                    Action::WriteWire(bytes) => {
                        let len = bytes.len();
                        to_receiver.extend_from_slice(bytes);
                        sender.wire_written(len);
                    }
                    Action::ReadFile {
                        offset: requested,
                        max_len,
                    } => {
                        assert!(requested.get() >= offset);
                        saw_read = true;
                        let len = max_len.min((MAX_FILE_BYTES as u32 - requested.get()) as usize);
                        sender.submit_file(&vec![42; len]).unwrap();
                    }
                    Action::Idle if !to_sender.is_empty() => {
                        let len = sender.submit_wire(&to_sender).unwrap();
                        to_sender.drain(..len);
                    }
                    _ => {}
                }
                match receiver.poll() {
                    Action::WriteWire(bytes) => {
                        let len = bytes.len();
                        to_sender.extend_from_slice(bytes);
                        receiver.wire_written(len);
                    }
                    Action::Event(Event::FileStarted(info)) => {
                        assert_eq!(info.size.unwrap().get(), MAX_FILE_BYTES as u32);
                        receiver.accept_file_at(offset).unwrap();
                    }
                    Action::WriteFile(data) => {
                        let len = data.len();
                        receiver.file_written(len).unwrap();
                    }
                    Action::Event(Event::FileCompleted) => {
                        saw_eof = true;
                        break;
                    }
                    Action::Idle if !to_receiver.is_empty() => {
                        let len = receiver.submit_wire(&to_receiver).unwrap();
                        to_receiver.drain(..len);
                    }
                    _ => {}
                }
                // Only the tail needs transferring to exercise unsigned protocol offsets.
                if saw_read && offset < MAX_FILE_BYTES as u32 - 7 {
                    break;
                }
            }
            assert!(saw_read);
            if offset == MAX_FILE_BYTES as u32 - 7 {
                assert!(saw_eof);
            }
        }
    }

    #[tokio::test]
    async fn sequential_reads_cross_buffers_and_rewinds_preserve_data() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("pattern.bin");
        let payload: Vec<_> = (0..BUFFER_BYTES * 2 + 17)
            .map(|i| (i % 251) as u8)
            .collect();
        tokio::fs::write(&path, &payload).await.unwrap();
        let file = File::open(&path).await.unwrap();
        let metadata = file.metadata().await.unwrap();
        let mut reader = UploadReader::new(file, payload.len() as u64, metadata.modified().ok());
        let mut received = Vec::new();
        while received.len() < payload.len() {
            received.extend(reader.read_at(received.len() as u64, 1024).await.unwrap());
        }
        assert_eq!(received, payload);
        assert_eq!(reader.read_at(123, 1024).await.unwrap(), payload[123..1147]);
        reader.validate().await.unwrap();
    }

    // Unix set_len leaves holes; avoid allocating multi-GiB fixtures on Windows.
    #[cfg(unix)]
    #[tokio::test]
    async fn sparse_large_file_offsets_rewinds_and_changes_are_checked() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("large.bin");
        use tokio::io::AsyncWriteExt;
        let mut file = File::create(&path).await.unwrap();
        file.set_len(MAX_FILE_BYTES).await.unwrap();
        let offsets = [
            512 * 1024 * 1024 + 1,
            2 * 1024 * 1024 * 1024 + 1,
            MAX_FILE_BYTES - 1024,
        ];
        for (index, offset) in offsets.iter().enumerate() {
            file.seek(std::io::SeekFrom::Start(*offset)).await.unwrap();
            file.write_all(&vec![index as u8 + 1; 1024]).await.unwrap();
        }
        file.flush().await.unwrap();
        drop(file);
        let mut reader = UploadReader::new(File::open(&path).await.unwrap(), MAX_FILE_BYTES, None);
        for (index, offset) in offsets.iter().enumerate() {
            assert_eq!(
                reader.read_at(*offset, 1024).await.unwrap(),
                vec![index as u8 + 1; 1024]
            );
        }
        assert_eq!(reader.read_at(0, 1024).await.unwrap(), vec![0; 1024]);
        assert!(
            reader
                .read_at(MAX_FILE_BYTES, 1024)
                .await
                .unwrap()
                .is_empty()
        );
        assert!(reader.read_at(MAX_FILE_BYTES + 1, 1).await.is_err());
        File::options()
            .write(true)
            .open(&path)
            .await
            .unwrap()
            .set_len(1)
            .await
            .unwrap();
        assert_eq!(
            reader.validate().await.unwrap_err().code,
            "zmodem_file_changed"
        );
    }
}
