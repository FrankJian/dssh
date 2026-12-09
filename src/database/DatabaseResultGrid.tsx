import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { Button } from "../ui/Button";
import { SelectMenu } from "../ui/SelectMenu";
import { selectedCells, selectionBounds, selectionTsv, type GridPoint, type GridSelection } from "./selectionData";
import { DatabaseValueDialog } from "./DatabaseValueDialog";
import { DatabaseExportDialog } from "./DatabaseExportDialog";
import type { SelectionStatistics } from "./resultAnalysis";
import { DatabaseResultStore, blockHasTruncatedValues, type Cell } from "./resultStore";
import type {DatabaseQueryTarget} from "../models/database";
import type {RelationEdge} from "./relationGraph";
import {relatedRowJump} from "./resultGridRelations";
import {markFirstRowVisible} from "./performanceProbe";

export interface ResultForeignKeyJump {
  edges:ReadonlyArray<RelationEdge>;
  open(edge:RelationEdge,values:ReadonlyArray<string>):void;
}
export function DatabaseResultGrid({ store, setId, active, exportFull, foreignKeys }: { store: DatabaseResultStore; setId: string; active: boolean; exportFull?:{target:DatabaseQueryTarget;sql:string}; foreignKeys?:ResultForeignKeyJump }) {
  useSyncExternalStore(active ? store.subscribe : () => () => {}, store.snapshot);
  const set = store.sets.get(setId);
  const rowBase = set?.evictedThrough ?? 0;
  const gridId=useId();
  const scroller = useRef<HTMLDivElement>(null);
  const position=useRef({top:0,left:0,base:rowBase});const visible=useRef(active);const restoring=useRef(false);const restoreFrame=useRef<number|null>(null);
  function stopRestore(){if(restoreFrame.current!==null)cancelAnimationFrame(restoreFrame.current);restoreFrame.current=null;restoring.current=false;}
  function rememberPosition(){const element=scroller.current;if(active&&!restoring.current&&element&&element.clientWidth>0&&element.clientHeight>0)position.current={top:element.scrollTop,left:element.scrollLeft,base:rowBase};}
  const [selection, setSelection] = useState<GridSelection | null>(null);
  const [pinned,setPinned]=useState(0);
  const [resized,setResized]=useState<Record<number,number>>({});
  const [detail, setDetail] = useState<Cell | null>(null);
  const [exporting,setExporting]=useState(false);
  const [statistics,setStatistics]=useState<SelectionStatistics|null>(null);
  const [jumpError,setJumpError]=useState("");
  const [analyzing,setAnalyzing]=useState(false);
  const analysis=useRef<Worker|null>(null);
  const analysisTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const [error, setError] = useState("");
  useEffect(()=>{
    const open=()=>{if(active&&(set?.rows??0)>0&&rowBase===0)setExporting(true);};
    window.addEventListener("dssh:database-export-open",open);
    return()=>window.removeEventListener("dssh:database-export-open",open);
  },[active,set?.rows,rowBase]);
  useLayoutEffect(()=>{
    if(!active||!set?.rows||rowBase!==0)return;
    const frame=requestAnimationFrame(()=>markFirstRowVisible());
    return()=>cancelAnimationFrame(frame);
  },[active,set?.rows,rowBase,setId]);
  const sampledRows = Math.min(set?.rows ?? 0, 200);
  const sampledWidths = useMemo(() => set?.columns.map((column, index) => {
    let chars = Math.min(32, column.name.length + 2);
    const sampleEnd = Math.min(sampledRows, Math.max(1, Math.floor(20_000 / set.columns.length)));
    for (let row = set.evictedThrough; row < sampleEnd; row++) chars = Math.max(chars, Math.min(48, store.cell(setId, row, index)?.value.length ?? 0));
    return Math.max(100, Math.min(360, chars * 8 + 24));
  }) ?? [], [set?.columns, sampledRows, setId, store]);
  const widths=useMemo(()=>sampledWidths.map((width,index)=>resized[index]??width),[sampledWidths,resized]);
  const rows = useVirtualizer({ enabled:active, initialOffset:()=>Math.max(0,position.current.top+(position.current.base-rowBase)*30), count: (set?.rows ?? 0) - rowBase, getScrollElement: () => scroller.current, estimateSize: () => 30, overscan: 6 });
  const columns = useVirtualizer({ enabled:active, initialOffset:()=>position.current.left, horizontal: true, count: widths.length, getScrollElement: () => scroller.current, estimateSize: index => widths[index], overscan: 2, scrollPaddingStart:widths.slice(0,pinned).reduce((sum,width)=>sum+width,0), rangeExtractor: range=>[...new Set([...Array.from({length:pinned},(_,i)=>i),...defaultRangeExtractor(range)])].sort((a,b)=>a-b) });
  useEffect(()=>columns.measure(),[widths,columns]);
  useLayoutEffect(()=>{
    const wasVisible=visible.current;visible.current=active;
    if(!active){stopRestore();return;}
    if(wasVisible)return;
    const saved={...position.current,top:Math.max(0,position.current.top+(position.current.base-rowBase)*30),base:rowBase};position.current=saved;restoring.current=true;
    const restore=()=>{const element=scroller.current;if(!element)return;rows.scrollToOffset(saved.top);columns.scrollToOffset(saved.left);element.scrollTop=saved.top;element.scrollLeft=saved.left;};
    restore();restoreFrame.current=requestAnimationFrame(()=>{restoreFrame.current=null;restore();restoring.current=false;});
    return stopRestore;
  },[active,setId]);
  useEffect(()=>stopRestore,[]);
  const offsets=useMemo(()=>{let total=0;return widths.map(width=>{const start=total;total+=width;return start;});},[widths]);
  const bounds=selection?selectionBounds(selection):null;
  const clampWidth=(width:number)=>Math.max(80,Math.min(720,width));
  const resize=(index:number,width:number)=>setResized(old=>({...old,[index]:clampWidth(width)}));
  const cellStyle=(index:number,start:number,size:number)=>({top:0,left:index<pinned?offsets[index]:start,width:size,...(index<pinned?{position:"sticky" as const,display:"inline-block",verticalAlign:"top",zIndex:3}:{})});
  function select(point:GridPoint,extend:boolean){setSelection(old=>({anchor:extend&&old?old.anchor:point,focus:point}));scroller.current?.focus({preventScroll:true});}
  const stopAnalysis=()=>{analysis.current?.terminate();analysis.current=null;clearTimeout(analysisTimer.current);};
  useEffect(()=>{stopAnalysis();setStatistics(null);setAnalyzing(false);return stopAnalysis;},[selection,active,setId]);
  function analyze(){
    if(!selection || !set || analysis.current)return;
    try{
      const cells=selectedCells(selection,(row,col)=>store.cell(setId,row,col));
      const {left,right}=selectionBounds(selection);const numericColumns=set.columns.slice(left,right+1).map(col=>/^(int[248]?|integer|smallint|bigint|numeric|decimal|float[48]?|real|double precision)(?:\(|$)/i.test(col.typeName));
      const w=new Worker(new URL("./resultAnalysis.worker.ts",import.meta.url),{type:"module"});analysis.current=w;setAnalyzing(true);setError("");
      const fail=()=>{stopAnalysis();setAnalyzing(false);setError("选区统计未完成，请缩小范围。");};
      w.onerror=fail;w.onmessage=event=>{if(event.data.error){fail();return;}setStatistics(event.data.value);stopAnalysis();setAnalyzing(false);};
      analysisTimer.current=setTimeout(fail,3000);w.postMessage({kind:"statistics",cells,numericColumns});
    }catch(error){setError(error instanceof Error?error.message:"无法统计选区。");stopAnalysis();setAnalyzing(false);}
  }
  async function copy() {
    if (!selection) return;
    try { const text=selectionTsv(selectedCells(selection,(row,col)=>store.cell(setId,row,col)));await navigator.clipboard.writeText(text);setError(""); }
    catch(error){setError(error instanceof Error?error.message:"无法写入剪贴板。");}
  }
  function openRelatedRow(){
    if(!selection||!set||!foreignKeys)return;
    const [row]=selection.anchor;
    const cells=store.rowCells(setId,row);
    if(!cells){setJumpError("该结果行已从缓存淘汰，无法读取外键值。");return;}
    const result=relatedRowJump(foreignKeys.edges,set.columns,cells);
    if(!result.ok){setJumpError(result.message);return;}
    setJumpError("");foreignKeys.open(result.edge,result.values);
  }
  if (!set) return null;
  return <div className="database-results">
    <div className="database-result-actions"><span>已加载 {set.rows.toLocaleString()} 行{rowBase ? ` · 前 ${rowBase.toLocaleString()} 行已淘汰` : ""}</span><Button variant="ghost" disabled={!selection} onClick={() => void copy()}>复制选区</Button>{foreignKeys?.edges.length?<Button variant="ghost" disabled={!selection} onClick={openRelatedRow}>打开关联行</Button>:null}<Button variant="ghost" disabled={!selection||analyzing} onClick={analyze}>{analyzing?"正在统计…":"统计选区"}</Button><Button variant="ghost" disabled={set.rows===0||rowBase>0} onClick={()=>setExporting(true)}>导出已加载范围</Button><SelectMenu ariaLabel="固定前几列" value={String(pinned)} onChange={value=>setPinned(Number(value))} options={Array.from({length:Math.min(4,set.columns.length)+1},(_,i)=>({value:String(i),label:i?`固定前 ${i} 列`:"不固定列"}))} /></div>

    {error ? <p className="database-error" role="alert">{error}</p> : null}
    {jumpError ? <p className="database-error" role="alert">{jumpError}</p> : null}
    <div ref={scroller} className="database-grid-scroll" role="grid" aria-label="查询结果" aria-multiselectable="true" aria-activedescendant={selection?`${gridId}-${selection.focus[0]}-${selection.focus[1]}`:undefined} aria-rowcount={set.rows + 1} aria-colcount={set.columns.length} tabIndex={0} onScroll={rememberPosition} onWheelCapture={stopRestore} onPointerDownCapture={stopRestore} onKeyDownCapture={stopRestore} onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.target!==event.currentTarget) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="a") {event.preventDefault();if(set.rows>rowBase)setSelection({anchor:[rowBase,0],focus:[set.rows-1,set.columns.length-1]});return;}
      if(event.key==="Escape"){setSelection(null);return;}
      if(set.rows<=rowBase || !set.columns.length)return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") { event.preventDefault(); void copy(); return; }
      const [row, col] = selection?.focus??[rowBase,0]; let next:GridPoint = [row,col];
      if (event.key === "ArrowDown") next = [Math.max(rowBase, Math.min(set.rows - 1, row + 1)), col];
      else if (event.key === "ArrowUp") next = [Math.max(rowBase, row - 1), col];
      else if (event.key === "ArrowLeft") next = [row, Math.max(0, col - 1)];
      else if (event.key === "ArrowRight") next = [row, Math.min(set.columns.length - 1, col + 1)];
      else if (event.key === "Enter") { setDetail(store.cell(setId, row, col)); event.preventDefault(); return; }
      else return;
      event.preventDefault(); select(next,event.shiftKey); rows.scrollToIndex(next[0] - rowBase,{align:"auto"}); if(next[1]>=pinned)columns.scrollToIndex(next[1],{align:"auto"});
    }}>
      <div style={{ width: columns.getTotalSize(), minWidth: "100%" }}>
        <div role="row" className="database-grid-header" style={{ height: 34 }}>{columns.getVirtualItems().map(column => <div key={column.index} role="columnheader" className={column.index<pinned?"database-pinned-cell":""} aria-colindex={column.index + 1} style={cellStyle(column.index,column.start,column.size)} title={set.columns[column.index].typeName}>{set.columns[column.index].name}<small>{set.columns[column.index].typeName}</small><span className="database-column-resize" role="separator" aria-label={`调整 ${set.columns[column.index].name} 列宽`} aria-orientation="vertical" aria-valuemin={80} aria-valuemax={720} aria-valuenow={Math.round(column.size)} tabIndex={0}
          onKeyDown={event=>{if(event.key!=="ArrowLeft"&&event.key!=="ArrowRight")return;event.preventDefault();event.stopPropagation();resize(column.index,column.size+(event.key==="ArrowRight"?10:-10));}}
          onPointerDown={event=>{if(event.button!==0)return;event.preventDefault();const element=event.currentTarget;const origin=event.clientX,width=column.size;element.setPointerCapture(event.pointerId);element.onpointermove=move=>resize(column.index,width+move.clientX-origin);const stop=()=>{element.onpointermove=null;element.onpointerup=null;element.onpointercancel=null;};element.onpointerup=stop;element.onpointercancel=stop;}} /></div>)}</div>
        <div style={{ position: "relative", height: rows.getTotalSize() }}>{rows.getVirtualItems().map(row => <div role="row" aria-rowindex={row.index + rowBase + 2} key={row.index} className="database-grid-row" style={{ position: "absolute", top: row.start, height: row.size, width: "100%" }}>{columns.getVirtualItems().map(column => {
          const actual = row.index + rowBase; const cell = store.cell(setId, actual, column.index);
          return <div key={column.index} role="gridcell" id={`${gridId}-${actual}-${column.index}`} aria-colindex={column.index + 1} aria-selected={!!bounds && actual>=bounds.top && actual<=bounds.bottom && column.index>=bounds.left && column.index<=bounds.right} className={`${cell?.isNull?"database-null":""} ${column.index<pinned?"database-pinned-cell":""}`} style={cellStyle(column.index,column.start,column.size)} onPointerDown={event=>{if(event.button===0)select([actual,column.index],event.shiftKey);}} onPointerEnter={event=>{if(event.buttons===1)select([actual,column.index],true);}} onDoubleClick={() => setDetail(cell)}>{cell ? cell.isNull ? "NULL" : `${cell.binary ? "\\x" : ""}${cell.value}${cell.truncated ? "… [预览]" : ""}` : "已淘汰"}</div>;
        })}</div>)}</div>
      </div>
    </div>
    {statistics?<p className="database-selection-statistics" role="status">选区 {statistics.cells} 格 · NULL {statistics.nulls} · 空字符串 {statistics.empty}{statistics.numeric?` · 数值 ${statistics.numeric} · 合计 ${statistics.sum} · 最小 ${statistics.min} · 最大 ${statistics.max}`:""}{statistics.excluded?` · ${statistics.excluded} 个数值超出统计范围`:""}</p>:null}
    {active && detail ? <DatabaseValueDialog cell={detail} onClose={()=>setDetail(null)} /> : null}
    {active && exporting ? <DatabaseExportDialog source={set} sourceLabel={`结果 ${set.id}`} rowsTruncated={!!store.terminal?.truncation} valuesTruncated={set.blocks.some(blockHasTruncatedValues)} cell={(row,column)=>store.cell(setId,row,column)} row={row=>store.rowCells(setId,row)} full={exportFull} onClose={()=>setExporting(false)} /> : null}
  </div>;
}
