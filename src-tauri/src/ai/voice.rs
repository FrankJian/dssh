//! Short, user-initiated dictation. PCM stays in memory and never enters the chat history.
use crate::{
    error::{AppError, AppResult},
    models::ai::AiProviderConfig,
};
use cpal::{
    FromSample, Sample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use genai::chat::ChatRequest;
use reqwest::multipart::{Form, Part};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::watch;

const RATE: usize = 16000;
const LIMIT: usize = 120;
fn error(message: &str) -> AppError {
    AppError::new("ai_voice", message)
}
const MIC_ERROR: &str = "无法使用麦克风，请检查系统麦克风权限和默认输入设备。";

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Action {
    Record,
    Finish,
    Cancel,
}

#[derive(Default)]
pub(crate) struct Microphone(Mutex<Option<(String, String, watch::Sender<Action>)>>);
pub(crate) struct Lease<'a>(&'a Microphone);
impl Drop for Lease<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.0.lock() {
            *active = None;
        }
    }
}
impl Microphone {
    pub fn acquire(
        &self,
        owner: &str,
        id: &str,
    ) -> AppResult<(Lease<'_>, watch::Receiver<Action>)> {
        let mut active = self.0.lock().map_err(|_| error(MIC_ERROR))?;
        if active.is_some() {
            return Err(error("已有语音输入正在进行。"));
        }
        let (tx, rx) = watch::channel(Action::Record);
        *active = Some((owner.into(), id.into(), tx));
        Ok((Lease(self), rx))
    }
    pub fn control(&self, owner: &str, id: &str, action: Action) -> AppResult<()> {
        let active = self.0.lock().map_err(|_| error(MIC_ERROR))?;
        if let Some((window, token, tx)) = active.as_ref()
            && window == owner
            && token == id
        {
            tx.send_if_modified(|current| {
                if *current == Action::Cancel {
                    return false;
                }
                *current = action;
                true
            });
            Ok(())
        } else {
            Err(error("录音已结束。"))
        }
    }
}

#[cfg(target_os = "macos")]
pub(crate) async fn authorize() -> AppResult<()> {
    use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio};
    let (tx, rx) = tokio::sync::oneshot::channel();
    {
        let sender = Mutex::new(Some(tx));
        let callback = block2::RcBlock::new(move |granted: objc2::runtime::Bool| {
            if let Ok(mut sender) = sender.lock()
                && let Some(tx) = sender.take()
            {
                let _ = tx.send(granted.as_bool());
            }
        });
        // SAFETY: AVMediaTypeAudio is the framework's static audio identifier.
        // AVFoundation copies the block for asynchronous delivery.
        unsafe {
            AVCaptureDevice::requestAccessForMediaType_completionHandler(
                AVMediaTypeAudio.ok_or_else(|| error(MIC_ERROR))?,
                &callback,
            );
        }
    }
    if rx.await.unwrap_or(false) {
        Ok(())
    } else {
        Err(error(MIC_ERROR))
    }
}

