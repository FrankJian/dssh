//! Real SFTP packets over duplex IO; no remote host or filesystem mutation.
use super::{MAX_DELETE_DEPTH, MAX_DELETE_ENTRIES, collect_delete_plan};
use russh_sftp::{client::SftpSession, protocol::*, server};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokio::sync::{Mutex, Notify};

#[derive(Clone, Copy)]
enum Gate {
    Leaf,
    Directory,
}
#[derive(Default)]
struct Observed {
    stats: AtomicUsize,
    reads: AtomicUsize,
    closed: AtomicUsize,
    stopped: AtomicBool,
    seen: Notify,
    release: Notify,
}
struct PlanServer {
    directories: HashMap<String, Vec<(String, u32)>>,
    positions: HashMap<String, usize>,
    observed: Arc<Observed>,
    gate: Option<Gate>,
    gated: bool,
}
impl Drop for PlanServer {
    fn drop(&mut self) {
        self.observed.stopped.store(true, Ordering::SeqCst);
    }
}
fn attrs(mode: u32) -> FileAttributes {
    FileAttributes {
        permissions: Some(mode),
        ..Default::default()
    }
}
impl server::Handler for PlanServer {
    type Error = StatusCode;
    fn unimplemented(&self) -> Self::Error {
        StatusCode::OpUnsupported
    }
    async fn lstat(&mut self, id: u32, path: SftpString) -> Result<Attrs, Self::Error> {
        self.observed.stats.fetch_add(1, Ordering::SeqCst);
        if matches!(self.gate, Some(Gate::Leaf)) && path != "/root" && !self.gated {
            self.gated = true;
            self.observed.seen.notify_one();
            self.observed.release.notified().await;
        }
        let path = path.to_string();
        let mode = if self.directories.contains_key(&path) {
            0o040755
        } else if path.ends_with("/link") {
            0o120777
        } else {
            0o100644
        };
        Ok(Attrs {
            id,
            attrs: attrs(mode),
        })
    }
    async fn opendir(&mut self, id: u32, path: SftpString) -> Result<Handle, Self::Error> {
        self.positions.insert(path.to_string(), 0);
        Ok(Handle {
            id,
            handle: path.to_string().into(),
        })
    }
    async fn readdir(&mut self, id: u32, handle: SftpHandle) -> Result<Name, Self::Error> {
        self.observed.reads.fetch_add(1, Ordering::SeqCst);
        if matches!(self.gate, Some(Gate::Directory)) && !self.gated {
            self.gated = true;
            self.observed.seen.notify_one();
            self.observed.release.notified().await;
        }
        let path = std::str::from_utf8(handle.as_bytes()).unwrap();
        let entries = &self.directories[path];
        let position = self.positions.get_mut(path).unwrap();
        if *position == entries.len() {
            return Err(StatusCode::Eof);
        }
        let end = (*position + 128).min(entries.len());
        let files = entries[*position..end]
            .iter()
            .map(|(name, mode)| File {
                filename: name.clone(),
                longname: String::new(),
                attrs: attrs(*mode),
            })
            .collect();
        *position = end;
        Ok(Name { id, files })
    }
    async fn close(&mut self, id: u32, _: SftpHandle) -> Result<Status, Self::Error> {
        self.observed.closed.fetch_add(1, Ordering::SeqCst);
        Ok(Status {
            id,
            status_code: StatusCode::Ok,
            error_message: String::new(),
            language_tag: String::new(),
        })
    }
}
async fn peer(
    directories: HashMap<String, Vec<(String, u32)>>,
    gate: Option<Gate>,
) -> (Arc<SftpSession>, Arc<Observed>) {
    let observed = Arc::new(Observed::default());
    let (client, server_io) = tokio::io::duplex(256 * 1024);
    server::run(
        server_io,
        PlanServer {
            directories,
            positions: HashMap::new(),
            observed: observed.clone(),
            gate,
            gated: false,
        },
    )
    .await;
    (Arc::new(SftpSession::new(client).await.unwrap()), observed)
}
fn flat(count: usize) -> HashMap<String, Vec<(String, u32)>> {
    HashMap::from([(
        "/root".into(),
        (0..count)
            .map(|index| (format!("file-{index}"), 0o100644))
            .collect(),
    )])
}
async fn close(session: &SftpSession, observed: &Observed) {
    session.close().await.unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        while !observed.stopped.load(Ordering::SeqCst) {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn cancellation_after_one_pending_stat_does_not_scan_remaining_files() {
    cancellation_at(Gate::Leaf, 2).await;
}
#[tokio::test]
async fn cancellation_during_directory_read_releases_handle_before_stopping() {
    cancellation_at(Gate::Directory, 1).await;
}
async fn cancellation_at(gate: Gate, expected_stats: usize) {
    let (session, observed) = peer(flat(500), Some(gate)).await;
    let cancelled = Arc::new(Mutex::new(HashSet::new()));
    let scan_session = session.clone();
    let scan_cancelled = cancelled.clone();
    let scan = tokio::spawn(async move {
        collect_delete_plan(&scan_session, "/root", Some((&scan_cancelled, "scan"))).await
    });
    tokio::time::timeout(Duration::from_secs(3), observed.seen.notified())
        .await
        .unwrap();
    cancelled.lock().await.insert("scan".into());
    observed.release.notify_one();
    let result = tokio::time::timeout(Duration::from_secs(10), scan)
        .await
        .unwrap()
        .unwrap();
    eprintln!(
        "cancelled scan metadata requests: {}",
        observed.stats.load(Ordering::SeqCst)
    );
    match result {
        Err(error) => assert_eq!(error.code, "sftp_cancelled"),
        Ok(plan) => panic!("cancelled scan completed {} plan entries", plan.len()),
    }
    assert_eq!(observed.stats.load(Ordering::SeqCst), expected_stats);
    assert_eq!(observed.closed.load(Ordering::SeqCst), 1);
    assert!(!cancelled.lock().await.contains("scan"));
    assert!(session.symlink_metadata("/root/still-usable").await.is_ok());
    close(&session, &observed).await;
}

#[tokio::test]
async fn a_known_oversize_directory_fails_before_reading_every_child_metadata() {
    let (session, observed) = peer(flat(MAX_DELETE_ENTRIES), None).await;
    let result = tokio::time::timeout(
        Duration::from_secs(30),
        collect_delete_plan(&session, "/root", None),
    )
    .await
    .unwrap();
    assert_eq!(result.err().unwrap().code, "sftp_delete_limit");
    eprintln!(
        "oversize scan metadata requests: {}",
        observed.stats.load(Ordering::SeqCst)
    );
    assert_eq!(observed.stats.load(Ordering::SeqCst), 1);
    assert_eq!(observed.closed.load(Ordering::SeqCst), 1);
    close(&session, &observed).await;
}

#[tokio::test]
async fn the_exact_entry_limit_is_still_allowed() {
    let (session, observed) = peer(flat(MAX_DELETE_ENTRIES - 1), None).await;
    let plan = tokio::time::timeout(
        Duration::from_secs(30),
        collect_delete_plan(&session, "/root", None),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(plan.len(), MAX_DELETE_ENTRIES);
    assert_eq!(plan.last().unwrap().path, "/root");
    assert_eq!(observed.stats.load(Ordering::SeqCst), MAX_DELETE_ENTRIES);
    close(&session, &observed).await;
}

#[tokio::test]
async fn nested_plans_keep_children_before_parents_and_never_follow_changed_links() {
    let directories = HashMap::from([
        (
            "/root".into(),
            vec![
                ("dir".into(), 0o040755),
                ("name with spaces".into(), 0o100644),
                // lstat reports that this directory became a symlink after READDIR.
                ("link".into(), 0o040755),
            ],
        ),
        ("/root/dir".into(), vec![("child".into(), 0o100644)]),
    ]);
    let (session, observed) = peer(directories, None).await;
    let plan = collect_delete_plan(&session, "/root", None).await.unwrap();
    assert_eq!(plan.len(), 5);
    let index = |path| plan.iter().position(|item| item.path == path).unwrap();
    assert!(index("/root/dir/child") < index("/root/dir"));
    assert!(index("/root/dir") < index("/root"));
    let link = &plan[index("/root/link")];
    assert!(link.is_symlink && !link.is_dir);
    assert_eq!(observed.closed.load(Ordering::SeqCst), 2);
    close(&session, &observed).await;
}

#[tokio::test]
async fn the_depth_limit_is_preserved() {
    let mut directories = HashMap::new();
    let mut path = "/root".to_string();
    for _ in 0..=MAX_DELETE_DEPTH {
        directories.insert(path.clone(), vec![("dir".into(), 0o040755)]);
        path.push_str("/dir");
    }
    directories.insert(path, vec![]);
    let (session, observed) = peer(directories, None).await;
    assert_eq!(
        collect_delete_plan(&session, "/root", None)
            .await
            .err()
            .unwrap()
            .code,
        "sftp_delete_limit"
    );
    assert_eq!(observed.stats.load(Ordering::SeqCst), MAX_DELETE_DEPTH + 1);
    close(&session, &observed).await;
}

#[tokio::test]
async fn planner_cancellation_is_scoped_and_checked_before_remote_reads() {
    let (session, observed) = peer(flat(1), None).await;
    let cancelled = Mutex::new(HashSet::from(["current".to_string(), "other".to_string()]));
    assert_eq!(
        collect_delete_plan(&session, "/root", Some((&cancelled, "current")))
            .await
            .err()
            .unwrap()
            .code,
        "sftp_cancelled"
    );
    assert_eq!(observed.stats.load(Ordering::SeqCst), 0);
    let plan = collect_delete_plan(&session, "/root", Some((&cancelled, "current")))
        .await
        .unwrap();
    assert_eq!(plan.len(), 2);
    assert!(cancelled.lock().await.contains("other"));
    close(&session, &observed).await;
}
