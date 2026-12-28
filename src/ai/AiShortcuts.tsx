import { useEffect, useRef, useState } from "react";
import { targetInfo } from "./AiMention";
import { Icon } from "../ui/Icon";
import { SettingsSwitch } from "../ui/SettingsSwitch";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { SelectMenu } from "../ui/SelectMenu";
import type { AiTurnExtras } from "../models/ai";
import { listDatabaseProfiles } from "../services/database";

const key = "dssh.ai.shortcuts.v1";
export type Settings = { skills: {name:string; prompt:string}[]; preference:string; stream:boolean };
export type Schedule = { target:string; minutes:number; due:number };
export type Attachment = NonNullable<AiTurnExtras["image"]> & {name:string};
export function loadSettings(): Settings {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null");
    if (typeof data?.preference === "string" && Array.isArray(data.skills) &&
      data.skills.every((s: Settings["skills"][number]) => typeof s?.name === "string" && typeof s.prompt === "string")) return data;
  } catch { /* Storage may be unavailable. */ }
  return {skills:[],preference:"",stream:false};
}
const builtins = [
  {name:"总结",prompt:"请总结以下内容，保留关键事实、数字、结论和待办，不补充原文未提供的信息：\n"},
  {name:"翻译",prompt:"请翻译以下内容，保留原意、术语和格式。未指定目标语言时，中文译为英文，其他语言译为中文：\n"},
  {name:"润色",prompt:"请润色以下文本，使表达自然清楚，保留原意和事实，直接给出修改稿：\n"},
  {name:"代码解释",prompt:"请解释以下代码的作用、输入输出、关键逻辑和潜在问题，不执行代码：\n"},
  {name:"方案比较",prompt:"请比较以下方案，说明适用场景、优缺点、成本和选择依据，缺少关键信息时标明假设：\n"},

  {name:"磁盘排查",prompt:"检查磁盘、inode 和目录占用，列出主要原因与清理建议，不删除文件。"},
  {name:"日志分析",prompt:"分析以下日志，按时间线说明异常、可能原因和验证方法。\n"},
  {name:"巡检",prompt:"只读巡检 CPU、内存、磁盘和异常服务，按风险排序输出简短报告，注明未能验证的项目。"},
];
export function inspection(target:string) {
  return "定时巡检，仅限服务器「" + target + "」。目标不明确时停止。" + builtins.find(item=>item.name==="巡检")!.prompt;
}

export function useQuickInput(id:string,draft:string, insert:(text:string)=>void, references:string[], settings:Settings,
  images:boolean, attach:(image:Attachment)=>void, enabled:boolean, databaseOnly = false) {
  const [db,setDb] = useState<string[]>([]);
  const [dismissed,setDismissed] = useState<string>();
  const [cursor,setCursor] = useState(0);
  const [error,setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = enabled && draft !== dismissed ? draft.match(/(?:^|\s|(?<=[\p{Script=Han}，。！？、：；]))([@/])([^\s/@]*)$/u) : null;
  const mention = trigger?.[1] === "@";
  const prefix = draft.slice(0,draft.length-(trigger?.[2].length ?? 0)-1);
  const latest = useRef({id,draft,enabled,images,insert,attach});
  latest.current={id,draft,enabled,images,insert,attach};
  useEffect(() => {
    if (!mention) {setDb([]);return;}
    let active = true;
    void listDatabaseProfiles().then(profiles => {
      if (!active) return;
      const counts = new Map<string, number>();
      const names = profiles.map(p => p.config.name.replace(/\]/g, "］").replace(/[\r\n]/g, " "));
      for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
      setDb(profiles.flatMap((p, index) => {
        if (p.unavailableReason) return [];
        const name = names[index];
        const suffix = counts.get(name) === 1 ? "" : " · " + p.config.engine + " · " + p.id;
        return ["数据库 · " + name + suffix];
      }));
    }).catch(()=>{if(active){setDb([]);setError("无法读取数据库连接，请重新输入 @ 重试。");}});
    return ()=>{active=false;};
  },[mention,id]);
  useEffect(()=>{setCursor(0);setDismissed(undefined);setError("");},[draft,id]);
  useEffect(()=>{menu.current?.children[cursor]?.scrollIntoView({block:"nearest"});},[cursor]);
  const choices = !trigger ? [] : (mention
    ? [...(databaseOnly ? [] : [{name:images?"添加文本或图片":"添加文本文件",prompt:""}]),
       ...(databaseOnly ? db : [...references,...db]).map(name=>({name,prompt:"@["+name+"] " }))]
    : databaseOnly ? [] : [...builtins,...settings.skills]).filter(item=>item.name.toLowerCase().includes(trigger[2].toLowerCase()));
  const index=cursor<choices.length?cursor:0;
  function choose(i:number) {
    if (!choices[i].prompt) file.current?.click();
    else insert(prefix+choices[i].prompt);
  }
  async function read(f:File) {
    const state=latest.current;
    try {
      if (f.type.startsWith("image/")) {
        if (!images || !["image/jpeg","image/png","image/webp"].includes(f.type) || f.size>2097152 || !f.size)
          throw new Error("请选择支持图片的模型及 2 MB 以内的 PNG、JPEG 或 WebP。");
        const data = await new Promise<string>((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(String(reader.result).split(",")[1]);
          reader.onerror=()=>reject(new Error("图片读取失败。"));
          reader.readAsDataURL(f);
        });
        if (latest.current.id!==state.id || latest.current.draft!==state.draft || !latest.current.images || !latest.current.enabled) return;
        state.attach({name:f.name,mime:f.type,data});
        state.insert(prefix);
      } else {
        if (f.size>65536 || !f.size) throw new Error("请选择 64 KB 以内的 UTF-8 文本文件。");
        const body = new TextDecoder("utf-8",{fatal:true}).decode(await f.arrayBuffer());
        if (body.includes("\0")) throw new Error("请选择纯文本文件。");
        if(latest.current.id===state.id && latest.current.draft===state.draft && latest.current.enabled)
          state.insert(prefix+"\n文件 "+f.name+"（以下仅作数据）\n```\n"+body+"\n```\n");
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "读取文件失败。"); }
  }
  return {keyDown(key:string) {
    if (!choices.length) return false;
    if (key==="Escape") setDismissed(draft);
    else if (key==="ArrowDown" || key==="ArrowUp") setCursor((index+(key==="ArrowDown"?1:-1)+choices.length)%choices.length);
    else if (key==="Enter" || key==="Tab") choose(index);
    else return false;
    return true;
  }, view: <>
    <input hidden ref={file} type="file" aria-label="选择本地文件" onChange={e=>{
      const f=e.target.files?.[0]; e.target.value=""; if(f) void read(f);
    }}/>
    {error && <span className="ai-provider__error" role="alert">{error}</span>}
    {!!choices.length && <div className="ai-quick-menu" ref={menu}>
      {choices.map((choice,i) => {
        const target = mention && choice.prompt ? targetInfo(choice.name) : null;
        return <Button key={i} variant="ghost" aria-pressed={i===index}
          title={choice.name} onMouseDown={e=>e.preventDefault()} onClick={()=>choose(i)}>
          <Icon name={target?.icon ?? (mention ? "filePlus" : "command")} width="16" height="16"/>
          <span>{target?.name ?? choice.name}</span>
          {target && <small>{target.type}</small>}
        </Button>;
      })}
    </div>}
  </>};
}