// Downmix interleaved frames and average into 16 kHz bins, keeping fractional
// phase across audio callbacks (notably for 44.1 kHz devices).
struct Pcm {
    samples: Vec<i16>,
    phase: usize,
    sum: f32,
    count: usize,
}
impl Pcm {
    fn new() -> Self {
        Self {
            samples: Vec::with_capacity(RATE * LIMIT),
            phase: 0,
            sum: 0.,
            count: 0,
        }
    }
    fn push<T: Sample>(&mut self, data: &[T], channels: usize, rate: usize)
    where
        f32: FromSample<T>,
    {
        for frame in data.chunks_exact(channels) {
            if self.samples.len() >= RATE * LIMIT {
                break;
            }
            self.sum += frame.iter().map(|s| s.to_sample::<f32>()).sum::<f32>() / channels as f32;
            self.count += 1;
            self.phase += RATE;
            while self.phase >= rate && self.samples.len() < RATE * LIMIT {
                self.samples
                    .push((self.sum / self.count as f32 * 32767.) as i16);
                self.phase -= rate;
            }
            if self.phase < RATE {
                self.sum = 0.;
                self.count = 0;
            }
        }
    }
    fn wav(&self) -> AppResult<Vec<u8>> {
        if self.samples.len() < RATE / 4 || !self.samples.iter().any(|s| s.unsigned_abs() > 8) {
            return Err(error("没有录到有效声音，请检查麦克风后重试。"));
        }
        let bytes = (self.samples.len() * 2) as u32;
        let mut wav = Vec::with_capacity(44 + bytes as usize);
        wav.extend(b"RIFF");
        wav.extend((36 + bytes).to_le_bytes());
        wav.extend(b"WAVEfmt ");
        wav.extend(16u32.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend(1u16.to_le_bytes());
        wav.extend((RATE as u32).to_le_bytes());
        wav.extend((RATE as u32 * 2).to_le_bytes());
        wav.extend(2u16.to_le_bytes());
        wav.extend(16u16.to_le_bytes());
        wav.extend(b"data");
        wav.extend(bytes.to_le_bytes());
        wav.extend(self.samples.iter().flat_map(|s| s.to_le_bytes()));
        Ok(wav)
    }
}

fn input<T: SizedSample>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    pcm: Arc<Mutex<Pcm>>,
    failed: Arc<AtomicBool>,
) -> Result<cpal::Stream, cpal::BuildStreamError>
where
    f32: FromSample<T>,
{
    let channels = config.channels as usize;
    let rate = config.sample_rate.0 as usize;
    device.build_input_stream(
        config,
        move |data: &[T], _| {
            if let Ok(mut buffer) = pcm.lock() {
                buffer.push(data, channels, rate);
            }
        },
        move |_| failed.store(true, Ordering::Relaxed),
        None,
    )
}

#[derive(serde::Serialize, Clone)]
pub(crate) struct Progress {
    seconds: u64,
    level: f32,
}

// Map the last 60 ms of microphone audio to a compact logarithmic meter.
fn level(samples: &[i16]) -> f32 {
    let window = &samples[samples.len().saturating_sub(RATE * 60 / 1000)..];
    let energy = window
        .iter()
        .map(|&s| (s as f32 / 32768.).powi(2))
        .sum::<f32>();
    let rms = (energy / window.len().max(1) as f32).sqrt();
    ((rms.max(0.001).log10() + 3.) / 2.5).clamp(0., 1.)
}

pub(crate) fn capture(
    control: watch::Receiver<Action>,
    progress: tauri::ipc::Channel<Progress>,
    allowed: impl Fn() -> bool,
) -> AppResult<Vec<u8>> {
    let cancelled = || error("录音已取消。");
    if !allowed() || *control.borrow() != Action::Record || control.has_changed().is_err() {
        return Err(cancelled());
    }
    let device = cpal::default_host()
        .default_input_device()
        .ok_or_else(|| error(MIC_ERROR))?;
    let default = device
        .default_input_config()
        .map_err(|_| error(MIC_ERROR))?;
    let config = default.config();
    if config.channels == 0 || config.sample_rate.0 == 0 {
        return Err(error(MIC_ERROR));
    }
    let pcm = Arc::new(Mutex::new(Pcm::new()));
    let failed = Arc::new(AtomicBool::new(false));
    let stream = match default.sample_format() {
        SampleFormat::F32 => input::<f32>,
        SampleFormat::I16 => input::<i16>,
        SampleFormat::U16 => input::<u16>,
        SampleFormat::I32 => input::<i32>,
        SampleFormat::F64 => input::<f64>,
        _ => return Err(error("当前麦克风的音频格式不受支持。")),
    }(&device, &config, pcm.clone(), failed.clone())
    .map_err(|_| error(MIC_ERROR))?;
    stream.play().map_err(|_| error(MIC_ERROR))?;
    let mut stream = Some(stream);
    let started = Instant::now();
    let mut stopped = false;
    loop {
        if !allowed() || control.has_changed().is_err() {
            return Err(cancelled());
        }
        if failed.load(Ordering::Relaxed) {
            return Err(error(MIC_ERROR));
        }
        match *control.borrow() {
            Action::Cancel => return Err(cancelled()),
            Action::Finish => break,
            Action::Record => {}
        }
        let elapsed = started.elapsed().as_secs();
        let seconds = elapsed.min(LIMIT as u64);
        if elapsed >= LIMIT as u64 {
            drop(stream.take());
        }
        if elapsed >= LIMIT as u64 + 300 {
            return Err(error("录音已超时，未上传。"));
        }
        if !stopped {
            let level = level(&pcm.lock().map_err(|_| error(MIC_ERROR))?.samples);
            progress
                .send(Progress { seconds, level })
                .map_err(|_| cancelled())?;
            stopped = stream.is_none();
        }
        std::thread::sleep(Duration::from_millis(60));
    }
    drop(stream);
    pcm.lock().map_err(|_| error(MIC_ERROR))?.wav()
}

