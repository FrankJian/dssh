import { useCallback, useEffect, useRef, useState } from "react";
import { SelectMenu } from "../ui/SelectMenu";
import type { AiProvider, VoiceChange, VoicePreferences, VoiceStatus } from "../models/ai";
import { voiceSettings } from "../services/aiService";
import { Button } from "../ui/Button";
import { SettingsSwitch } from "../ui/SettingsSwitch";
import { SegmentedControl } from "../ui/SegmentedControl";
import { useConfirmation } from "../ui/useConfirmation";

const changeKey = "dssh.ai.voice.changed";

export function useVoiceStatus(locked = false) {
  const [status, setStatus] = useState<VoiceStatus>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++revision.current;
    try {
      const next = await voiceSettings();
      if (version === revision.current) { setStatus(next); setError(""); }
    } catch { if (version === revision.current) setError("语音设置读取失败。"); }
  }, []);
  useEffect(() => {
    if (locked) return;
    void refresh();
    function storage(e: StorageEvent) { if (e.key === changeKey) void refresh(); }
    window.addEventListener(changeKey, refresh);
    window.addEventListener("storage", storage);
    return () => {
      revision.current++;
      window.removeEventListener(changeKey, refresh);
      window.removeEventListener("storage", storage);
    };
  }, [locked, refresh]);
  const downloading = status?.progress != null;
  useEffect(() => {
    if (locked || !downloading || busy) return;
    const timer = window.setInterval(refresh, 750);
    return () => window.clearInterval(timer);
  }, [locked, downloading, busy, refresh]);

  async function update(change: VoiceChange) {
    setBusy(true);
    setError("");
    revision.current++;
    try {
      const next = await voiceSettings(change);
      setStatus(next);
      window.dispatchEvent(new Event(changeKey));
      try { localStorage.setItem(changeKey, crypto.randomUUID()); } catch { /* no preference data stored here */ }
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "语音设置更新失败。");
      return false;
    } finally { setBusy(false); }
  }
  return { status, downloading, busy, error, refresh, update };
}

const key = "dssh.ai.dictation.v1";
const modes = [
  { value: "raw", label: "直接转写" },
  { value: "polish", label: "智能整理" },
] as const;

interface Preferences {
  mode: "raw" | "polish";
  providerId: string;
  model: string;
  editor: string;
}

function readPreferences(): Partial<Preferences> {
  try { return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {}; }
  catch { return {}; }
}

export function voiceOptions(providers: AiProvider[], saved = readPreferences()) {
  const services = providers.filter(s => s.kind !== "anthropic-messages");
  const editors = providers.flatMap(p => p.models.map(m => ({
    value: JSON.stringify([p.id,m.id]), label: p.label + " / " + (m.displayName || m.id),
    providerId: p.id, model: m.id,
  })));
  const provider = saved.providerId ? services.find(s => s.id === saved.providerId) :
    services.find(s => s.presetId === "openai") ?? services[0];
  const options: Preferences = {
    mode: saved.mode === "polish" ? "polish" : "raw",
    providerId: provider?.id ?? "",
    model: typeof saved.model === "string" ? saved.model : "whisper-1",
    editor: typeof saved.editor === "string" ? saved.editor : "",
  };
  return { services, editors, options };
}

