import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { AiChat } from "../../src/ai/AiChat";
import { AiSettingsSection } from "../../src/ai/AiSettingsSection";
import { useAiChat } from "../../src/ai/useAiChat";
import { useAiConfig } from "../../src/ai/useAiConfig";
import type { AiConversation, AiEvent, AiLocalAgentChoice, AiLocalAgentConfig, AiLocalAgentSelection, AiProvider, AiSendMessageRequest } from "../../src/models/ai";
import { appPaletteTokens } from "../../src/theme/appPalette";
import "../../src/theme/global.css";

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "dark";
if (params.has("color")) for (const [key, value] of Object.entries(appPaletteTokens(params.get("color")!, params.get("theme") === "light" ? "light" : "dark"))) document.documentElement.style.setProperty(key, value);
const windowLabel = params.get("window") ?? "main";
mockWindows(windowLabel);
let currentRun: AiSendMessageRequest | null = null;
let conversations: AiConversation[] = [{ id: "conversation-a", title: null, items: [], draft: "", selection: null, localAgent: null }];
let workspaceFailures = params.has("workspaceError") ? 1 : 0;
const errors: string[] = [];
const calls: { command: string; args: unknown }[] = [];
const agentConfigs = (["claude", "codex", "dsh"] as const).map((engine) => ({ engine, executable: "", nodeExecutable: "", model: "", profile: "sdk" }));
const fixtureProviders: AiProvider[] = params.has("api") ? [{
  id: "fixture-service", label: "示例服务", baseUrl: "https://example.invalid/v1", hasApiKey: true, extraHeaders: [],
  model: "fixture-model", proxyUrl: "", kind: "openai-responses",
  models: [{ id: "fixture-model", displayName: "日常运维与问题排查 · 长名称模型", contextWindow: 262144,
    maxOutputTokens: 32768, inputTypes: ["text"], reasoningEffort: "medium",
    reasoningLevels: ["off", "low", "medium", "high"].map((level) => ({ level, apiValue: level })) }],
}] : [];
const broadcast = (event: AiEvent) => emit("ai-event", event);
mockIPC(async (command, args) => {
  calls.push({ command, args });
  if (command === "ai_load_providers") return fixtureProviders;
  if (command === "ai_background_sessions") return [];
  if (command === "ai_list_conversations") return conversations;
  if (command === "ai_create_conversation") {
    const value = { id: crypto.randomUUID(), title: null, items: [], draft: "", selection: null, localAgent: null };
    conversations.push(value); return value;
  }
  if (command === "ai_save_conversation") {
    const conversation = args?.conversation as AiConversation;
    conversations = conversations.map((entry) => entry.id === conversation.id ? conversation : entry);
    return;
  }
  if (command === "ai_local_agents") return agentConfigs.map((config) => ({
    engine: config.engine, label: { claude: "Claude Code", codex: "Codex", dsh: "DeepSeek Harness" }[config.engine],
    executable: "/tools/" + config.engine, nodeExecutable: "/tools/node", version: "fixture-version", status: "detected",
    message: "已检测到", config,
  }));
  if (command === "ai_save_local_agent") return { config: args?.config as AiLocalAgentConfig };
  if (command === "ai_local_agent_models") {
    if (params.has("modelError")) throw { code: "local_agent_models", message: "无法读取 Harness 模型配置，仍可手动填写。" };
    return [
      { value: "magpie/vendor/deepseek/flash", label: "Magpie · DeepSeek Flash" },
      { value: "magpie/vendor/deepseek/pro", label: "Magpie · DeepSeek Pro" },
    ];
  }
  if (command === "ai_select_local_agent") {
    const choice = args?.selection as AiLocalAgentChoice | null;
    if (choice && workspaceFailures > 0) { workspaceFailures--; throw { message: "无法准备 AI 会话专属目录，请检查应用数据目录的访问权限。", code: "local_agent_workspace" }; }
    const selection: AiLocalAgentSelection | null = choice ? { ...choice, cwd: `/app-data/local-agent-workspaces/${args?.conversationId}/${choice.engine}` } : null;
    conversations = conversations.map((entry) => entry.id === args?.conversationId ? { ...entry, localAgent: selection } : entry);
    return selection;
  }
  if (command === "ai_send_message") { currentRun = args?.request as AiSendMessageRequest; return; }
  if (command === "ai_cancel_run") {
    if (currentRun) await broadcast({ kind: "done", runId: currentRun.runId });
    return;
  }
  if (["ai_approve_tool", "ai_answer_question", "ai_reset_conversation"].includes(command)) return;
  throw new Error("Unexpected fixture command " + command);
}, { shouldMockEvents: true });
window.addEventListener("error", (event) => errors.push(event.message));
window.addEventListener("unhandledrejection", (event) => errors.push(String(event.reason)));

function Harness() {
  const chat = useAiChat(windowLabel);
  const config = useAiConfig();
  const [settings, setSettings] = useState(params.has("settings"));
  useEffect(() => {
    Object.assign(window, { agentQA: {
      calls, errors,
      sendEvent: (event: Omit<AiEvent, "runId">) => currentRun && broadcast({ ...event, runId: currentRun.runId } as AiEvent),
      run: () => currentRun,
      state: () => chat.conversations,
      sendFor: (runId: string, event: Omit<AiEvent, "runId">) => broadcast({ ...event, runId } as AiEvent),
    } });
  });
  return <main style={{ height: "100vh", display: "flex", width: params.get("width") ?? "100%", margin: "auto", containerName: "assistant-dock", containerType: "size" }}>
    {settings ? <div style={{ overflow: "auto", width: "100%", padding: "16px" }}><AiSettingsSection aiConfig={config} /></div> :
      <AiChat chat={chat} config={config} onOpenConfig={() => setSettings(true)} layout={params.get("layout") === "window" ? "window" : "panel"} dockPosition={(params.get("dock") as "left" | "right" | "bottom") ?? "right"} />}
  </main>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
