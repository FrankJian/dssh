import { useEffect, useRef, useState, useSyncExternalStore, useId, useLayoutEffect, useImperativeHandle, type Ref } from "react";
import type { editor } from "monaco-editor";
import type { DatabaseSpace, DatabaseEngineInfo, DatabaseProductionApproval, DatabaseProductionStatus, DatabaseUnlockScope, DatabaseProfile, DatabaseQueryEvent, DatabaseQuerySubscription, DatabaseSession } from "../models/database";
import * as api from "../services/database";
import { Button } from "../ui/Button";
import { SelectMenu } from "../ui/SelectMenu";
import { loadMonaco, refreshMonacoTheme } from "../sftp/monacoLoader";
import { DatabaseResultStore, sameQuery } from "./resultStore";
import { DatabaseApprovalDialog } from "./DatabaseApprovalDialog";
import { DatabaseMessages } from "./DatabaseMessages";
import { DatabaseResultGrid } from "./DatabaseResultGrid";

import { currentSqlStatement, type SqlDialect } from "./sqlScope";

import {DatabaseSplitter} from "./DatabaseSplitter";
import {DatabaseQueryLibrary} from "./DatabaseQueryLibrary";
import {DatabaseCapabilitiesDialog} from "./DatabaseCapabilitiesDialog";
import {DatabaseObjectBrowser} from "./DatabaseObjectBrowser";
import {DatabaseObjectDetail} from "./DatabaseObjectDetail";
import {loadRelationGraph,type RelationEdge} from "./relationGraph";
import type {BrowseFilterDraft} from "./catalogView";
import {planStatement} from "./planView";
import {resolveDatabaseShortcut,type DatabaseShortcutId} from "../app/shortcuts";
import {registerDatabaseCompletion} from "./completion";
import {markFirstBatchReceived,markInputStart,markInputVisible} from "./performanceProbe";

