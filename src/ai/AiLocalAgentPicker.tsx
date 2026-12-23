import { SettingsSwitch } from "../ui/SettingsSwitch";
import { useState } from "react";
import type { AiLocalAgentChoice, AiLocalAgentEngine, AiLocalAgentInstallation, AiLocalAgentSelection } from "../models/ai";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";
import { AiLocalAgentModelField } from "./AiLocalAgentModelField";

export function AiLocalAgentPicker({ engine, installation, current, hasHistory = false, onClose, onChoose }: {
  engine: AiLocalAgentEngine; installation?: AiLocalAgentInstallation;
  current?: AiLocalAgentSelection | null; hasHistory?: boolean; onClose: () => void;
  onChoose: (selection: AiLocalAgentChoice, transferHistory: boolean, newSession: boolean) => Promise<void>;
}) {
  const [model, setModel] = useState(current?.engine === engine ? current.model : installation?.config.model ?? "");
  const [newSession, setNewSession] = useState(false);
  const [transferHistory, setTransferHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function choose() {
    setBusy(true); setError("");
    try { await onChoose({ engine, model: model.trim() }, transferHistory, newSession); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "无法切换 Agent。"); }
    finally { setBusy(false); }
  }
  return <Dialog title={installation?.label ?? engine} onClose={onClose} busy={busy} footer={<><Button onClick={onClose} disabled={busy}>取消</Button><Button onClick={() => void choose()} variant="primary" disabled={busy}>{busy ? "正在保存…" : current?.engine === engine ? "保存设置" : "使用此 Agent"}</Button></>}>
    <div className="ai-local-settings__form">
      <AiLocalAgentModelField config={installation?.config ?? { engine, model: "", profile: "sdk", executable: "", nodeExecutable: "" }} value={model} onChange={setModel} disabled={busy} />
      {current && hasHistory && <label className="ai-local-settings__option"><span>开始新的 Agent 会话</span><SettingsSwitch checked={newSession} onChange={(event) => setNewSession(event.target.checked)} disabled={busy} /></label>}
      {hasHistory && <label className="ai-local-settings__option"><span>带入已有聊天记录</span><SettingsSwitch checked={transferHistory} onChange={(event) => setTransferHistory(event.target.checked)} disabled={busy} /></label>}
      <div className="ai-local-settings__option ai-local-settings__permission"><span>工具权限</span><span>命令与写入逐次确认</span></div>
      {error && <p className="ai-provider__error" role="alert">{error}</p>}
    </div>
  </Dialog>;
}
