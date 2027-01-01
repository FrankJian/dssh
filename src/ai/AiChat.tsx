import { ChatHistory } from "./ChatHistory";
import { ComposerResize } from "./ComposerResize";
import { useVoiceStatus } from "./AiVoiceSettings";
import { AiVoiceInput } from "./AiVoiceInput";
import { AiExtrasDialog, inspection, loadSettings, useQuickInput, type Attachment, type Schedule } from "./AiShortcuts";
import { AiRequestError } from "./AiRequestError";
import { WorkspaceLoading } from "../ui/WorkspaceLoading";
import { MentionInput, MentionText, hasMention } from "./AiMention";
import { AiMcpDialog, useMcpChanges } from "./AiMcpDialog";
import "./assistantTools.css";
import { AiPermissions } from "./AiPermissions";
import type { AiOptions, AiLocalAgentEngine, McpService } from "../models/ai";
import { useLocalAgents } from "./useLocalAgents";
import { AiLocalAgentPicker } from "./AiLocalAgentPicker";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MAX_AI_QUESTION_ANSWER_LENGTH, type AiQuestionAnswer, type AiServerContext } from "../models/ai";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Button } from "../ui/Button";
import { useConfirmation } from "../ui/useConfirmation";
import { SelectMenu } from "../ui/SelectMenu";
import { Markdown, MarkdownPreview } from "./Markdown";
import type { ChatItem } from "./useAiChat";
import type { AiChat as AiChatController } from "./useAiChat";
import type { AiConfig } from "./useAiConfig";
import type { TerminalSession } from "../models";
import { AiBackgroundSessions } from "./AiBackgroundSessions";
import type { AssistantDockPosition } from "../app/assistantDock";
import { AiToolbarMenu } from "./AiToolbarMenu";
import { JumpServerLogin } from "../jumpserver/JumpServerLogin";
import type { JumpServerProfile } from "../models/jumpserver";
import { listJumpServerProfiles } from "../services/jumpserverService";

interface AiChatProps {
  references?: string[];
  servers?: {id:string;name:string}[];
  config: AiConfig;
  chat: AiChatController;
  onOpenConfig: () => void;
  onManageMcp?: () => void;
  onTakeOverSession?: (session: TerminalSession) => Promise<void>;
  dockPosition?: AssistantDockPosition;
  onDockPositionChange?: (position: AssistantDockPosition) => void;
  /** Closes the containing right dock when the assistant is shown as a panel. */
  onClose?: () => void;
  /** "panel" = compact sidebar; "window" = wide standalone window. */
  layout?: "panel" | "window";
  /** When true the assistant is locked until an SSH session is open. */
  locked?: boolean;
  currentServer?: AiServerContext | null;
}

