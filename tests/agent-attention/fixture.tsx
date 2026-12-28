import { paneSessionIds, usePaneLayout } from "../../src/terminal/usePaneLayout";
import { useWorkspace } from "../../src/app/useWorkspace";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import type { AgentAttentionTarget } from "../../src/services/agentAttentionService";
import { ToastHost } from "../../src/ui/ToastHost";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { AgentAttentionSettings } from "../../src/settings/AgentAttentionSettings";
import { AgentAttentionNotices } from "../../src/terminal/AgentAttentionNotices";
import { useAgentAttention } from "../../src/terminal/useAgentAttention";
import { attachAttentionDetector, getAgentAttentionSnapshot, flushAgentAttention, attentionOutput, attentionInput, forgetAttentionDetector } from "../../src/terminal/agentAttentionStore";
import { WorkspaceTabStrip } from "../../src/app/WorkspaceTabStrip";
import { appPaletteTokens } from "../../src/theme/appPalette";
import "../../src/theme/global.css";
const params=new URLSearchParams(location.search);
if (params.has("solid")) document.documentElement.dataset.reducedTransparency = "true";
document.documentElement.dataset.theme=params.get("theme")??"dark";
if(params.has("color")) for(const [key,value] of Object.entries(appPaletteTokens(params.get("color")!,params.get("theme")==="light"?"light":"dark"))) document.documentElement.style.setProperty(key,value);
const permissionQA = { state: "denied", calls: [] as boolean[], failure: "", hold: false, replies: [] as (() => void)[], settingsOpened: 0 };
const nativeTargets = new Map<string, AgentAttentionTarget>();
const nativeQA = { focused: true, minimized: false, holdFocus: false, holdOpen: false, holdAttach: false,
  replies: [] as unknown[],
  updates: [] as (AgentAttentionTarget & { desktop: boolean })[],
  focusReplies: [] as (() => void)[], openReplies: [] as (() => void)[], attachReplies: [] as (() => void)[] };
