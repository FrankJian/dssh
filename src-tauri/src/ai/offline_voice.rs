//! Local SenseVoice model lifecycle. Only the pinned upstream archive may be
//! installed, including when the user points at an internal HTTP mirror.
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig, OfflineSenseVoiceModelConfig};
use std::{
    fs,
    io::{Read, Seek},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::watch;

const OFFICIAL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2";
const ARCHIVE_SIZE: u64 = 163002883;
const ARCHIVE_HASH: &str = "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e";
const MODEL: &str = "model.int8.onnx";
const TOKENS: &str = "tokens.txt";
const FILES: [(&str, u64, &str); 2] = [
    (
        MODEL,
        239233841,
        "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
    ),
    (
        TOKENS,
        315894,
        "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
    ),
];
fn error(msg: &str) -> AppError {
    AppError::new("offline_voice", msg)
}
fn disk(_: std::io::Error) -> AppError {
    error("无法读写本地语音模型，请检查目录权限和磁盘空间。")
}
fn invalid() -> AppError {
    error("模型校验失败，请使用未经修改的官方 SenseVoice INT8 压缩包。")
}

#[derive(Default, Clone, Deserialize, Serialize)]
pub(crate) struct Preferences {
    enabled: bool,
    cloud: bool,
    mirror: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    #[serde(flatten)]
    prefs: Preferences,
    official: &'static str,
    installed: bool,
    progress: Option<u8>,
    error: Option<String>,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(crate) enum Change {
    Save { preferences: Preferences },
    Download,
    Cancel,
    Delete,
}
#[derive(Default)]
struct State {
    prefs: Preferences,
    job: Option<watch::Sender<bool>>,
    progress: u8,
    error: Option<String>,
}
pub(crate) struct Store {
    root: PathBuf,
    state: Mutex<State>,
    engine: Mutex<Option<(OfflineRecognizer, std::time::Instant)>>,
}
impl Store {
    pub fn new(root: PathBuf) -> Self {
        let prefs = fs::read(root.join("settings.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self {
            root,
            state: Mutex::new(State {
                prefs,
                ..Default::default()
            }),
            engine: Mutex::new(None),
        }
    }
    fn dir(&self) -> PathBuf {
        self.root.join("sensevoice-int8-20240717")
    }
    fn installed(&self) -> bool {
        FILES.iter().all(|(name, size, _)| {
            self.dir()
                .join(name)
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() == *size)
        })
    }
    pub fn enabled(&self) -> bool {
        self.state.lock().unwrap().prefs.enabled
    }
    pub fn require(&self, cloud: bool) -> AppResult<()> {
        let state = self.state.lock().unwrap();
        if !state.prefs.enabled || state.prefs.cloud != cloud {
            return Err(error("语音输入设置已更改，请重新打开语音输入。"));
        }
        if !cloud && !self.installed() {
            return Err(error("请先在 AI 设置中下载离线语音模型。"));
        }
        Ok(())
    }
    pub fn update(self: &Arc<Self>, change: Option<Change>) -> AppResult<Status> {
        let mut state = self.state.lock().unwrap();
        let mut start = false;
        match change {
            None => {}
            Some(Change::Save { preferences }) => {
                source(&preferences.mirror)?;
                if state.job.is_some()
                    && state.prefs.mirror != preferences.mirror
                    && preferences.enabled
                    && !preferences.cloud
                {
                    return Err(error("请先取消下载再修改地址。"));
                }
                fs::create_dir_all(&self.root).map_err(disk)?;
                let mut file = tempfile::NamedTempFile::new_in(&self.root).map_err(disk)?;
                serde_json::to_writer(&mut file, &preferences)
                    .map_err(|_| error("无法保存语音偏好。"))?;
                file.persist(self.root.join("settings.json"))
                    .map_err(|e| disk(e.error))?;
                start = preferences.enabled
                    && !preferences.cloud
                    && (!state.prefs.enabled
                        || state.prefs.cloud
                        || state.prefs.mirror != preferences.mirror);
                state.prefs = preferences;
                state.error = None;
                if !state.prefs.enabled || state.prefs.cloud {
                    if let Some(job) = &state.job {
                        job.send_replace(true);
                    }
                    if let Ok(mut engine) = self.engine.try_lock() {
                        *engine = None;
                    }
                }
            }
            Some(Change::Download) => start = true,
            Some(Change::Cancel) => {
                if let Some(job) = &state.job {
                    job.send_replace(true);
                }
            }
            Some(Change::Delete) => {
                if state.job.is_some() {
                    return Err(error("请先取消下载。"));
                }
                let mut engine = self
                    .engine
                    .try_lock()
                    .map_err(|_| error("模型正在使用，请稍后重试。"))?;
                *engine = None;
                self.remove_files()?;
                state.error = None;
            }
        }
        if start
            && state.job.is_none()
            && state.prefs.enabled
            && !state.prefs.cloud
            && !self.installed()
        {
            let url = source(&state.prefs.mirror)?;
            let (tx, mut rx) = watch::channel(false);
            state.job = Some(tx);
            state.error = None;
            state.progress = 0;
            let store = self.clone();
            tauri::async_runtime::spawn(async move {
                let cancellation = rx.clone();
                let result = tokio::select! {
                    biased;
                    _=rx.changed()=>Ok(()),
                    result=store.download(url,cancellation)=>result,
                };
                let mut state = store.state.lock().unwrap();
                state.error = result.err().map(|e| e.message);
                state.job = None;
            });
        }
        Ok(Status {
            prefs: state.prefs.clone(),
            official: OFFICIAL,
            installed: self.installed(),
            progress: state.job.as_ref().map(|_| state.progress),
            error: state.error.clone(),
        })
    }
    fn remove_files(&self) -> AppResult<()> {
        let dir = self.dir();
        if !dir.exists() {
            return Ok(());
        }
        if !dir.symlink_metadata().map_err(disk)?.is_dir() {
            return Err(invalid());
        }
        for (name, _, _) in FILES {
            if let Err(e) = fs::remove_file(dir.join(name))
                && e.kind() != std::io::ErrorKind::NotFound
            {
                return Err(disk(e));
            }
        }
        fs::remove_dir(dir).map_err(disk)
    }
    async fn download(
        self: &Arc<Self>,
        url: String,
        cancel: watch::Receiver<bool>,
    ) -> AppResult<()> {
        let network = |_: reqwest::Error| error("下载失败，请检查网络或配置可访问的模型包直链。");
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(1200))
            .redirect(reqwest::redirect::Policy::limited(5))
            .build()
            .map_err(network)?;
        let mut response = client.get(url).send().await.map_err(network)?;
        if !response.status().is_success() {
            return Err(error(&format!(
                "模型下载失败（HTTP {}）。",
                response.status().as_u16()
            )));
        }
        if response.content_length().is_some_and(|v| v != ARCHIVE_SIZE) {
            return Err(invalid());
        }
        let file = tempfile::tempfile_in(&self.root).map_err(disk)?;
        let mut file = tokio::fs::File::from_std(file);
        use tokio::io::AsyncWriteExt;
        let mut len = 0;
        let mut hash = Sha256::new();
        while let Some(bytes) = response.chunk().await.map_err(network)? {
            len += bytes.len() as u64;
            if len > ARCHIVE_SIZE {
                return Err(invalid());
            }
            file.write_all(&bytes).await.map_err(disk)?;
            hash.update(&bytes);
            self.state.lock().unwrap().progress = (len * 99 / ARCHIVE_SIZE) as u8;
        }
        if len != ARCHIVE_SIZE || hex(hash) != ARCHIVE_HASH {
            return Err(invalid());
        }
        self.state.lock().unwrap().progress = 100;
        let file = file.into_std().await;
        let store = self.clone();
        tokio::task::spawn_blocking(move || store.install(file, &cancel))
            .await
            .map_err(|_| invalid())?
    }
    fn install(&self, mut file: fs::File, cancel: &watch::Receiver<bool>) -> AppResult<()> {
        file.rewind().map_err(disk)?;
        let tmp = tempfile::tempdir_in(&self.root).map_err(disk)?;
        let mut tar = tar::Archive::new(bzip2::read::BzDecoder::new(file));
        for entry in tar.entries().map_err(|_| invalid())? {
            if *cancel.borrow() {
                return Ok(());
            }
            let mut entry = entry.map_err(|_| invalid())?;
            let path = entry.path().map_err(|_| invalid())?;
            if let Some((name, len, _)) = FILES.iter().find(|(name, _, _)| path.ends_with(name)) {
                if !entry.header().entry_type().is_file() || entry.size() != *len {
                    return Err(invalid());
                }
                let mut dst = fs::File::create(tmp.path().join(name)).map_err(disk)?;
                std::io::copy(&mut entry, &mut dst).map_err(disk)?;
            }
        }
        verify(tmp.path())?;
        let _guard = self.state.lock().unwrap();
        if *cancel.borrow() || cancel.has_changed().is_err() {
            return Ok(());
        }
        self.remove_files()?;
        fs::rename(tmp.path(), self.dir()).map_err(disk)
    }

    pub async fn recognize(
        self: &Arc<Self>,
        wav: Vec<u8>,
        cancel: watch::Receiver<super::voice::Action>,
    ) -> AppResult<String> {
        let store = self.clone();
        tokio::task::spawn_blocking(move || {
            store.require(false)?;
            let mut engine = store.engine.lock().unwrap();
            if engine.is_none() {
                *engine = Some((load(&store.dir())?, std::time::Instant::now()))
            }
            let samples: Vec<_> = wav[44..]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32768.)
                .collect();
            let (recognizer, last) = engine.as_mut().unwrap();
            let result = decode(recognizer, &samples, || {
                *cancel.borrow() == super::voice::Action::Cancel || cancel.has_changed().is_err()
            });
            *last = std::time::Instant::now();
            let store = store.clone();
            tauri::async_runtime::spawn(async move {
                let idle = Duration::from_secs(120);
                tokio::time::sleep(idle).await;
                if let Ok(mut engine) = store.engine.lock()
                    && engine
                        .as_ref()
                        .is_some_and(|(_, last)| last.elapsed() >= idle)
                {
                    *engine = None;
                }
            });
            result
        })
        .await
        .map_err(|_| error("本地转写失败。"))?
    }
}