export function AiChat({
  config,
  chat,
  onOpenConfig,
  onManageMcp,
  onTakeOverSession,
  dockPosition = "right",
  onDockPositionChange,
  onClose,
  layout = "window",
  locked = false,
  currentServer = null, references = [], servers = [],
}: AiChatProps) {
  const localAgents = useLocalAgents();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [preferences, setPreferences] = useState<Record<string, { mcp?: McpService[]; approvalMode?: AiOptions["approvalMode"] }>>({});
  useEffect(()=>{
    const open = new Set(chat.conversations.map(c=>c.id));
    setPreferences(old => Object.keys(old).some(key=>!open.has(key)) ? Object.fromEntries(Object.entries(old).filter(([key])=>open.has(key))) : old);
  },[chat.conversations]);
  useMcpChanges(changedId => setPreferences(previous => Object.fromEntries(
    Object.entries(previous).map(([key, value]) => {
      const kept = value.mcp?.filter(s => s.id !== changedId);
      return [key, { ...value, mcp: kept?.length ? kept : undefined }];
    })
  )));
  const [voiceId, setVoiceId] = useState<{id:string; cloud:boolean} | null>(null);
  const voiceSend = useRef<{id:string; draft:string} | null>(null);
  const [dictation, setDictation] = useState<{ id: string; draft: string; original: string; failed: boolean } | null>(null);
  const [editingMcp, setEditingMcp] = useState<string | null>(null);
  const [choosingAgent, setChoosingAgent] = useState<AiLocalAgentEngine | null>(null);
  const [backendError, setBackendError] = useState("");
  const [switchingBackend, setSwitchingBackend] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const { requestConfirmation, confirmationDialog } = useConfirmation();
  const latestChat = useRef(chat);
  latestChat.current = chat;
  const composing = useRef(false);
  const { options, providers } = config;
  const { answerQuestion, approve, cancel, conversation, isHistoryReady, send, setDraft } = chat;
  const items = conversation?.items;
  const stopping = conversation ? chat.stopping.includes(conversation.id) : false;
  const draft = conversation?.draft ?? "";
  const resetting = conversation ? chat.resetting.includes(conversation.id) : false;
  const isRunning = conversation ? chat.running.includes(conversation.id) : false;
  const turns = useMemo(() => groupChatTurns(items ?? []), [items]);
  const selection = conversation?.selection;
  const selectedProvider = providers.find((provider) => provider.id === selection?.providerId);
  const selectedModel = selectedProvider?.models.find((model) => model.id === selection?.model);
  const activeProvider = selectedProvider && selectedModel
    ? { ...selectedProvider, model: selectedModel.id }
    : config.activeProvider;
  const currentModel = activeProvider?.models.find((model) => model.id === activeProvider.model);
  const selectedLevel = selectedModel?.reasoningLevels.some((row) => row.level === selection?.reasoningLevel)
    ? selection?.reasoningLevel : null;
  const reasoningLevel = selectedLevel ?? currentModel?.reasoningEffort ?? currentModel?.reasoningLevels[0]?.level ?? null;
  const localAgent = conversation?.localAgent;
  const id = conversation?.id ?? "";
  const prefs = preferences[id] ?? {};
  const approvalMode = prefs.approvalMode ?? options.approvalMode;
  const mcp = !localAgent ? prefs.mcp : undefined;
  const [settings, setSettings] = useState(loadSettings);
  useEffect(()=>{
    const sync = (e:StorageEvent) => {if(e.key==="dssh.ai.shortcuts.v1")setSettings(loadSettings());};
    window.addEventListener("storage",sync);
    return ()=>window.removeEventListener("storage",sync);
  },[]);
  const [editing, setEditing] = useState(false);
  const [schedule, setSchedule] = useState<Schedule>();
  const [image, setImage] = useState<Attachment>();
  const images = !localAgent && !!currentModel?.inputTypes.includes("image");
  const extras = {stream:settings.stream, preference:settings.preference};
  const isConfigured = Boolean(localAgent) || (config.isReady && Boolean(activeProvider?.baseUrl.trim() && currentModel));
  const rich = hasMention(draft);
  const pendingFocus = useRef<{id:string; caret:number} | null>(null);
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (pending?.id === id && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.setSelectionRange(pending.caret, pending.caret);
    }
    pendingFocus.current = null;
  },[id,draft,voiceId]);
  const quick = useQuickInput(id,draft,text => {
    pendingFocus.current = {id,caret:text.length};
    setDraft(text);
  },references,settings,images,setImage,
    isConfigured && !locked && !resetting && !isRunning, Boolean(localAgent));
  const {status: voice} = useVoiceStatus(locked);
  const offlineReady = Boolean(voice?.enabled && !voice.cloud && voice.installed);
  const voiceOpen = Boolean(voice?.enabled && id && voiceId?.id === id && voiceId.cloud === voice.cloud && !locked && !resetting && !isRunning);
  useEffect(() => { if (!voiceOpen) setVoiceId(null); }, [voiceOpen]);
  useEffect(() => { setDictation(null); }, [id, locked, resetting]);
  useEffect(() => { if (dictation && dictation.draft !== draft) setDictation(null); }, [draft, dictation]);
  const scheduledServer=servers.find(s=>s.id===schedule?.target);
  useEffect(()=>{setSchedule(undefined);setEditing(false);setEditingMcp(null);setImage(undefined);},[id,localAgent?.engine,resetting,locked]);
  useEffect(()=>{if(!images)setImage(undefined);},[images]);
  useEffect(()=>{
    if (voiceOpen || !schedule || !scheduledServer || !isConfigured || !chat.eventsReady || !isHistoryReady || isRunning || resetting || locked || draft || image || localAgent || switchingBackend || editing || editingMcp || !activeProvider) return;
    const timer=window.setTimeout(()=>{
      if (document.hidden || document.querySelector("dialog[open]") || composing.current) {
        setSchedule({...schedule,due:Date.now()+60000}); return;
      }
      setSchedule({...schedule,due:Date.now()+schedule.minutes*60000});
      void send({provider:activeProvider,reasoningLevel,options,currentServer:null,message:inspection(scheduledServer.name),extras:{...extras,inspectionServer:scheduledServer.id}});
    },Math.max(0,schedule.due-Date.now()));
    return ()=>window.clearTimeout(timer);
  });
  const sessionOptions = chat.conversations.map((entry, index) => {
    const title = entry.title ?? `会话 ${index + 1}`;
    const status = chat.stopping.includes(entry.id) ? "正在停止" : entry.items.some((item) => item.type === "tool" &&
      (item.status === "pendingApproval" || (item.toolName === "ask_user_question" && item.status === "running" && item.result === null)))
      ? "待确认" : chat.running.includes(entry.id) ? "运行中" : "";
    return { value: entry.id, title, label: status ? `${title} · ${status}` : title };
  });
  const modelOptions = useMemo(() => providers.flatMap((provider) => {
    const models = provider.models;
    return models.map((model) => ({
      label: `${provider.label} / ${model.displayName}${model.displayName !== model.id ? ` (${model.id})` : ""}`,
      value: JSON.stringify([provider.id, model.id]),
    }));
  }), [providers]);

  const sendReady = Boolean(conversation && chat.eventsReady && isConfigured && isHistoryReady && !locked && !isRunning && !resetting && !switchingBackend);
  const canSend = sendReady && !voiceOpen && Boolean(draft.trim());
  useEffect(() => {
    const pending = voiceSend.current;
    if (!pending || voiceOpen) return;
    voiceSend.current = null;
    if (pending.id === id && pending.draft === draft && canSend) void handleSend();
  }, [voiceOpen, id, draft, canSend]);
  const showComposer = Boolean(conversation);
  const composerVisible = showComposer || Boolean(chat.error || config.error);

  async function handleSend() {
    if ((!activeProvider && !localAgent) || !canSend) {
      return;
    }
    const programs = mcp?.filter(s => s.args);
    if (programs?.length && (!await requestConfirmation({ title: "启动本地 MCP 程序？", message: programs.map(s => JSON.stringify([s.url, ...s.args!])).join("\n"), confirmLabel: "启动并发送" }) || latestChat.current.conversation?.id !== id || latestChat.current.conversation.draft !== draft)) return;
    if (rich) pendingFocus.current = {id,caret:0};
    void send({ provider: activeProvider, reasoningLevel, options: { ...options, approvalMode }, message: draft, currentServer, mcp: mcp?.map(({id,revision}) => ({id,revision})),
      extras: localAgent ? undefined : {...extras,image:image && images ? {data:image.data,mime:image.mime}:undefined} });
    setImage(undefined);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    // Some WebViews omit isComposing or end composition before the confirming
    // Enter. keyCode 229 still identifies that IME key in the latter case.
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return;
    }
    if (!event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && quick.keyDown(event.key)) {event.preventDefault();event.stopPropagation();return;}
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSend();
    }
  }

  async function handleReset(remove: boolean) {
    const id = chat.activeId;
    if (!id) return;
    const confirmed = await requestConfirmation({
      title: remove ? "删除 AI 会话？" : "清空聊天记录？",
      message: remove
        ? "删除当前会话及其聊天记录，并关闭它尚未接管的后台终端？聊天记录无法恢复。"
        : "清空当前会话的聊天记录和草稿，并关闭它尚未接管的后台终端？聊天记录无法恢复。",
      confirmLabel: remove ? "删除会话" : "清空记录", destructive: true,
    });
    const current = latestChat.current;
    if (confirmed && current.activeId === id && !current.running.includes(id) && !current.resetting.includes(id)) current.reset(remove);
  }

  const placeholder = locked
    ? "请先解锁 Duo SSH"
    : !isHistoryReady
      ? ""
      : !conversation
      ? "请先新建会话"
    : isConfigured
      ? localAgent ? "描述目标，@ 引用数据库" : "描述目标，@ 引用连接或文件，/ 快捷指令"
      : offlineReady ? "点击麦克风离线转写，或输入草稿" : "请先配置模型后端";

  return (
    <section className={`ai-chat ai-chat--${layout}${layout === "panel" ? ` ai-chat--${dockPosition}` : ""}${composerVisible ? "" : " ai-chat--setup"}`} aria-label="AI 对话">
      <header className="ai-chat__header">
        <SelectMenu ariaLabel="切换 AI 会话" className="ai-chat__session-select"
          options={sessionOptions.length ? sessionOptions : [{ value: "", label: "AI 助手", disabled: true }]}
          value={chat.activeId ?? ""} disabled={!sessionOptions.length}
          onChange={chat.select} searchable={sessionOptions.length > 5} searchPlaceholder="搜索会话…" />
        <div className="ai-chat__header-actions">
          <IconButton label="新建会话"
            disabled={!isHistoryReady || chat.creating} onClick={chat.create}>
            <Icon name="plus" height="16" width="16" />
          </IconButton>
          <AiPermissions key={id} mode={approvalMode} disabled={!id || isRunning || resetting || locked || switchingBackend}
            getGrantCount={chat.commandGrantCount} onRevoke={chat.clearCommandGrants}
            onChange={mode => {
              if (mode !== approvalMode) chat.clearCommandGrants();
              setPreferences(previous => ({ ...previous, [id]: { ...previous[id], approvalMode: mode } }));
            }} />
          {!localAgent && isConfigured && (
            <IconButton label={mcp ? "MCP · " + mcp.length : "MCP"} active={Boolean(mcp)} aria-pressed={Boolean(mcp)}
              disabled={!id || isRunning || resetting || switchingBackend || locked}
              title={mcp ? "MCP · 已启用 " + mcp.length + " 个服务，点击管理" : "MCP · 选择当前会话的服务"}
              onClick={() => setEditingMcp(id)}>
              <Icon name="mcp" width="16" height="16" />
            </IconButton>
          )}
          {localAgent ? (
            <IconButton label="Agent 设置" disabled={isRunning || resetting || switchingBackend || locked}
              title={`Agent 设置 · ${localAgent.model || "沿用 Agent 配置"}`} onClick={() => setChoosingAgent(localAgent.engine)}>
              <Icon name="settings" height="16" width="16" />
            </IconButton>
          ) : modelOptions.length ? (
            <IconButton label="助手偏好与快捷指令" disabled={locked || resetting || switchingBackend}
              title={schedule ? "定时巡检已开启 · 助手偏好与快捷指令" : "助手偏好、快捷指令与巡检"}
              active={Boolean(schedule)} onClick={() => setEditing(true)}>
              <Icon name={schedule ? "clock" : "settings"} width="16" height="16" />
            </IconButton>
          ) : (
            <IconButton label="打开模型配置" onClick={onOpenConfig}>
              <Icon name="settings" height="16" width="16" />
            </IconButton>
          )}
          <AiToolbarMenu
            position={dockPosition}
            onPositionChange={onDockPositionChange}
            onOpenConfig={onOpenConfig}
            renameDisabled={!conversation || resetting}
            onRename={() => {
              const selected = sessionOptions.find((entry) => entry.value === conversation?.id);
              if (selected) setRenaming({ id: selected.value, title: selected.title });
            }}
            sessionActionsDisabled={!conversation || isRunning || resetting}
            onClear={() => void handleReset(false)}
            onDelete={() => void handleReset(true)}
          />
          {onClose ? (
            <IconButton label="关闭 AI 助手" onClick={onClose}>
              <Icon name="close" height="16" width="16" />
            </IconButton>
          ) : null}
        </div>
      </header>

      {renaming ? <ConversationRenameDialog
        title={renaming.title}
        onCancel={() => setRenaming(null)}
        onRename={(title) => {
          chat.rename(renaming.id, title);
          setRenaming(null);
        }}
      /> : null}
      {conversation ? <AiBackgroundSessions key={`background-${conversation.id}`} conversationId={conversation.id} onTakeOver={onTakeOverSession} /> : null}

      <ChatHistory key={conversation?.id} turns={turns} running={isRunning}>
        {!isHistoryReady ? (
          <div className="ai-chat__empty">
            {chat.loading ? <WorkspaceLoading name="会话" /> : <Button onClick={chat.retryLoad}>重新加载会话</Button>}
          </div>
        ) : !conversation ? (
          <div className="ai-chat__empty">
            <Button disabled={chat.creating} onClick={chat.create}>新建会话</Button>
          </div>
        ) : !items?.length ? (
          <AiEmptyState onPrompt={draft || !conversation || !isHistoryReady || resetting || isRunning ? undefined : (text) => {
            setDraft(text);
            inputRef.current?.focus();
          }} offlineReady={offlineReady} isConfigured={isConfigured} localAgent={Boolean(localAgent)} locked={locked} onOpenConfig={onOpenConfig} />
        ) : (
          <div className="ai-chat__messages">
            {turns.map((turn, index) => (
              <div className="ai-chat__turn" key={turn[0].id} data-question={turn[0].type === "user" || undefined}>
                <ChatTurnView
                  items={turn}
                  running={isRunning && index === turns.length - 1}
                  onAnswerQuestion={answerQuestion}
                  onApprove={approve}
                />
              </div>
            ))}
            {isRunning && chat.preview?.text && <MarkdownPreview content={chat.preview.text} />}
            {isRunning ? (
              <div className="ai-chat__thinking">
                {chat.preview && <span className="ai-preview-info">第 {chat.preview.step} 步 · 上下文约 {chat.preview.tokens.toLocaleString()} / {currentModel?.contextWindow.toLocaleString()} tokens</span>}
                <span className="ai-chat__dot" />
                <span className="ai-chat__dot" />
                <span className="ai-chat__dot" />
              </div>
            ) : null}
          </div>
        )}
      </ChatHistory>

      {composerVisible ? <div className="ai-chat__composer">
        {chat.error || config.error ? <div className="ai-provider__error" role="alert">{chat.error ?? config.error}</div> : null}
        {showComposer ? <div className="ai-chat__input-surface">
          {voiceOpen && voice ? <AiVoiceInput canSend={sendReady} voice={voice} conversationId={id} providers={providers} active={activeProvider}
            onConfigure={onOpenConfig} onClose={() => { pendingFocus.current = {id, caret:draft.length}; setVoiceId(null); }}
            onInsert={(text, original, failed, submit) => {
              const current = latestChat.current.conversation;
              if (!current || current.id !== id) return;
              pendingFocus.current = {id, caret: text.length};
              if (submit) voiceSend.current = {id, draft: text};
              setVoiceId(null);
              setDictation(failed || text !== original ? {id, draft: text, original, failed} : null);
              latestChat.current.setDraft(text);
            }} /> : <>
          <ComposerResize draft={draft} />
          {quick.view}
          {image && images && <Button className="ai-image-chip" variant="ghost" title="移除图片" onClick={()=>setImage(undefined)}><img src={"data:"+image.mime+";base64,"+image.data} alt="图片预览"/><span>{image.name}</span><Icon name="close"/></Button>}
          {rich ? <MentionInput key={id} value={draft} rows={layout === "panel" ? 2 : 3}
            focusOnMount={pendingFocus.current?.id === id}
            disabled={!conversation || (!isConfigured && !voice?.enabled) || !isHistoryReady || locked || resetting}
            onChange={(text,caret) => {
              if (!hasMention(text)) pendingFocus.current = {id,caret};
              setDraft(text);
            }}
            onComposing={active => {composing.current = active;}}
            onKeyDown={handleKeyDown}
          /> : <textarea
            aria-label="向 AI 提问"
            ref={inputRef}
            className="ai-chat__input"
            disabled={!conversation || (!isConfigured && !voice?.enabled) || !isHistoryReady || locked || resetting}
            onChange={(event) => {
              const text = event.currentTarget.value;
              if (hasMention(text)) pendingFocus.current = {id,caret:event.currentTarget.selectionStart};
              setDraft(text);
            }}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onBlur={() => { composing.current = false; }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            rows={layout === "panel" ? 2 : 3}
            value={draft}
          />}
          {dictation?.id === id && dictation.draft === draft && dictation.failed && !locked &&
            <div className="ai-voice__result" role="status">
              整理失败，已保留原始转写。
              <IconButton label="关闭语音提示" onClick={() => setDictation(null)}><Icon name="close" width="16" height="16" /></IconButton>
            </div>}
          {backendError && <div className="ai-provider__error" role="alert">{backendError}</div>}
          <div className="ai-chat__toolbar">
            {!localAgent && modelOptions.length > 0 ? <div className="ai-chat__model-row">
              <SelectMenu
                ariaLabel="切换厂商与模型"
                triggerLabel={currentModel && (currentModel.displayName.trim() || currentModel.id).split("/").filter(Boolean).pop()?.trim()}
                className="ai-chat__model-select"
                disabled={!conversation || isRunning || resetting || !config.isReady}
                searchable
                searchPlaceholder="搜索厂商或模型…"
                value={activeProvider ? JSON.stringify([activeProvider.id, activeProvider.model]) : ""}
                options={[{ label: "选择模型", value: "", disabled: true }, ...modelOptions]}
                onChange={(value) => {
                  const [id, model] = JSON.parse(value) as [string, string];
                  const selected = providers.find((provider) => provider.id === id)?.models.find((entry) => entry.id === model);
                  if (selected) chat.setSelection({ providerId: id, model, reasoningLevel: selected.reasoningEffort ?? selected.reasoningLevels[0]?.level ?? null });
                }}
              />
              {activeProvider && currentModel?.reasoningLevels.length ? (
                <SelectMenu ariaLabel="选择推理档位" className="ai-chat__reasoning-select" disabled={!conversation || isRunning || resetting}
                  value={reasoningLevel ?? ""}
                  options={currentModel.reasoningLevels.map((row) => ({ value: row.level, label: row.level }))}
                  onChange={(level) => chat.setSelection({ providerId: activeProvider.id, model: currentModel.id, reasoningLevel: level })} />
              ) : null}
            </div> : null}
            <div className="ai-chat__composer-controls">
              <SelectMenu ariaLabel="选择助手引擎" className="ai-chat__engine-select"
                disabled={!conversation || isRunning || resetting || switchingBackend}
                value={localAgent?.engine ?? "api"}
                options={[{ value: "api", label: "内置" }, ...(["claude", "codex", "dsh"] as const).map((engine) => {
                  const agent = localAgents.agents.find((entry) => entry.engine === engine);
                  return { value: engine, label: agent?.label ?? ({ claude: "Claude Code", codex: "Codex", dsh: "DeepSeek Harness" }[engine]) };
                })]}
                onChange={(engine) => {
                  if (engine === localAgent?.engine) return;
                  if (engine !== "api" && items?.length) { setChoosingAgent(engine as AiLocalAgentEngine); return; }
                  const id = conversation?.id;
                  if (!id) return;
                  setSwitchingBackend(true); setBackendError("");
                  void chat.configureLocalAgent(engine === "api" ? null : { engine: engine as AiLocalAgentEngine, model: localAgents.agents.find((agent) => agent.engine === engine)?.config.model ?? "" })
                    .catch((cause: unknown) => setBackendError(cause instanceof Error ? cause.message : "切换失败。"))
                    .finally(() => setSwitchingBackend(false));
                }} />
            </div>
            {dictation?.id === id && dictation.draft === draft && !dictation.failed && !locked &&
              <IconButton label="恢复原文" title="已整理，点击恢复原文" onClick={() => {
                pendingFocus.current = {id, caret: dictation.original.length};
                setDraft(dictation.original);
                setDictation(null);
              }}><Icon name="undo" width="16" height="16" /></IconButton>}
            {voice?.enabled && <IconButton label="语音输入" disabled={!isHistoryReady || locked || resetting || isRunning || switchingBackend}
              onClick={() => setVoiceId({id,cloud:voice.cloud})}>
              <Icon name="microphone" width="16" height="16" />
            </IconButton>}
            {isRunning ? (
              <Button aria-label={stopping ? "正在停止…" : "停止"} title="停止" className="ai-chat__send is-stop" onClick={cancel} disabled={stopping}>
                <Icon name="stop" height="16" width="16" />
              </Button>
            ) : (
              <Button aria-label="发送" title="发送" className="ai-chat__send" variant="primary" disabled={!canSend} onClick={handleSend}>
                <Icon name="arrowUp" height="18" width="18" />
              </Button>
            )}
          </div>
          </>}
        </div> : null}
      </div> : null}
      {choosingAgent && <AiLocalAgentPicker
        engine={choosingAgent} installation={localAgents.agents.find((agent) => agent.engine === choosingAgent)}
        current={localAgent} hasHistory={Boolean(items?.length)} onClose={() => setChoosingAgent(null)}
        onChoose={async (selection, transferHistory, newSession) => {
          const id = conversation?.id;
          if (!id) return;
          if (items?.length && (newSession || transferHistory || !localAgent || localAgent.engine !== selection.engine || localAgent.model !== selection.model)) {
            const confirmed = await requestConfirmation({ title: "开始新的 Agent 会话？", message: "保留当前可见聊天记录，从下一条消息开始新的 Agent 会话。", confirmLabel: "开始新会话" });
            if (!confirmed || latestChat.current.conversation?.id !== id) return;
          }
          await chat.configureLocalAgent(selection, transferHistory, newSession);
          setChoosingAgent(null);
        }} />}
      {editing && !locked && <AiExtrasDialog settings={settings} servers={servers} schedule={schedule} completions={activeProvider?.kind==="openai-completions"}
        onClose={()=>setEditing(false)} onSave={(next,task)=>{setSettings(next);setSchedule(task);setEditing(false);}}/>}
      {editingMcp === id && !localAgent && !locked && <AiMcpDialog current={prefs.mcp} onSettings={onManageMcp ?? onOpenConfig} onClose={() => setEditingMcp(null)}
        onApply={value => { setPreferences({ ...preferences, [id]: { ...prefs, mcp: value } }); setEditingMcp(null); }} />}
      {confirmationDialog}
    </section>
  );
}

