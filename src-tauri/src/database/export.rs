//! Streaming export writer. Rows are pushed one at a time; the whole result is
//! never materialized in memory, and a partial file never replaces the target.
use crate::error::{AppError, AppResult};
use std::{
    fs::{self, File},
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

pub const EXPORT_MAX_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const FLUSH_BYTES: u64 = 256 * 1024;

pub struct ExportWriter {
    destination: PathBuf,
    staged: PathBuf,
    writer: BufWriter<File>,
    bytes: u64,
    flushed: u64,
    cancel: Arc<AtomicBool>,
    committed: bool,
}

impl ExportWriter {
    pub fn create(destination: &Path, overwrite: bool, cancel: Arc<AtomicBool>) -> AppResult<Self> {
        if destination.as_os_str().is_empty() {
            return Err(AppError::new("database_export_path", "导出路径为空。"));
        }
        if !overwrite && destination.exists() {
            return Err(AppError::new(
                "database_export_exists",
                "目标文件已存在；请确认覆盖或选择其他路径。",
            ));
        }
        let parent = destination
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .ok_or_else(|| AppError::new("database_export_path", "导出目录无效。"))?;
        // Stage beside the destination so the final rename stays on one
        // filesystem and is therefore atomic.
        let name = format!(".duo-ssh-export-{:032x}", rand::random::<u128>());
        let staged = parent.join(name);
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staged)
            .map_err(export_io)?;
        Ok(Self {
            destination: destination.to_path_buf(),
            staged,
            writer: BufWriter::with_capacity(64 * 1024, file),
            bytes: 0,
            flushed: 0,
            cancel,
            committed: false,
        })
    }
    pub fn write(&mut self, bytes: &[u8]) -> AppResult<()> {
        self.check()?;
        let next = self.bytes.saturating_add(bytes.len() as u64);
        if next > EXPORT_MAX_BYTES {
            return Err(AppError::new(
                "database_export_limit",
                "导出超过 4 GiB 上限，已停止；目标文件未被替换。",
            ));
        }
        self.writer.write_all(bytes).map_err(export_io)?;
        self.bytes = next;
        if next - self.flushed >= FLUSH_BYTES {
            self.writer.flush().map_err(export_io)?;
            self.flushed = next;
        }
        Ok(())
    }
    pub fn bytes_written(&self) -> u64 {
        self.bytes
    }
    pub fn flush(&mut self) -> AppResult<()> {
        self.check()?;
        self.writer.flush().map_err(export_io)?;
        self.flushed = self.bytes;
        Ok(())
    }
    fn check(&self) -> AppResult<()> {
        if self.cancel.load(Ordering::Acquire) {
            Err(AppError::new(
                "database_export_cancelled",
                "导出已取消；临时文件已清理。",
            ))
        } else {
            Ok(())
        }
    }
    /// Finish and atomically install the file. A failed flush or rename leaves
    /// any pre-existing destination untouched.
    pub fn commit(mut self) -> AppResult<u64> {
        self.check()?;
        self.writer.flush().map_err(export_io)?;
        self.writer.get_ref().sync_all().map_err(export_io)?;
        // `rename` replaces an existing file on both Unix and Windows (the
        // latter via MoveFileEx with MOVEFILE_REPLACE_EXISTING). Unlike a
        // remove-then-rename pair, a failure here leaves the old file intact.
        fs::rename(&self.staged, &self.destination).map_err(export_io)?;
        self.committed = true;
        Ok(self.bytes)
    }
}

impl Drop for ExportWriter {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_file(&self.staged);
        }
    }
}

/// Sinks can target the staging writer directly; `write` keeps the 4 GiB
/// budget, cancellation and flush policy in one place. `commit`/`Drop` are
/// still performed by the owning manager task.
impl Write for ExportWriter {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        ExportWriter::write(self, bytes)
            .map(|_| bytes.len())
            .map_err(|error| std::io::Error::other(error.message))
    }

    fn flush(&mut self) -> std::io::Result<()> {
        ExportWriter::flush(self).map_err(|error| std::io::Error::other(error.message))
    }
}

fn export_io(error: std::io::Error) -> AppError {
    AppError::new("database_export_io", format!("导出写入失败：{error}"))
}

/// Shared cancellation/progress state for one export task.
#[derive(Clone, Default)]
pub struct ExportTaskState {
    pub cancel: Arc<AtomicBool>,
    pub bytes: Arc<AtomicU64>,
    pub done: Arc<AtomicBool>,
}
impl ExportTaskState {
    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
    }
    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Acquire)
    }
}
pub const EXPORT_TASK_LIMIT: usize = 2;

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn export_writes_atomically_and_cleans_up_on_cancel() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("out.csv");
        let mut writer =
            ExportWriter::create(&target, false, Arc::new(AtomicBool::new(false))).unwrap();
        writer.write(b"id,name\r\n1,a\r\n").unwrap();
        assert_eq!(writer.commit().unwrap(), 14);
        let mut text = String::new();
        File::open(&target)
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        assert_eq!(text, "id,name\r\n1,a\r\n");
        // Existing destinations require explicit overwrite.
        assert!(ExportWriter::create(&target, false, Arc::new(AtomicBool::new(false))).is_err());
        // Cancellation removes the staged file and preserves the old contents.
        let cancel = Arc::new(AtomicBool::new(false));
        let mut cancelled = ExportWriter::create(&target, true, cancel.clone()).unwrap();
        cancelled.write(b"new").unwrap();
        cancel.store(true, Ordering::Release);
        assert!(cancelled.write(b"more").is_err());
        drop(cancelled);
        let mut text = String::new();
        File::open(&target)
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        assert_eq!(text, "id,name\r\n1,a\r\n");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn failed_replacement_preserves_the_existing_target() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("out.csv");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("keep.txt"), "original").unwrap();

        let mut writer =
            ExportWriter::create(&target, true, Arc::new(AtomicBool::new(false))).unwrap();
        writer.write(b"replacement").unwrap();
        assert!(writer.commit().is_err());

        assert_eq!(
            fs::read_to_string(target.join("keep.txt")).unwrap(),
            "original"
        );
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
