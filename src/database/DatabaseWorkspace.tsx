import {prepareDatabaseWindowClose,type DatabaseWindowClosePlan} from './windowClose';
import { useCallback, useEffect, useMemo, useRef, useState, useImperativeHandle, type Ref, type CSSProperties } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DatabaseEngineInfo, DatabaseProfile, DatabaseSession, DatabaseSpace } from "../models/database";
import * as api from "../services/database";
import { listSshProfiles } from "../services/sshProfileService";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { SelectMenu } from "../ui/SelectMenu";
import { WorkspaceToolbar } from "../ui/WorkspaceToolbar";
import { useConfirmation } from "../ui/useConfirmation";
import { DatabaseProfileEditor } from "./DatabaseProfileEditor";
import {emptyDatabaseLayout,readDatabaseLayout,writeDatabaseLayout,rememberDatabaseEditorRatio,databaseEditorRatio} from "./layoutPreferences";
import "./database.css";
import {databaseWorkspaceTabs,databaseSessionId,type DatabaseWorkspaceHandle} from "./workspaceBridge";
import type {WorkspaceTabItem} from "../app/WorkspaceTabStrip";
import type {DatabaseQueryPaneHandle} from "./DatabaseQueryPane";
import { DatabaseQueryPane } from "./DatabaseQueryPane";

import {DatabaseCapabilitiesDialog} from "./DatabaseCapabilitiesDialog";
import {databaseEngineAvailable,databaseEngineLabel} from "./engineInfo";

const environmentLabels = { local: "LOCAL", development: "DEV", staging: "STAGING", production: "PROD" };
const message = (error: unknown) => error instanceof Error ? error.message : "数据库操作失败。";