function ConversationRenameDialog({ title, onCancel, onRename }: {
  title: string;
  onCancel: () => void;
  onRename: (title: string) => void;
}) {
  const [name, setName] = useState(title);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const valid = name.trim().length > 0 && !/[\u0000-\u001f\u007f-\u009f]/u.test(name.trim());

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    input.current?.select();
    return () => element?.close();
  }, []);

  return (
    <dialog className="ai-rename-dialog" ref={dialog} aria-labelledby={headingId}
      onCancel={(event) => { event.preventDefault(); onCancel(); }}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (valid) onRename(name);
      }}>
        <h2 id={headingId}>重命名会话</h2>
        <label className="field">
          会话名称
          <input ref={input} value={name} maxLength={64}
            onChange={(event) => setName(event.currentTarget.value)} />
        </label>
        <div className="ai-rename-dialog__actions">
          <Button onClick={onCancel}>取消</Button>
          <Button type="submit" variant="primary" disabled={!valid}>保存</Button>
        </div>
      </form>
    </dialog>
  );
}

function AiEmptyState({
  onPrompt,
  isConfigured,
  offlineReady,
  localAgent = false,
  locked,
  onOpenConfig,
}: {
  isConfigured: boolean;
  offlineReady: boolean;
  onPrompt?: (text: string) => void;
  localAgent?: boolean;
  locked: boolean;
  onOpenConfig: () => void;
}) {
  if (locked) {
    return (
      <div className="ai-chat__empty">
        <Icon name="terminalTool" height="28" width="28" />
        <p className="ai-chat__empty-title">请先解锁 Duo SSH</p>
        <p className="ai-chat__empty-hint">
          解锁后可继续对话。
        </p>
      </div>
    );
  }

  return (
    <div className="ai-chat__empty">
      <Icon name="terminalTool" height="22" width="22" />
      {isConfigured ? (
        <>
          <p className="ai-chat__empty-title">今天想处理什么？</p>
          <p className="ai-chat__empty-hint">
            {localAgent ? "分析项目、修改代码或处理本地任务。" : "问答、写作、代码分析，也可以处理服务器与工具任务。"}
          </p>
          {onPrompt && <div className="ai-starters">
            {[
              ["分析终端报错", "请分析当前终端最近的报错，说明可能原因并给出排查步骤。"],
              ["检查磁盘空间", "请检查当前服务器的磁盘使用情况，找出空间紧张的分区。不要删除文件。"],
              ["总结或润色", "请总结或润色以下内容，保留原意与关键事实："],
              ["解释一条命令", "请解释以下命令的作用、参数和风险，不要执行："],
            ].map(([label, text]) => <button key={label} type="button" onClick={() => onPrompt(text)}>
              {label}<Icon name="chevron-right" height="14" width="14" />
            </button>)}
          </div>}
        </>
      ) : (
        <>
          <p className="ai-chat__empty-title">{offlineReady ? "离线转写已就绪" : "尚未配置模型服务"}</p>
          {offlineReady && <p className="ai-chat__empty-hint">点击麦克风即可口述。配置聊天模型后可整理文字或发送提问。</p>}
          <Button onClick={onOpenConfig} variant="primary">
            <Icon name="settings" height="16" width="16" />
            配置模型
          </Button>
        </>
      )}
    </div>
  );
}

