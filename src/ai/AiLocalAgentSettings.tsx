import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { AiLocalAgentConfig, AiLocalAgentInstallation } from "../models/ai";
import { useLocalAgents } from "./useLocalAgents";
import { saveLocalAgent } from "./localAgents";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Dialog } from "../ui/Dialog";

export function AiLocalAgentSettings() {
  const { agents, loading, error, refresh } = useLocalAgents();
  const [editing, setEditing] = useState<AiLocalAgentInstallation | null>(null);
  return <section className="ai-local-settings" aria-label="本地 Agent">
    <header className="settings-section__head"><h3>本地 Agent</h3>
      <Button disabled={loading} onClick={() => void refresh()}><Icon name="refresh" width="16" height="16" />{loading ? "正在检测…" : "重新检测"}</Button>
    </header>
    {error && <p className="ai-provider__error" role="alert">{error}</p>}
    {agents.map((agent) => <div className="ai-local-settings__row" key={agent.engine}>
      <div><strong>{agent.label}</strong><span className="ai-local-settings__state" title={agent.executable ?? undefined}>{agent.status === "detected" ? agent.version : agent.message}</span></div>
      <Button onClick={() => setEditing(agent)}>配置</Button>
    </div>)}
    {editing && <AgentSettingsDialog agent={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); }} />}
  </section>;
}

function AgentSettingsDialog({ agent, onClose, onSaved }: {
  agent: AiLocalAgentInstallation; onClose: () => void; onSaved: () => void;
}) {
  const [config, setConfig] = useState<AiLocalAgentConfig>(agent.config);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function pick(key: "executable" | "nodeExecutable") {
    try {
      const path = await open({ directory: false, multiple: false, title: key === "executable" ? "选择 Agent 程序" : "选择 Node.js 程序" });
      if (typeof path === "string") setConfig((previous) => ({ ...previous, [key]: path }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "无法选择程序。"); }
  }
  async function save() {
    setBusy(true); setError("");
    try { await saveLocalAgent(config); onSaved(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "保存失败。"); }
    finally { setBusy(false); }
  }
  return <Dialog title={agent.label} onClose={onClose} busy={busy} footer={<><Button disabled={busy} onClick={onClose}>取消</Button><Button variant="primary" disabled={busy} onClick={() => void save()}>{busy ? "正在保存…" : "保存"}</Button></>}>
    <div className="ai-local-settings__form">
      <label className="field"><span>程序路径</span><div className="ai-local-settings__path"><input value={config.executable} placeholder={agent.executable ?? "自动检测"} onChange={(event) => setConfig({ ...config, executable: event.target.value })} disabled={busy} /><Button disabled={busy} onClick={() => void pick("executable")}>浏览</Button></div></label>
      <label className="field"><span>Node.js 路径</span><div className="ai-local-settings__path"><input value={config.nodeExecutable} placeholder={agent.nodeExecutable ?? "自动检测"} onChange={(event) => setConfig({ ...config, nodeExecutable: event.target.value })} disabled={busy} /><Button disabled={busy} onClick={() => void pick("nodeExecutable")}>浏览</Button></div></label>
      <label className="field"><span>{agent.engine === "dsh" ? "模型（provider/model）" : "默认模型"}</span><input value={config.model} placeholder="沿用 Agent 配置" onChange={(event) => setConfig({ ...config, model: event.target.value })} disabled={busy} /></label>
      {agent.engine === "dsh" && <label className="field"><span>Profile</span><input value={config.profile} onChange={(event) => setConfig({ ...config, profile: event.target.value })} disabled={busy} /></label>}
      {error && <p className="ai-provider__error" role="alert">{error}</p>}
    </div>
  </Dialog>;
}
