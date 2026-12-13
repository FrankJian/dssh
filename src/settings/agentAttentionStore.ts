export interface AgentAttentionPreferences { enabled: boolean; desktop: boolean }
export const agentAttentionStorageKey = "dssh.terminal.agentAttention";
export function normalizeAgentAttentionPreferences(value: unknown): AgentAttentionPreferences {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return { enabled: typeof source.enabled === "boolean" ? source.enabled : true, desktop: typeof source.desktop === "boolean" ? source.desktop : false };
}
function read() { try { return normalizeAgentAttentionPreferences(JSON.parse(localStorage.getItem(agentAttentionStorageKey) ?? "null")); } catch { return normalizeAgentAttentionPreferences(null); } }
let preferences = read();
const listeners = new Set<() => void>();
function publish(next: AgentAttentionPreferences) {
  if (next.enabled === preferences.enabled && next.desktop === preferences.desktop) return;
  preferences = next; for (const listener of listeners) listener();
}
if (typeof window !== "undefined") window.addEventListener("storage", event => { if (event.key === agentAttentionStorageKey || event.key === null) publish(read()); });
export const getAgentAttentionPreferences = () => preferences;
export function subscribeAgentAttentionPreferences(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function setAgentAttentionPreferences(patch: Partial<AgentAttentionPreferences>) {
  const next = normalizeAgentAttentionPreferences({ ...read(), ...patch });
  try { localStorage.setItem(agentAttentionStorageKey, JSON.stringify(next)); } catch { throw new Error("保存交互提醒设置失败，请检查可用存储空间。"); }
  publish(next);
}