fn clean_text(provider: &AiProviderConfig, value: &str) -> String {
    let mut text = value.to_owned();
    super::diagnostics::Redactor::with_values(
        provider.api_key.as_deref(),
        &provider.proxy_url,
        provider
            .extra_headers
            .iter()
            .filter_map(|h| h.value.as_deref()),
    )
    .redact_echo(&mut text);
    text
}

pub(crate) async fn transcribe(
    provider: &AiProviderConfig,
    model: String,
    wav: Vec<u8>,
) -> AppResult<String> {
    let part = Part::bytes(wav)
        .file_name("speech.wav")
        .mime_str("audio/wav")
        .map_err(|_| error("录音编码失败。"))?;
    let form = Form::new().part("file", part).text("model", model);
    let mut headers = super::headers::request_headers(&provider.extra_headers)?;
    headers.remove(reqwest::header::CONTENT_TYPE);
    let mut builder = super::client::build_reqwest_client(&provider.proxy_url)?.post(format!(
        "{}audio/transcriptions",
        super::providers::endpoint(provider)?
    ));
    if let Some(key) = provider.api_key.as_deref().filter(|key| !key.is_empty()) {
        builder = builder.bearer_auth(key);
    }
    let mut response = builder
        .headers(headers)
        .multipart(form)
        .send()
        .await
        .map_err(|_| error("无法连接转写服务，请检查网络、地址和代理。"))?;
    if !response.status().is_success() {
        return Err(AppError::new(
            "ai_voice",
            format!(
                "转写失败（HTTP {}），请检查服务是否支持 /audio/transcriptions，以及密钥和模型 ID。",
                response.status().as_u16()
            ),
        ));
    }
    let invalid = || error("未收到有效转写，请检查语音内容和转写模型。");
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| invalid())? {
        if body.len() + chunk.len() > 1024 * 1024 {
            return Err(invalid());
        }
        body.extend(chunk);
    }
    let response: serde_json::Value = serde_json::from_slice(&body).map_err(|_| invalid())?;
    response["text"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64000)
        .map(|text| clean_text(provider, text))
        .ok_or_else(invalid)
}