export function DatabaseWorkspace({ active, sidebarVisible, layoutScope="main",ref,onTabsChange }: {ref?:Ref<DatabaseWorkspaceHandle>;onTabsChange?:(tabs:WorkspaceTabItem[])=>void; active: boolean; sidebarVisible: boolean;layoutScope?:string }) {
  const [layout,setLayout]=useState(()=>{try{return readDatabaseLayout(localStorage,layoutScope);}catch{return {layout:emptyDatabaseLayout(),error:"数据库布局无法读取，已使用默认布局。"};}});
  const layoutRef=useRef(layout.layout);
  function saveLayout(next:typeof layout.layout){layoutRef.current=next;let error="";try{writeDatabaseLayout(localStorage,layoutScope,next);}catch(reason){error=message(reason);}setLayout({layout:next,error});}
  function selectSpace(id:string){setSelectedSpace(id);saveLayout({...layoutRef.current,spaceId:id});}
  const [engineInfos,setEngineInfos]=useState<DatabaseEngineInfo[]>([]);
  const [titles,setTitles]=useState<Record<string,string>>({});
  const [running,setRunning]=useState<Record<string,boolean>>({});
  const [initialSql,setInitialSql]=useState<Record<string,string>>({});
  const cloneSequence=useRef(0);const cloneSql=useRef<string|null>(null);const panes=useRef(new Map<string,DatabaseQueryPaneHandle>());
  const onRunning=useCallback((id:string,value:boolean)=>setRunning(current=>current[id]===value?current:{...current,[id]:value}),[]);
  const [showCapabilities,setShowCapabilities]=useState(false);
  const [selectedSession, setSelectedSession] = useState("");
  const [paletteRequest,setPaletteRequest]=useState<{kind:"object"|"saved"|"history";id:string;schema:string|null;table:string;nonce:number}|null>(null);
  const paletteRequestSequence=useRef(0);
  const [drafts, setDrafts] = useState<Set<string>>(() => new Set());
  const draftsRef=useRef(new Set<string>());
  const onDirty = useCallback((id: string, dirty: boolean) => {const next=new Set(draftsRef.current);if(dirty)next.add(id);else next.delete(id);draftsRef.current=next;setDrafts(next);}, []);
  const [profiles, setProfiles] = useState<DatabaseProfile[]>([]);
  const [spaces, setSpaces] = useState<DatabaseSpace[]>([]);
  const [ssh, setSsh] = useState<{ id: string; name: string; host: string }[]>([]);
  const [sessions, setSessions] = useState<DatabaseSession[]>([]);
  const tabsChanged=useRef(onTabsChange);tabsChanged.current=onTabsChange;
  useEffect(()=>{tabsChanged.current?.(databaseWorkspaceTabs(sessions,profiles,titles,drafts,running,selectedSession,active));},[sessions,profiles,titles,drafts,running,selectedSession,active]);
  const closePreparation=useRef<DatabaseWindowClosePlan|null>(null);const closeEpoch=useRef(0);
  const latest=useRef({sessions,profiles,selectedSession});
  latest.current={sessions,profiles,selectedSession};
  useImperativeHandle(ref,()=>({
    prepareWindowClose,
    cancelWindowClose:()=>{closeEpoch.current++;closePreparation.current?.cancel();cancelConfirmation();},
    select:id=>{const sessionId=databaseSessionId(id);if(latest.current.sessions.some(session=>session.id===sessionId))setSelectedSession(sessionId!);},
    rename:(id,title)=>{const sessionId=databaseSessionId(id);const value=title.trim();if(!sessionId||!latest.current.sessions.some(session=>session.id===sessionId))return;if(!value||new TextEncoder().encode(value).byteLength>256||/[\x00-\x1f\x7f]/.test(value)){setError("SQL 标签名称无效，原名称保留。");return;}setTitles(current=>({...current,[sessionId]:value}));},
    close:async id=>{const session=latest.current.sessions.find(session=>session.id===databaseSessionId(id));if(session)await disconnect(session);},
    duplicate:id=>{const session=latest.current.sessions.find(session=>session.id===databaseSessionId(id));const profile=latest.current.profiles.find(profile=>profile.id===session?.profileId);if(!session||!profile||operationBusy.current)return;try{const source=panes.current.get(session.id);if(!source)throw new Error("SQL 页面尚未准备好，请稍后重试。");cloneSql.current=source.getSql();if(profile.hasPassword||profile.config.target.kind==="file")void connect(profile,null);else {setPassword("");setPasswordTarget(profile);}}catch(reason){setError(message(reason));}},
    openProfile:async id=>{const profile=latest.current.profiles.find(item=>item.id===id);if(!profile||operationBusy.current)return;cloneSql.current=null;if(profile.config.target.kind==="file"||profile.hasPassword)await connect(profile,null);else{setPassword("");setPasswordTarget(profile);}},
    editProfile:async id=>{const profile=latest.current.profiles.find(item=>item.id===id);if(profile)setEditor({profile});},
    reload:()=>{void reload();},
    beginDetach:id=>{const sessionId=databaseSessionId(id);if(sessionId)panes.current.get(sessionId)?.freeze();},
    abortDetach:id=>{const sessionId=databaseSessionId(id);if(sessionId)panes.current.get(sessionId)?.thaw();},
    forget:id=>{const sessionId=databaseSessionId(id);if(!sessionId)return;panes.current.get(sessionId)?.detach();setSessions(current=>current.filter(item=>item.id!==sessionId));setSelectedSession(current=>current===sessionId?'':current);onDirty(sessionId,false);setTitles(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==sessionId)));setInitialSql(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==sessionId)));setRunning(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==sessionId)));},
    editSession:sessionId=>{const profileId=latest.current.sessions.find(item=>item.id===sessionId)?.profileId;const profile=latest.current.profiles.find(item=>item.id===profileId);if(profile)setEditor({profile});},
    paletteAction:action=>{const selected=latest.current.selectedSession;const pane=selected?panes.current.get(selected):undefined;pane?.run(action);},
    openPaletteItem:async(kind,id,source)=>{
      if(operationBusy.current)return;
      const session=source?.sessionId
        ? latest.current.sessions.find(item=>item.id===source.sessionId)
        : latest.current.sessions.find(item=>item.id===latest.current.selectedSession);
      if(session){
        setSelectedSession(session.id);
        setPaletteRequest({kind,id,schema:source?.schema??null,table:source?.table??id,nonce:++paletteRequestSequence.current});
        return;
      }
      setNotice("请先选择一个 SQL 会话，再打开收藏或历史。");
    },
  }));
  const [selectedSpace, setSelectedSpace] = useState(layout.layout.spaceId);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [needsCleanup,setNeedsCleanup]=useState(false);
  const [busy, setBusy] = useState(false);
  const operationBusy=useRef(false);
  const [editor, setEditor] = useState<{ profile: DatabaseProfile | null; copy?: boolean } | null>(null);
  const [spaceEditor, setSpaceEditor] = useState<DatabaseSpace | null>(null);
  const [spacePosition,setSpacePosition]=useState(0);
  const [spaceError,setSpaceError]=useState("");
  const [passwordTarget, setPasswordTarget] = useState<DatabaseProfile | null>(null);
  const [password, setPassword] = useState("");
  const { requestConfirmation, confirmationDialog, cancelConfirmation } = useConfirmation();
  const mounted = useRef(true);
  const generation = useRef(0);
  const scroll = useRef<HTMLDivElement>(null);
  const [compact,setCompact]=useState(false);
  useEffect(()=> {const element=scroll.current;if(!element)return;const observer=new ResizeObserver(()=>setCompact(element.clientWidth<700));observer.observe(element);return ()=>observer.disconnect();},[]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  const reload = useCallback(async () => {
    const version = ++generation.current;
    try {
      const [profiles, spaces, sessions, ssh, infos] = await Promise.all([api.listDatabaseProfiles(), api.listDatabaseSpaces(), api.listDatabaseSessions(), listSshProfiles(),api.listDatabaseCapabilities()]);
      if (!mounted.current || version !== generation.current) return;
      const live = new Set(sessions.map(session => session.id));
      const runnable = new Set(sessions.filter(session => session.status !== "invalidated" && session.status !== "closed").map(session => session.id));
      setEngineInfos(infos);setProfiles(profiles); setSpaces(spaces); setSessions(sessions); setSsh(ssh.filter(p => !p.id.startsWith("jms:")));
      // A resume-invalidated session cannot have a running query. Drop local
      // busy flags so tabs expose reconnect instead of a stale spinner.
      setRunning(current => Object.fromEntries(Object.entries(current).filter(([id, running]) => running && runnable.has(id))));
      setSelectedSession(current => current && !live.has(current) ? "" : current);
    } catch (error) { if (mounted.current && version === generation.current) setError(message(error)); }
  }, []);
  useEffect(() => { if (active) void reload(); return () => { generation.current++; }; }, [active, reload]);
  useEffect(() => {
    if (!active) return;
    const refresh = () => { if (document.visibilityState === "visible") void reload(); };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, [active, reload]);
  const space = spaces.find(s => s.id === selectedSpace);
  const needle = search.trim().toLocaleLowerCase();
  const members = useMemo(() => space ? new Set(space.profileIds) : null, [space]);
  const filtered = useMemo(() => profiles.filter(p => (!members || members.has(p.id)) && `${p.config.name} ${p.config.engine} ${p.config.target.kind === "network" ? p.config.target.host : p.config.target.path}`.toLocaleLowerCase().includes(needle)), [profiles, members, needle]);
  const rows = useVirtualizer({ count: filtered.length, getScrollElement: () => scroll.current, estimateSize: () => compact ? 108 : 78, overscan: 5, getItemKey: i => filtered[i].id });
  useEffect(()=>{rows.measure();},[compact,rows]);
  async function act(operation: () => Promise<unknown>) {
    if (operationBusy.current) return;
    operationBusy.current=true;setBusy(true); setError(""); setNotice(""); setNeedsCleanup(false);
    try { await operation(); if (mounted.current) await reload(); }
    catch (error) { if (mounted.current) setError(message(error)); }
    finally {operationBusy.current=false; if (mounted.current) setBusy(false); }
  }
  async function connect(profile: DatabaseProfile, temporaryPassword: string | null) {
    const copiedSql=cloneSql.current;
    await act(async () => { const session = await api.openDatabaseSession({ profileId: profile.id, expectedRevision: profile.revision, password: temporaryPassword }); if (mounted.current) {if(copiedSql!==null){const sql=copiedSql;const copiedTitle=`${profile.config.name} · 副本 ${++cloneSequence.current}`;setInitialSql(current=>({...current,[session.id]:sql}));setTitles(current=>({...current,[session.id]:copiedTitle}));}setSelectedSession(session.id);}cloneSql.current=null; setPassword(""); setPasswordTarget(null); });
  }
  async function prepareWindowClose():Promise<DatabaseWindowClosePlan|null> {
    if(operationBusy.current||editor||spaceEditor||passwordTarget)throw new Error("数据库操作尚未完成，请先完成或取消后关闭窗口。");
    const token=++closeEpoch.current;operationBusy.current=true;setBusy(true);setError("");
    const release=()=>{operationBusy.current=false;setBusy(false);closePreparation.current=null;};
    try {
      const prepared=await prepareDatabaseWindowClose({
        list:api.listDatabaseSessions,panes:()=>panes.current,allowed:()=>mounted.current&&closeEpoch.current===token,
        confirm:async(session,transaction)=>{
          const unknown=session.status==="invalidated"||session.status==="closed";
          if(!transaction&&!unknown&&!draftsRef.current.has(session.id))return true;
          setSelectedSession(session.id);
          const title=titles[session.id]??profiles.find(p=>p.id===session.profileId)?.config.name??"SQL";
          return requestConfirmation({title:transaction?"回滚并关闭数据库窗口":"关闭数据库窗口",message:`关闭“${title}”？${transaction?"未结束事务将回滚后关闭；无法确认回滚时会隔离连接，不能认定操作已撤销。":unknown?"连接已失效，关闭不能证明操作已回滚。":""}${draftsRef.current.has(session.id)?"未保存 SQL 草稿将丢失。":""}`,confirmLabel:transaction?"回滚并关闭":"关闭会话",destructive:true});
        },
        close:async(session,transaction)=>{
          const target={sessionId:session.id,sessionGeneration:session.generation};
          if(transaction){const result=await api.rollbackAndCloseDatabaseSession(target);if(!result.rollbackConfirmed)throw new Error("数据库会话已隔离关闭，但回滚结果未知；窗口保留，请检查数据库状态。");if(result.auditIncomplete)throw new Error("回滚已确认并关闭，但本机操作记录不完整。窗口保留，请检查后重试。");}
          else await api.closeDatabaseSession(target);
        },
      });
      if(!prepared){release();return null;}
      let cancelled=false;
      const plan:DatabaseWindowClosePlan={valid:prepared.valid,cancel:()=>{if(cancelled)return;cancelled=true;prepared.cancel();release();},commit:async()=>{try{await prepared.commit();}finally{await reload();}}};
      closePreparation.current=plan;return plan;
    }catch(reason){release();setError(message(reason));throw reason;}
  }
  async function remove(profile: DatabaseProfile) {
    if (!await requestConfirmation({ title: "删除数据库连接", message: `删除“${profile.config.name}”的配置、空间引用和关联收藏，并关闭使用该配置的数据库会话？`, confirmLabel: "删除", destructive: true })) return;
    await act(async () => { if (await api.deleteDatabaseProfile(profile.id, profile.revision)) {setNotice("配置已删除，部分系统凭据待清理。可重试清理。");setNeedsCleanup(true);} });
  }
  async function disconnect(session: DatabaseSession) {
    if(operationBusy.current)return;
    const target={sessionId:session.id,sessionGeneration:session.generation};
    const pane=panes.current.get(session.id);const revision=pane?.revision();
    const title=titles[session.id]??profiles.find(profile=>profile.id===session.profileId)?.config.name??"SQL";
    let current:DatabaseSession;
    try{current=await api.getDatabaseSession(target);}catch(error){setError(message(error));return;}
    if(current.status==="running"||current.status==="cancelling"){setError("数据库会话仍在处理当前任务。请先取消运行中的查询，或等待清理完成后再关闭。");return;}
    const transaction=current.transactionState!=="idle" && current.status!=="invalidated" && current.status!=="closed";
    const disconnected=current.status==="invalidated" || current.status==="closed";
    if(transaction) {
      if(!await requestConfirmation({title:"回滚并关闭数据库会话",message:`关闭“${title}”？当前事务尚未结束。回滚确认后关闭会话；若无法确认，会隔离并关闭连接，不能据此认定操作已撤销。${draftsRef.current.has(session.id)?"未保存 SQL 草稿也会丢失。":""}`,confirmLabel:"回滚并关闭",destructive:true}))return;
    }else if(disconnected || draftsRef.current.has(session.id)) {
      if(!await requestConfirmation({title:"关闭 SQL 会话",message:`关闭“${title}”？${disconnected?"连接已失效，事务或执行结果可能未知；关闭页面不会证明已回滚。":""}${draftsRef.current.has(session.id)?"未保存的 SQL 草稿将丢失。":""}`,confirmLabel:"关闭会话",destructive:true}))return;
    }
    if(pane?.revision()!==revision){setError("SQL 已变化，请重新确认关闭；当前草稿保留。");return;}
    pane?.freeze();
    try {await act(async()=>{
      if(transaction){const result=await api.rollbackAndCloseDatabaseSession(target);if(!result.rollbackConfirmed)setNotice("会话已隔离关闭，回滚结果未知；请检查数据库状态。");else if(result.auditIncomplete)setNotice("回滚已确认并关闭，但本机操作记录不完整。");}
      else await api.closeDatabaseSession(target);
      if(selectedSession===session.id)setSelectedSession("");onDirty(session.id,false);
      setTitles(current=>Object.fromEntries(Object.entries(current).filter(([id])=>id!==session.id)));setInitialSql(current=>Object.fromEntries(Object.entries(current).filter(([id])=>id!==session.id)));setRunning(current=>Object.fromEntries(Object.entries(current).filter(([id])=>id!==session.id)));
    });}finally{pane?.thaw();}
  }
  function newSpace() {setSpacePosition(spaces.length);setSpaceError("");setSpaceEditor({ id: crypto.randomUUID(), name: "", color: "#84c6ae", icon: "database", profileIds: [] }); }
  function editSpace(space:DatabaseSpace) {setSpacePosition(Math.max(0,spaces.findIndex(item=>item.id===space.id)));setSpaceError("");setSpaceEditor(structuredClone(space));}
  async function removeSpace(space:DatabaseSpace) {
    const runningSql=sessions.some(session=>running[session.id]);
    const draftsAtRisk=drafts.size>0;
    if(!await requestConfirmation({title:"删除数据库空间",message:`删除“${space.name}”的空间与收藏？数据库连接、凭据及已打开 SQL 会话保留。${runningSql?"当前仍有运行中的数据库任务；删除空间不取消任务。":""}${draftsAtRisk?"未保存的 SQL 草稿仍保留在已打开标签中，删除空间不会清除草稿。":""}`,destructive:true,confirmLabel:"删除"}))return;
    await act(async()=>{await api.deleteDatabaseSpace(space.id);if(mounted.current&&selectedSpace===space.id)selectSpace("");});
  }
  return <section className="database-workspace" hidden={!active} aria-label="数据库工作区">
    <WorkspaceToolbar label="数据库" identity={<><Icon name="database" /><strong>{space?.name ?? "数据库连接"}</strong><span className="database-muted">{filtered.length}</span></>}>
      {onTabsChange&&selectedSession?<Button variant="ghost" onClick={()=>setSelectedSession("")}>连接管理</Button>:null}<Button variant="ghost" disabled={!engineInfos.length} onClick={()=>setShowCapabilities(true)}>引擎能力</Button><Button variant="ghost" disabled={busy} onClick={() => void reload()}>刷新</Button><Button variant="primary" disabled={busy} onClick={() => setEditor({ profile: null })}>新建连接</Button>
    </WorkspaceToolbar>
    {layout.error?<p className="database-warning" role="status">{layout.error}</p>:null}
    {error?<p className="database-error" role="alert">{error}</p>:null}
    {sessions.length&&!onTabsChange ? <nav className="database-query-tabs" aria-label="数据库会话选择"><Button variant="ghost" aria-pressed={!selectedSession} onClick={() => setSelectedSession("")}>连接管理</Button>{sessions.map(session => <Button key={session.id} variant="ghost" aria-pressed={selectedSession === session.id} onClick={() => setSelectedSession(session.id)}>{profiles.find(p => p.id === session.profileId)?.config.name ?? "会话"}{drafts.has(session.id) ? " •" : ""}</Button>)}</nav> : null}
    <div className="database-library" hidden={sessions.some(session => session.id === selectedSession)}>
      {sidebarVisible ? <aside className="database-spaces" aria-label="数据库空间">
        <div className="database-spaces__heading"><strong>空间</strong><Button variant="ghost" disabled={busy} onClick={newSpace} aria-label="新建数据库空间">+</Button></div>
        <button type="button" className={!space ? "is-selected" : ""} onClick={() => selectSpace("")}>全部连接</button>
        {spaces.map(s => <button type="button" key={s.id} className={s.id === space?.id ? "is-selected" : ""} onClick={() => selectSpace(s.id)}><span className="database-space-dot" style={{ "--database-space-color": /^#[\da-f]{6}$/i.test(s.color) ? s.color : "var(--accent)" } as CSSProperties} /><Icon name={s.icon === "star" ? "star" : s.icon === "folder" ? "folder" : "database"} width="14" height="14" /><span>{s.name}</span></button>)}
        {space ? <><Button variant="ghost" disabled={busy} onClick={() => editSpace(space)}>编辑空间</Button><Button variant="ghost" disabled={busy} onClick={() => void removeSpace(space)}>删除空间</Button></> : null}
      </aside> : null}
      <div className="database-library__main">
        <div className="database-library__search"><input type="search" aria-label="搜索数据库连接" placeholder="搜索连接…" value={search} onChange={e => setSearch(e.target.value)} /><SelectMenu className={sidebarVisible ? "database-mobile-space" : undefined} ariaLabel="当前数据库空间" value={space?.id ?? ""} onChange={selectSpace} options={[{ value: "", label: "全部连接" }, ...spaces.map(s => ({ value: s.id, label: s.name }))]} /><div className={`database-space-actions${sidebarVisible?" database-mobile-space-actions":""}`}><Button variant="ghost" aria-label="新建数据库空间" disabled={busy} onClick={newSpace}>新建空间</Button>{space?<><Button variant="ghost" disabled={busy} onClick={()=>editSpace(space)}>编辑空间</Button><Button variant="ghost" disabled={busy} onClick={()=>void removeSpace(space)}>删除空间</Button></>:null}</div></div>
        {notice ? <div role="status" className="database-notice">{notice}{needsCleanup?<Button variant="ghost" disabled={busy} onClick={() => void act(async () => { const pending = await api.retryDatabaseCredentialCleanup(); setNeedsCleanup(pending);setNotice(pending ? "部分凭据仍待清理，请稍后重试。" : "系统凭据清理完成。"); })}>重试清理</Button>:null}</div> : null}
        <div ref={scroll} className="database-profile-list" aria-label="数据库连接列表">
          {!filtered.length ? <div className="database-empty"><Icon name="database" width="28" height="28" /><h2>{search ? "没有匹配的连接" : "添加数据库连接"}</h2><Button onClick={() => setEditor({ profile: null })}>新建连接</Button></div> : <div style={{ height: rows.getTotalSize(), position: "relative" }}>{rows.getVirtualItems().map(row => {
            const profile = filtered[row.index]; const target = profile.config.target;
            return <div className={`database-profile-row${compact ? " is-compact" : ""}`} key={profile.id} style={{ position: "absolute", top: 0, left: 0, width: "100%", height: row.size, transform: `translateY(${row.start}px)` }}>
              <Icon name="database" /><div className="database-profile-row__identity"><strong>{profile.config.name}</strong><span>{target.kind === "network" ? `${target.username}@${target.host}:${target.port} / ${target.database}` : target.path}</span>{profile.unavailableReason ? <span className="database-warning">{profile.unavailableReason}</span> : null}</div>
              <span className="database-engine-label" title={databaseEngineLabel(profile.config.engine)}>{databaseEngineLabel(profile.config.engine)}</span><span className="database-environment">{profile.config.environment === "production" ? <Icon name="lock" width="12" height="12" /> : null}{environmentLabels[profile.config.environment]}</span>
              <div className="database-profile-row__actions"><Button variant="ghost" disabled={busy || !!profile.unavailableReason || !databaseEngineAvailable(profile.config,engineInfos)} onClick={() => {cloneSql.current=null;if(profile.config.target.kind==="file" || profile.hasPassword)void connect(profile,null);else{setPassword("");setPasswordTarget(profile);}}}>连接</Button><Button variant="ghost" disabled={busy} onClick={() => setEditor({ profile })}>编辑</Button><Button variant="ghost" disabled={busy} onClick={() => setEditor({ profile, copy: true })}>复制</Button><Button variant="ghost" disabled={busy} onClick={() => void remove(profile)}>删除</Button></div>
            </div>;
          })}</div>}
        </div>
    {sessions.length ? <section className="database-session-list" aria-label="数据库会话"><h3>当前窗口会话</h3>{sessions.map(session => <div key={session.id}><span>{profiles.find(p => p.id === session.profileId)?.config.name ?? "已失效连接"}</span><span>{session.status === "ready" ? "已连接" : session.status === "connecting" ? "连接中" : "连接已失效"}{session.productionLocked ? " · 生产锁定" : ""}{session.status === "invalidated" ? " · 请重新连接；事务或结果可能未知" : ""}</span><Button variant="ghost" onClick={() => setSelectedSession(session.id)}>SQL</Button><Button variant="ghost" disabled={busy} onClick={() => void disconnect(session)}>断开</Button></div>)}</section> : null}
      </div>
    </div>
    {sessions.map(session => <DatabaseQueryPane key={session.id} ref={handle=>{if(handle)panes.current.set(session.id,handle);else panes.current.delete(session.id);}} onRunning={onRunning} initialSql={initialSql[session.id]??""} session={session} profile={profiles.find(p => p.id === session.profileId)} active={active && selectedSession === session.id} openRequest={selectedSession===session.id?paletteRequest:null} onDirty={onDirty} spaces={spaces} spaceId={selectedSpace} editorRatio={databaseEditorRatio(layout.layout,session.profileId)} onEditorRatioChange={ratio=>saveLayout(rememberDatabaseEditorRatio(layoutRef.current,session.profileId,ratio))} />)}
    {active && editor ? <DatabaseProfileEditor key={`${editor.profile?.id ?? "new"}:${!!editor.copy}`} {...editor} engineInfos={engineInfos} sshProfiles={ssh} onClose={() => setEditor(null)} onSaved={(_, cleanupPending) => { setEditor(null); setNeedsCleanup(cleanupPending);setNotice(cleanupPending?"配置已保存，部分旧凭据待清理。可重试清理。":""); void reload(); }} /> : null}
    {active && passwordTarget ? <Dialog title={`连接 · ${passwordTarget.config.name}`} onClose={() => { setPasswordTarget(null); setPassword(""); cloneSql.current=null; }} busy={busy} footer={<><Button disabled={busy} onClick={() => { setPasswordTarget(null); setPassword(""); cloneSql.current=null; }}>取消</Button><Button variant="primary" disabled={busy} onClick={() => void connect(passwordTarget, password)}>连接</Button></>}><label className="database-password-label">本次密码<input type="password" autoComplete="off" value={password} onChange={e => setPassword(e.target.value)} /></label></Dialog> : null}
    {active && spaceEditor ? <Dialog title={spaces.some(s => s.id === spaceEditor.id) ? "编辑数据库空间" : "新建数据库空间"} busy={busy} onClose={() => setSpaceEditor(null)} footer={<><Button disabled={busy} onClick={() => setSpaceEditor(null)}>取消</Button><Button variant="primary" disabled={busy || !spaceEditor.name.trim()} onClick={() => void act(async () => { setSpaceError("");try {await api.saveDatabaseSpace(spaceEditor,spacePosition);selectSpace(spaceEditor.id);setSpaceEditor(null);}catch(error){setSpaceError(message(error));throw error;} })}>保存</Button></>}>
      {spaceError?<p role="alert" className="database-error">{spaceError}</p>:null}
      <fieldset className="database-form" disabled={busy}><label>名称<input value={spaceEditor.name} maxLength={256} onChange={e => setSpaceEditor(s => s && { ...s, name: e.target.value })} /></label><label>颜色<input type="color" value={spaceEditor.color} onChange={e => setSpaceEditor(s => s && { ...s, color: e.target.value })} /></label><label>图标<SelectMenu ariaLabel="数据库空间图标" value={spaceEditor.icon} onChange={icon => setSpaceEditor(s => s && { ...s, icon })} options={[{ value: "database", label: "数据库" }, { value: "folder", label: "文件夹" }, { value: "star", label: "星标" }]} /></label><label>位置<SelectMenu ariaLabel="空间位置" value={String(spacePosition)} onChange={value=>setSpacePosition(Number(value))} options={[{value:"0",label:"最前"},...spaces.filter(item=>item.id!==spaceEditor.id).map((item,index)=>({value:String(index+1),label:`在“${item.name}”之后`}))]}/></label><legend>包含连接</legend>{profiles.map(p => <label className="database-space-profile" key={p.id}><input type="checkbox" checked={spaceEditor.profileIds.includes(p.id)} onChange={e => setSpaceEditor(s => s && { ...s, profileIds: e.target.checked ? [...s.profileIds, p.id] : s.profileIds.filter(id => id !== p.id) })} />{p.config.name}</label>)}</fieldset>
    </Dialog> : null}
    {active && showCapabilities?<DatabaseCapabilitiesDialog items={engineInfos} onClose={()=>setShowCapabilities(false)}/>:null}
    {active ? confirmationDialog : null}
  </section>;
}
