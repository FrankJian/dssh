import { useConfirmation } from "../ui/useConfirmation";
import { Icon } from "../ui/Icon";
import { useMcpServices, notifyMcpChange } from "./AiMcpDialog";
import "./assistantTools.css";
import { useState } from "react";
import type { McpService } from "../models/ai";
import { listMcpTools, saveMcpService, deleteMcpService } from "../services/aiService";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { AiRequestHeaders } from "./AiRequestHeaders";

const storageKey = "dssh.ai.mcp.endpoints.v1";
type Bookmark = { url: string; names: string[] };
function bookmarks(): Bookmark[] {
  try {
    return JSON.parse(localStorage.getItem(storageKey) ?? "[]").filter((b: Bookmark) =>
      typeof b.url === "string" && Array.isArray(b.names) && b.names.every(n => typeof n === "string"));
  } catch { return []; }
}
const blank = (): McpService => ({ id: "", revision: "", name: "", url: "", tools: [], headers: [] });

export function AiMcpSettings() {
  const { services, loading, error, retry } = useMcpServices();
  const [editing, setEditing] = useState<McpService>();
  return <section className="ai-local-settings ai-mcp-settings" aria-label="MCP 服务管理">
    <header className="settings-section__head ai-settings__heading">
      <h3>MCP 服务</h3>
      <Button onClick={() => setEditing(blank())}><Icon name="plus" height="16" width="16" />添加 MCP 服务</Button>
    </header>
    {error && <p className="ai-provider__error" role="alert">{error} <Button onClick={retry}>重试</Button></p>}
    {loading && <span role="status">正在加载…</span>}
    {services.map(service => <div className="ai-local-settings__row" key={service.id}>
      <div><strong>{service.name}</strong>
        <span className="ai-local-settings__state" title={service.url}>{service.args ? "stdio" : "HTTP"} · {service.tools.length} 个工具 · {service.url}</span>
      </div>
      <Button onClick={() => setEditing(service)}>编辑</Button>
    </div>)}
    {editing && <Editor initial={editing} onClose={() => setEditing(undefined)} />}
  </section>;
}