function groupChatTurns(items: ChatItem[]): ChatItem[][] {
  const turns: ChatItem[][] = [];
  for (const item of items) {
    const current = turns[turns.length - 1];
    if (!current || item.type === "user") turns.push([item]);
    else current.push(item);
  }
  return turns;
}

function isProcessItem(item: ChatItem) {
  return item.type === "tool" || (item.type === "assistant" && !item.final);
}

interface ChatItemActions {
  onAnswerQuestion: (callId: string, answer: AiQuestionAnswer) => void;
  onApprove: (callId: string, approved: boolean, remember?: boolean) => void;
}

function ChatTurnView({ items, running, ...actions }: ChatItemActions & {
  items: ChatItem[];
  running: boolean;
}) {
  const renderItem = (item: ChatItem) => <ChatItemView key={item.id} item={item} {...actions} />;
  if (running) return <>{items.map(renderItem)}</>;

  const process = items.filter(isProcessItem);
  const visible = items.filter((item) => !isProcessItem(item));
  const hasOutcome = visible.some((item) => item.type !== "user");
  return (
    <>
      {visible.filter((item) => item.type === "user").map(renderItem)}
      {process.length > 0 ? (
        <details className="ai-turn-process">
          <summary>
            <Icon name="chevron-right" height="14" width="14" />
            <span>查看过程</span>
          </summary>
          <div className="ai-turn-process__items">{process.map(renderItem)}</div>
        </details>
      ) : null}
      {visible.filter((item) => item.type !== "user").map(renderItem)}
      {!hasOutcome && <div className="ai-turn-process__status">本轮未生成最终答复。</div>}
    </>
  );
}

