import {useSidebarResize} from "../app/useSidebarResize";
import {DatabaseTreeGlyph} from './DatabaseTreeGlyph';
import { DatabaseConsolePicker } from './DatabaseConsolePicker';
import { DatabaseEngineIcon } from './DatabaseEngineIcon';
import {DatabaseConnectionDetails} from './DatabaseConnectionDetails';
import type {BrowseFilterDraft} from './catalogView';
import {DatabaseExplorer} from './DatabaseExplorer';
import {DatabaseTablePane,type DatabaseTableTab} from './DatabaseTablePane';
import {DatabaseResizeHandle} from './DatabaseResizeHandle';
import {readWorkbenchGeometry,writeWorkbenchGeometry,defaultWorkbenchGeometry} from './workbenchGeometry';
import {IconButton} from '../ui/IconButton';
import {parseDatabasePaneSnapshot,type DatabasePaneSnapshot} from './handoffSnapshot';
import {prepareDatabaseWindowClose,type DatabaseWindowClosePlan} from './windowClose';
import { useCallback, useEffect, useMemo, useRef, useState, useImperativeHandle, type Ref, type CSSProperties } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DatabaseEngineInfo, DatabaseProfile, DatabaseSession } from "../models/database";
import * as api from "../services/database";
import { listSshProfiles } from "../services/sshProfileService";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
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

const message = (error: unknown) => error instanceof Error ? error.message : "数据库操作失败。";