function Editor({initial,onClose}:{initial:McpService;onClose:()=>void}) {
  const [saved,setSaved] = useState(bookmarks);
  const { requestConfirmation, confirmationDialog } = useConfirmation();
  const [form,setForm] = useState(initial);
  const [args, setArgs] = useState(form.args?.join("\n") ?? "");
  const [names, setNames] = useState(form.tools);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const local = !!form.args;
  const count = form.tools.length;
  const selection = { ...form, url: form.url.trim(), args: local ? args.split(/\r?\n/).filter(Boolean) : undefined };
  function reset(next: McpService) {
    setForm({...next,id:initial.id,revision:initial.revision,name:form.name}); setNames(next.tools); setError("");
  }
  async function submit(remove = false) {
    if (remove && !await requestConfirmation({title:"删除 MCP 服务？",message:"将移除“"+initial.name+"”和保存的请求头，所有会话将停用此服务。",destructive:true,confirmLabel:"删除"})) return;
    setBusy(true);
    setError("");
    try {
      let changedId = initial.id;
      if (remove) await deleteMcpService({id:initial.id,revision:initial.revision});
      else {
        const result = await saveMcpService(selection);
        changedId = result.id;
        if (!local && saved.some(b=>b.url===selection.url)) {
          try { localStorage.setItem(storageKey,JSON.stringify(saved.filter(b=>b.url!==selection.url))); } catch { /* Keep legacy bookmarks. */ }
        }
      }
      notifyMcpChange(changedId);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "MCP 配置操作失败。");
    } finally { setBusy(false); }
  }
  async function detect() {
    setBusy(true); setError("");
    try {
      const tools = await listMcpTools(selection);
      setNames(tools);
      setForm({ ...form, tools: form.tools.filter(name => tools.includes(name)) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法读取 MCP 工具。");
    } finally { setBusy(false); }
  }
  return <Dialog title={initial.id ? "编辑 MCP 服务" : "添加 MCP 服务"} busy={busy} onClose={onClose} initialFocusSelector=".field input" footer={<>
    {initial.id && <Button disabled={busy} variant="danger" onClick={()=>void submit(true)}>删除服务</Button>}
    <Button disabled={busy} onClick={onClose}>取消</Button>
    <Button variant="primary" disabled={busy || !form.tools.length || !form.name.trim()} onClick={()=>void submit()}>保存服务</Button>
  </>}>
    <fieldset className="ai-mcp-form" disabled={busy}>
      <label className="field">服务名称
        <input value={form.name} maxLength={64} placeholder="例如，监控平台" onChange={e=>setForm({...form,name:e.target.value})}/>
      </label>
      <SegmentedControl label="MCP 传输方式" value={local ? "stdio" : "http"}
        options={[{label:"Streamable HTTP",value:"http"},{label:"本地 stdio",value:"stdio"}]}
        onChange={mode => {reset(mode === "stdio" ? {...blank(),args:[]} : blank());setArgs("");}}/>
      {!initial.id && !local && saved.length > 0 && <details><summary>从旧版常用地址填入</summary>
        {saved.map(b => <div key={b.url} className="ai-mcp-tabs">
          <Button onClick={() => reset({...blank(),url:b.url,headers:b.names.map(name => ({name,id:crypto.randomUUID(),value:"",hasValue:false}))})}>{b.url}</Button>
          <Button variant="ghost" onClick={() => {const rest=saved.filter(s=>s!==b);try{localStorage.setItem(storageKey,JSON.stringify(rest));setSaved(rest);}catch{setError("无法移除旧地址。");}}}>移除</Button>
        </div>)}
      </details>}
      <label className="field">{local ? "程序绝对路径" : "服务地址"}
        <input value={form.url} type={local?"text":"url"} placeholder={local ? "可执行文件路径" : "HTTP 或 HTTPS 地址"}
          onChange={event => reset({...blank(),url:event.target.value,args:form.args})} />
      </label>
      {!local && /^http:/i.test(selection.url) && (
        <span className="settings-field__hint" role="status">HTTP 会明文传输请求头和工具数据，请仅在可信网络中使用。</span>
      )}
      {local ? <label className="field">参数 · 每行一项，请勿填写凭据
        <textarea rows={3} value={args} onChange={e => {setArgs(e.target.value);reset({...form,tools:[]});}}/>
        检测会以当前用户身份运行此程序，请仅使用可信程序。
      </label> : <AiRequestHeaders headers={form.headers} hint="值加密保存在本机，留空沿用已保存的值。修改地址后需重新填写。"
        onChange={headers => reset({...form,headers:headers.map(h => h.hasValue && !initial.headers.some(old=>old.id===h.id && old.name.toLowerCase()===h.name.toLowerCase()) ? {...h,hasValue:false,value:h.value??""} : h),tools:[]})}/>}
      <div className="ai-mcp-detect">
        <span>{names.length ? "选择可供助手调用的工具" : "检测后选择工具"}</span>
        <Button disabled={!selection.url || busy} onClick={() => void detect()}>{busy ? "检测中…" : local ? "启动并检测工具" : "检测工具"}</Button>
      </div>
    </fieldset>
    {error && <p role="alert" className="ai-provider__error">{error}</p>}
    {names.length > 0 && <div className="ai-mcp-tools" role="group" aria-label="可用工具">
      <span>已选择 {count} / 16</span>
      {names.map(name => <label key={name}>
        <input type="checkbox" checked={form.tools.includes(name)} disabled={busy || (count >= 16 && !form.tools.includes(name))}
          onChange={event => setForm({...form,tools:event.target.checked ? [...form.tools, name] : form.tools.filter(value => value !== name)})} />
        {name}
      </label>)}
    </div>}
    {confirmationDialog}
  </Dialog>;
}