pub(crate) async fn polish(provider: &AiProviderConfig, text: String) -> AppResult<String> {
    let request = ChatRequest::from_user(text).with_system(include_str!("prompts/dictation.md"));
    let client = super::client::build_client(provider)?;
    let failure = || error("整理失败，已保留原始转写。");
    let response = tokio::time::timeout(
        Duration::from_secs(90),
        client.exec_chat(&provider.model, request, None),
    )
    .await
    .map_err(|_| failure())?
    .map_err(|_| failure())?;
    response
        .first_text()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64000)
        .map(|text| clean_text(provider, text))
        .ok_or_else(failure)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn waveform_tracks_recent_sound() {
        assert_eq!(level(&[]), 0.);
        assert_eq!(level(&[0; 960]), 0.);
        assert!(level(&[500]) < level(&[5000]));
        assert_eq!(level(&[i16::MIN]), 1.);
        let mut samples = vec![i16::MAX];
        samples.extend([0; 960]);
        assert_eq!(level(&samples), 0.);
    }

    #[test]
    fn audio_downmix_and_header_match_duration() {
        for rate in [8000, 16000, 44100, 48000] {
            let mut pcm = Pcm::new();
            let frames = [0.25f32, 0.75].repeat(rate);
            for chunk in frames.chunks(502) {
                pcm.push(chunk, 2, rate)
            }
            let wav = pcm.wav().unwrap();
            assert_eq!(wav.len(), 44 + RATE * 2);
            assert_eq!(&wav[0..4], b"RIFF");
            assert_eq!(&wav[8..12], b"WAVE");
            assert_eq!(&wav[24..28], &16000u32.to_le_bytes());
            assert_eq!(&wav[40..44], &32000u32.to_le_bytes());
            assert!(pcm.samples.iter().all(|s| *s == 16383));
        }
        let mut silent = Pcm::new();
        silent.push(&[0i16; RATE], 1, RATE);
        assert!(silent.wav().is_err());
    }

    #[test]
    fn recording_control_is_bound_to_owner_and_cancellation_wins() {
        let mic = Microphone::default();
        let (lease, control) = mic.acquire("main", "one").unwrap();
        assert!(mic.acquire("other", "two").is_err());
        assert!(mic.control("other", "one", Action::Finish).is_err());
        assert!(mic.control("main", "two", Action::Finish).is_err());
        mic.control("main", "one", Action::Cancel).unwrap();
        mic.control("main", "one", Action::Finish).unwrap();
        assert!(*control.borrow() == Action::Cancel);
        drop(lease);
        assert!(mic.acquire("main", "two").is_ok());
    }

    #[tokio::test]
    async fn gateway_receives_wav_then_text_without_tools() {
        const RAW: &str = "第一支持高并发，第二页面美观，第三支持 SSO 登录，请帮我确认能否实现。";
        const EDITED: &str =
            "1. 支持高并发。\n2. 页面美观。\n3. 支持 SSO 登录。\n\n请帮我确认以上要求能否实现。";
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for path in ["audio/transcriptions", "chat/completions"] {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut bytes = Vec::new();
                let mut chunk = [0; 4096];
                let offset = loop {
                    let n = socket.read(&mut chunk).await.unwrap();
                    assert_ne!(n, 0);
                    bytes.extend_from_slice(&chunk[..n]);
                    if let Some(index) = bytes.windows(4).position(|s| s == b"\r\n\r\n") {
                        break index + 4;
                    }
                };
                let headers = String::from_utf8_lossy(&bytes[..offset]).to_lowercase();
                assert!(headers.starts_with(&format!("post /gateway/v1/{path} ")));
                assert!(headers.contains("x-test-client: fixture"));
                let size: usize = headers
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length:"))
                    .unwrap()
                    .trim()
                    .parse()
                    .unwrap();
                while bytes.len() < offset + size {
                    let n = socket.read(&mut chunk).await.unwrap();
                    assert_ne!(n, 0);
                    bytes.extend_from_slice(&chunk[..n]);
                }
                let body = &bytes[offset..];
                let response = if path == "audio/transcriptions" {
                    let form = String::from_utf8_lossy(body);
                    assert!(
                        form.contains("name=\"file\"")
                            && form.contains("audio/wav")
                            && form.contains("RIFF")
                    );
                    assert!(form.contains("name=\"model\"") && form.contains("test-asr"));
                    json!({"text":format!("  {RAW}  ")})
                } else {
                    let data: serde_json::Value = serde_json::from_slice(body).unwrap();
                    assert!(data["tools"].is_null());
                    let system = data["messages"][0]["content"].as_str().unwrap();
                    assert!(
                        system.contains(
                            "1. 支持高并发访问。\n2. 提供用户操作界面。\n3. 界面直观易用。"
                        )
                    );
                    assert!(system.contains("不执行、不作答"));
                    assert!(system.contains(EDITED));
                    assert_eq!(data["messages"].as_array().unwrap().len(), 2);
                    assert!(data["messages"][1].to_string().contains(RAW));
                    json!({"model":"test","choices":[{"index":0,"message":{"role":"assistant","content":EDITED},"finish_reason":"stop"}]})
                };
                let response = response.to_string();
                socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",response.len()).as_bytes()).await.unwrap();
            }
        });
        let provider:AiProviderConfig=serde_json::from_value(json!({"id":"test","label":"Test","presetId":"custom","baseUrl":format!("http://{address}/gateway/v1/"),"model":"test","kind":"openai-completions","extraHeaders":[{"id":"test","name":"X-Test-Client","value":"fixture"}]})).unwrap();
        let mut pcm = Pcm::new();
        pcm.push(&[1000i16; RATE], 1, RATE);
        let raw = transcribe(&provider, "test-asr".into(), pcm.wav().unwrap())
            .await
            .unwrap();
        assert_eq!(raw, RAW);
        assert_eq!(polish(&provider, raw).await.unwrap(), EDITED);
        server.await.unwrap();
    }
}
