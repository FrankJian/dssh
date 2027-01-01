import { EmptyTerminal } from "../../src/terminal/EmptyTerminal";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { AppLayout } from "../../src/app/AppLayout";
import { useAssistantDock } from "../../src/app/useAssistantDock";
import { AiChat } from "../../src/ai/AiChat";
import { AiSettingsSection } from "../../src/ai/AiSettingsSection";
import { useAiChat } from "../../src/ai/useAiChat";
import { useAiConfig } from "../../src/ai/useAiConfig";
import type { AiConversation, AiEvent, AiLocalAgentChoice, AiLocalAgentConfig, AiLocalAgentSelection, AiProvider, McpService, AiSendMessageRequest } from "../../src/models/ai";
import { appPaletteTokens } from "../../src/theme/appPalette";
import "../../src/theme/global.css";

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "dark";
if (params.has("color")) for (const [key, value] of Object.entries(appPaletteTokens(params.get("color")!, params.get("theme") === "light" ? "light" : "dark"))) document.documentElement.style.setProperty(key, value);
const windowLabel = params.get("window") ?? "main";
mockWindows(windowLabel);
let currentRun: AiSendMessageRequest | null = null;
let conversations: AiConversation[] = [{ id: "conversation-a", title: null, items: [], draft: "", selection: null, localAgent: null }];
if (params.has("turns")) {
  conversations[0].items = Array.from({length:Number(params.get("turns"))}, (_,i)=>[
    {id:"q"+i,type:"user",text:"查看开发环境的运行情况 "+(i+1)},
    {id:"step"+i,type:"assistant",text:"检查运行状态",final:false},
    {id:"a"+i,type:"assistant",text:"第 "+(i+1)+" 次检查已完成。服务运行正常，当前无需处理。",final:true}
  ]).flat();
}
let workspaceFailures = params.has("workspaceError") ? 1 : 0;
const errors: string[] = [];
const calls: { command: string; args: unknown }[] = [];
const agentConfigs = (["claude", "codex", "dsh"] as const).map((engine) => ({ engine, executable: "", nodeExecutable: "", model: "", profile: "sdk" }));
const pathModel = "commandcode/deepseek/deepseek-v4.1-flash-fast";
const fixtureProviders: AiProvider[] = params.has("api") ? [{
  id: "fixture-service", label: "示例服务", baseUrl: "https://example.invalid/v1", hasApiKey: true, extraHeaders: [],
  model: "fixture-model", proxyUrl: "", kind: "openai-responses",
  models: [{ id: "fixture-model", displayName: params.has("pathModel") ? pathModel : "日常运维与问题排查 · 长名称模型", contextWindow: 262144,
    maxOutputTokens: 32768, inputTypes: ["text","image"], reasoningEffort: "medium",
    reasoningLevels: params.has("pathModel") ? [] : ["off", "low", "medium", "high"].map((level) => ({ level, apiValue: level })) }],
}] : [];
let services: McpService[] = params.has("mcp") ? [
  { id:"first",revision:"v1",name:"监控",url:"https://example.invalid/mcp",tools:["lookup"],headers:[] },
  { id:"second",revision:"v2",name:"日志",url:"https://example.org/mcp",tools:["lookup"],headers:[] },
] : [];
const broadcast = (event: AiEvent) => emit("ai-event", event);
let voiceState = {
  enabled: params.has("cloudVoice") || params.has("offlineVoice"),
  cloud: params.has("cloudVoice"), installed:params.has("offlineVoice"),
  mirror:"", official:"https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2",
  progress:null as number|null, error:null,
};
let resolveSpeech: ((text: string) => void) | undefined;
mockIPC(async (command, args) => {
  calls.push({ command, args });
  if (command === "database_list_profiles") return [
    { id: "reports", config: { name: "报表库", engine: "sqlite" } },
    { id: "one", config: { name: "库存", engine: "mysql" } },
    { id: "two", config: { name: "库存", engine: "postgres" } },
  ];
  if (command === "ai_mcp_list") return services;
  if (command === "ai_mcp_save") {
    const draft = args?.service as McpService;
    const saved = {...draft, id:draft.id || crypto.randomUUID(), revision:crypto.randomUUID(),
      headers:draft.headers.map(h=>({id:h.id,name:h.name,hasValue:true}))};
    services = [...services.filter(s=>s.id!==saved.id),saved];
    return saved;
  }
  if (command === "ai_mcp_delete") {
    services = services.filter(s=>s.id!==(args?.reference as McpService).id);
    return;
  }
  if (command === "ai_mcp_tools") return ["lookup", "other"];
  if (command === "ai_voice_settings") {
    const change=args?.change as import("../../src/models/ai").VoiceChange|null;
    if (change?.action==="save") {
      voiceState={...voiceState,...change.preferences};
      voiceState.progress=voiceState.enabled && !voiceState.cloud && !voiceState.installed ? 25 : null;
    } else if(change?.action==="cancel") voiceState.progress=null;
    else if(change?.action==="download") voiceState.progress=25;
    else if(change?.action==="delete") voiceState.installed=false;
    return {...voiceState};
  }
  if (command === "ai_voice_record") {
    if (params.has("voiceDenied")) throw new Error("请检查系统麦克风权限");
    const meter = args?.progress as {onmessage:(s:{seconds:number;level:number})=>void};
    for (const level of [0,0,0.1,0.2,0.4,0.15,0,0,0.2,0.65,0.5,0.25,0.1,0,0]) meter.onmessage({seconds:3,level});
    return new Promise<string>(resolve => { resolveSpeech = resolve; });
  }
  if (command === "ai_voice_control") {
    resolveSpeech?.("嗯 明天 明天开会");
    return;
  }
  if (command === "ai_voice_polish") {
    if (params.has("voiceFail")) throw new Error("整理失败");
    if (params.has("listVoice")) return "我想开发一个满足以下要求的系统：\n1. 支持高并发访问。\n2. 提供用户操作界面。\n3. 界面直观易用。";
    return "明天开会。";
  }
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
    if (!choice && params.has("slowSwitch")) await new Promise(resolve=>setTimeout(resolve,300));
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

function DockFixture() {
  const dock = useAssistantDock();
  return <AppLayout activityBar={<div />} titleBar={<div />} sidebar={null} main={<section className="terminal-workspace">
      <EmptyTerminal mode="terminal" onCreateProfile={()=>{}} onStartLocalSession={()=>{}}
        onOpenConnections={()=>{}} onConnectProfile={()=>{}} recentProfiles={[{
          id:"recent",name:"开发服务器 · 上海区域长名称",folder:"开发环境 / 服务集群",host:"example.invalid",port:22,
          username:"developer",icon:"ssh",authMethod:{type:"password"},favorite:false,tags:[],createdAt:"",updatedAt:""
        }]} />
    </section>}
    sidebarWidth={280} onSidebarWidthChange={() => {}} rightPanel={<Harness />}
    panelExpanded={dock.expanded} panelPosition={dock.position} rightPanelWidth={dock.width} onRightPanelWidthChange={dock.setWidth} />;
}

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
      <AiChat currentServer={params.has("terminal") ? {id:"test-profile",label:"测试活动终端",sessionId:"session-test",kind:"ssh"} : null}
        onClose={params.has("close") ? () => {} : undefined} servers={[{id:"test-profile",name:"测试服务器"}]} references={["服务器 · 测试服务器", "终端 · 日志窗口", "数据库 · 数据库实例"]} chat={chat} config={config} onOpenConfig={() => setSettings(true)} layout={params.get("layout") === "window" ? "window" : "panel"} dockPosition={(params.get("dock") as "left" | "right" | "bottom") ?? "right"} />}
  </main>;
}
createRoot(document.getElementById("root")!).render(params.has("resize") ? <DockFixture /> : <Harness />);