const noopSubscribe = () => () => {};
const truncationLabels={rowLimit:"行数上限",byteLimit:"容量上限",valueLimit:"单值上限"};
const outcomeLabels = { done: "完成", cancelled: "已取消", failed: "失败", unknown: "结果未知" };
const transactionLabels = { idle: "无事务", open: "事务未提交", failed: "事务失败，请回滚", possible: "可能存在事务", unknown: "事务状态未知" };
export interface DatabaseQueryPaneHandle {getSql():string;identity():unknown;revision():number;busy():boolean;freeze():void;thaw():void;detach():void;focusSql():void;run(action:"run"|"script"|"current"|"cancel"|"explain"|"save"|"export"):void;openObject(table:string,schema:string|null):void;openSaved(id:string):void;openHistory(id:string):void}
export function DatabaseQueryPane({ session, profile, active, onDirty, spaces, spaceId, editorRatio=.45, onEditorRatioChange, ref, onRunning, initialSql="", openRequest=null }: {ref?:Ref<DatabaseQueryPaneHandle>;onRunning?:(id:string,running:boolean)=>void;initialSql?:string;editorRatio?:number;onEditorRatioChange?:(ratio:number)=>void; spaces:DatabaseSpace[];spaceId:string; session: DatabaseSession; profile: DatabaseProfile | undefined; active: boolean; openRequest?:{kind:"object"|"saved"|"history";id:string;schema:string|null;table:string;nonce:number}|null; onDirty: (id: string, dirty: boolean) => void }) {
  const invalidated = session.status === "invalidated" || session.status === "closed";
  const [ratio,setRatio]=useState(editorRatio);
  const split=useRef<HTMLDivElement>(null);const splitId=useId();
  useEffect(()=>setRatio(editorRatio),[editorRatio]);
  const [library,setLibrary]=useState<{initialSql:string|null}|null>(null);
  const [browseRequest,setBrowseRequest]=useState<{schema:string|null;table:string;nonce:number}|null>(null);
  const handledPaletteRequest=useRef(0);
  const [objectBrowser,setObjectBrowser]=useState(false);
  const [paneView,setPaneView]=useState<"query"|"structure">("query");
  const [structureTarget,setStructureTarget]=useState<{schema:string|null;table:string}|null>(null);
  const [relatedFilters,setRelatedFilters]=useState<{schema:string|null;table:string;filters:BrowseFilterDraft[];autoLoad:boolean}|null>(null);
  const browseStateEpoch=useRef(0);
  function openStructureView(){
    if(structureTarget){setPaneView("structure");return;}
    const current=++browseStateEpoch.current;
    void api.getDatabaseBrowseState(session.profileId).then(state=>{
      if(!mounted.current||current!==browseStateEpoch.current)return;
      if(state){setStructureTarget({schema:state.schema,table:state.table});setPaneView("structure");}
      else setError("尚未选择对象，请先打开对象浏览器。");
    }).catch(reason=>{if(mounted.current&&current===browseStateEpoch.current)setError(reason instanceof Error?reason.message:"无法读取上次浏览的数据库对象。");});
  }
  const [planMode,setPlanMode]=useState<"plan"|"analyze"|null>(null);
  const [engineInfo,setEngineInfo]=useState<DatabaseEngineInfo|null>(null);
  const [showCapabilities,setShowCapabilities]=useState(false);
  const [capabilityError,setCapabilityError]=useState("");
  const [capabilityLoading,setCapabilityLoading]=useState(false);
  const capabilityEpoch=useRef(0);
  const [store] = useState(() => new DatabaseResultStore());
  useSyncExternalStore(active ? store.subscribe : noopSubscribe, store.snapshot);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<editor.IStandaloneCodeEditor | null>(null);
  const draft = useRef(initialSql);
  const seedApplied=useRef(!!initialSql);
  const frozen=useRef(false);
  const dirty = useRef(false);
  const dirtyCallback = useRef(onDirty); dirtyCallback.current = onDirty;
  useLayoutEffect(()=>{if(!initialSql||seedApplied.current)return;seedApplied.current=true;if(dirty.current||draft.current)return;draft.current=initialSql;view.current?.getModel()?.setValue(initialSql);dirty.current=true;dirtyCallback.current(session.id,true);},[initialSql,session.id]);
  const runRef = useRef<() => void>(() => {});
  const epoch = useRef(0);
  const mounted = useRef(false);
  const [approval,setApproval]=useState<DatabaseProductionApproval|null>(null);
  const pendingApproval=useRef<DatabaseProductionApproval|null>(null);
  const [approvalError,setApprovalError]=useState("");
  const [submitting,setSubmitting]=useState(false);const submittingRef=useRef(false);
  const [production,setProduction]=useState<DatabaseProductionStatus>({production:profile?.config.environment==="production",locked:session.productionLocked,remainingSeconds:null,writeTransaction:false,auditIncomplete:false,context:{database:profile?.config.target.kind==="network"?profile.config.target.database:"",currentUser:"",currentSchema:null,searchPath:""}});
  const target={sessionId:session.id,sessionGeneration:session.generation};
  const invalidateApproval=useRef<()=>void>(()=>{});
  const composing=useRef(false);
  const [formatting,setFormatting]=useState(false);
  const formatter=useRef<Worker|null>(null);
  const formatRef=useRef<()=>void>(()=>{});
  const currentRef=useRef<()=>void>(()=>{});
  const saveRef=useRef<()=>void>(()=>{});
  const exportRef=useRef<()=>void>(()=>{});
  const [running, setRunning] = useState(false);
  // A resumed/reloaded snapshot can invalidate the session while its event
  // stream is still quiet. Never show a stale busy state for a generation that
  // the backend has already closed to new work.
  useEffect(() => {
    if (!invalidated) return;
    epoch.current++;
    setRunning(false);
    setCancelling(false);
    setSubmitting(false);
    submittingRef.current = false;
  }, [invalidated]);
  const runningCallback=useRef(onRunning);runningCallback.current=onRunning;
  useEffect(()=>{runningCallback.current?.(session.id,running);},[running,session.id]);
  const paneIdentity=useRef(Symbol());
  const closingBusy=useRef(false);closingBusy.current=running;
  useImperativeHandle(ref,()=>({identity:()=>paneIdentity.current,revision:()=>view.current?.getModel()?.getVersionId()??0,busy:()=>closingBusy.current||submittingRef.current||!!pendingApproval.current,freeze:()=>{frozen.current=true;view.current?.updateOptions({readOnly:true});},thaw:()=>{frozen.current=false;view.current?.updateOptions({readOnly:false});},detach:()=>{frozen.current=true;epoch.current++;setRunning(false);setCancelling(false);setSubmitting(false);submittingRef.current=false;discardApproval();view.current?.updateOptions({readOnly:true});},getSql:()=>{const value=draft.current;if(value.length>2*1024*1024||new TextEncoder().encode(value).byteLength>2*1024*1024)throw new Error("SQL 草稿超过复制上限，原标签保留。");return value;},focusSql:()=>view.current?.focus(),run:action=>{if(action==="run")runRef.current();else if(action==="script")void run("selectionOrScript",true);else if(action==="current")currentRef.current();else if(action==="cancel")void cancel();else if(action==="explain")void explain("plan");else if(action==="save")saveRef.current();else exportRef.current();},openObject:(table,schema)=>{setStructureTarget({schema,table});setPaneView("structure");},openSaved:id=>{void openSaved(id);},openHistory:id=>{void openHistory(id);}}),[]);
  useEffect(()=>{if(!active||!browseRequest)return;setObjectBrowser(true);},[active,browseRequest]);
  useEffect(()=>{if(structureTarget)setPaneView("structure");},[structureTarget]);
  useEffect(()=>{
    if(!active)return;
    const handle=(event:Event)=>{
      const detail=(event as CustomEvent<{kind:"object"|"saved"|"history";id?:string;table?:string;schema?:string|null}>).detail;
      if(detail.kind==="object"&&detail.table){setStructureTarget({schema:detail.schema??null,table:detail.table});setPaneView("structure");return;}
      if(detail.kind==="saved"&&detail.id)void openSaved(detail.id);
      if(detail.kind==="history"&&detail.id)void openHistory(detail.id);
    };
    window.addEventListener("dssh:database-open",handle);
    return()=>window.removeEventListener("dssh:database-open",handle);
  },[active]);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [resultView,setResultView]=useState<"results"|"messages">("results");
  const [setId, setSetId] = useState("");
  const [resultRelations,setResultRelations]=useState<{edges:RelationEdge[];key:string}>({edges:[],key:""});
  const [ready, setReady] = useState(false);
  const [startedEditor, setStartedEditor] = useState(active);
  if (active && !startedEditor) setStartedEditor(true);
  useEffect(()=>{
    if(!active||!openRequest||openRequest.nonce===handledPaletteRequest.current)return;
    if(openRequest.kind!=="object"&&!ready)return;
    handledPaletteRequest.current=openRequest.nonce;
    if(openRequest.kind==="object"){setBrowseRequest({schema:openRequest.schema,table:openRequest.table,nonce:openRequest.nonce});return;}
    if(openRequest.kind==="saved")void openSaved(openRequest.id);
    if(openRequest.kind==="history")void openHistory(openRequest.id);
  },[active,openRequest,ready]);
  useEffect(() => { mounted.current = true;if(initialSql){dirty.current=true;dirtyCallback.current(session.id,true);} return () => { mounted.current = false; epoch.current++; const pending=pendingApproval.current;if(pending)void api.discardDatabaseApproval(pending.target,pending.approvalId).catch(()=>{});formatter.current?.terminate();store.dispose(); }; }, [store]);
  useEffect(() => {
    if (!startedEditor) return;
    let disposed = false; let instance: editor.IStandaloneCodeEditor | null = null; let model: editor.ITextModel | null = null; let observer: MutationObserver | null = null;
    let completion: {dispose():void}|null = null;
    void loadMonaco().then(monaco => {
      if (disposed || !host.current) return;
      model = monaco.editor.createModel(draft.current, "sql", monaco.Uri.parse(`inmemory://dssh-database/${crypto.randomUUID()}.sql`));
      instance = monaco.editor.create(host.current, { model, readOnly:frozen.current, automaticLayout: true, minimap: { enabled: false }, fontSize: 13, lineHeight: 21, scrollBeyondLastLine: false, wordWrap: "off", ariaLabel: "数据库 SQL 编辑器", tabSize: 2 });
      view.current = instance;
      completion=registerDatabaseCompletion(monaco,model,{
        target:{sessionId:session.id,sessionGeneration:session.generation},
        defaultSchema:profile?.config.target.kind==="network"?profile.config.target.schema:null,
        engine:profile?.config.engine,
      });
      instance.onDidCompositionStart(()=>{composing.current=true;});instance.onDidCompositionEnd(()=>{composing.current=false;});
      instance.onDidChangeModelContent(() => { markInputStart(); seedApplied.current=true; draft.current = model?.getValue() ?? ""; invalidateApproval.current(); const next = !!draft.current; if (dirty.current !== next) { dirty.current = next; dirtyCallback.current(session.id, next); } requestAnimationFrame(()=>markInputVisible()); });
      instance.addAction({ id: "dssh.database.run", label: "运行 SQL 选区或脚本", keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter], run: () => runRef.current() });
      instance.addAction({id:"dssh.database.current",label:"运行当前 SQL 语句",run:()=>currentRef.current()});
      instance.addAction({id:"dssh.database.format",label:"格式化 SQL 选区或脚本",run:()=>formatRef.current()});
      observer = new MutationObserver(() => refreshMonacoTheme(monaco)); observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
      setReady(true);
    }).catch(() => { if (!disposed) setError("SQL 编辑器加载失败，请重新打开工作区。"); });
    return () => { disposed = true; completion?.dispose(); observer?.disconnect(); instance?.dispose(); model?.dispose(); view.current = null; };
  }, [startedEditor]);
  useEffect(() => { if (active) view.current?.layout(); }, [active]);
  useEffect(()=>{
    if(!active)return;
    const handle=(event:KeyboardEvent)=>{
      const target=event.target instanceof Element?event.target:null;
      const path=event.composedPath().find(item=>item instanceof Element) as Element|undefined;
      const pane=host.current?.closest(".database-query-pane");
      if(!pane||path?.closest(".database-query-pane")!==pane)return;
      const canRun=ready&&!invalidated&&!running&&!submittingRef.current&&!approval&&!frozen.current;
      const available:DatabaseShortcutId[]=[];
      if(canRun)available.push("databaseRun","databaseRunScript","databaseExplain");
      if(running&&!cancelling)available.push("databaseCancel");
      if(profile&&ready&&!submitting&&!approval)available.push("databaseSaveQuery");
      if(active&&!approval&&!running)available.push("databaseExport");
      const action=resolveDatabaseShortcut(event,available,{
        blocked:Boolean(target?.closest('.select-menu__popover,[role="dialog"],[aria-modal="true"],[role="menu"]'))||!!approval,
      });
      if(!action)return;
      event.preventDefault();event.stopPropagation();
      if(action==="databaseRun")runRef.current();
      else if(action==="databaseRunScript")void run("selectionOrScript",true);
      else if(action==="databaseCancel")void cancel();
      else if(action==="databaseSaveQuery")saveRef.current();
      else if(action==="databaseExplain")void explain("plan");
      else if(action==="databaseExport")exportRef.current();
    };
    window.addEventListener("keydown",handle,true);
    return()=>window.removeEventListener("keydown",handle,true);
  },[active,approval,cancelling,profile,ready,running,submitting]);
  async function refreshCapabilities(){
    const current=++capabilityEpoch.current;setCapabilityLoading(true);setCapabilityError("");
    try{const info=await api.getDatabaseCapabilities({sessionId:session.id,sessionGeneration:session.generation});if(mounted.current&&current===capabilityEpoch.current)setEngineInfo(info);}
    catch(error){if(mounted.current&&current===capabilityEpoch.current)setCapabilityError(error instanceof Error?error.message:"连接能力读取失败。");}
    finally{if(mounted.current&&current===capabilityEpoch.current)setCapabilityLoading(false);}
  }
  useEffect(()=>{if(active)void refreshCapabilities();return()=>{capabilityEpoch.current++;};},[active,session.id,session.generation]);
  function control(identity: DatabaseQuerySubscription) { return { queryId: identity.queryId, sessionGeneration: identity.sessionGeneration, subscriptionGeneration: identity.subscriptionGeneration }; }
  async function cancel() {
    if (!store.identity || !running || cancelling) return;
    setCancelling(true);
    try { await api.cancelDatabaseQuery(control(store.identity)); }
    catch (error) { if (mounted.current) setError(error instanceof Error ? error.message : "取消失败。"); }
    finally { if (mounted.current) setCancelling(false); }
  }
  async function refreshProduction() {
    try {const status=await api.getDatabaseProductionStatus(target);if(mounted.current)setProduction(status);}
    catch { /* Query/close requests surface actionable errors; polling never clears a draft. */ }
  }
  useEffect(()=>{if(!active)return;void refreshProduction();const timer=setInterval(()=>void refreshProduction(),1000);return ()=>clearInterval(timer);},[active,session.id,session.generation]);
  function discardApproval() {
    const pending=pendingApproval.current;pendingApproval.current=null;setApproval(null);setApprovalError("");
    if(pending)void api.discardDatabaseApproval(pending.target,pending.approvalId).catch(()=>{});
  }
  invalidateApproval.current=()=>{if(pendingApproval.current){discardApproval();setError("SQL 已变化，请重新运行并确认。");}};
  useEffect(()=>{if(!active)discardApproval();},[active]);
  async function run(scope: "selectionOrScript" | "current" = "selectionOrScript", scriptOnly=false) {
    if(frozen.current || running || submittingRef.current || approval || composing.current || !view.current || !ready)return;
    const model=view.current.getModel();const selection=view.current.getSelection();
    if (!model) return;
    let sql: string;
    try {
      sql=scope==="current" ? currentSqlStatement(model.getValue(),model.getOffsetAt(view.current.getPosition()??{lineNumber:1,column:1}),profile?.config.engine as SqlDialect ?? "postgres")
        : scriptOnly ? model.getValue() : selection && !selection.isEmpty()?model.getValueInRange(selection):model.getValue();
    }catch(error){setError(error instanceof Error?error.message:"无法确定运行范围，请明确选择 SQL。");return;}
    if(!sql.trim()){setError("请输入 SQL，或选择要执行的内容。");return;}
    const version=model?.getAlternativeVersionId();submittingRef.current=true;setSubmitting(true);setError("");
    try {
      if(production.production || profile?.config.environment==="production") {
        const pending=await api.prepareDatabaseApproval({target,sql});
        if(!mounted.current)return;
        if(model?.getAlternativeVersionId()!==version){if(pending)void api.discardDatabaseApproval(target,pending.approvalId).catch(()=>{});setError("SQL 已变化，请重新运行。");return;}
        if(pending){pendingApproval.current=pending;setApproval(pending);setApprovalError("");return;}
      }
      await submit(sql,null);
    }catch(error){if(mounted.current)setError(error instanceof Error?error.message:"无法准备本次 SQL。");}
    finally {submittingRef.current=false;if(mounted.current)setSubmitting(false);}
  }
  async function explain(mode:"plan"|"analyze"){
    if(frozen.current || running || submittingRef.current || approval || composing.current || !view.current || !ready)return;
    const model=view.current.getModel();const selection=view.current.getSelection();
    if(!model)return;
    let source:string;
    try{source=selection && !selection.isEmpty()?model.getValueInRange(selection):currentSqlStatement(model.getValue(),model.getOffsetAt(view.current.getPosition()??{lineNumber:1,column:1}),profile?.config.engine as SqlDialect ?? "postgres");}
    catch(error){setError(error instanceof Error?error.message:"无法确定分析范围，请明确选择 SQL。");return;}
    const planned=planStatement(source,mode,profile?.config.engine??"");
    if(!planned.ok){setError(planned.message);return;}
    const version=model.getAlternativeVersionId();submittingRef.current=true;setSubmitting(true);setError("");setPlanMode(mode);
    try{
      // A plan is normal SQL submission: the backend reclassifies the wrapped
      // statement, so EXPLAIN ANALYZE on production still requires approval.
      if(production.production || profile?.config.environment==="production"){
        const pending=await api.prepareDatabaseApproval({target,sql:planned.sql});
        if(!mounted.current)return;
        if(model.getAlternativeVersionId()!==version){if(pending)void api.discardDatabaseApproval(target,pending.approvalId).catch(()=>{});setPlanMode(null);setError("SQL 已变化，请重新分析。");return;}
        if(pending){pendingApproval.current=pending;setApproval(pending);setApprovalError("");return;}
      }
      await submit(planned.sql,null);
    }catch(error){if(mounted.current){setPlanMode(null);setError(error instanceof Error?error.message:"无法准备本次计划分析。");}}
    finally{submittingRef.current=false;if(mounted.current)setSubmitting(false);}
  }
  async function formatSql() {
    const instance=view.current,model=instance?.getModel();
    if(frozen.current || !instance || !model || formatter.current || composing.current || !active)return;
    const selection=instance.getSelection();const range=selection && !selection.isEmpty()?selection:model.getFullModelRange();
    const sql=model.getValueInRange(range);
    if(!sql.trim())return;
    if(sql.length>2*1024*1024){setError("SQL 超过 2 MiB，请缩小格式化范围。");return;}
    const version=model.getVersionId();setFormatting(true);setError("");
    const stopFormatter=()=>{formatter.current?.terminate();formatter.current=null;};
    let worker:Worker|undefined;
    try {
      const output=await new Promise<string>((resolve,reject)=>{
        worker=new Worker(new URL("./sqlFormat.worker.ts",import.meta.url),{type:"module"});formatter.current=worker;
        const timer=setTimeout(()=>{worker?.terminate();reject(new Error("格式化超时，原内容已保留。"));},3000);
        worker.onmessage=event=>{clearTimeout(timer);const result=event.data;if(typeof result.output==="string")resolve(result.output);else reject(new Error("无法格式化这段 SQL，原内容已保留。"));};
        worker.onerror=()=>{clearTimeout(timer);reject(new Error("格式化不可用，原内容已保留。"));};
        worker.postMessage({sql,dialect:profile?.config.engine??"postgres"});
      });
      if(!mounted.current || model.isDisposed() || frozen.current)return;
      if(model.getVersionId()!==version){setError("SQL 已变化，本次格式化未覆盖新内容。");return;}
      instance.pushUndoStop();instance.executeEdits("database-format",[{range,text:output,forceMoveMarkers:true}]);instance.pushUndoStop();instance.focus();
    }catch(error){if(mounted.current)setError(error instanceof Error?error.message:"格式化失败，原内容已保留。");}
    finally{stopFormatter();if(mounted.current)setFormatting(false);}
  }
  formatRef.current=()=>{void formatSql();};
  currentRef.current=()=>{if(active && !approval && !composing.current)void run("current");};
  saveRef.current=()=>{if(profile&&ready&&!submitting&&!approval)setLibrary({initialSql:view.current?.getModel()?.getValue()??draft.current});};
  exportRef.current=()=>{if(active&&!approval&&!running)window.dispatchEvent(new Event("dssh:database-export-open"));};
  function insertSql(sql:string){
    const instance=view.current;const model=instance?.getModel();
    if(!instance||!model||frozen.current)return;
    // Insert at the cursor without replacing the rest of the draft; undoable.
    const selection=instance.getSelection()??{startLineNumber:1,startColumn:1,endLineNumber:1,endColumn:1};
    instance.pushUndoStop();
    instance.executeEdits("database-object",[{range:{startLineNumber:selection.startLineNumber,startColumn:selection.startColumn,endLineNumber:selection.endLineNumber,endColumn:selection.endColumn},text:`${sql}\n`,forceMoveMarkers:true}]);
    instance.pushUndoStop();instance.focus();
  }
  async function loadLibraryItem(kind:"saved"|"history",id:string){
    if(!profile||frozen.current)return;
    try{
      const item=kind==="saved"?await api.getSavedDatabaseQuery(id):await api.getDatabaseHistoryEntry(id);
      if(!mounted.current)return;
      if(item.profileId!==profile.id)throw new Error("查询所属连接已变化，请重新选择。");
      if(item.sql===null)throw new Error("此条历史未保存 SQL 正文。");
      const instance=view.current,model=instance?.getModel();
      if(!instance||!model)throw new Error("SQL 编辑器尚未准备好。");
      instance.pushUndoStop();instance.executeEdits("database-palette",[{range:model.getFullModelRange(),text:item.sql,forceMoveMarkers:true}]);instance.pushUndoStop();instance.focus();
    }catch(error){if(mounted.current)setError(error instanceof Error?error.message:"无法打开查询。");}
  }
  async function openSaved(id:string){await loadLibraryItem("saved",id);}
  async function openHistory(id:string){await loadLibraryItem("history",id);}
  useEffect(()=>{
    const set=setId?store.sets.get(setId):undefined;
    const identity=store.identity;
    if(!set||!identity)return;
    const origins=set.columns.map(column=>column.origin??null).filter((origin):origin is NonNullable<typeof origin>=>!!origin);
    if(!origins.length){setResultRelations({edges:[],key:""});return;}
    const tables=[...new Map(origins.map(origin=>[`${origin.schema}\u0000${origin.table}`,origin])).values()].slice(0,4);
    const key=`${identity.queryId}:${tables.map(item=>`${item.schema}.${item.table}`).join(',')}`;
    let current=true;const token=epoch.current;
    void Promise.all(tables.map(origin=>loadRelationGraph({sessionId:session.id,sessionGeneration:session.generation},[origin.schema],{current:()=>current&&mounted.current&&epoch.current===token,roots:[{schema:origin.schema,table:origin.table}],depth:1}))).then(results=>{
      if(!current||!mounted.current||epoch.current!==token)return;
      const edges=new Map<string,RelationEdge>();
      for(const result of results)for(const edge of result.graph.edges)edges.set(edge.key,edge);
      setResultRelations({edges:[...edges.values()],key});
    }).catch(()=>{if(current&&mounted.current)setResultRelations({edges:[],key});});
    return()=>{current=false;};
  },[setId,store.identity?.queryId,session.id,session.generation]);
  function openRelatedResult(edge:RelationEdge,values:ReadonlyArray<string>){
    const filters=edge.foreignKey.targetColumns.slice(0,8).map((column,index)=>({column,op:'eq' as const,value:values[index]??''}));
    setRelatedFilters({schema:edge.to.schema,table:edge.to.table,filters,autoLoad:true});
    setStructureTarget({schema:edge.to.schema,table:edge.to.table});
    setPaneView("structure");
  }
  async function confirm(name:string,scope:DatabaseUnlockScope) {
    const pending=pendingApproval.current;if(frozen.current || !pending || submittingRef.current)return;
    submittingRef.current=true;setSubmitting(true);setApprovalError("");
    try {
      await api.confirmDatabaseApproval({target:pending.target,approvalId:pending.approvalId,connectionName:name,scope});
      if(!mounted.current || pendingApproval.current!==pending)return;
      pendingApproval.current=null;setApproval(null);
      await submit(pending.sql,pending.approvalId);void refreshProduction();
    }catch(error){if(mounted.current)setApprovalError(error instanceof Error?error.message:"本次审批未完成，请重新确认。");}
    finally{submittingRef.current=false;if(mounted.current)setSubmitting(false);}
  }
  async function submit(sql:string,approvalId:string|null) {
    const current = ++epoch.current;
    let identity: DatabaseQuerySubscription | null = null;
    setRunning(true); setError("");
    const onEvent = (event: DatabaseQueryEvent) => {
      if (!mounted.current || epoch.current !== current || event.query.sessionId !== session.id || event.query.sessionGeneration !== session.generation) return;
      if (!identity) { identity = event.query; store.begin(identity,sql); setSetId("");setResultView("results"); }
      if (!sameQuery(identity, event.query)) return;
      try {
        if (!store.ingest(event)) return;
        if (event.body.kind === "batch") markFirstBatchReceived();
        if (event.body.kind === "columns") { const id = event.body.resultSetId; setSetId(previous => previous || id); }
        if (event.body.kind === "batch") void api.acknowledgeDatabaseBatch({ query: control(identity), resultSetId: event.body.resultSetId, sequence: event.body.sequence }).catch(error => {
          if (mounted.current && epoch.current === current) { setError(error instanceof Error ? error.message : "结果确认失败。"); void api.cancelDatabaseQuery(control(identity!)).catch(() => {}); }
        });
        if (event.body.kind === "finished") { void refreshProduction(); setRunning(false); setCancelling(false); setPlanMode(null); if (event.body.failure) setError(event.body.failure.message); }
      } catch (error) {
        setError(error instanceof Error ? error.message : "结果接收失败。");
        if (identity) void api.cancelDatabaseQuery(control(identity)).catch(() => {});
      }
    };
    try {
      const subscription = await api.executeDatabaseQuery({ target: { sessionId: session.id, sessionGeneration: session.generation }, sql, approvalId }, onEvent);
      if (!mounted.current || epoch.current !== current) return;
      if (!identity) { identity = subscription; store.begin(subscription,sql); setSetId("");setResultView("results"); }
      else if (!sameQuery(identity, subscription)) throw new Error("数据库订阅已变化，请重新连接。");
    } catch (error) { if (mounted.current && epoch.current === current) { setRunning(false); setError(error instanceof Error ? error.message : "SQL 执行失败。"); } }
  }
  runRef.current = () => { if (active && !approval && !composing.current) void run(); };
  const terminal = store.terminal;
  return <section className="database-query-pane" hidden={!active} aria-label={`SQL · ${profile?.config.name ?? "数据库"}`}>
    <div className="database-query-toolbar"><Button variant="ghost" disabled={!profile||submitting||!!approval} onClick={()=>setLibrary({initialSql:null})}>查询库</Button><Button variant="ghost" disabled={!profile||!ready||submitting||!!approval} onClick={()=>setLibrary({initialSql:view.current?.getModel()?.getValue()??draft.current})}>保存收藏</Button><Button variant="ghost" disabled={!ready||submitting||!!approval} onClick={()=>{setBrowseRequest(null);setObjectBrowser(true);}}>对象浏览器</Button><Button variant="ghost" aria-pressed={paneView==="structure"} disabled={!ready||submitting||!!approval} onClick={()=>paneView==="structure"?setPaneView("query"):openStructureView()}>表数据/结构</Button><Button variant="ghost" disabled={submitting||!!approval} onClick={()=>setShowCapabilities(true)}>连接能力</Button><strong>{profile?.config.name ?? "数据库会话"}</strong><span>{production.production ? production.locked ? "生产 · 已锁定" : `生产 · 解锁剩余 ${production.remainingSeconds??0} 秒` : "读写"}</span>{profile?.config.target.kind === "network" && profile.config.target.tls.mode !== "verifyFull" ? <span className="database-warning">{profile.config.target.tls.mode === "disabled" ? "未加密" : "未验证证书"}</span> : null}<Button variant="primary" disabled={!ready || invalidated || running || submitting} onClick={() => void run()}>运行选区 / 脚本</Button><Button variant="ghost" disabled={!ready || invalidated || running || submitting || !!approval} onClick={() => void run("current")}>运行当前语句</Button><Button variant="ghost" disabled={!ready || running || submitting || !!approval || !engineInfo?.capabilities.supportsExplain} onClick={() => void explain("plan")}>查看计划</Button><Button variant="ghost" disabled={!ready || running || submitting || !!approval || !engineInfo?.capabilities.supportsExplainAnalyze} onClick={() => void explain("analyze")}>执行分析</Button><Button variant="ghost" disabled={!ready || formatting || !!approval} onClick={() => void formatSql()}>{formatting?"正在格式化…":"格式化"}</Button><Button variant="ghost" disabled={!running || cancelling || !store.identity} onClick={() => void cancel()}>{cancelling ? "正在取消…" : "取消"}</Button>
    {engineInfo?.cancellation==="permissionRequired"?<span className="database-warning">连接时未确认取消权限；停止操作可能隔离会话。</span>:null}
    {production.production && production.context.currentUser?<span>{production.context.currentUser} · {production.context.currentSchema??"无当前 schema"}</span>:null}
    {production.production && !production.locked?<Button variant="ghost" onClick={()=>void (async()=>{discardApproval();try{await api.relockDatabaseSession(target);}catch(error){setError(error instanceof Error?error.message:"重锁未完成。");}void refreshProduction();})()}>立即重锁</Button>:null}
    </div>{paneView==="structure"&&structureTarget?<DatabaseObjectDetail session={session} engine={profile?.config.engine??"postgres"} schema={structureTarget.schema} table={structureTarget.table} onInsert={sql=>{insertSql(sql);setPaneView("query");}} initialFilters={relatedFilters&&relatedFilters.schema===structureTarget.schema&&relatedFilters.table===structureTarget.table?relatedFilters.filters:undefined} autoLoad={!!relatedFilters&&relatedFilters.schema===structureTarget.schema&&relatedFilters.table===structureTarget.table&&relatedFilters.autoLoad} related={!!relatedFilters&&relatedFilters.schema===structureTarget.schema&&relatedFilters.table===structureTarget.table} onOpenRelatedRow={(schema,table,filters)=>{setRelatedFilters({schema,table,filters,autoLoad:false});setStructureTarget({schema,table});}}/>:null}<div hidden={paneView==="structure"} ref={split} className="database-query-split" style={{gridTemplateRows:`minmax(80px, ${ratio}fr) 8px minmax(100px, ${1-ratio}fr)`}}><div ref={host} className="database-sql-editor" id={`${splitId}-editor`} />
    <DatabaseSplitter value={ratio} container={()=>split.current} controls={`${splitId}-editor ${splitId}-output`} onPreview={setRatio} onCommit={ratio=>onEditorRatioChange?.(ratio)}/>
    <div className="database-query-output" id={`${splitId}-output`}>
    {invalidated?<p className="database-warning" role="status">连接已失效，事务、临时表和执行结果可能未知；请从连接列表重新连接，系统不会自动重放 SQL。</p>:null}
    {production.auditIncomplete?<p className="database-warning" role="status">本机生产操作记录不完整，请检查存储；SQL 不会自动重试。</p>:null}
    {error ? <p className="database-error" role="alert">{error}</p> : null}
    <div className="database-result-switch"><Button variant="ghost" aria-pressed={resultView==="results"} onClick={()=>setResultView("results")}>结果</Button><Button variant="ghost" aria-pressed={resultView==="messages"} onClick={()=>setResultView("messages")}>消息 ({store.messages.length})</Button><SelectMenu ariaLabel="当前查询结果集" value={setId} onChange={setSetId} options={[...store.sets.values()].map(set => ({ value: set.id, label: `结果 ${set.id} · ${set.rows.toLocaleString()} 行` }))} /><span>{store.affected.map(item => `语句 ${item.statement + 1}: ${item.rows} 行`).join(" · ")}</span></div>
    <div className="database-result-panel" hidden={resultView!=="results"}>{setId ? <DatabaseResultGrid key={`${store.identity?.queryId}:${setId}`} store={store} setId={setId} active={active && resultView==="results"} exportFull={store.submittedSql?{target,sql:store.submittedSql}:undefined} foreignKeys={resultRelations.edges.length?{edges:resultRelations.edges,open:openRelatedResult}:undefined} /> : <div className="database-empty">{running ? "正在读取结果…" : "运行 SQL 后在此查看结果"}</div>}</div>
    <DatabaseMessages store={store} active={active && resultView==="messages"} />
    </div></div>
    {active&&library&&profile?<DatabaseQueryLibrary profile={profile} spaces={spaces} spaceId={spaceId} initialSql={library.initialSql} readDraft={()=>({version:view.current?.getModel()?.getVersionId()??null,hasText:!!draft.current.trim()})} onOpen={(sql,version)=>{if(frozen.current)throw new Error("SQL 会话正在关闭，当前草稿保留。");const instance=view.current;const model=instance?.getModel();if(!instance||!model||model.getVersionId()!==version)throw new Error("SQL 已变化，请重新打开收藏或历史。");instance.pushUndoStop();instance.executeEdits("database-library",[{range:model.getFullModelRange(),text:sql,forceMoveMarkers:true}]);instance.pushUndoStop();}} onClose={()=>setLibrary(null)}/>:null}
    {active&&objectBrowser?<DatabaseObjectBrowser key={`${browseRequest?.nonce??0}:${browseRequest?.schema??""}:${browseRequest?.table??""}`} session={session} engine={profile?.config.engine??"postgres"} initial={browseRequest?{schema:browseRequest.schema,table:browseRequest.table}:undefined} onInsert={sql=>{insertSql(sql);setObjectBrowser(false);}} onClose={()=>{setBrowseRequest(null);setObjectBrowser(false);}}/>:null}
    {active && showCapabilities?<DatabaseCapabilitiesDialog title="当前连接能力" items={engineInfo?[engineInfo]:[]} loading={capabilityLoading} error={capabilityError} onRefresh={()=>void refreshCapabilities()} onClose={()=>setShowCapabilities(false)}/>:null}
    {active && approval?<DatabaseApprovalDialog key={approval.approvalId} approval={approval} status={production} busy={submitting} error={approvalError} onCancel={discardApproval} onConfirm={(name,scope)=>void confirm(name,scope)}/>:null}
    <footer className="database-query-status" role="status">{planMode?`${planMode==="analyze"?"实际执行分析":"查看计划"} · `:""}{running ? store.phase==="queued"?"排队中":"执行中" : terminal ? outcomeLabels[terminal.outcome] : "就绪"}{terminal ? ` · ${terminal.rowsRead} 行 · ${(Number(terminal.elapsedMicros) / 1000).toFixed(1)} ms · ${transactionLabels[terminal.transactionState]}` : ""}{terminal?.truncation ? ` · 结果已截断（${truncationLabels[terminal.truncation]}）` : ""}</footer>
  </section>;
}
