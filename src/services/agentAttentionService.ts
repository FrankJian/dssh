import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { invokeCommand } from "./tauri";
export interface AgentAttentionTarget {
  sessionId: string;
  generation: number;
  requestId: string;
  pending: boolean;
  clicked: boolean;
  kind?: "interaction" | "completion";
}
export const attachAgentAttention = (sessionId: string) => invokeCommand<AgentAttentionTarget>("agent_attention_attach", { sessionId });
export const replyAgentStatus = (target: AgentAttentionTarget, terminator: "bell" | "st") => invokeCommand<void>("agent_attention_reply", { sessionId: target.sessionId, generation: target.generation, terminator });
export const updateAgentAttention = (target: AgentAttentionTarget, desktop = false) => invokeCommand<AgentAttentionTarget>("agent_attention_update", { request: { sessionId: target.sessionId, generation: target.generation, requestId: target.requestId, pending: target.pending, kind: target.kind ?? "interaction", desktop } });
export const openAgentAttention = (target: AgentAttentionTarget) => invokeCommand<AgentAttentionTarget>("agent_attention_open", { sessionId: target.sessionId, generation: target.generation, requestId: target.requestId });
export const onAgentAttention = (handler: (target: AgentAttentionTarget) => void) => listen<AgentAttentionTarget>("terminal://agent-attention", event => handler(event.payload));

export type AgentNotificationPermission = "granted" | "denied" | "prompt" | "unavailable";
export const getAgentNotificationPermission = (request: boolean) => isTauri()
  ? invokeCommand<AgentNotificationPermission>("agent_attention_permission", { request }).then(value => ["granted", "denied", "prompt", "unavailable"].includes(value) ? value : "unavailable")
  : Promise.resolve<AgentNotificationPermission>("unavailable");

export const onExpiredAgentAttention = (handler: () => void) => listen("terminal://agent-attention-expired", handler);

export const openAgentNotificationSettings = () => invokeCommand<void>("agent_attention_open_settings");
