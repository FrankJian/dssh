import { useEffect, useRef, useState } from "react";
import type { McpService } from "../models/ai";
import { listMcpServices } from "../services/aiService";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { SettingsSwitch } from "../ui/SettingsSwitch";

const changeKey = "dssh.ai.mcp.changed";
export function notifyMcpChange(id: string) {
  window.dispatchEvent(new CustomEvent(changeKey, { detail: id }));
  try { localStorage.setItem(changeKey, JSON.stringify({ id, stamp: crypto.randomUUID() })); }
  catch { /* The backend also checks revisions before connecting. */ }
}

export function useMcpChanges(onChange: (id: string) => void) {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    function local(event: Event) { latest.current((event as CustomEvent<string>).detail); }
    function storage(event: StorageEvent) {
      if (event.key !== changeKey || !event.newValue) return;
      try { latest.current(JSON.parse(event.newValue).id); } catch { /* Ignore malformed events. */ }
    }
    window.addEventListener(changeKey, local);
    window.addEventListener("storage", storage);
    return () => {
      window.removeEventListener(changeKey, local);
      window.removeEventListener("storage", storage);
    };
  }, []);
}

export function useMcpServices() {
  const [services, setServices] = useState<McpService[]>([]);
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  function retry() { setVersion(v => v + 1); }
  useMcpChanges(retry);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void listMcpServices().then(list => {
      if (active) setServices(list);
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : "加载 MCP 服务失败。");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [version]);
  return { services, loading, error, retry };
}

export function AiMcpDialog({ current = [], onClose, onApply, onSettings }: {
  current?: McpService[];
  onClose: () => void;
  onApply: (value?: McpService[]) => void;
  onSettings: () => void;
}) {
  const { services, loading, error, retry } = useMcpServices();
  const [chosen, setChosen] = useState(current.map(s => s.revision));
  const enabled = services.filter(s => chosen.includes(s.revision));
  const count = enabled.reduce((n, service) => n + service.tools.length, 0);
  return <Dialog title="当前会话的 MCP 服务" onClose={onClose} footer={<>
    <Button variant="ghost" onClick={() => { onClose(); onSettings(); }}>管理服务</Button>
    <Button onClick={onClose}>取消</Button>
    <Button variant="primary" disabled={loading || !!error} onClick={() => onApply(enabled.length ? enabled : undefined)}>确定</Button>
  </>}>
    {loading ? <span role="status">正在加载…</span> : error ?
      <div className="ai-provider__error" role="alert">{error} <Button onClick={retry}>重试</Button></div> :
      !services.length ? <p>尚未添加服务，可在「设置 → AI」中配置。</p> :
      <div className="ai-mcp-picker">
        {services.map(service => {
          const checked = chosen.includes(service.revision);
          return <label className="ai-local-settings__row" key={service.id}>
            <div><strong>{service.name}</strong>
              <span className="ai-local-settings__state" title={service.url + " · " + service.tools.join("、")}>
                {service.args ? "stdio" : "HTTP"} · {service.tools.length} 个工具
              </span>
            </div>
            <SettingsSwitch aria-label={service.name} checked={checked}
              disabled={!checked && (enabled.length >= 4 || count + service.tools.length > 16)}
              onChange={() => setChosen(checked ? chosen.filter(v => v !== service.revision) : [...chosen, service.revision])}/>
          </label>;
        })}
        <span className="settings-field__hint">服务 {enabled.length} / 4 · 工具 {count} / 16</span>
      </div>}
  </Dialog>;
}