function ChatItemView({
  item,
  onAnswerQuestion,
  onApprove,
}: ChatItemActions & {
  item: ChatItem;
}) {
  if (item.type === "user") {
    return (
      <div className="ai-msg ai-msg--user">
        <div className="ai-msg__bubble"><MentionText text={item.text}/></div>
      </div>
    );
  }

  if (item.type === "assistant") {
    return (
      <div className="ai-msg ai-msg--assistant">
        <div className="ai-msg__bubble">
          <Markdown content={item.text} />
        </div>
      </div>
    );
  }

  if (item.type === "error") {
    return <div className="ai-msg ai-msg--error">
      <div>{item.text}</div>
      {item.details ? <AiRequestError message={item.text} details={item.details}/> : null}
    </div>;
  }

  return <ToolCardView item={item} onAnswerQuestion={onAnswerQuestion} onApprove={onApprove} />;
}

function ToolCardView({
  item,
  onAnswerQuestion,
  onApprove,
}: {
  item: Extract<ChatItem, { type: "tool" }>;
  onAnswerQuestion: (callId: string, answer: AiQuestionAnswer) => void;
  onApprove: (callId: string, approved: boolean, remember?: boolean) => void;
}) {
  const external = item.toolName.startsWith("mcp__");
  const label = external ? "MCP · " + item.toolName.replace(/^mcp__(?:\d+_)?/, "") : TOOL_LABELS[item.toolName] ?? item.toolName;
  const browserTool = item.toolName.startsWith("browser_");
  const databaseTool = item.toolName === "database_query" || item.toolName === "database_catalog";
  const command = useMemo(() => extractCommand(item.args), [item.args]);
  const jumpserverLogin = item.toolName === "jumpserver_login" && typeof item.args.platformId === "string"
    ? { id: item.args.platformId, name: typeof item.args.platformName === "string" ? item.args.platformName : "" }
    : null;
  const target = item.args.jumpserverTarget;
  const jumpserverTarget = isRecord(target) && typeof target.platform === "string"
    && typeof target.asset === "string" && typeof target.assetId === "string"
    && typeof target.account === "string" && typeof target.accountAlias === "string"
    ? { label: `${target.platform} / ${target.asset} · ${target.account || target.accountAlias}`, id: target.assetId }
    : null;
  const sshConnection = useMemo(() => extractSshConnection(item.args), [item.args]);
  const terminalInput = item.toolName === "write_terminal" && typeof item.args.input === "string"
    ? { input: item.args.input, terminal: typeof item.args.terminal === "string" ? item.args.terminal : "当前终端", sessionId: typeof item.args.session_id === "string" ? item.args.session_id : "" }
    : null;
  const userQuestion = useMemo(() => extractUserQuestion(item.args), [item.args]);
  // Commands and their output are collapsed by default so the conversation
  // stays focused on the prompt and the final answer. Pending approvals stay
  // open because the user has to act on them.
  const needsApproval = item.status === "pendingApproval";
  const [open, setOpen] = useState(false);
  const questionInProgress = Boolean(userQuestion) && item.status === "running";
  const expanded = needsApproval || questionInProgress || open;
  const hasDetails = Boolean(command) || Boolean(item.result) || needsApproval || Boolean(userQuestion);

  return (
    <div className={`ai-tool ai-tool--${item.status}${expanded ? " is-open" : ""}`}>
      <button
        aria-expanded={expanded}
        className="ai-tool__head"
        disabled={needsApproval || !hasDetails}
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <Icon name={databaseTool ? "database" : browserTool ? "globe" : ["open_ssh_session", "open_jumpserver_asset", "jumpserver_login"].includes(item.toolName) ? "ssh" : "terminalTool"} height="15" width="15" />
        <span className="ai-tool__name">{label}</span>
        {databaseTool ? <span className="ai-tool__preview">{String(item.args.database)}</span>
          : terminalInput ? <span className="ai-tool__preview">{terminalInput.terminal} · {terminalInput.input} ↵</span> : jumpserverTarget ? (
          <span className="ai-tool__preview">{jumpserverTarget.label}</span>
        ) : sshConnection ? (
          <span className="ai-tool__preview">{sshConnection.username}@{sshConnection.host}:{sshConnection.port}</span>
        ) : jumpserverLogin ? <span className="ai-tool__preview">{jumpserverLogin.name}</span>
          : userQuestion ? <span className="ai-tool__preview">{userQuestion.question}</span>
          : command ? <span className="ai-tool__preview">{command}</span> : null}
        <span className={`ai-tool__status ai-tool__status--${item.status}`}>
          {jumpserverLogin && needsApproval ? "等待登录" : STATUS_LABELS[item.status]}
        </span>
        {!needsApproval && hasDetails ? (
          <Icon
            className="ai-tool__chevron"
            name={expanded ? "chevron-down" : "chevron-right"}
            height="14"
            width="14"
          />
        ) : null}
      </button>
      {expanded ? (
        <>
          {browserTool ? <pre className="ai-tool__command">{JSON.stringify(item.args, null, 2)}</pre> : null}
          {databaseTool ? <pre className="ai-tool__command">{String(item.args.database)} · {String(item.args.engine)}{"\n"}{String(item.args.target)}{"\n\n"}{databaseOperation(item.args)}</pre>
            : terminalInput ? <pre className="ai-tool__command">{terminalInput.input}{"\n↵ 回车"}</pre> : !userQuestion && !jumpserverTarget && command ? <pre className="ai-tool__command">{command}</pre> : null}
          {userQuestion ? (
            <UserQuestionChoices
              answered={!questionInProgress || item.result !== null}
              callId={item.id}
              question={userQuestion}
              onAnswer={onAnswerQuestion}
            />
          ) : null}
          {needsApproval && jumpserverLogin ? (
            <JumpServerLoginCard
              profileId={jumpserverLogin.id}
              onReady={() => onApprove(item.id, true)}
              onCancel={() => onApprove(item.id, false)}
            />
          ) : needsApproval ? (
            <div className="ai-tool__approval">
              <span className="ai-tool__approval-hint">
                {databaseTool ? "允许只读访问此数据库并将结果发送给当前 AI 模型吗？" : external ? "允许将以上参数发送给该 MCP 服务，并将结果返回模型吗？" : browserTool
                  ? item.toolName === "browser_read" ? "是否允许将此页面的可见正文和元素发送给当前 AI 模型？" : "是否允许执行以上浏览器操作？点击可能提交表单或产生外部副作用。"
                  : terminalInput
                  ? `是否允许向终端“${terminalInput.terminal}”（${terminalInput.sessionId}）输入以上内容并按回车？`
                  : jumpserverTarget
                  ? `是否允许在后台直连「${jumpserverTarget.label}」？资产 ID：${jumpserverTarget.id}`
                  : sshConnection
                  ? `是否允许在后台建立 SSH 连接“${sshConnection.name}”（${sshConnection.username}@${sshConnection.host}:${sshConnection.port}）？`
                  : item.toolName === "run_command" ? "是否允许执行该命令？" : "是否允许调用此工具？"}
              </span>
              {item.approvalLabel && <span className="ai-tool__scope">同类范围 · {item.approvalLabel}</span>}
              <div className="ai-tool__approval-buttons">
                <button
                  className="ai-tool__btn ai-tool__btn--approve"
                  onClick={() => onApprove(item.id, true)}
                  type="button"
                >
                  <Icon name="check" height="15" width="15" />
                  允许
                </button>
                <button
                  className="ai-tool__btn ai-tool__btn--reject"
                  onClick={() => onApprove(item.id, false)}
                  type="button"
                >
                  <Icon name="close" height="15" width="15" />
                  拒绝
                </button>
                {item.approvalLabel && (
                  <button type="button" className="ai-tool__btn ai-tool__btn--approve"
                    onClick={() => onApprove(item.id, true, true)}>
                    本对话允许同类命令
                  </button>
                )}
              </div>
            </div>
          ) : null}
          {item.result ? <pre className="ai-tool__result">{item.result}</pre> : null}
        </>
      ) : null}
    </div>
  );
}