Object.assign(window, { nativeQA });
if (params.has("native")) {
  Object.assign(globalThis, { isTauri: true });
  mockWindows(params.has("detached") ? "detached-test" : "main");
  mockIPC((command, args) => {
    if (command === "agent_attention_reply") { nativeQA.replies.push(args); return; }
    if (command === "agent_attention_open_settings") { permissionQA.settingsOpened++; return; }
    if (command === "agent_attention_permission") { permissionQA.calls.push(Boolean(args?.request)); if(args?.request && permissionQA.failure) throw {code:"agent_notification_authorization",message:permissionQA.failure}; return args?.request && permissionQA.hold ? new Promise(resolve => permissionQA.replies.push(() => resolve(permissionQA.state))) : permissionQA.state; }
    if (command === "plugin:window|is_focused") {
      const focused = nativeQA.focused;
      return nativeQA.holdFocus ? new Promise(resolve => nativeQA.focusReplies.push(() => resolve(focused))) : focused;
    }
    if (command === "plugin:window|is_minimized") return nativeQA.minimized;
    if (command === "agent_attention_attach") {
      const id = String(args?.sessionId);
      const target = nativeTargets.get(id) ?? { sessionId: id, generation: 1, requestId: "", pending: false, clicked: false };
      nativeTargets.set(id, target); return nativeQA.holdAttach ? new Promise(resolve => nativeQA.attachReplies.push(() => resolve({ ...target }))) : target;
    }
    if (command === "agent_attention_update") {
      const request = args?.request as AgentAttentionTarget & { desktop: boolean };
      nativeQA.updates.push({ ...request });
      const target = { ...request, clicked: false }; nativeTargets.set(target.sessionId, target); return target;
    }
    if (command === "agent_attention_open") {
      const target = nativeTargets.get(String(args?.sessionId));
      if (!target || target.requestId !== args?.requestId) throw {code:"agent_attention_expired",message:"该交互提醒已失效。"};
      return nativeQA.holdOpen ? new Promise(resolve => nativeQA.openReplies.push(() => resolve(target))) : target;
    }
    throw new Error(`Unexpected fixture IPC: ${command}`);
  }, { shouldMockEvents: true });
}
Object.assign(window, { permissionQA });
const errors:string[]=[];
window.addEventListener("error",e=>errors.push(e.message));window.addEventListener("unhandledrejection",e=>errors.push(String(e.reason)));
function Harness(){
  const [active,setActive]=useState("a");const [locked,setLocked]=useState(false);const [ids,setIds]=useState(["a","b","c"]);
  const panes=usePaneLayout();const workspace=useWorkspace();
  const [cover,setCover]=useState(params.has("split")?"files":null);
  const [zoom,setZoom]=useState<string|null>(params.has("split")?"a":null);
  const layout=panes.findLayout(active);
  const titleFor=(id:string)=>params.has("same")&&id!=="a"?"重复终端":`终端 ${id}`;
  const visible=cover?[]:zoom?[zoom]:layout?paneSessionIds(layout):[active];
  const attention=useAgentAttention({locked,sessionIds:ids,visibleSessionIds:visible,title:titleFor,navigate:id=>{workspace.focusTerminal();setCover(null);setZoom(null);panes.focusPane(id);setActive(id);}});
  useEffect(()=>{ if(params.has("split")) panes.split("h","a","b");
    void Promise.all(ids.map(id=>attachAttentionDetector(id,""))).then(()=>Object.assign(window,{attentionQA:{
    prompt:(id:string)=>attentionOutput(id,"\x1b]777;notify;Claude Code;agent_needs_input\x07"),
    screen:(id:string,data:string)=>attentionOutput(id,data),
    submit:(id:string)=>attentionInput(id,"\r"),lock:setLocked,
    reattach:async(id:string)=>{await flushAgentAttention([id]);const before=getAgentAttentionSnapshot().find(t=>t.sessionId===id)?.requestId;forgetAttentionDetector(id);await attachAttentionDetector(id,"");return {before,after:getAgentAttentionSnapshot().find(t=>t.sessionId===id)?.requestId};},
    nativeFocus:async(focused:boolean,minimized=false)=>{nativeQA.focused=focused;nativeQA.minimized=minimized;await emit(focused?"tauri://focus":"tauri://blur",null);},
    expired:()=>emit("terminal://agent-attention-expired",null),
    nativeClick:async(id:string)=>{ const target=nativeTargets.get(id); if(target) await emit("terminal://agent-attention", {...target,clicked:true}); },
    close:(id:string)=>{forgetAttentionDetector(id);setIds(current=>current.filter(x=>x!==id));},errors,
  }})); },[]);
  return <main><ToastHost/>
    <WorkspaceTabStrip tabs={ids.filter(id=>!params.has("split")||id!=="b").map(id=>({id,kind:"local",icon:"terminalTool",title:titleFor(id),renameValue:titleFor(id),active:id===(layout?.tabSessionId??active),attention:(panes.findLayout(id)?paneSessionIds(panes.findLayout(id)):[id]).some(pane=>attention.pending.has(pane))}))} onSelect={tab=>setActive(tab.id)} onClose={()=>{}} onCloseMany={()=>{}} onDuplicate={()=>{}} onRename={()=>{}} />
    <div className="terminal-settings__group"><AgentAttentionSettings /></div><p role="status">当前终端 {active}{locked?"（已锁定）":""}</p>
    <output data-testid="navigation-state">{JSON.stringify({active,focused:layout?.focusedPaneId,cover,zoom,sftp:workspace.activeSftpId})}</output>
    <AgentAttentionNotices requestIds={attention.requestIds} notices={attention.notices} onOpen={target=>void attention.onOpen(target)}/>
  </main>;
}
createRoot(document.getElementById("root")!).render(<Harness/>);
