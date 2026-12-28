import {DatabaseOutputPortal} from './DatabaseOutputPortal';
import {resultSetLabel} from './gridEditing';
import {DatabaseSchemaPicker} from './DatabaseSchemaPicker';
import {quoteDatabaseIdentifier} from './sqlObject';
import type {CompletionSource} from './completion';
import {Icon} from '../ui/Icon';
import {parseDatabasePaneSnapshot,type DatabasePaneSnapshot} from './handoffSnapshot';
import { useEffect, useRef, useState, useSyncExternalStore, useId, useLayoutEffect, useImperativeHandle, type Ref } from "react";
import type { editor } from "monaco-editor";
import type { DatabaseEngineInfo, DatabaseProfile, DatabaseQueryEvent, DatabaseQuerySubscription, DatabaseSession } from "../models/database";
import * as api from "../services/database";
import { Button } from "../ui/Button";
import { loadMonaco, refreshMonacoTheme } from "../sftp/monacoLoader";
import { DatabaseResultStore, sameQuery } from "./resultStore";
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
export interface DatabaseQueryPaneHandle {insertSql(sql:string):void;snapshotHandoff():string;getSql():string;identity():unknown;revision():number;busy():boolean;freeze():void;thaw():void;detach():void;focusSql():void;run(action:"run"|"script"|"current"|"cancel"|"explain"|"save"|"export"):void;openObject(table:string,schema:string|null):void;openSaved(id:string):void;openHistory(id:string):void}
export function DatabaseQueryPane({ outputHost, session, profile, active, onDirty, editorRatio=.45, onEditorRatioChange, ref, onRunning, initialSql="", handoffSnapshot, onHandoffRestored, onOpenTable, openRequest=null }: {outputHost?:HTMLElement|null;ref?:Ref<DatabaseQueryPaneHandle>;onRunning?:(id:string,running:boolean)=>void;onOpenTable?:(schema:string|null,table:string,filters?:BrowseFilterDraft[],autoLoad?:boolean)=>void;initialSql?:string;handoffSnapshot?:DatabasePaneSnapshot;onHandoffRestored?:(id:string)=>void;editorRatio?:number;onEditorRatioChange?:(ratio:number)=>void; session: DatabaseSession; profile: DatabaseProfile | undefined; active: boolean; openRequest?:{kind:"object"|"saved"|"history";id:string;schema:string|null;table:string;nonce:number}|null; onDirty: (id: string, dirty: boolean) => void }) {
  const openTableRef=useRef(onOpenTable);openTableRef.current=onOpenTable;
  const [restoredTrimmed]=useState(!!handoffSnapshot?.results.trimmed);
  const [ratio,setRatio]=useState(handoffSnapshot?.layout.ratio??editorRatio);
  const split=useRef<HTMLDivElement>(null);const splitId=useId();
  useEffect(()=>setRatio(editorRatio),[editorRatio]);
  const [library,setLibrary]=useState<{initialSql:string|null;initialTab?:"history"}|null>(null);
  const [browseRequest,setBrowseRequest]=useState<{schema:string|null;table:string;nonce:number}|null>(null);
  const handledPaletteRequest=useRef(0);
  const [objectBrowser,setObjectBrowser]=useState(false);
  const [paneView,setPaneView]=useState<"query"|"structure">("query");
  const [structureTarget,setStructureTarget]=useState<{schema:string|null;table:string}|null>(null);
  const [relatedFilters,setRelatedFilters]=useState<{schema:string|null;table:string;filters:BrowseFilterDraft[];autoLoad:boolean}|null>(null);
  const browseStateEpoch=useRef(0);
  function openStructureView(){
    if(structureTarget){if(openTableRef.current)openTableRef.current(structureTarget.schema,structureTarget.table);else setPaneView("structure");return;}
    const current=++browseStateEpoch.current;
    void api.getDatabaseBrowseState(session.profileId).then(state=>{
      if(!mounted.current||current!==browseStateEpoch.current)return;
      if(state){setStructureTarget({schema:state.schema,table:state.table});if(openTableRef.current)openTableRef.current(state.schema,state.table);else setPaneView("structure");}
      else setError("尚未选择对象，请先打开对象浏览器。");
    }).catch(reason=>{if(mounted.current&&current===browseStateEpoch.current)setError(reason instanceof Error?reason.message:"无法读取上次浏览的数据库对象。");});
  }
  const [planMode,setPlanMode]=useState<"plan"|"analyze"|null>(null);
  const [engineInfo,setEngineInfo]=useState<DatabaseEngineInfo|null>(null);
  const [showCapabilities,setShowCapabilities]=useState(false);
  const initialSchema=profile?.config.target.kind==="network"
    ?(["mysql","mariadb"].includes(profile.config.engine)?profile.config.target.database:profile.config.target.schema??"public"):"main";
  const [currentSchema,setCurrentSchema]=useState(initialSchema);
  const completionSource=useRef<CompletionSource|null>(null);
  const namespaceChange=useRef<{sql:string;schema:string}|null>(null);

  const [capabilityError,setCapabilityError]=useState("");
  const [capabilityLoading,setCapabilityLoading]=useState(false);
  const capabilityEpoch=useRef(0);
  const [store] = useState(() => new DatabaseResultStore());
  useSyncExternalStore(active ? store.subscribe : noopSubscribe, store.snapshot);
  const stopUnconfirmed = store.terminal?.outcome === "unknown" && store.terminal.failure?.code === "database_query_cancel_requested";
  const invalidated = stopUnconfirmed || session.status === "invalidated" || session.status === "closed";
  const cancelRef = useRef<() => void>(() => {});
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<editor.IStandaloneCodeEditor | null>(null);
  // After mount Monaco owns the draft. Only materialize text when an operation needs it.
  const seed = useRef(initialSql);
  const readSql = () => view.current?.getModel()?.getValue() ?? seed.current;
  const seedApplied=useRef(!!initialSql);
  const frozen=useRef(false);
  const dirty = useRef(false);
  const dirtyCallback = useRef(onDirty); dirtyCallback.current = onDirty;
  const gridPending=useRef(new Map<string,{count:number;busy:boolean}>());
  const gridHasPending=()=>[...gridPending.current.values()].some(item=>item.count>0||item.busy);
  function gridPendingChanged(id:string,count:number,busy:boolean){gridPending.current.set(id,{count,busy});dirtyCallback.current(session.id,dirty.current||gridHasPending());}

  useLayoutEffect(()=>{if(!initialSql||seedApplied.current)return;seedApplied.current=true;if(dirty.current||seed.current)return;seed.current=initialSql;view.current?.getModel()?.setValue(initialSql);dirty.current=true;dirtyCallback.current(session.id,true);},[initialSql,session.id]);
  const runRef = useRef<() => void>(() => {});
  const epoch = useRef(0);
  const mounted = useRef(false);
  const [submitting,setSubmitting]=useState(false);const submittingRef=useRef(false);
  const target={sessionId:session.id,sessionGeneration:session.generation};
  const composing=useRef(false);
  const formatter=useRef<Worker|null>(null);
  const formatRef=useRef<()=>void>(()=>{});
  const currentRef=useRef<()=>void>(()=>{});
  const editorMenuAction=useRef<(id:string)=>void>(()=>{});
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
  const captureHandoff=useRef<()=>string>(()=>{throw new Error("数据库页面尚未准备好。");});
  const paneIdentity=useRef(Symbol());
  const closingBusy=useRef(false);closingBusy.current=running;
  useImperativeHandle(ref,()=>({insertSql:sql=>{setPaneView("query");insertSql(sql);},identity:()=>paneIdentity.current,revision:()=>view.current?.getModel()?.getVersionId()??0,busy:()=>gridHasPending()||closingBusy.current||submittingRef.current,snapshotHandoff:()=>captureHandoff.current(),freeze:()=>{frozen.current=true;view.current?.updateOptions({readOnly:true});},thaw:()=>{frozen.current=false;view.current?.updateOptions({readOnly:false});},detach:()=>{frozen.current=true;epoch.current++;setRunning(false);setCancelling(false);setSubmitting(false);submittingRef.current=false;view.current?.updateOptions({readOnly:true});},getSql:()=>{const value=readSql();if(value.length>2*1024*1024||new TextEncoder().encode(value).byteLength>2*1024*1024)throw new Error("SQL 草稿超过复制上限，原标签保留。");return value;},focusSql:()=>view.current?.focus(),run:action=>{if(action==="run")runRef.current();else if(action==="script")void run("selectionOrScript",true);else if(action==="current")currentRef.current();else if(action==="cancel")cancelRef.current();else if(action==="explain")void explain("plan");else if(action==="save")saveRef.current();else exportRef.current();},openObject:(table,schema)=>{if(openTableRef.current){openTableRef.current(schema,table);return;}setStructureTarget({schema,table});setPaneView("structure");},openSaved:id=>{void openSaved(id);},openHistory:id=>{void openHistory(id);}}),[]);
  useEffect(()=>{if(!active||!browseRequest)return;setObjectBrowser(true);},[active,browseRequest]);
  useEffect(()=>{if(structureTarget)setPaneView("structure");},[structureTarget]);
  useEffect(()=>{
    if(!active)return;
    const handle=(event:Event)=>{
      const detail=(event as CustomEvent<{kind:"object"|"saved"|"history";id?:string;table?:string;schema?:string|null}>).detail;
      if(detail.kind==="object"&&detail.table){if(openTableRef.current){openTableRef.current(detail.schema??null,detail.table);return;}setStructureTarget({schema:detail.schema??null,table:detail.table});setPaneView("structure");return;}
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
  const [visitedResults,setVisitedResults]=useState<Set<string>>(()=>new Set());
  useEffect(()=>setVisitedResults(new Set()),[store.identity?.queryId]);
  useEffect(()=>{if(setId)setVisitedResults(previous=>{const next=new Set(previous);next.delete(setId);next.add(setId);while(next.size>8)next.delete(next.values().next().value!);return next;});},[setId]);

  captureHandoff.current=()=>{
    if(running||submittingRef.current||formatter.current||!ready)throw new Error("数据库标签仍有运行任务，请稍后移窗。");
    const position=view.current?.getPosition();
    const snapshot:DatabasePaneSnapshot={version:1,sql:readSql(),submittedSql:store.submittedSql,results:store.capture(),layout:{ratio,setId,resultView,line:position?.lineNumber??1,column:position?.column??1,scrollTop:view.current?.getScrollTop()??0,scrollLeft:view.current?.getScrollLeft()??0}};
    const text=JSON.stringify(snapshot);parseDatabasePaneSnapshot(text);
    frozen.current=true;view.current?.updateOptions({readOnly:true});return text;
  };
  useLayoutEffect(()=>{
    if(!handoffSnapshot)return;
    store.restore(handoffSnapshot.results,handoffSnapshot.submittedSql);
    store.activateRestored({sessionId:session.id,sessionGeneration:session.generation,ownerWindow:session.ownerWindow,queryId:`handoff-${session.id}`,subscriptionGeneration:session.generation});
    setRatio(handoffSnapshot.layout.ratio);setSetId(store.sets.has(handoffSnapshot.layout.setId)?handoffSnapshot.layout.setId:store.sets.keys().next().value??'');setResultView(handoffSnapshot.layout.resultView);
  },[handoffSnapshot,store]);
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
  useEffect(() => { mounted.current = true;if(initialSql){dirty.current=true;dirtyCallback.current(session.id,true);} return () => { mounted.current = false; epoch.current++; formatter.current?.terminate();store.dispose(); }; }, [store]);
  useEffect(() => {
    if (!startedEditor) return;
    let disposed = false; let instance: editor.IStandaloneCodeEditor | null = null; let model: editor.ITextModel | null = null; let observer: MutationObserver | null = null;
    let completion: {dispose():void}|null = null;
    void loadMonaco().then(monaco => {
      if (disposed || !host.current) return;
      model = monaco.editor.createModel(seed.current, "sql", monaco.Uri.parse(`inmemory://dssh-database/${crypto.randomUUID()}.sql`));
      instance = monaco.editor.create(host.current, { model, readOnly:frozen.current, automaticLayout: true, minimap: { enabled: false }, fontSize: 13, lineHeight: 21, scrollBeyondLastLine: false, wordWrap: "off", renderLineHighlight:"all", quickSuggestions:{other:true,comments:false,strings:false}, quickSuggestionsDelay:150, suggestOnTriggerCharacters:true, snippetSuggestions:"bottom",suggestSelection:"first",wordBasedSuggestions:"off", suggest:{showWords:false}, ariaLabel: "数据库 SQL 编辑器", tabSize: 2 });
      view.current = instance;
      if(handoffSnapshot){instance.setPosition({lineNumber:handoffSnapshot.layout.line,column:handoffSnapshot.layout.column});instance.setScrollPosition({scrollTop:handoffSnapshot.layout.scrollTop,scrollLeft:handoffSnapshot.layout.scrollLeft});}
      completionSource.current={
        target:{sessionId:session.id,sessionGeneration:session.generation},
        defaultSchema:profile?.config.target.kind==="network"
          ?(["mysql","mariadb"].includes(profile.config.engine)?profile.config.target.database:profile.config.target.schema)
          :profile?.config.engine==="sqlite"?"main":null,
        engine:profile?.config.engine,
      };
      completion=registerDatabaseCompletion(monaco,model,completionSource.current);
      instance.onDidCompositionStart(()=>{composing.current=true;});instance.onDidCompositionEnd(()=>{composing.current=false;});
      instance.onDidChangeModelContent(() => {
        markInputStart();
        seedApplied.current = true;
        const next = !!model?.getValueLength();
        if (dirty.current !== next) {
          dirty.current = next;
          dirtyCallback.current(session.id, next || gridHasPending());
        }
        requestAnimationFrame(() => markInputVisible());
      });
      instance.addAction({ id: "dssh.database.run", label: "运行 SQL 选区或脚本", keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter], run: () => runRef.current() });
      instance.addAction({id:"dssh.database.current",label:"运行当前语句",run:()=>currentRef.current()});
      instance.addAction({id:"dssh.database.format",label:"格式化",run:()=>formatRef.current()});
      for(const [id,label] of [["analyze","执行分析"],["library","查询库"],["save","保存收藏"],["objects","对象浏览器"],["structure","表数据/结构"]]){
        instance.addAction({id:`dssh.database.${id}`,label,run:()=>editorMenuAction.current(id)});
      }
      observer = new MutationObserver(() => refreshMonacoTheme(monaco)); observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
      setReady(true);
      if(handoffSnapshot)onHandoffRestored?.(session.id);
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
      const inOutput=path?.closest(".database-query-output")?.id===`${splitId}-output`;
      if(!pane||(path?.closest(".database-query-pane")!==pane&&!inOutput))return;
      if(inOutput&&target?.closest('input,textarea,[contenteditable="true"]'))return;
      const canRun=ready&&!invalidated&&!running&&!submittingRef.current&&!frozen.current;
      const available:DatabaseShortcutId[]=[];
      if(canRun)available.push("databaseRun","databaseRunScript","databaseExplain");
      if(running&&!cancelling)available.push("databaseCancel");
      if(profile&&ready&&!submitting)available.push("databaseSaveQuery");
      if(active&&!running)available.push("databaseExport");
      const action=resolveDatabaseShortcut(event,available,{
        blocked:Boolean(target?.closest('.select-menu__popover,[role="dialog"],[aria-modal="true"],[role="menu"]')),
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
  },[active,cancelling,profile,ready,running,submitting]);
  async function refreshCapabilities(){
    const current=++capabilityEpoch.current;setCapabilityLoading(true);setCapabilityError("");
    try{const info=await api.getDatabaseCapabilities({sessionId:session.id,sessionGeneration:session.generation});if(mounted.current&&current===capabilityEpoch.current)setEngineInfo(info);}
    catch(error){if(mounted.current&&current===capabilityEpoch.current)setCapabilityError(error instanceof Error?error.message:"连接能力读取失败。");}
    finally{if(mounted.current&&current===capabilityEpoch.current)setCapabilityLoading(false);}
  }
  useEffect(()=>{if(active)void refreshCapabilities();return()=>{capabilityEpoch.current++;};},[active,session.id,session.generation]);
  function control(identity: DatabaseQuerySubscription) { return { queryId: identity.queryId, sessionGeneration: identity.sessionGeneration, subscriptionGeneration: identity.subscriptionGeneration }; }
  cancelRef.current = cancel;
  async function cancel() {
    if (!store.identity || store.terminal || !running || cancelling) return;
    const current = epoch.current;
    setCancelling(true);
    try {
      // Acknowledgement only means the request was received. Wait for finished.
      await api.cancelDatabaseQuery(control(store.identity));
    } catch {
      if (!mounted.current || epoch.current !== current || store.terminal) return;
      setCancelling(false);
      setError("停止请求未送达，查询可能仍在运行，请重试。");
    }
  }
  async function run(scope: "selectionOrScript" | "current" = "selectionOrScript", scriptOnly=false,explicitSql?:string) {
    if(invalidated || frozen.current || running || submittingRef.current || composing.current || !view.current || !ready)return;
    const model=view.current.getModel();const selection=view.current.getSelection();
    if (!model) return;
    let sql: string;
    try {
      sql=explicitSql??(scope==="current" ? currentSqlStatement(model.getValue(),model.getOffsetAt(view.current.getPosition()??{lineNumber:1,column:1}),profile?.config.engine as SqlDialect ?? "postgres")
        : scriptOnly ? model.getValue() : selection && !selection.isEmpty()?model.getValueInRange(selection):model.getValue());
    }catch(error){setError(error instanceof Error?error.message:"无法确定运行范围，请明确选择 SQL。");return;}
    if(gridHasPending()&&([...gridPending.current.values()].some(item=>item.busy)||!/^\s*(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*select\b/i.test(sql))){setError("请先结束单元格编辑或提交、还原表格更改。");return;}
    if(!sql.trim()){setError("请输入 SQL，或选择要执行的内容。");return;}
    submittingRef.current=true;setSubmitting(true);setError("");
    try {
      await submit(sql);
    }catch(error){if(mounted.current)setError(error instanceof Error?error.message:"无法准备本次 SQL。");}
    finally {submittingRef.current=false;if(mounted.current)setSubmitting(false);}
  }
  async function changeSchema(schema:string){
    if(schema===currentSchema||invalidated||running||submittingRef.current||frozen.current)return;
    const engine=profile?.config.engine??"postgres";
    if(!["mysql","mariadb","postgres","postgresql"].includes(engine))return;
    const identifier=quoteDatabaseIdentifier(engine,schema);
    const sql=engine==="mysql"||engine==="mariadb"?`USE ${identifier};`:`SET search_path TO ${identifier};`;
    namespaceChange.current={sql,schema};
    await run("selectionOrScript",false,sql);
  }
  async function explain(mode:"plan"|"analyze"){
    if(gridHasPending()){setError("请先提交或还原表格中的更改。");return;}
    if(invalidated || frozen.current || running || submittingRef.current || composing.current || !view.current || !ready)return;
    const model=view.current.getModel();const selection=view.current.getSelection();
    if(!model)return;
    let source:string;
    try{source=selection && !selection.isEmpty()?model.getValueInRange(selection):currentSqlStatement(model.getValue(),model.getOffsetAt(view.current.getPosition()??{lineNumber:1,column:1}),profile?.config.engine as SqlDialect ?? "postgres");}
    catch(error){setError(error instanceof Error?error.message:"无法确定分析范围，请明确选择 SQL。");return;}
    const planned=planStatement(source,mode,profile?.config.engine??"");
    if(!planned.ok){setError(planned.message);return;}
    submittingRef.current=true;setSubmitting(true);setError("");
    try{
      await submit(planned.sql,mode);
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
    const version=model.getVersionId();setError("");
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
    finally{stopFormatter();}
  }
  formatRef.current=()=>{void formatSql();};
  currentRef.current=()=>{if(active && !composing.current)void run("current");};
  saveRef.current=()=>{if(profile&&ready&&!submitting)setLibrary({initialSql:readSql()});};
  exportRef.current=()=>{if(active&&!running)window.dispatchEvent(new Event("dssh:database-export-open"));};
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
    if(openTableRef.current){openTableRef.current(edge.to.schema,edge.to.table,filters,true);return;}
    setRelatedFilters({schema:edge.to.schema,table:edge.to.table,filters,autoLoad:true});
    setStructureTarget({schema:edge.to.schema,table:edge.to.table});
    setPaneView("structure");
  }
  async function submit(sql:string,mode:"plan"|"analyze"|null=null) {
    const current = ++epoch.current;
    let identity: DatabaseQuerySubscription | null = null;
    setRunning(true); setError(""); setPlanMode(mode);
    const begin=(query:DatabaseQuerySubscription)=>{identity=query;gridPending.current.clear();dirtyCallback.current(session.id,dirty.current);store.begin(query,sql);setSetId("");setResultView("results");};
    const onEvent = (event: DatabaseQueryEvent) => {
      if (!mounted.current || epoch.current !== current || event.query.sessionId !== session.id || event.query.sessionGeneration !== session.generation) return;
      const currentQuery=identity??event.query;
      if (!identity) begin(currentQuery);
      if (!sameQuery(currentQuery, event.query)) return;
      try {
        if (!store.ingest(event)) return;
        if (event.body.kind === "batch") markFirstBatchReceived();
        if (event.body.kind === "columns") { const id = event.body.resultSetId; setSetId(previous => previous || id); }
        if (event.body.kind === "batch") void api.acknowledgeDatabaseBatch({ query: control(currentQuery), resultSetId: event.body.resultSetId, sequence: event.body.sequence }).catch(error => {
          if (mounted.current && epoch.current === current) { setError(error instanceof Error ? error.message : "结果确认失败。"); void api.cancelDatabaseQuery(control(currentQuery)).catch(() => {}); }
        });
        if(event.body.kind==="finished"&&namespaceChange.current?.sql===sql){
          if(event.body.outcome==="done"){
            const schema=namespaceChange.current.schema;
            setCurrentSchema(schema);
            if(completionSource.current)completionSource.current.defaultSchema=schema;
          }
          namespaceChange.current=null;
        }
        if (event.body.kind === "finished") { setRunning(false); setCancelling(false); if (event.body.failure && event.body.outcome !== "cancelled") setError(event.body.failure.message); }
      } catch (error) {
        setError(error instanceof Error ? error.message : "结果接收失败。");
        if (identity) void api.cancelDatabaseQuery(control(identity)).catch(() => {});
      }
    };
    try {
      const subscription = await api.executeDatabaseQuery({ target: { sessionId: session.id, sessionGeneration: session.generation }, sql }, onEvent);
      if (!mounted.current || epoch.current !== current) return;
      if (!identity) begin(subscription);
      else if (!sameQuery(identity, subscription)) throw new Error("数据库订阅已变化，请重新连接。");
    } catch (error) { if (mounted.current && epoch.current === current) { setRunning(false); setError(error instanceof Error ? error.message : "SQL 执行失败。"); } }
  }
  runRef.current = () => { if (active && !composing.current) void run(); };
  editorMenuAction.current=id=>{
    if(frozen.current||submittingRef.current||invalidated)return;
    if(id==="analyze"){if(engineInfo?.capabilities.supportsExplainAnalyze)void explain("analyze");return;}
    if(id==="library"){setLibrary({initialSql:null});return;}
    if(id==="save"){saveRef.current();return;}
    if(id==="objects"){setBrowseRequest(null);setObjectBrowser(true);return;}
    if(id==="structure")openStructureView();
  };
  const terminal = store.terminal;
  const stopTitle = cancelling ? "正在等待数据库确认停止…" : engineInfo?.cancellation === "permissionRequired"
    ? "停止查询（权限未确认，停止失败后可能需要重新连接）"
    : "停止查询";
  return <section className="database-query-pane" hidden={!active} aria-label={`SQL · ${profile?.config.name ?? "数据库"}`}>
    <div className="database-query-toolbar" role="toolbar" aria-label="Console 操作">
      <div className="database-query-actions" role="group" aria-label="查询执行">
        <Button variant="ghost" disabled={!ready||invalidated||running||submitting} onClick={()=>void run()} className="database-icon-only database-run-action" aria-label="运行选区 / 脚本" title="执行"><Icon name="play"/></Button>
        <Button variant="ghost" disabled={!ready||running||submitting||!engineInfo?.capabilities.supportsExplain} onClick={()=>void explain("plan")} className="database-icon-only" aria-label="查看计划" title="Explain Plan"><Icon name="gitBranch"/></Button>
        <Button variant="ghost" disabled={!profile||submitting} onClick={()=>setLibrary({initialSql:null,initialTab:"history"})} className="database-icon-only" aria-label="查询历史" title="查询历史"><Icon name="clock"/></Button>
        <span className="database-toolbar-divider"/>
        <Button variant="ghost" disabled={!running||cancelling||!store.identity} onClick={()=>void cancel()} aria-label={cancelling?"正在取消…":"取消"} title={stopTitle} aria-description={stopTitle} className="database-icon-only"><Icon name="stop"/></Button>
      </div>
      <div className="database-query-toolbar__identity" title={profile?.config.name??"数据库会话"}>
        <DatabaseSchemaPicker key={session.id+session.generation} session={session} value={currentSchema} disabled={!ready||invalidated||running||submitting||profile?.config.engine==="sqlite"} onChange={schema=>void changeSchema(schema)}/>
      </div>
      {profile?.config.target.kind==="network"&&profile.config.target.tls.mode!=="verifyFull"?<span className="database-warning" role="img" aria-label={profile.config.target.tls.mode==="disabled"?"未加密":"未验证证书"} title={profile.config.target.tls.mode==="disabled"?"未加密":"未验证证书"}><Icon name="shield"/></span>:null}
      <div className="database-query-actions" role="group" aria-label="连接">
        <Button variant="ghost" disabled={submitting} onClick={()=>setShowCapabilities(true)} className="database-icon-only" aria-label="连接能力" title="连接能力"><Icon name="ellipsis"/></Button>
      </div>
    </div>
    {paneView==="structure"&&structureTarget?<DatabaseObjectDetail session={session} engine={profile?.config.engine??"postgres"} schema={structureTarget.schema} table={structureTarget.table} onInsert={sql=>{insertSql(sql);setPaneView("query");}} initialFilters={relatedFilters&&relatedFilters.schema===structureTarget.schema&&relatedFilters.table===structureTarget.table?relatedFilters.filters:undefined} autoLoad={!!relatedFilters&&relatedFilters.schema===structureTarget.schema&&relatedFilters.table===structureTarget.table&&relatedFilters.autoLoad} related={!!relatedFilters&&relatedFilters.schema===structureTarget.schema&&relatedFilters.table===structureTarget.table} onOpenRelatedRow={(schema,table,filters)=>{setRelatedFilters({schema,table,filters,autoLoad:false});setStructureTarget({schema,table});}}/>:null}<div hidden={paneView==="structure"} ref={split} className="database-query-split" style={{gridTemplateRows:outputHost?"minmax(0,1fr)":`minmax(80px, ${ratio}fr) 8px minmax(100px, ${1-ratio}fr)`}}><div ref={host} className="database-sql-editor" id={`${splitId}-editor`} />
    {!outputHost&&<DatabaseSplitter value={ratio} container={()=>split.current} controls={`${splitId}-editor ${splitId}-output`} onPreview={setRatio} onCommit={ratio=>onEditorRatioChange?.(ratio)}/>}
    <DatabaseOutputPortal host={outputHost}>
    <div className="database-query-output" hidden={!active} aria-label="数据库输出" id={`${splitId}-output`}>
    {invalidated&&!stopUnconfirmed?<p className="database-warning" role="status">连接已失效，事务、临时表和执行结果可能未知；请从连接列表重新连接，系统不会自动重放 SQL。</p>:null}
    {stopUnconfirmed ? <p className="database-error" role="alert">无法确认查询已停止，执行结果未知。请重新连接并核对结果，系统不会自动重试。</p>
      : error ? <p className="database-error" role="alert">{error}</p> : null}
    {restoredTrimmed&&store.identity?.queryId.startsWith('handoff-')?<p className="database-warning" role="status">移窗结果受 1 MiB 快照预算限制，部分缓存已裁剪；未重新执行 SQL。</p>:null}
    <div className="database-result-switch" role="tablist" aria-label="数据库输出标签"><strong className="database-output-title">数据库输出</strong>
      <Button variant="ghost" role="tab" aria-selected={resultView==="messages"} onClick={()=>setResultView("messages")}><Icon name="terminalTool"/>输出{store.messages.length?` (${store.messages.length})`:''}</Button>
      {[...store.sets.values()].map(set=><Button key={set.id} variant="ghost" role="tab" aria-selected={resultView==="results"&&setId===set.id} onClick={()=>{setSetId(set.id);setResultView("results");}}><Icon name="columns"/>{resultSetLabel(set.columns,set.id)}</Button>)}
      <span>{store.affected.map(item=>`语句 ${item.statement+1}: ${item.rows} 行`).join(" · ")}</span>
    </div>
    <div className="database-result-panel" hidden={resultView!=="results"}>
      {[...store.sets.values()].filter(set=>set.id===setId||visitedResults.has(set.id)).map(set=><div key={`${store.identity?.queryId}:${set.id}`} className="database-result-tab-panel" hidden={setId!==set.id} role="tabpanel" aria-label={resultSetLabel(set.columns,set.id)}>
        <DatabaseResultGrid store={store} setId={set.id} active={active&&resultView==="results"&&setId===set.id}
          editing={{target,engine:profile?.config.engine??'',enabled:ready&&!running&&!invalidated&&!frozen.current&&store.sets.size===1,onPendingChange:(count,busy)=>gridPendingChanged(set.id,count,busy),refresh:()=>{const sql=store.submittedSql;if(sql)void run("selectionOrScript",false,sql);}}}
          onRefresh={()=>{const sql=store.submittedSql;if(sql)void run("selectionOrScript",false,sql);}} onCancel={cancel} cancelling={cancelling} stopTitle={stopTitle} running={running}
          exportFull={store.submittedSql?{target,sql:store.submittedSql}:undefined} foreignKeys={resultRelations.edges.length?{edges:resultRelations.edges,open:openRelatedResult}:undefined}/>
      </div>)}
    </div>
    <DatabaseMessages store={store} active={active && resultView==="messages"} />
    </div>
    </DatabaseOutputPortal></div>
    {active&&library&&profile?<DatabaseQueryLibrary profile={profile} initialSql={library.initialSql} initialTab={library.initialTab} readDraft={()=>({version:view.current?.getModel()?.getVersionId()??null,hasText:!!readSql().trim()})} onOpen={(sql,version)=>{if(frozen.current)throw new Error("SQL 会话正在关闭，当前草稿保留。");const instance=view.current;const model=instance?.getModel();if(!instance||!model||model.getVersionId()!==version)throw new Error("SQL 已变化，请重新打开收藏或历史。");instance.pushUndoStop();instance.executeEdits("database-library",[{range:model.getFullModelRange(),text:sql,forceMoveMarkers:true}]);instance.pushUndoStop();}} onClose={()=>setLibrary(null)}/>:null}
    {active&&objectBrowser?<DatabaseObjectBrowser key={`${browseRequest?.nonce??0}:${browseRequest?.schema??""}:${browseRequest?.table??""}`} session={session} engine={profile?.config.engine??"postgres"} initial={browseRequest?{schema:browseRequest.schema,table:browseRequest.table}:undefined} onInsert={sql=>{insertSql(sql);setObjectBrowser(false);}} onClose={()=>{setBrowseRequest(null);setObjectBrowser(false);}}/>:null}
    {active && showCapabilities?<DatabaseCapabilitiesDialog title="当前连接能力" items={engineInfo?[engineInfo]:[]} loading={capabilityLoading} error={capabilityError} onRefresh={()=>void refreshCapabilities()} onClose={()=>setShowCapabilities(false)}/>:null}
    <footer className="database-query-status" role="status">{planMode?`${planMode==="analyze"?"实际执行分析":"查看计划"} · `:""}{running ? store.phase==="queued"?"排队中":"执行中" : terminal ? outcomeLabels[terminal.outcome] : "就绪"}{terminal ? ` · ${terminal.rowsRead} 行 · ${(Number(terminal.elapsedMicros) / 1000).toFixed(1)} ms · ${transactionLabels[terminal.transactionState]}` : ""}{terminal?.truncation ? ` · 结果已截断（${truncationLabels[terminal.truncation]}）` : ""}</footer>
  </section>;
}
