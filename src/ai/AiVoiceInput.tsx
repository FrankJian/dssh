import { useLayoutEffect, useRef, useState } from "react";
import type { AiProvider, VoiceStatus } from "../models/ai";
import { polishSpeech, recordSpeech, stopSpeech } from "../services/aiService";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Icon } from "../ui/Icon";
import { voiceOptions } from "./AiVoiceSettings";

interface Props {
  voice: VoiceStatus;
  conversationId: string;
  providers: AiProvider[];
  active?: AiProvider | null;
  canSend: boolean;
  onClose: () => void;
  onConfigure: () => void;
  onInsert: (text: string, original: string, failed: boolean, send: boolean) => void;
}

type Stage = "opening" | "recording" | "transcribing" | "polishing";

export function AiVoiceInput({ voice, conversationId, providers, active, canSend, onClose, onConfigure, onInsert }: Props) {
  const [stage, setStage] = useState<Stage>("opening");
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>([]);
  const [error, setError] = useState("");
  const token = useRef<string | null>(null);
  const finishing = useRef<"draft" | "send" | null>(null);
  const [{ options, editors }] = useState(() => voiceOptions(providers));
  const editor = options.editor ? editors.find(m => m.value === options.editor)
    : editors.find(m => m.providerId === active?.id && m.model === active?.model);
  const offline = !voice.cloud;
  const [issue] = useState(() => offline && !voice.installed ? voice.progress != null ? "正在安装离线模型" : "请先下载离线模型"
    : !offline && (!options.providerId || !options.model.trim()) ? "请配置转写服务和语音模型"
    : options.mode === "polish" && !editor ? "请选择整理模型" : "");

  function cancel() {
    const id = token.current;
    token.current = null;
    if (id) void stopSpeech(id, true).catch(() => {});
  }
  function close() { cancel(); onClose(); }

  useLayoutEffect(() => {
    // Snapshot the target once per click. Never restart a recording on settings updates.
    let disposed = false;
    queueMicrotask(() => { if (!disposed && !issue) void start(); });
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    window.addEventListener("keydown", escape, true);
    return () => {
      disposed = true;
      window.removeEventListener("keydown", escape, true);
      cancel();
    };
  }, []);

  async function start() {
    const id = crypto.randomUUID();
    token.current = id;
    try {
      const raw = await recordSpeech({
        id, conversationId, providerId: offline ? "" : options.providerId,
        model: offline ? "sensevoice-int8" : options.model.trim(),
      }, offline, ({seconds, level}) => {
        if (token.current !== id) {
          void stopSpeech(id, true).catch(() => {});
          return;
        }
        if (finishing.current) return;
        setSeconds(seconds);
        setLevels(values => [...values.slice(-319), level]);
        setStage("recording");
      });
      if (token.current !== id) return;
      let text = raw;
      let failed = false;
      if (options.mode === "polish" && editor) {
        setStage("polishing");
        try {
          text = await polishSpeech({ id, conversationId, providerId: editor.providerId, model: editor.model }, raw);
        } catch { failed = true; }
      }
      if (token.current !== id) return;
      token.current = null;
      onInsert(text, raw, failed, finishing.current === "send" && !failed);
    } catch (cause) {
      if (token.current !== id) return;
      token.current = null;
      setError(cause instanceof Error ? cause.message : "无法完成录音，请重试。");
    }
  }

  async function finish(action: "draft" | "send") {
    const id = token.current;
    if (!id || finishing.current) return;
    finishing.current = action;
    setStage("transcribing");
    try { await stopSpeech(id, false); }
    catch {
      if (token.current !== id) return;
      cancel();
      setError("录音已中断，请重试。");
    }
  }
  const status = stage === "opening" ? "正在打开麦克风…" : stage === "transcribing" ? "正在转写…"
    : stage === "polishing" ? "正在整理…" : seconds >= 120 ? "已达 2 分钟" : "正在录音";
  const recording = stage === "recording";
  const time = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  return <div className="ai-voice__status">
    <IconButton autoFocus label="取消录音" onClick={close}><Icon name="close" width="18" height="18" /></IconButton>
    {issue || error ? <>
      <span role="alert">{issue || error}</span>
      {issue && <Button variant="ghost" onClick={() => { close(); onConfigure(); }}>语音设置</Button>}
    </> : <>
      {recording && seconds < 120 ? <div className="ai-voice__wave" role="img" aria-label={status + " " + time} title={status + " " + time}>
        {levels.map((level, index) => <i key={index} style={{height: 3 + Math.round(24 * level)}} />)}
      </div> : <span role="status">{status}</span>}
      <IconButton label="完成录音" title="停止并填入草稿" disabled={!recording} onClick={() => finish("draft")}>
        <Icon name="stop" width="18" height="18" />
      </IconButton>
      <Button className="ai-voice__send" variant="primary" aria-label="转写并发送" title="转写并发送" disabled={!recording || !canSend} onClick={() => finish("send")}>
        <Icon name="arrowUp" width="18" height="18" />
      </Button>
    </>}
  </div>;
}