function JumpServerLoginCard({ profileId, onReady, onCancel }: {
  profileId: string;
  onReady: () => void;
  onCancel: () => void;
}) {
  const [profile, setProfile] = useState<JumpServerProfile | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void listJumpServerProfiles().then((profiles) => {
      if (!live) return;
      const current = profiles.find((entry) => entry.id === profileId);
      if (current) setProfile(current);
      else setError("该 JumpServer 平台已被移除。");
    }).catch((cause: unknown) => {
      if (live) setError(cause instanceof Error ? cause.message : "无法加载 JumpServer 配置。");
    });
    return () => { live = false; };
  }, [profileId]);

  if (profile) return <JumpServerLogin profile={profile} onReady={onReady} onCancel={onCancel} />;
  return (
    <div className="ai-tool__approval">
      <span className="ai-tool__approval-hint" role={error ? "alert" : "status"}>{error || "正在加载 JumpServer 登录…"}</span>
      <Button onClick={onCancel}>取消</Button>
    </div>
  );
}

interface UserQuestion {
  question: string;
  options: Array<{ id: string; label: string; description: string | null }>;
  allowMultiple: boolean;
}

function UserQuestionChoices({
  answered,
  callId,
  question,
  onAnswer,
}: {
  answered: boolean;
  callId: string;
  question: UserQuestion;
  onAnswer: (callId: string, answer: AiQuestionAnswer) => void;
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [customText, setCustomText] = useState("");
  const answer = customText.trim();

  function select(optionId: string) {
    if (answered) {
      return;
    }
    if (!question.allowMultiple) {
      onAnswer(callId, { optionIds: [optionId] });
      return;
    }
    setSelectedIds((current) =>
      current.includes(optionId)
        ? current.filter((id) => id !== optionId)
        : [...current, optionId],
    );
  }

  return (
    <div className="ai-question">
      <p className="ai-question__prompt">{question.question}</p>
      <div className="ai-question__options" role={question.allowMultiple ? "group" : "radiogroup"}>
        {question.options.map((option) => {
          const selected = selectedIds.includes(option.id);
          return (
            <button
              aria-checked={question.allowMultiple ? undefined : selected}
              className={`ai-question__option${selected ? " is-selected" : ""}`}
              disabled={answered}
              key={option.id}
              onClick={() => select(option.id)}
              role={question.allowMultiple ? undefined : "radio"}
              type="button"
            >
              <span className="ai-question__option-label">{option.label}</span>
              {option.description ? <span className="ai-question__option-description">{option.description}</span> : null}
            </button>
          );
        })}
      </div>
      {question.allowMultiple && !answered ? (
        <button
          className="ai-tool__btn ai-tool__btn--approve"
          disabled={selectedIds.length === 0}
          onClick={() => onAnswer(callId, { optionIds: selectedIds })}
          type="button"
        >
          确认选择
        </button>
      ) : null}
      {!answered ? (
        <form className="ai-question__custom" onSubmit={(event) => {
          event.preventDefault();
          if (answer) onAnswer(callId, { customText: answer });
        }}>
          <label className="field">
            自定义回答
            <textarea
              value={customText}
              onChange={(event) => setCustomText(event.currentTarget.value)}
              maxLength={MAX_AI_QUESTION_ANSWER_LENGTH}
              placeholder="输入你的答案…"
              rows={2}
            />
          </label>
          <Button type="submit" disabled={!answer}>提交回答</Button>
        </form>
      ) : null}
    </div>
  );
}

const TOOL_LABELS: Record<string, string> = {
  database_catalog: "查看数据库结构",
  database_query: "只读查询数据库",
  browser_list_pages: "列出浏览器页面",
  browser_open: "打开浏览器页面",
  browser_read: "读取浏览器页面",
  browser_navigate: "浏览器跳转",
  browser_interact: "操作浏览器页面",
  local_agent_tool: "本地 Agent 操作",
  list_servers: "列出服务器",
  list_jumpserver_platforms: "列出 JumpServer 平台",
  jumpserver_login: "登录 JumpServer",
  search_jumpserver_assets: "搜索 JumpServer 资产",
  list_jumpserver_accounts: "查询资产授权账号",
  open_jumpserver_asset: "直连 JumpServer 资产",
  run_command: "执行命令",
  open_ssh_session: "后台 SSH 连接",
  control_app: "应用快捷操作",
  ask_user_question: "需要你的回答",
  read_terminal: "读取终端输出",
  list_terminal_sessions: "列出活动终端",
  write_terminal: "输入到交互终端",
};

const STATUS_LABELS: Record<string, string> = {
  pendingApproval: "等待确认",
  running: "执行中",
  done: "完成",
  rejected: "已拒绝",
  error: "出错",
};

function databaseOperation(args: Record<string, unknown>) {
  if (typeof args.sql === "string") return args.sql;
  const sections: Record<string, string> = { databases: "数据库", schemas: "模式", objects: "表和视图", columns: "列", indexes: "索引", foreignKeys: "外键", ddl: "建表语句" };
  return [sections[String(args.section)] ?? args.section, args.schema, args.object, args.after && "从 " + args.after + " 之后读取"].filter(Boolean).join(" · ");
}

function extractCommand(args: Record<string, unknown>): string | null {
  const command = args.command;
  if (typeof command === "string" && command.trim()) {
    const serverId = typeof args.server_id === "string" ? args.server_id : null;
    return serverId ? `[${serverId}] ${command}` : command;
  }
  const keys = Object.keys(args);
  if (keys.length === 0) {
    return null;
  }
  return JSON.stringify(args, null, 2);
}

function extractSshConnection(args: Record<string, unknown>) {
  const server = args.server;
  if (
    !isRecord(server) ||
    typeof server.name !== "string" ||
    typeof server.host !== "string" ||
    typeof server.port !== "number" ||
    typeof server.username !== "string"
  ) {
    return null;
  }
  return {
    name: server.name,
    host: server.host,
    port: server.port,
    username: server.username,
  };
}

function extractUserQuestion(args: Record<string, unknown>): UserQuestion | null {
  if (typeof args.question !== "string" || !Array.isArray(args.options)) {
    return null;
  }
  const question = args.question.trim();
  if (!question || args.options.length > 6) {
    return null;
  }
  const options = args.options.flatMap((option) => {
    if (!isRecord(option) || typeof option.id !== "string" || typeof option.label !== "string") {
      return [];
    }
    const id = option.id.trim();
    const label = option.label.trim();
    if (!id || !label) {
      return [];
    }
    return [{
      id,
      label,
      description: typeof option.description === "string" && option.description.trim()
        ? option.description.trim()
        : null,
    }];
  });
  return options.length === args.options.length
    ? { question, options, allowMultiple: args.allow_multiple === true }
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