export function DatabaseWorkspace({ active, sidebarVisible=true, onSidebarCollapse, layoutScope="main",ref,onTabsChange }: {ref?:Ref<DatabaseWorkspaceHandle>;onTabsChange?:(tabs:WorkspaceTabItem[])=>void; active: boolean; sidebarVisible?:boolean; onSidebarCollapse?:()=>void; layoutScope?:string }) {
  const [geometry,setGeometry]=useState(()=>{try{return readWorkbenchGeometry(localStorage,layoutScope);}catch{return {...defaultWorkbenchGeometry};}});
  const geometryRef=useRef(geometry);geometryRef.current=geometry;
  function changeGeometry(key:'sidebar'|'tableTop',value:number,commit=false){const next={...geometryRef.current,[key]:value};geometryRef.current=next;setGeometry(next);if(commit){try{writeWorkbenchGeometry(localStorage,layoutScope,next);}catch{setError("工作台尺寸保存失败，当前内容仍保留。");}}}
  const [outputHost,setOutputHost]=useState<HTMLDivElement|null>(null);
  const workbenchRef = useRef<HTMLDivElement>(null);
  const [outputMax,setOutputMax]=useState(500);
  const [sidebarMax, setSidebarMax] = useState(520);
  const explorerResize = useSidebarResize({
    active: active && sidebarVisible, viewKey: layoutScope,
    width: Math.min(geometry.sidebar, sidebarMax), min: 180, max: sidebarMax,
    onCommit: value => changeGeometry('sidebar', value, true), onCollapse: onSidebarCollapse,
  });
  const [consolePickerId, setConsolePickerId] = useState<string | null>(null);
  useEffect(() => {
    const element = workbenchRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setOutputMax(Math.max(100,(element.parentElement?.clientHeight??700)-200));
      if (element.clientWidth > 0) setSidebarMax(Math.max(180, Math.min(520, Math.floor(element.clientWidth * .45))));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [managementVisible,setManagementVisible]=useState(false);
  const [managementListVisible,setManagementListVisible]=useState(false);
  const [selectedProfile,setSelectedProfile]=useState('');
  const [tableTabs,setTableTabs]=useState<DatabaseTableTab[]>([]);
  const [selectedTable,setSelectedTable]=useState('');
  const tablePending=useRef(new Map<string,boolean>());
  function checkTableEdits(sessionId?:string){
    return tableState.current.tableTabs.some(tab=>(!sessionId||tab.sessionId===sessionId)&&tablePending.current.get(tab.id));
  }
  function openTable(session:DatabaseSession,schema:string|null,table:string,filters?:BrowseFilterDraft[],autoLoad=true){if(operationBusy.current)return;setManagementVisible(false);const id=JSON.stringify([session.id,session.generation,schema,table]);if(tablePending.current.get(id)){setError("请先提交或还原该表的更改。");return;}if(tableTabs.length>=16&&!tableTabs.some(tab=>tab.id===id)){setError("最多同时打开 16 个表标签，请先关闭不需要的标签。");return;}setTableTabs(old=>old.some(tab=>tab.id===id)?old.map(tab=>tab.id===id?{...tab,filters,autoLoad}:tab):[...old,{id,sessionId:session.id,generation:session.generation,schema,table,filters,autoLoad}]);setSelectedTable(id);setSelectedSession(session.id);}
  // A table still needs the session, but not the Console editor or result store.
  const [tableOnly,setTableOnly]=useState(new Map<string,string>());
  function selectConsole(id:string){
    if(id)setManagementVisible(false);
    setTableOnly(previous=>{
      if(!previous.has(id))return previous;
      const next=new Map(previous);next.delete(id);return next;
    });
    setSelectedTable('');setSelectedSession(id);
  }
  const [layout,setLayout]=useState(()=>{try{return readDatabaseLayout(localStorage,layoutScope);}catch{return {layout:emptyDatabaseLayout(),error:"数据库布局无法读取，已使用默认布局。"};}});
  const layoutRef=useRef(layout.layout);
  function saveLayout(next:typeof layout.layout){layoutRef.current=next;let error="";try{writeDatabaseLayout(localStorage,layoutScope,next);}catch(reason){error=message(reason);}setLayout({layout:next,error});}
  const [engineInfos,setEngineInfos]=useState<DatabaseEngineInfo[]>([]);
  const [titles,setTitles]=useState<Record<string,string>>({});
  const [running,setRunning]=useState<Record<string,boolean>>({});
  const stagedHandoff=useRef<DatabasePaneSnapshot|null>(null);
  const [handoffSnapshots,setHandoffSnapshots]=useState<Record<string,DatabasePaneSnapshot>>({});
  const [initialSql,setInitialSql]=useState<Record<string,string>>({});
  const cloneSequence=useRef(0);const cloneSql=useRef<string|null>(null);const panes=useRef(new Map<string,DatabaseQueryPaneHandle>());
  const consumeHandoff=useCallback((id:string)=>{
    setHandoffSnapshots(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==id)));
    setInitialSql(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==id)));
  },[]);
  const onRunning=useCallback((id:string,value:boolean)=>setRunning(current=>current[id]===value?current:{...current,[id]:value}),[]);
  const [showCapabilities,setShowCapabilities]=useState(false);
  const [selectedSession, setSelectedSession] = useState("");
  const [paletteRequest,setPaletteRequest]=useState<{sessionId:string;kind:"object"|"saved"|"history";id:string;schema:string|null;table:string;nonce:number}|null>(null);
  const paletteRequestSequence=useRef(0);
  const [drafts, setDrafts] = useState<Set<string>>(() => new Set());
  const draftsRef=useRef(new Set<string>());
  const onDirty = useCallback((id: string, dirty: boolean) => {const next=new Set(draftsRef.current);if(dirty)next.add(id);else next.delete(id);draftsRef.current=next;setDrafts(next);}, []);
  const [profiles, setProfiles] = useState<DatabaseProfile[]>([]);
  const [ssh, setSsh] = useState<{ id: string; name: string; host: string }[]>([]);
  const [sessions, setSessions] = useState<DatabaseSession[]>([]);
  const consoles=useMemo(()=>sessions.filter(s=>tableOnly.get(s.id)!==s.generation),[sessions,tableOnly]);
  const tableState=useRef({tableTabs,selectedTable,selectedSession});
  tableState.current={tableTabs,selectedTable,selectedSession};
  useEffect(()=>{
    const live=new Map(sessions.map(s=>[s.id,s.generation]));
    setTableTabs(old=>old.filter(tab=>live.get(tab.sessionId)===tab.generation));
    setTableOnly(old=>new Map([...old].filter(([id,generation])=>live.get(id)===generation)));
  },[sessions]);
  useEffect(()=>{
    if(tableTabs.some(tab=>tab.id===selectedTable&&tab.sessionId===selectedSession))return;
    const fallback=tableOnly.has(selectedSession)?tableTabs.find(tab=>tab.sessionId===selectedSession):undefined;
    setSelectedTable(fallback?.id??'');
  },[selectedSession,selectedTable,tableTabs,tableOnly]);

  const tabsChanged=useRef(onTabsChange);tabsChanged.current=onTabsChange;
  useEffect(()=>{tabsChanged.current?.(databaseWorkspaceTabs(consoles,profiles,titles,drafts,running,selectedSession,active));},[consoles,profiles,titles,drafts,running,selectedSession,active]);
  const closePreparation=useRef<DatabaseWindowClosePlan|null>(null);const closeEpoch=useRef(0);
  const latest=useRef({sessions,profiles,selectedSession});
  latest.current={sessions,profiles,selectedSession};
  useImperativeHandle(ref,()=>({
    prepareWindowClose,
    cancelWindowClose:()=>{closeEpoch.current++;closePreparation.current?.cancel();cancelConfirmation();},
    select:id=>{const sessionId=databaseSessionId(id);if(latest.current.sessions.some(session=>session.id===sessionId))selectConsole(sessionId!);},
    rename:(id,title)=>{const sessionId=databaseSessionId(id);const value=title.trim();if(!sessionId||!latest.current.sessions.some(session=>session.id===sessionId))return;if(!value||new TextEncoder().encode(value).byteLength>256||/[\x00-\x1f\x7f]/.test(value)){setError("SQL 标签名称无效，原名称保留。");return;}setTitles(current=>({...current,[sessionId]:value}));},
    close:async id=>{const session=latest.current.sessions.find(session=>session.id===databaseSessionId(id));if(session)await closeConsole(session);},
    duplicate:id=>{const session=latest.current.sessions.find(session=>session.id===databaseSessionId(id));const profile=latest.current.profiles.find(profile=>profile.id===session?.profileId);if(!session||!profile||operationBusy.current)return;try{const source=panes.current.get(session.id);if(!source)throw new Error("SQL 页面尚未准备好，请稍后重试。");cloneSql.current=source.getSql();if(profile.hasPassword||profile.config.target.kind==="file")void connect(profile,null);else {setPassword("");setPasswordTarget(profile);}}catch(reason){setError(message(reason));}},
    openProfile:async id=>{const profile=latest.current.profiles.find(item=>item.id===id);if(!profile||operationBusy.current||!databaseEngineAvailable(profile.config,engineInfos))return;cloneSql.current=null;if(profile.config.target.kind==="file"||profile.hasPassword)await connect(profile,null);else{setPassword("");setPasswordTarget(profile);}},
    editProfile:async id=>{const profile=latest.current.profiles.find(item=>item.id===id);if(profile)setEditor({profile});},
    reload:()=>{void reload();},
    beginDetach:id=>{const sessionId=databaseSessionId(id);if(sessionId&&checkTableEdits(sessionId))throw new Error("请先提交或还原表格更改，再移动会话。");const pane=sessionId?panes.current.get(sessionId):undefined;if(!pane)throw new Error("数据库页面尚未准备好，原标签保留。");return pane.snapshotHandoff();},
    stageHandoff:text=>{stagedHandoff.current=parseDatabasePaneSnapshot(text);},
    completeHandoff:session=>{
      const snapshot=stagedHandoff.current;if(!snapshot)throw new Error("数据库移窗快照未准备好。");
      setInitialSql(current=>({...current,[session.id]:snapshot.sql}));setHandoffSnapshots(current=>({...current,[session.id]:snapshot}));
      saveLayout(rememberDatabaseEditorRatio(layoutRef.current,session.profileId,snapshot.layout.ratio));
      generation.current++;setSessions(current=>[...current.filter(item=>item.id!==session.id),session]);selectConsole(session.id);stagedHandoff.current=null;void reload();
    },
    abortDetach:id=>{const sessionId=databaseSessionId(id);if(sessionId)panes.current.get(sessionId)?.thaw();},
    forget:id=>{const sessionId=databaseSessionId(id);if(!sessionId)return;panes.current.get(sessionId)?.detach();setSessions(current=>current.filter(item=>item.id!==sessionId));setSelectedSession(current=>current===sessionId?'':current);onDirty(sessionId,false);setTitles(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==sessionId)));setInitialSql(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==sessionId)));setRunning(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==sessionId)));setHandoffSnapshots(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==sessionId)));},
    editSession:sessionId=>{const profileId=latest.current.sessions.find(item=>item.id===sessionId)?.profileId;const profile=latest.current.profiles.find(item=>item.id===profileId);if(profile)setEditor({profile});},
    paletteAction:action=>{const selected=latest.current.selectedSession;const pane=selected?panes.current.get(selected):undefined;pane?.run(action);},
    openPaletteItem:async(kind,id,source)=>{
      if(operationBusy.current)return;
      const session=source?.sessionId
        ? latest.current.sessions.find(item=>item.id===source.sessionId)
        : latest.current.sessions.find(item=>item.id===latest.current.selectedSession);
      if(session){
        if(kind==="object"){openTable(session,source?.schema??null,source?.table??id);return;}
        selectConsole(session.id);
        setPaletteRequest({sessionId:session.id,kind,id,schema:source?.schema??null,table:source?.table??id,nonce:++paletteRequestSequence.current});
        return;
      }
      setNotice("请先选择一个 SQL 会话，再打开收藏或历史。");
    },
  }));
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [needsCleanup,setNeedsCleanup]=useState(false);
  const [busy, setBusy] = useState(false);
  const [reloading,setReloading]=useState(false);
  const [refreshError, setRefreshError] = useState("");
  const resumeTimer = useRef<number | undefined>(undefined);
  const operationBusy=useRef(false);
  const [editor, setEditor] = useState<{ profile: DatabaseProfile | null; copy?: boolean } | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<DatabaseProfile | null>(null);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const passwordInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (passwordError && !busy) {
      passwordInput.current?.focus();
      passwordInput.current?.select();
    }
  }, [passwordError, busy]);
  function dismissPassword() {
    setPasswordTarget(null);
    setPassword("");
    setPasswordError("");
    cloneSql.current = null;
  }
  const { requestConfirmation, confirmationDialog, cancelConfirmation } = useConfirmation();
  const mounted = useRef(true);
  const generation = useRef(0);
  const scroll = useRef<HTMLDivElement>(null);
  const [compact,setCompact]=useState(false);
  useEffect(()=> {const element=scroll.current;if(!element)return;const observer=new ResizeObserver(()=>setCompact(element.clientWidth<700));observer.observe(element);return ()=>observer.disconnect();},[]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  const reload = useCallback(async () => {
    window.clearTimeout(resumeTimer.current);
    resumeTimer.current = undefined;
    const version = ++generation.current;
    setReloading(true);
    try {
      const [profiles, sessions, ssh, infos] = await Promise.all([api.listDatabaseProfiles(), api.listDatabaseSessions(), listSshProfiles(),api.listDatabaseCapabilities()]);
      if (!mounted.current || version !== generation.current) return;
      const live = new Set(sessions.map(session => session.id));
      const runnable = new Set(sessions.filter(session => session.status !== "invalidated" && session.status !== "closed").map(session => session.id));
      setRefreshError("");
      setEngineInfos(infos);
      setProfiles(previous => previous.length === profiles.length && profiles.every((profile, i) => {
        const before = previous[i];
        return before.id === profile.id && before.revision === profile.revision
          && before.hasPassword === profile.hasPassword && before.unavailableReason === profile.unavailableReason;
      }) ? previous : profiles);
      setSessions(previous => previous.length === sessions.length && sessions.every((session, i) => {
        const before = previous[i];
        return before.id === session.id && before.generation === session.generation
          && before.profileId === session.profileId && before.profileRevision === session.profileRevision
          && before.ownerWindow === session.ownerWindow && before.status === session.status
          && before.transactionState === session.transactionState;
      }) ? previous : sessions);
      setSsh(ssh.filter(p => !p.id.startsWith("jms:")));
      // A resume-invalidated session cannot have a running query. Drop local
      // busy flags so tabs expose reconnect instead of a stale spinner.
      setRunning(current => {
        const entries = Object.entries(current);
        const active = entries.filter(([id, running]) => running && runnable.has(id));
        return active.length === entries.length ? current : Object.fromEntries(active);
      });
      setSelectedSession(current => current && live.has(current) ? current : sessions[0]?.id??"");
    } catch (error) { if (mounted.current && version === generation.current) setRefreshError(message(error)); }
    finally {if(mounted.current&&version===generation.current)setReloading(false);}
  }, []);
  useEffect(() => { if (active) void reload(); return () => { generation.current++; }; }, [active, reload]);
  useEffect(() => {
    if (!active) return;
    // A single restore can deliver pageshow, visibilitychange and focus together.
    const refresh = () => {
      if (document.visibilityState !== "visible" || resumeTimer.current !== undefined) return;
      resumeTimer.current = window.setTimeout(() => {
        resumeTimer.current = undefined;
        if (document.visibilityState === "visible") void reload();
      }, 80);
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      window.clearTimeout(resumeTimer.current);
      resumeTimer.current = undefined;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, [active, reload]);
  const needle = search.trim().toLocaleLowerCase();
  const filtered = useMemo(() => !needle ? profiles : profiles.filter(p => `${p.config.name} ${p.config.engine} ${p.config.target.kind === "network" ? p.config.target.host : p.config.target.path}`.toLocaleLowerCase().includes(needle)), [profiles, needle]);
  const detailProfile = filtered.find(profile => profile.id === selectedProfile) ?? filtered[0]
    ?? (needle && selectedSession ? profiles.find(profile => profile.id === sessions.find(session => session.id === selectedSession)?.profileId) : undefined);
  useEffect(()=>{if(detailProfile&&detailProfile.id!==selectedProfile)setSelectedProfile(detailProfile.id);},[detailProfile?.id,selectedProfile]);
  const consoleProfile = profiles.find(profile => profile.id === consolePickerId);
  const pickerSessions = consoleProfile ? consoles.filter(session => session.profileId === consoleProfile.id) : [];
  const consoleSource = detailProfile ?? profiles.find(profile => profile.id === sessions.find(session => session.id === selectedSession)?.profileId);
  function connectProfile(profile:DatabaseProfile|undefined){if(!profile||operationBusy.current||!databaseEngineAvailable(profile.config,engineInfos))return;cloneSql.current=null;if(profile.config.target.kind==='file'||profile.hasPassword)void connect(profile,null);else{setPassword('');setPasswordTarget(profile);}}
  const rows = useVirtualizer({ count: filtered.length, getScrollElement: () => scroll.current, estimateSize: () => compact ? 108 : 78, overscan: 5, getItemKey: i => filtered[i].id });
  useEffect(()=>{rows.measure();},[compact,rows]);
  async function act(operation: () => Promise<unknown>, reportError: (reason: string) => void = setError) {
    if (operationBusy.current) return;
    operationBusy.current=true;setBusy(true); setError(""); setNotice(""); setNeedsCleanup(false);
    try { await operation(); if (mounted.current) await reload(); }
    catch (error) { if (mounted.current) reportError(message(error)); }
    finally {operationBusy.current=false; if (mounted.current) setBusy(false); }
  }
  async function openDatabase(source:DatabaseSession,database:string){
    const profile=profiles.find(profile=>profile.id===source.profileId);
    if(!profile)return;
    await act(async()=>{
      for(const session of sessions.filter(session=>session.profileId===profile.id&&session.status==='ready')){
        const status=await api.getDatabaseExecutionContext({sessionId:session.id,sessionGeneration:session.generation});
        if(status.database===database){selectConsole(session.id);return;}
      }
      const opened=await api.openDatabaseSession({
        profileId:profile.id,expectedRevision:profile.revision,password:null,database,
        sourceSession:{sessionId:source.id,sessionGeneration:source.generation},
      });
      if(mounted.current)selectConsole(opened.id);
    });
  }
  async function connect(profile: DatabaseProfile, temporaryPassword: string | null) {
    const copiedSql=cloneSql.current;
    setPasswordError("");
    await act(async () => {
      const session = await api.openDatabaseSession({ profileId: profile.id, expectedRevision: profile.revision, password: temporaryPassword });
      if (!mounted.current) return;
      if (copiedSql !== null) {
        const copiedTitle = `${profile.config.name} · 副本 ${++cloneSequence.current}`;
        setInitialSql(current => ({ ...current, [session.id]: copiedSql }));
        setTitles(current => ({ ...current, [session.id]: copiedTitle }));
      }
      selectConsole(session.id);
      dismissPassword();
    }, temporaryPassword === null ? setError : setPasswordError);
  }
  async function prepareWindowClose():Promise<DatabaseWindowClosePlan|null> {
    if(checkTableEdits())throw new Error("请先提交或还原表格更改，再关闭窗口。");
    if(operationBusy.current||editor||passwordTarget||consoleProfile)throw new Error("数据库操作尚未完成，请先完成或取消后关闭窗口。");
    const token=++closeEpoch.current;operationBusy.current=true;setBusy(true);setError("");
    const release=()=>{operationBusy.current=false;setBusy(false);closePreparation.current=null;};
    try {
      const prepared=await prepareDatabaseWindowClose({
        list:api.listDatabaseSessions,tableOnly,panes:()=>panes.current,allowed:()=>mounted.current&&closeEpoch.current===token&&!checkTableEdits(),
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
    if (!await requestConfirmation({ title: "删除数据库连接", message: `删除“${profile.config.name}”的配置和关联收藏，并关闭使用该配置的数据库会话？`, confirmLabel: "删除", destructive: true })) return;
    await act(async () => { if (await api.deleteDatabaseProfile(profile.id, profile.revision)) {setNotice("配置已删除，部分系统凭据待清理。可重试清理。");setNeedsCleanup(true);} });
  }
  function clearConsoleState(id:string){
    setPaletteRequest(current=>current?.sessionId===id?null:current);
    onDirty(id,false);
    setTitles(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==id)));
    setRunning(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==id)));
    consumeHandoff(id);
  }
  async function closeConsole(session:DatabaseSession){
    if(checkTableEdits(session.id)){setError("请先提交或还原表格更改，再关闭 Console。");return;}
    if(operationBusy.current)return;
    const related=()=>tableState.current.tableTabs.filter(tab=>tab.sessionId===session.id&&tab.generation===session.generation);
    if(!related().length)return disconnect(session);
    const pane=panes.current.get(session.id);
    if(!pane)return;
    const revision=pane.revision();
    if(pane.busy()){setError("请先处理正在执行的任务或待提交的表格更改。");return;}
    operationBusy.current=true;setBusy(true);
    pane.freeze();
    try {
      const current=await api.getDatabaseSession({sessionId:session.id,sessionGeneration:session.generation});
      if(!mounted.current||pane.identity()!==panes.current.get(session.id)?.identity())return;
      if(current.status==="running"||current.status==="cancelling"){
        setError("查询仍在执行，请先停止查询或等待完成。");return;
      }
      if(current.status!=="ready"){
        setError("会话不可用，请检查连接状态或断开会话。");return;
      }
      if(current.transactionState!=="idle"){
        setError("当前事务尚未结束，请先提交或回滚，再关闭 Console。");return;
      }
      if(draftsRef.current.has(session.id)&&!await requestConfirmation({
        title:"关闭 Console",message:"未保存的 SQL 草稿将丢失，已打开的表会保留。",confirmLabel:"关闭 Console",destructive:true
      }))return;
      const state=tableState.current;
      const first=related()[0];
      if(!mounted.current||!first||pane.busy()||pane.revision()!==revision||pane.identity()!==panes.current.get(session.id)?.identity())return;
      setError("");
      clearConsoleState(session.id);
      setTableOnly(old=>new Map(old).set(session.id,session.generation));
      if(state.selectedSession===session.id&&!state.selectedTable)setSelectedTable(first.id);
    }catch(error){setError(message(error));}
    finally{pane.thaw();operationBusy.current=false;if(mounted.current)setBusy(false);}
  }
  async function closeTable(tab:DatabaseTableTab){
    if(tablePending.current.get(tab.id)){setError("请先提交或还原表格更改，再关闭表。");return;}
    if(operationBusy.current)return;
    const remaining=tableTabs.filter(item=>item.id!==tab.id);
    const sibling=remaining.find(item=>item.sessionId===tab.sessionId);
    const lastOwner=tableOnly.get(tab.sessionId)===tab.generation&&!sibling;
    if(lastOwner){
      await act(async()=>{
        await api.closeDatabaseSession({sessionId:tab.sessionId,sessionGeneration:tab.generation});
        if(!mounted.current)return;
        setTableTabs(old=>old.filter(item=>item.id!==tab.id));
        if(tableState.current.selectedTable===tab.id){
          const next=remaining[0];
          setSelectedTable(next?.id??'');
          setSelectedSession(next?.sessionId??consoles[0]?.id??'');
        }
      });
      return;
    }
    setTableTabs(remaining);
    if(selectedTable===tab.id){
      if(sibling&&tableOnly.has(tab.sessionId))setSelectedTable(sibling.id);
      else selectConsole(tab.sessionId);
    }
  }
  async function disconnect(session: DatabaseSession) {
    if(checkTableEdits(session.id)){setError("请先提交或还原表格更改，再断开连接。");return;}
    if(operationBusy.current)return;
    const target={sessionId:session.id,sessionGeneration:session.generation};
    const pane=panes.current.get(session.id);const revision=pane?.revision();
    const title=titles[session.id]??profiles.find(profile=>profile.id===session.profileId)?.config.name??"SQL";
    let current:DatabaseSession;
    try{current=await api.getDatabaseSession(target);}catch(error){setError(message(error));return;}
    if(current.status==="running"||current.status==="cancelling"){setError("数据库会话仍在处理当前任务。请先取消运行中的查询，或等待清理完成后再关闭。");return;}
    const relatedCount=tableTabs.filter(tab=>tab.sessionId===session.id).length;
    const relatedNotice=relatedCount?`同时关闭 ${relatedCount} 个关联表标签及其临时浏览结果。`:"";
    const transaction=current.transactionState!=="idle" && current.status!=="invalidated" && current.status!=="closed";
    const disconnected=current.status==="invalidated" || current.status==="closed";
    if(transaction) {
      if(!await requestConfirmation({title:"回滚并关闭数据库会话",message:`关闭“${title}”？${relatedNotice}当前事务尚未结束。回滚确认后关闭会话；若无法确认，会隔离并关闭连接，不能据此认定操作已撤销。${draftsRef.current.has(session.id)?"未保存 SQL 草稿也会丢失。":""}`,confirmLabel:"回滚并关闭",destructive:true}))return;
    }else if(disconnected || draftsRef.current.has(session.id) || relatedCount>0) {
      if(!await requestConfirmation({title:"关闭 SQL 会话",message:`关闭“${title}”？${relatedNotice}${disconnected?"连接已失效，事务或执行结果可能未知；关闭页面不会证明已回滚。":""}${draftsRef.current.has(session.id)?"未保存的 SQL 草稿将丢失。":""}`,confirmLabel:"关闭会话",destructive:true}))return;
    }
    const confirmedTabs=new Set(tableTabs.filter(tab=>tab.sessionId===session.id).map(tab=>tab.id));
    if(tableState.current.tableTabs.some(tab=>tab.sessionId===session.id&&!confirmedTabs.has(tab.id))){
      setError("已打开新的关联表，请重新确认关闭。");return;
    }
    if(pane?.revision()!==revision){setError("SQL 已变化，请重新确认关闭；当前草稿保留。");return;}
    pane?.freeze();
    try {await act(async()=>{
      if(transaction){const result=await api.rollbackAndCloseDatabaseSession(target);if(!result.rollbackConfirmed)setNotice("会话已隔离关闭，回滚结果未知；请检查数据库状态。");else if(result.auditIncomplete)setNotice("回滚已确认并关闭，但本机操作记录不完整。");}
      else await api.closeDatabaseSession(target);
      if(selectedSession===session.id)setSelectedSession("");
      clearConsoleState(session.id);
    });}finally{pane?.thaw();}
  }
  return <section className="database-workspace" hidden={!active} aria-label="数据库工作区">
    <div ref={workbenchRef} className="database-workbench" data-explorer-visible={sidebarVisible} style={{'--database-sidebar-width':`${explorerResize.width}px`} as CSSProperties}>
    <div className="database-explorer-slot" aria-hidden={!sidebarVisible || explorerResize.snapping} inert={!sidebarVisible || explorerResize.snapping}>
    <DatabaseExplorer refreshing={reloading} selectedSessionId={selectedSession} onOpenDatabase={(session,database)=>void openDatabase(session,database)} profiles={profiles} matches={filtered} sessions={sessions} engines={engineInfos} busy={busy} search={search} onSearch={setSearch} selectedProfile={detailProfile?.id??''} onSelect={id=>{setSelectedProfile(id);setManagementVisible(false);}} onConsolePicker={()=>{if(consoleSource)setConsolePickerId(consoleSource.id);}} onConnect={id=>connectProfile(profiles.find(profile=>profile.id===id))} onOpen={openTable} onManage={()=>setEditor({profile:detailProfile??null})} onRefresh={()=>void reload()} onNew={()=>setEditor({profile:null})}/>
    </div>
    {sidebarVisible && <div {...explorerResize.separator} className="database-resize-handle axis-x"
      aria-label="调整数据库资源管理器宽度" title="拖动调整宽度，向左拖至边缘收起"><span/></div>}
    <main className="database-workbench-main">
    <nav className="database-operation-tabs" role="tablist" aria-label="数据库操作标签" onKeyDown={event=>{if(!(event.target instanceof HTMLElement)||event.target.getAttribute('role')!=='tab')return;const tabs=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]'));const index=tabs.indexOf(event.target as HTMLButtonElement);const next=event.key==='ArrowRight'?(index+1)%tabs.length:event.key==='ArrowLeft'?(index-1+tabs.length)%tabs.length:event.key==='Home'?0:event.key==='End'?tabs.length-1:null;if(next!==null){event.preventDefault();tabs[next]?.focus();tabs[next]?.click();}}}>
      {consoles.map(session=><div key={session.id} className="database-operation-tab"><button role="tab" aria-selected={!selectedTable&&selectedSession===session.id} onClick={()=>selectConsole(session.id)}><DatabaseEngineIcon engine={profiles.find(p=>p.id===session.profileId)?.config.engine??""}/><span>{titles[session.id]??`Console · ${profiles.find(p=>p.id===session.profileId)?.config.name??'数据库'}`}{drafts.has(session.id)?' •':''}</span></button><IconButton label={`关闭 Console ${profiles.find(p=>p.id===session.profileId)?.config.name??''}`} onClick={()=>void closeConsole(session)}><Icon name="close"/></IconButton></div>)}
      {tableTabs.map(tab=><div key={tab.id} className="database-operation-tab"><button role="tab" aria-selected={selectedTable===tab.id} title={`${tab.schema??''}.${tab.table}`} onClick={()=>{setSelectedTable(tab.id);setSelectedSession(tab.sessionId);}}><DatabaseTreeGlyph name="table"/><span>{tab.table}</span></button><IconButton label={`关闭表 ${tab.table}`} onClick={()=>void closeTable(tab)}><Icon name="close"/></IconButton></div>)}
    </nav>
    {layout.error?<p className="database-warning" role="status">{layout.error}</p>:null}
    {error || refreshError ? <p className="database-error" role="alert">{error || refreshError}</p> : null}
    {!selectedSession&&!selectedTable&&!managementVisible?<DatabaseConnectionDetails profile={detailProfile} onClearSearch={needle ? () => setSearch("") : undefined} available={!!detailProfile&&databaseEngineAvailable(detailProfile.config,engineInfos)} busy={busy} onConnect={()=>connectProfile(detailProfile)} onEdit={()=>{if(detailProfile)setEditor({profile:detailProfile});}} onCopy={()=>{if(detailProfile)setEditor({profile:detailProfile,copy:true});}} onDelete={()=>{if(detailProfile)void remove(detailProfile);}} onNew={()=>setEditor({profile:null})} onCapabilities={()=>setShowCapabilities(true)}/>:null}
    <div className="database-management" hidden={!managementVisible||!!selectedSession||!!selectedTable}>
    <div className="database-management-toolbar" role="toolbar" aria-label="数据库管理">
      <IconButton label="引擎能力" title="引擎能力" disabled={!engineInfos.length} onClick={()=>setShowCapabilities(true)}><Icon name="gauge"/></IconButton>
      <IconButton label="刷新连接" title="刷新连接" busy={reloading} disabled={busy||reloading} onClick={() => void reload()}><Icon name="refresh"/></IconButton>
      <span className="database-toolbar-divider"/>
      <IconButton label="新建连接" title="新建连接" disabled={busy} onClick={() => setEditor({ profile: null })}><Icon name="plus"/></IconButton>
      <IconButton className="database-management-list-toggle" label="连接列表" title="连接列表" active={managementListVisible} onClick={()=>setManagementListVisible(value=>!value)}><Icon name="connections"/></IconButton>
      <span className="database-management-toolbar__identity"><Icon name="database" width="14" height="14"/>全部连接<span className="database-muted">{profiles.length}</span></span>
    </div>
    <div className="database-library" data-expanded={managementListVisible?"true":"false"} hidden={sessions.some(session => session.id === selectedSession)}>
      <div className="database-library__main">
        <label className="database-library__search"><Icon name="search" width="15" height="15"/><input type="search" aria-label="搜索连接或对象" placeholder="搜索连接或对象" value={search} onChange={e => setSearch(e.target.value)} /></label>
        {notice ? <div role="status" className="database-notice">{notice}{needsCleanup?<Button variant="ghost" disabled={busy} onClick={() => void act(async () => { const pending = await api.retryDatabaseCredentialCleanup(); setNeedsCleanup(pending);setNotice(pending ? "部分凭据仍待清理，请稍后重试。" : "系统凭据清理完成。"); })}>重试清理</Button>:null}</div> : null}
        <div ref={scroll} className="database-profile-list" aria-label="数据库连接列表">
          {!filtered.length ? <div className="database-empty"><Icon name="database" width="28" height="28" /><h2>{search ? "没有匹配的连接" : "添加数据库连接"}</h2><Button onClick={() => setEditor({ profile: null })}>新建连接</Button></div> : <div style={{ height: rows.getTotalSize(), position: "relative" }}>{rows.getVirtualItems().map(row => {
            const profile = filtered[row.index]; const target = profile.config.target;
            return <div className={`database-profile-row${compact ? " is-compact" : ""}`} key={profile.id} style={{ position: "absolute", top: 0, left: 0, width: "100%", height: row.size, transform: `translateY(${row.start}px)` }}>
              <Icon name="database" /><div className="database-profile-row__identity"><strong>{profile.config.name}</strong><span>{target.kind === "network" ? `${target.username}@${target.host}:${target.port} / ${target.database}` : target.path}</span>{profile.unavailableReason ? <span className="database-warning">{profile.unavailableReason}</span> : null}</div>
              <span className="database-engine-label" title={databaseEngineLabel(profile.config.engine)}>{databaseEngineLabel(profile.config.engine)}</span>
              <div className="database-profile-row__actions"><Button variant="ghost" disabled={busy || !!profile.unavailableReason || !databaseEngineAvailable(profile.config,engineInfos)} onClick={() => {cloneSql.current=null;if(profile.config.target.kind==="file" || profile.hasPassword)void connect(profile,null);else{setPassword("");setPasswordTarget(profile);}}}>连接</Button><Button variant="ghost" disabled={busy} onClick={() => setEditor({ profile })}>编辑</Button><Button variant="ghost" disabled={busy} onClick={() => setEditor({ profile, copy: true })}>复制</Button><Button variant="ghost" disabled={busy} onClick={() => void remove(profile)}>删除</Button></div>
            </div>;
          })}</div>}
        </div>
    {sessions.length ? <section className="database-session-list" aria-label="数据库会话"><h3>当前窗口会话</h3>{sessions.map(session => <div key={session.id}><span>{profiles.find(p => p.id === session.profileId)?.config.name ?? "已失效连接"}</span><span>{session.status === "ready" ? "已连接" : session.status === "connecting" ? "连接中" : "连接已失效"}{session.status === "invalidated" ? " · 请重新连接；事务或结果可能未知" : ""}</span><Button variant="ghost" onClick={() => selectConsole(session.id)}>SQL</Button><Button variant="ghost" disabled={busy} onClick={() => void disconnect(session)}>断开</Button></div>)}</section> : null}
      </div>
    </div>
    </div>
    {consoles.map(session => <DatabaseQueryPane outputHost={outputHost} key={session.id} ref={handle=>{if(handle)panes.current.set(session.id,handle);else panes.current.delete(session.id);}} onRunning={onRunning} onOpenTable={(schema,table,filters,autoLoad)=>openTable(session,schema,table,filters,autoLoad)} onHandoffRestored={consumeHandoff} handoffSnapshot={handoffSnapshots[session.id]} initialSql={initialSql[session.id]??""} session={session} profile={profiles.find(p => p.id === session.profileId)} active={active && !selectedTable && selectedSession === session.id} openRequest={paletteRequest?.sessionId===session.id?paletteRequest:null} onDirty={onDirty} editorRatio={databaseEditorRatio(layout.layout,session.profileId)} onEditorRatioChange={ratio=>saveLayout(rememberDatabaseEditorRatio(layoutRef.current,session.profileId,ratio))} />)}
    {tableTabs.map(tab=>{const session=sessions.find(session=>session.id===tab.sessionId&&session.generation===tab.generation);return session?<DatabaseTablePane onPendingChange={(count,busy)=>tablePending.current.set(tab.id,count>0||busy)} outputHost={outputHost} key={tab.id} tab={tab} session={session} engine={profiles.find(profile=>profile.id===session.profileId)?.config.engine??'postgres'} active={active&&selectedTable===tab.id} height={geometry.tableTop} onHeight={value=>changeGeometry('tableTop',value)} onHeightCommit={value=>changeGeometry('tableTop',value,true)} onConsole={sql=>{if(operationBusy.current)return;selectConsole(session.id);const pane=panes.current.get(session.id);if(pane)pane.insertSql(sql);else setInitialSql(old=>({...old,[session.id]:sql}));requestAnimationFrame(()=>panes.current.get(session.id)?.focusSql());}}/>:null;})}
    </main></div>
    {selectedSession||selectedTable?<DatabaseResizeHandle reverse axis="y" value={Math.min(geometry.tableTop,outputMax)} min={0} max={outputMax} resetValue={defaultWorkbenchGeometry.tableTop} label="调整数据库输出高度" onChange={value=>changeGeometry('tableTop',value)} onCommit={value=>changeGeometry('tableTop',value,true)}/>:null}
    <div ref={setOutputHost} className="database-workspace-output" hidden={geometry.tableTop===0||(!selectedSession&&!selectedTable)} style={{height:Math.min(geometry.tableTop,outputMax)}}/>

    {active && editor ? <DatabaseProfileEditor profiles={profiles} onChoose={profile=>setEditor({profile})} key={`${editor.profile?.id ?? "new"}:${!!editor.copy}`} {...editor} engineInfos={engineInfos} sshProfiles={ssh} onClose={() => setEditor(null)} onSaved={(saved, cleanupPending) => {setSelectedProfile(saved.id); setEditor(null); setNeedsCleanup(cleanupPending);setNotice(cleanupPending?"配置已保存，部分旧凭据待清理。可重试清理。":""); void reload(); }} /> : null}
    {active && consoleProfile && <DatabaseConsolePicker profile={consoleProfile}
      sessions={pickerSessions}
      titleFor={id => titles[id] ?? `Console ${pickerSessions.findIndex(session => session.id === id) + 1}`}
      canCreate={!busy && !consoleProfile.unavailableReason && databaseEngineAvailable(consoleProfile.config, engineInfos)}
      onClose={() => setConsolePickerId(null)}
      onSelect={id => { setConsolePickerId(null); selectConsole(id); requestAnimationFrame(() => panes.current.get(id)?.focusSql()); }}
      onCreate={() => { setConsolePickerId(null); connectProfile(consoleProfile); }}/>}
    {active && passwordTarget ? <Dialog className="database-password-dialog" initialFocusSelector="input[type=password]"
      title={`连接 · ${passwordTarget.config.name}`} onClose={dismissPassword} busy={busy}
      footer={<><Button disabled={busy} onClick={dismissPassword}>取消</Button>
        <Button variant="primary" busy={busy} onClick={() => void connect(passwordTarget, password)}>{busy ? "连接中…" : "连接"}</Button></>}>
      <label className="database-password-label">本次密码
        <input ref={passwordInput} type="password" autoComplete="off" readOnly={busy} value={password}
          onChange={event => { setPassword(event.target.value); setPasswordError(""); }}
          onKeyDown={event => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.repeat) return;
            event.preventDefault();
            if (!busy) void connect(passwordTarget, password);
          }} />
      </label>
      {passwordError ? <p className="database-error" role="alert">{passwordError}</p> : null}
    </Dialog> : null}
    {active && showCapabilities?<DatabaseCapabilitiesDialog items={engineInfos} onClose={()=>setShowCapabilities(false)}/>:null}
    {active ? confirmationDialog : null}
  </section>;
}