fn source(mirror: &str) -> AppResult<String> {
    if mirror.is_empty() {
        return Ok(OFFICIAL.into());
    }
    let bad = || error("请填写 HTTP 或 HTTPS 模型包直链，不包含账号、密码、查询参数或片段。");
    let url = reqwest::Url::parse(mirror).map_err(|_| bad())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(bad());
    }
    Ok(url.to_string())
}
fn hex(digest: Sha256) -> String {
    digest
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn verify(dir: &Path) -> AppResult<()> {
    for (name, size, hash) in FILES {
        let path = dir.join(name);
        let info = path.symlink_metadata().map_err(|_| invalid())?;
        if !info.is_file() || info.len() != size {
            return Err(invalid());
        }
        let mut reader = fs::File::open(path).map_err(disk)?;
        let mut digest = Sha256::new();
        let mut buf = [0u8; 65536];
        loop {
            let n = reader.read(&mut buf).map_err(disk)?;
            if n == 0 {
                break;
            }
            digest.update(&buf[..n]);
        }
        if hex(digest) != hash {
            return Err(invalid());
        }
    }
    Ok(())
}
fn load(dir: &Path) -> AppResult<OfflineRecognizer> {
    verify(dir)?;
    let mut config = OfflineRecognizerConfig::default();
    config.model_config.sense_voice = OfflineSenseVoiceModelConfig {
        model: Some(dir.join(MODEL).to_string_lossy().into_owned()),
        language: Some("auto".into()),
        use_itn: true,
    };
    config.model_config.tokens = Some(dir.join(TOKENS).to_string_lossy().into_owned());
    config.model_config.num_threads =
        std::thread::available_parallelism().map_or(2, |n| n.get().min(4) as i32);
    config.model_config.provider = Some("cpu".into());
    OfflineRecognizer::create(&config)
        .ok_or_else(|| error("无法加载 SenseVoice，请删除并重新下载离线模型。"))
}
fn decode(
    engine: &OfflineRecognizer,
    mut samples: &[f32],
    cancelled: impl Fn() -> bool,
) -> AppResult<String> {
    const RATE: usize = 16000;
    let mut parts = Vec::new();
    while !samples.is_empty() {
        if cancelled() {
            return Err(error("已取消转写。"));
        }
        // Bound attention memory on long recordings. Split near a quiet pause.
        let end = if samples.len() <= RATE * 27 {
            samples.len()
        } else {
            let start = RATE * 19;
            let quiet = samples[start..RATE * 25]
                .as_chunks::<1600>()
                .0
                .iter()
                .enumerate()
                .min_by_key(|(_, chunk)| {
                    (chunk.iter().map(|x| x.abs()).sum::<f32>() * 1000.) as u32
                })
                .unwrap()
                .0;
            start + quiet * 1600 + 800
        };
        let stream = engine.create_stream();
        stream.accept_waveform(RATE as i32, &samples[..end]);
        engine.decode(&stream);
        let result = stream.get_result().ok_or_else(|| error("离线转写失败。"))?;
        if !result.text.trim().is_empty() {
            parts.push(result.text.trim().to_owned());
        }
        samples = &samples[end..];
    }
    if parts.is_empty() {
        return Err(error("未识别到语音，请重试。"));
    }
    Ok(parts.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn default_disabled_and_mirror_persisted() {
        let root = tempfile::tempdir().unwrap();
        let new = || Arc::new(Store::new(root.path().into()));
        let store = new();
        assert!(!store.enabled());
        assert!(store.require(false).is_err());
        assert!(store.require(true).is_err());
        assert_eq!(source("").unwrap(), OFFICIAL);
        assert!(source("file:///tmp/example").is_err());
        assert!(source("https://name@mirror.test/").is_err());
        let mirror = "http://intranet.test/models/asr.tar.bz2".to_owned();
        store
            .update(Some(Change::Save {
                preferences: Preferences {
                    mirror: mirror.clone(),
                    ..Default::default()
                },
            }))
            .unwrap();
        assert_eq!(new().update(None).unwrap().prefs.mirror, mirror);
        assert!(!store.installed());
        assert!(verify(root.path()).is_err());
    }

    #[tokio::test]
    #[ignore = "requires the official SenseVoice archive and its speech sample"]
    async fn offline_sample() {
        let archive = std::env::var("DSSH_ASR_ARCHIVE").unwrap();
        let sample = std::env::var("DSSH_ASR_SAMPLE").unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::new(tmp.path().into()));
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mirror = format!("http://{}/voice.tar.bz2", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0; 4096];
            let n = socket.read(&mut buf).await.unwrap();
            assert!(buf[..n].starts_with(b"GET /voice.tar.bz2 "));
            socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {ARCHIVE_SIZE}\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
            let mut file = tokio::fs::File::open(archive).await.unwrap();
            tokio::io::copy(&mut file, &mut socket).await.unwrap();
        });
        let status = store
            .update(Some(Change::Save {
                preferences: Preferences {
                    enabled: true,
                    cloud: false,
                    mirror,
                },
            }))
            .unwrap();
        assert_eq!(status.progress, Some(0));
        tokio::time::timeout(Duration::from_secs(90), async {
            while store.update(None).unwrap().progress.is_some() {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(store.update(None).unwrap().error, None);
        server.await.unwrap();
        assert!(store.require(true).is_err());
        store.require(false).unwrap();
        assert!(store.installed());
        let wave = sherpa_onnx::Wave::read(&sample).unwrap();
        let engine = load(&store.dir()).unwrap();
        let text = decode(&engine, wave.samples(), || false).unwrap();
        println!("official sample: {text}");
        assert!(text.chars().count() > 3);
        drop(engine);
        store.update(Some(Change::Delete)).unwrap();
        assert!(!store.installed());
    }
}
