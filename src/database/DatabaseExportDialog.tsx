import {useEffect,useRef,useState} from "react";
import {save as chooseSave} from "@tauri-apps/plugin-dialog";
import type {Cell} from "./resultStore";
import {Dialog} from "../ui/Dialog";
import {Button} from "../ui/Button";
import {SelectMenu} from "../ui/SelectMenu";
import type {DatabaseExportFormat} from "../models/database";
import type {DatabaseExportJob} from "../models/database";
import * as api from "../services/database";
import {exportLoadedRows, ExportExistsError, type LoadedExportSource} from "./exportRunner";
import type {DatabaseQueryTarget} from "../models/database";

interface Props {
  source: LoadedExportSource;
  sourceLabel: string;
  rowsTruncated: boolean;
  /** True when the preview is one page of a larger table, not a clipped query result. */
  pageTruncated?: boolean;
  valuesTruncated: boolean;
  cell(row:number,column:number):Cell|null;
  row?(row:number):Cell[]|null;
  /** Present only for SQL result tabs; table-browse previews are not re-runnable. */
  full?: {target:DatabaseQueryTarget;sql:string};
  onClose():void;
}

const FORMAT_OPTIONS=[{value:"csv",label:"CSV"},{value:"jsonl",label:"JSON Lines"}];

/**
 * Exports only the rows currently resident in the result store. A cancelled
 * or failed export never replaces an existing destination: staging happens in
 * the target directory and only a verified commit performs the rename.
 */