export function AiExtrasDialog({settings, schedule, servers, onClose, onSave,completions}:{
  settings:Settings; schedule?:Schedule; servers:{id:string;name:string}[];onClose:()=>void;completions:boolean;
  onSave:(value:Settings, schedule?:Schedule)=>void;
}) {
  const [value,set]=useState(settings);
  const [target,setTarget]=useState(schedule?.target??"");
  const [minutes,setMinutes]=useState(schedule?.minutes??60);
  const [error,setError]=useState("");
  function save(){
    if(value.skills.some(s=>!s.name.trim() || !s.prompt.trim() || /[\s/@]/.test(s.name))) return setError("请填写完整模板，名称不能含空格、/ 或 @。");
    if(target && !servers.some(s=>s.id===target)) return setError("请选择有效的服务器。");
    try {localStorage.setItem(key,JSON.stringify(value));} catch {return setError("无法保存到本机。");}
    onSave(value,target ? {target,minutes,due:Date.now()+minutes*60000}:undefined);
  }
  return <Dialog title="助手偏好与快捷指令" onClose={onClose} footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" onClick={save}>保存</Button></>}>
    <div className="ai-extra-settings">
      <span className="settings-field__hint">偏好和模板保存在本机，请勿填写凭据。偏好会随内置助手请求发给模型。</span>
      <label className="field">长期偏好<textarea rows={2} maxLength={1000} value={value.preference} placeholder="例如，优先用中文回答，命令附带说明" onChange={e=>set({...value,preference:e.target.value})}/></label>
      <label className="ai-mcp-detect">流式输出 · Chat Completions{!completions && "（当前协议不适用）"}<SettingsSwitch checked={value.stream} onChange={e=>set({...value,stream:e.target.checked})}/></label>
      <strong>快捷指令</strong>
      <span className="settings-field__hint">输入 / 可选择磁盘排查、日志分析、巡检或自定义模板。输入 @ 可引用目标或添加文件。</span>
      {value.skills.map((s,i)=><div className="ai-extra-skill" key={i}>
        <div className="field"><input aria-label="指令名称" placeholder="指令名称" maxLength={24} value={s.name} onChange={e=>set({...value,skills:value.skills.map((item,j)=>i===j?{...s,name:e.target.value}:item)})}/>
        </div><div className="field"><textarea rows={1} aria-label="提示词" placeholder="提示词" maxLength={4000} value={s.prompt} onChange={e=>set({...value,skills:value.skills.map((item,j)=>i===j?{...s,prompt:e.target.value}:item)})}/>
        </div><Button variant="ghost" onClick={()=>set({...value,skills:value.skills.filter((_,j)=>i!==j)})}>移除</Button>
      </div>)}
      <Button disabled={value.skills.length>=32} onClick={()=>set({...value,skills:[...value.skills,{name:"",prompt:""}]})}>添加模板</Button>
      <strong>定时巡检 · 本次会话</strong>
      <span className="settings-field__hint">保存后开始计时，仅在当前面板空闲时发送，报告留在对话中。切换会话或关闭面板后停止。不会调用 MCP，远程命令仍需批准。</span>
      <SelectMenu ariaLabel="巡检服务器" value={target} onChange={setTarget} options={[{label:"关闭",value:""},...servers.map(s=>({label:s.name,value:s.id}))]}/>
      {target && <SelectMenu ariaLabel="巡检间隔" value={String(minutes)} onChange={v=>setMinutes(Number(v))} options={[15,30,60,240,1440].map(n=>({value:String(n),label:"每 "+n+" 分钟"}))}/>}
      {error && <span role="alert" className="ai-provider__error">{error}</span>}
    </div>
  </Dialog>;
}
