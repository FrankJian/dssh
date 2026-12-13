import { useEffect, useState, useSyncExternalStore } from "react";
import { SettingsSwitch } from "../ui/SettingsSwitch";
import { Button } from "../ui/Button";
import { getAgentNotificationPermission, openAgentNotificationSettings, type AgentNotificationPermission } from "../services/agentAttentionService";
import { getAgentAttentionPreferences, setAgentAttentionPreferences, subscribeAgentAttentionPreferences, type AgentAttentionPreferences } from "./agentAttentionStore";

export function AgentAttentionSettings() {
  const prefs = useSyncExternalStore(subscribeAgentAttentionPreferences, getAgentAttentionPreferences);
  const [error, setError] = useState("");
  const [permission, setPermission] = useState<AgentNotificationPermission | null>(null);
  const [busy, setBusy] = useState(false);
  const [requesting, setRequesting] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void getAgentNotificationPermission(false).then(value => { if (!cancelled) setPermission(value); }).catch(() => { if (!cancelled) setPermission("unavailable"); });
    return () => { cancelled = true; };
  }, []);
  function update(patch: Partial<AgentAttentionPreferences>) {
    try { setAgentAttentionPreferences(patch); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "保存设置失败。"); }
  }
  async function enableDesktop(enabled: boolean) {
    if (!enabled) { update({ desktop: false }); return; }
    setBusy(true); setRequesting(true); setError("");
    try {
      const next = await getAgentNotificationPermission(true);
      setPermission(next);
      if (next === "granted") update({ desktop: true });
      else setError(next === "denied" ? "系统未允许通知，请在系统通知设置中启用 Duo SSH 后重新检查。" : "当前环境无法使用系统通知，请使用已安装的 Duo SSH 应用。");
    } catch (e) { setError(e instanceof Error ? e.message : "无法检查系统通知权限。"); }
    finally { setBusy(false); setRequesting(false); }
  }
  async function refreshPermission() {
    setBusy(true); setError("");
    try { setPermission(await getAgentNotificationPermission(false)); }
    catch (e) { setError(e instanceof Error ? e.message : "无法检查系统通知权限。"); }
    finally { setBusy(false); }
  }
  return <>
    <label className="terminal-settings__toggle-row"><span><strong>编程智能体交互提醒</strong></span><SettingsSwitch aria-label="编程智能体交互提醒" checked={prefs.enabled} onChange={e => update({ enabled: e.currentTarget.checked })} /></label>
    <label className="terminal-settings__toggle-row"><span><strong>后台桌面通知</strong></span><SettingsSwitch aria-label="智能体后台桌面通知" disabled={!prefs.enabled || busy} checked={prefs.desktop} onChange={e => void enableDesktop(e.currentTarget.checked)} /></label>
    {permission !== null ? <div className="terminal-settings__inline-field"><span role="status">{({granted:"系统通知已允许",denied:"系统通知未允许",prompt:"系统通知尚未授权",unavailable:"系统通知不可用"})[permission]}</span><Button variant="ghost" disabled={busy} onClick={() => void refreshPermission()}>重新检查</Button></div> : null}
    {requesting && <p className="terminal-color-settings__warning" role="status">正在等待系统通知授权。未看到提示时，可打开系统通知设置允许 Duo SSH；屏幕共享时系统可能静音授权提示。</p>}
    {permission !== null && permission !== "granted" && <Button variant="ghost" onClick={() => { void openAgentNotificationSettings().catch(e => setError(e instanceof Error ? e.message : "无法打开系统通知设置。")); }}>打开系统通知设置</Button>}
    {error && <p className="terminal-color-settings__error" role="alert">{error}</p>}
  </>;
}