export function DatabaseExportDialog({source,sourceLabel,rowsTruncated,pageTruncated=false,valuesTruncated,cell,row,full,onClose}:Props){
  const [format,setFormat]=useState<DatabaseExportFormat>("csv");
  const [phase,setPhase]=useState<"choose"|"writing"|"done"|"cancelled"|"failed">("choose");
  const [mode,setMode]=useState<"loaded"|"full">("loaded");
  const [job,setJob]=useState<DatabaseExportJob|null>(null);
  const [progress,setProgress]=useState({rows:0,total:source.rows,bytes:0});
  const [error,setError]=useState("");
  const [pendingPath,setPendingPath]=useState<string|null>(null);
  const controller=useRef<AbortController|null>(null);
  const mounted=useRef(true);
  useEffect(()=>{
    mounted.current=true;
    return()=>{mounted.current=false;controller.current?.abort();};
  },[]);

  async function run(path:string,overwrite:boolean){
    controller.current=new AbortController();
    setPhase("writing");setError("");setPendingPath(null);
    try{
      await exportLoadedRows({
        source,format,cell,row,path,overwrite,
        signal:controller.current.signal,
        begin:api.beginDatabaseExport,
        append:api.appendDatabaseExport,
        commit:api.commitDatabaseExport,
        cancel:api.cancelDatabaseExport,
        onProgress:(rows,total,bytes)=>mounted.current&&setProgress({rows,total,bytes}),
      });
      if(mounted.current)setPhase("done");
    }catch(reason){
      if(!mounted.current)return;
      if(reason instanceof ExportExistsError){
        setPendingPath(path);setPhase("choose");setError("目标文件已存在。请确认覆盖，或关闭后选择其他位置。");
        return;
      }
      setError(reason instanceof Error?reason.message:"导出失败。");
      setPhase(controller.current.signal.aborted?"cancelled":"failed");
    }
  }

  async function choose(){
    if(!source.rows||phase==="writing")return;
    setError("");
    let path:string|null;
    try{path=await chooseSave({defaultPath:`duo-ssh-export.${format==="csv"?"csv":"jsonl"}`,filters:[{name:format==="csv"?"CSV":"JSON Lines",extensions:[format==="csv"?"csv":"jsonl"]}]});}
    catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:"无法选择导出位置。");return;}
    if(!path)return;
    await run(path,false);
  }

  function stop(){controller.current?.abort();}
  async function runFull(path:string,overwrite:boolean){
    if(!full)return;
    controller.current=new AbortController();
    setPhase("writing");setError("");setPendingPath(null);setJob(null);
    try{
      const started=await api.startFullDatabaseExport({target:full.target,sql:full.sql,format,path,overwrite});
      const poll=async()=>{
        while(mounted.current&&!controller.current?.signal.aborted){
          const status=await api.getFullDatabaseExportStatus(started.id);
          if(mounted.current)setJob(status);
          if(status.done)return status;
          await new Promise(resolve=>setTimeout(resolve,250));
        }
        return null;
      };
      const finished=await poll();
      if(!mounted.current)return;
      if(!finished||controller.current?.signal.aborted){
        await api.cancelFullDatabaseExport(started.id).catch(()=>{});
        setPhase("cancelled");return;
      }
      if(finished.message){setError(finished.message);setPhase("failed");return;}
      setPhase("done");
    }catch(reason){
      if(!mounted.current)return;
      if(reason instanceof Error&&"code" in reason&&(reason as {code?:string}).code==="database_export_exists"){
        setPendingPath(path);setPhase("choose");setError("目标文件已存在。请确认覆盖，或关闭后选择其他位置。");return;
      }
      setError(reason instanceof Error?reason.message:"全量导出失败。");
      setPhase(controller.current?.signal.aborted?"cancelled":"failed");
    }
  }
  async function chooseFull(){
    if(!full||phase==="writing")return;
    let path:string|null;
    try{path=await chooseSave({defaultPath:`duo-ssh-export-full.${format==="csv"?"csv":"jsonl"}`,filters:[{name:format==="csv"?"CSV":"JSON Lines",extensions:[format==="csv"?"csv":"jsonl"]}]});}
    catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:"无法选择导出位置。");return;}
    if(!path)return;
    await runFull(path,false);
  }
  const busy=phase==="writing";
  return <Dialog title="导出结果" className="database-export-dialog" busy={busy} initialFocusSelector="[data-export-cancel]" onClose={onClose}
    footer={<><Button data-export-cancel onClick={onClose} disabled={busy}>关闭</Button>{busy?<Button variant="danger" onClick={()=>{stop();if(job)void api.cancelFullDatabaseExport(job.id);}}>取消导出</Button>:pendingPath?<Button variant="primary" onClick={()=>void (mode==="full"?runFull(pendingPath,true):run(pendingPath,true))}>覆盖并导出</Button>:<Button variant="primary" onClick={()=>{setPhase("choose");void (mode==="full"?chooseFull():choose());}}>{mode==="full"?"选择位置并重新执行导出":"选择位置并导出"}</Button>}</>}>
    <section className="database-approval database-export">
      <dl>
        <dt>来源</dt><dd>{sourceLabel}</dd>
        <dt>范围</dt><dd>{mode==="full"?"服务器完整结果（重新执行只读查询）":`当前已加载结果 · ${source.rows.toLocaleString()} 行`} × {source.columns.length} 列</dd>
        <dt>格式</dt><dd><SelectMenu ariaLabel="导出格式" value={format} onChange={value=>setFormat(value as DatabaseExportFormat)} options={FORMAT_OPTIONS}/></dd>
        {full?<dt>范围选择</dt>:null}
        {full?<dd><SelectMenu ariaLabel="导出范围" value={mode} onChange={value=>setMode(value as "loaded"|"full")} options={[{value:"loaded",label:"仅当前已加载结果"},{value:"full",label:"重新执行并导出完整结果"}]}/></dd>:null}
      </dl>
      {mode==="full"?<p className="database-warning" role="status">全量导出会在独立只读连接上重新执行这条查询，结果可能与当前预览不同；写入、未知语句和有未结束事务的会话不会被自动重执行。</p>:null}
      {pageTruncated?<p className="database-warning" role="status">仅导出当前页；后续页和未加载范围不会包含在文件中。</p>:rowsTruncated?<p className="database-warning" role="status">查询结果曾达到行数或容量上限；这里只导出当前已加载范围，不代表服务器上的完整结果。</p>:null}
      {valuesTruncated?<p className="database-warning" role="status">部分单元格只保留预览；CSV 会标记预览，JSON Lines 使用 truncated 标记，不会冒充完整值。</p>:null}
      {busy?<p className="database-muted" role="status">正在写入 {progress.rows.toLocaleString()} / {progress.total.toLocaleString()} 行 · {(progress.bytes/1024).toFixed(1)} KiB</p>:null}
      {job?<p className="database-muted" role="status">已写入 {Number(job.rows).toLocaleString()} 行 · {(Number(job.bytes)/1024).toFixed(1)} KiB</p>:null}
      {phase==="done"?<p className="database-notice" role="status">导出完成，目标文件已原子替换。</p>:null}
      {phase==="cancelled"?<p className="database-warning" role="status">导出已取消，原目标文件未被替换。</p>:null}
      {error?<p className="database-error" role="alert">{error}</p>:null}
    </section>
  </Dialog>;
}