function VoiceOptions({ providers, cloud }: { providers: AiProvider[]; cloud: boolean }) {
  const [saved, setSaved] = useState(readPreferences);
  const { services, editors, options } = voiceOptions(providers, saved);
  const [error, setError] = useState("");
  function save(patch: Partial<Preferences>) {
    try {
      const next = {...saved, ...patch};
      if (cloud && !next.providerId) next.providerId = options.providerId;
      localStorage.setItem(key, JSON.stringify(next));
      setError("");
      setSaved(next);
    } catch { setError("无法保存语音偏好。"); }
  }
  useEffect(() => {
    function sync(e: StorageEvent) { if (e.key === key) setSaved(readPreferences()); }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  useEffect(() => {
    if (cloud && options.providerId && !saved.providerId) save({providerId: options.providerId});
  }, [cloud, options.providerId, saved.providerId]);
  return <>
    {cloud && (services.length ? <>
      <div className="settings-control-row">
        <span>转写服务</span>
        <SelectMenu ariaLabel="转写服务" value={options.providerId} options={services.map(p => ({value:p.id,label:p.label}))}
          onChange={providerId => save({providerId})} />
      </div>
      <label className="settings-control-row"><span>语音模型 ID</span>
        <input className="settings-select" value={options.model} maxLength={128} placeholder="whisper-1"
          onChange={event => save({model:event.target.value})} />
      </label>
      <div className="settings-field__hint">确认录音后，音频会发送到所选服务。</div>
    </> : <div role="alert">请先添加支持 OpenAI 兼容语音转写接口的服务。</div>)}
    <div className="settings-control-row">
      <span>转写方式</span>
      <SegmentedControl label="转写方式" options={modes} value={options.mode} onChange={mode => save({mode})} />
    </div>
    {options.mode === "polish" && <>
      <div className="settings-control-row">
        <span>整理模型</span>
        <SelectMenu ariaLabel="整理模型" value={options.editor} searchable options={[
          {value:"",label:"跟随当前聊天模型"}, ...editors
        ]} onChange={editor => save({editor})} />
      </div>
      <div className="settings-field__hint">{editors.length ? "转写文字会发送给整理模型。" : "请先配置聊天模型。"}</div>
    </>}
    {error && <div role="alert">{error}</div>}
  </>;
}

export function AiVoiceSettings({ providers }: { providers: AiProvider[] }) {
  const { status, downloading, busy, error, refresh, update } = useVoiceStatus();
  const [draft, setDraft] = useState<string | null>(null);
  const { requestConfirmation, confirmationDialog } = useConfirmation();
  const mirror = draft ?? status?.mirror ?? "";
  async function save(patch: Partial<VoicePreferences>) {
    if (!status) return;
    const preferences = { enabled: status.enabled, cloud: status.cloud, mirror: patch.enabled === false ? status.mirror : mirror.trim(), ...patch };
    if (await update({action:"save", preferences})) setDraft(null);
  }
  async function remove() {
    if (await requestConfirmation({ title:"删除离线语音模型？", message:"下次使用本地转写时需要重新下载模型。", confirmLabel:"删除", destructive:true })) {
      await update({action:"delete"});
    }
  }
  return <section className="ai-local-settings ai-voice-settings" aria-label="语音输入设置">
    <header className="settings-section__head ai-settings__heading">
      <h3>语音输入</h3>
      <SettingsSwitch aria-label="启用语音输入" checked={status?.enabled ?? false} disabled={!status || busy}
        onChange={e => void save({ enabled: e.currentTarget.checked })} />
    </header>
    {status && <>
      {status.enabled && <div className="settings-control-row">
        <span>识别方式</span>
        <SegmentedControl label="识别方式" value={status.cloud ? "cloud" : "local"}
          options={[{value:"local",label:"本地离线",disabled:busy},{value:"cloud",label:"在线服务",disabled:busy}]}
          onChange={mode => void save({cloud:mode === "cloud"})} />
      </div>}
      {status.enabled && <VoiceOptions providers={providers} cloud={status.cloud} />}
      {(!status.cloud || !status.enabled || status.installed) && <>
        <div className="settings-control-row">
          <span>SenseVoice INT8 · {downloading ? status.progress === 100 ? "校验安装中" : `下载中 ${status.progress}%`
            : status.installed ? "已安装" : "下载 163 MB · 占用 240 MB"}</span>
          {downloading ? <Button disabled={busy} onClick={() => update({action:"cancel"})}>取消下载</Button>
            : status.installed ? <Button variant="ghost" disabled={busy} onClick={remove}>删除模型</Button>
            : status.enabled && !status.cloud ? <Button disabled={busy || mirror.trim() !== status.mirror} onClick={() => update({action:"download"})}>{status.error ? "重试" : "下载模型"}</Button> : null}
        </div>
        {downloading && <progress aria-label="语音模型下载进度" value={status.progress ?? 0} max={100} />}
        <details>
          <summary>下载地址 · {status.mirror ? "自定义" : "官方"}</summary>
          <div className="ai-voice-settings__url">
            <input className="settings-select" aria-label="模型下载地址" title={mirror || status.official}
              placeholder={status.official} value={mirror} disabled={busy || downloading} onChange={e => setDraft(e.currentTarget.value)} />
            <Button disabled={busy || downloading || mirror.trim() === status.mirror} onClick={() => void save({})}>保存</Button>
          </div>
          <div className="settings-field__hint">留空使用官方源。内网镜像请提供同一 .tar.bz2 原包的完整直链。</div>
          <code>{status.official}</code>
        </details>
      </>}
    </>}
    {(error || status?.error) && <div className="ai-provider__error" role="alert">{error || status?.error}
      {!status && <Button onClick={refresh}>重试</Button>}</div>}
    {confirmationDialog}
  </section>;
}
