import type {DatabaseExportFormat} from "../models/database.ts";
import type {Cell} from "./resultStore.ts";
import {csvHeader,exportRangeProblem,exportRow,type ExportColumn} from "./exportFormat.ts";

export interface LoadedExportSource {
  columns: ReadonlyArray<{name:string}>;
  rows: number;
  evictedThrough: number;
}

export interface LoadedExportOptions {
  source: LoadedExportSource;
  format: DatabaseExportFormat;
  cell(row:number,column:number):Cell|null;
  /** Optional block-aware reader; avoids one binary search per cell. */
  row?(row:number):Cell[]|null;
  path: string;
  overwrite: boolean;
  begin(path:string,overwrite:boolean):Promise<string>;
  append(id:string,data:string):Promise<unknown>;
  commit(id:string):Promise<unknown>;
  cancel(id:string):Promise<unknown>;
  onProgress?(rowsWritten:number,totalRows:number,bytes:number):void;
  signal?: AbortSignal;
}
export class ExportExistsError extends Error {}

/** Keep each IPC payload well below the backend's 4 MiB chunk guard. */
export const EXPORT_CHUNK_CHARS = 256 * 1024;

/**
 * Streams only the resident rows. A value that was truncated for display is
 * never emitted as if it were complete: CSV uses an explicit preview marker
 * and JSON Lines carries `{preview,truncated}`. If any row was evicted the
 * caller gets a range error before a destination is opened.
 */
export async function exportLoadedRows(options: LoadedExportOptions): Promise<{rows:number;bytes:number}> {
  const {source,format,cell,path,overwrite,begin,append,commit,cancel,onProgress,signal}=options;
  const readRow=options.row;
  const problem=exportRangeProblem(source.rows,source.evictedThrough);
  if(problem)throw new Error(problem);
  const columns:ExportColumn[]=source.columns.map(column=>({name:column.name}));
  let exportId:string|null=null;
  let rowsWritten=0;
  let bytes=0;
  let pending="";
  try{
    try{exportId=await begin(path,overwrite);}
    catch(error){
      if(error instanceof ExportExistsError)throw error;
      if(error instanceof Error&&"code" in error&&(error as {code?:unknown}).code==="database_export_exists")throw new ExportExistsError("目标文件已存在。");
      throw error;
    }
    const flush=async()=>{
      if(!pending)return;
      const data=pending;pending="";
      bytes=Number(await append(exportId!,data))||bytes+data.length;
      onProgress?.(rowsWritten,source.rows,bytes);
    };
    pending=format==="csv"?csvHeader(columns):"";
    for(let row=source.evictedThrough;row<source.rows;row++){
      if(signal?.aborted)throw new Error("导出已取消。");
      const cells=readRow?readRow(row):columns.map((_,column)=>{
        const value=cell(row,column);
        if(!value)throw new Error("导出范围内有批次已被淘汰，请重新执行查询。");
        return value;
      });
      if(!cells||cells.length!==columns.length)throw new Error("导出范围内有批次已被淘汰，请重新执行查询。");
      pending+=exportRow(format,columns,cells);
      rowsWritten++;
      if(pending.length>=EXPORT_CHUNK_CHARS)await flush();
    }
    await flush();
    if(signal?.aborted)throw new Error("导出已取消。");
    await commit(exportId);
    onProgress?.(rowsWritten,source.rows,bytes);
    return {rows:rowsWritten,bytes};
  }catch(error){
    if(exportId)await cancel(exportId).catch(()=>{});
    throw error;
  }
}
