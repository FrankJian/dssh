import {copyWithFeedback} from '../ui/copyWithFeedback';
import {Dialog} from '../ui/Dialog';
import {DatabaseInlineCellEditor} from './DatabaseInlineCellEditor';
import {Icon} from '../ui/Icon';
import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { Button } from "../ui/Button";
import {EditorContextMenu,type EditorMenuAnchor} from '../editor/EditorContextMenu';
import {EditorActionMenu,type EditorMenuItem} from '../editor/EditorActionMenu';
import {DatabaseTreeGlyph} from './DatabaseTreeGlyph';
import {useGridEditing,type GridEditingOptions} from './useGridEditing';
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
export function DatabaseResultGrid({ store, setId, active, exportFull, foreignKeys, editing, onRefresh, onCancel, cancelling=false, stopTitle="停止查询", running=false }: { store: DatabaseResultStore; setId: string; active: boolean; exportFull?:{target:DatabaseQueryTarget;sql:string}; foreignKeys?:ResultForeignKeyJump;editing?:GridEditingOptions;onRefresh?:()=>void;onCancel?:()=>void;cancelling?:boolean;stopTitle?:string;running?:boolean }) {
  useSyncExternalStore(active ? store.subscribe : () => () => {}, store.snapshot);
  const set = store.sets.get(setId);
  const rowBase = set?.evictedThrough ?? 0;
  const edits=useGridEditing(store,setId,active,editing);
  const [sort,setSort]=useState<{column:number;direction:1|-1}|null>(null);
  const [filters,setFilters]=useState<Record<number,string>>({});
  const [filterColumn,setFilterColumn]=useState<number|null>(null);
  const [filterDraft,setFilterDraft]=useState('');
  const [viewRows,setViewRows]=useState<number[]|null>(null);
  const [selectedRows,setSelectedRows]=useState<Set<number>>(()=>new Set());
  const rowAnchor=useRef<number|null>(null);
  const rowDrag=useRef<{anchor:number;base:Set<number>}|null>(null);
  const sourceTotalRows=(set?.rows??0)+edits.inserted.length;
  const insertedKey=edits.inserted.join(',');
  const displayRows=useMemo(()=>viewRows?[...viewRows,...edits.inserted]:null,[viewRows,insertedKey]);
  const totalRows=displayRows?displayRows.length+rowBase:sourceTotalRows;
  const actualRow=(index:number)=>displayRows?.[index]??(index+rowBase<(set?.rows??0)?index+rowBase:edits.inserted[index+rowBase-(set?.rows??0)]);
  const rowPositions=useMemo(()=>displayRows?new Map(displayRows.map((id,index)=>[id,index])):null,[displayRows]);
  const rowIndex=(id:number)=>rowPositions?(rowPositions.get(id)??-1):id<(set?.rows??0)?id-rowBase:(set?.rows??0)-rowBase+edits.inserted.indexOf(id);
  const dataVersion=store.snapshot();
  useEffect(()=>{
    if(!sort&&!Object.values(filters).some(Boolean)){setViewRows(null);return;}
    const count=(set?.rows??0)-rowBase;
    if(count>100000){setError('请将查询结果限制在 100,000 行内，再对已加载结果排序筛选。');setSort(null);setFilters({});return;}
    let current=true;
    const worker=new Worker(new URL('./resultView.worker.ts',import.meta.url),{type:'module'});
    let bytes=0;const fields=[...new Set([...(sort?[sort.column]:[]),...Object.keys(filters).filter(key=>filters[Number(key)]).map(Number)])];
    if(count*fields.length>200000){worker.terminate();setError("排序筛选范围超过 200,000 格，请缩小查询范围。");setSort(null);setFilters({});return;}
    const encoder=new TextEncoder();
    const data=[];
    for(let i=0;i<count;i++){const id=i+rowBase;const values=fields.map(col=>{const cell=store.cell(setId,id,col);bytes+=encoder.encode(cell?.value??'').byteLength;return cell?.isNull?null:cell?.value??null;});if(bytes>8*1024*1024){worker.terminate();setError('排序筛选字段超过 8 MiB，请缩小查询范围。');setSort(null);setFilters({});return;}data.push({id,values});}
    worker.onmessage=event=>{worker.terminate();if(!current)return;setViewRows(event.data);setSelectedRows(new Set());rowAnchor.current=null;rowDrag.current=null;setSelection(null);rows.scrollToOffset(0);};
    worker.onerror=()=>{worker.terminate();if(current)setError('结果排序筛选未完成。');};
    worker.postMessage({data,fields,sort:sort?{...sort,numeric:/^(int[248]?|integer|smallint|bigint|numeric|decimal|float[48]?|real|double)/i.test(set?.columns[sort.column]?.typeName??'')}:null,filters});
    return()=>{current=false;worker.terminate();};
  },[sort,filters,dataVersion]);
  function chooseRow(id:number,event:{shiftKey:boolean;ctrlKey:boolean;metaKey:boolean}){
    const anchor=event.shiftKey&&rowAnchor.current!==null?rowAnchor.current:id;
    const base=event.ctrlKey||event.metaKey?new Set(selectedRows):new Set<number>();
    if((event.ctrlKey||event.metaKey)&&!event.shiftKey&&base.has(id))base.delete(id);else{const a=rowIndex(anchor),b=rowIndex(id);for(let i=Math.min(a,b);i<=Math.max(a,b);i++)base.add(actualRow(i));}
    setSelectedRows(base);rowDrag.current={anchor,base:new Set(event.ctrlKey||event.metaKey?selectedRows:[])};if(!event.shiftKey)rowAnchor.current=id;
    setSelection({anchor:[id,0],focus:[id,0]});scroller.current?.focus({preventScroll:true});
  }
  function dragRow(id:number){const drag=rowDrag.current;if(!drag)return;const next=new Set(drag.base),a=rowIndex(drag.anchor),b=rowIndex(id);for(let i=Math.min(a,b);i<=Math.max(a,b);i++)next.add(actualRow(i));setSelectedRows(next);}
  useEffect(()=>{const stop=()=>{rowDrag.current=null;};window.addEventListener('pointerup',stop);window.addEventListener('pointercancel',stop);return()=>{window.removeEventListener('pointerup',stop);window.removeEventListener('pointercancel',stop);};},[]);
  function deleteSelection(){if(selectedRows.size)edits.removeRows(selectedRows);else if(selection)edits.remove(selection.focus[0]);}

  const [menu,setMenu]=useState<EditorMenuAnchor|null>(null);
  const [searchOpen,setSearchOpen]=useState(false);
  const [search,setSearch]=useState('');
  const gutter=Math.max(36,String(Math.max(1,totalRows)).length*7+16);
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
    const open=()=>{if(active&&(set?.rows??0)>0&&rowBase===0){if(edits.hasChanges){setError("请先提交或还原更改，再导出结果。");return;}setExporting(true);}};
    window.addEventListener("dssh:database-export-open",open);
    return()=>window.removeEventListener("dssh:database-export-open",open);
  },[active,set?.rows,rowBase,edits.hasChanges]);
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
    return Math.max(160, Math.min(400, chars * 8 + 64));
  }) ?? [], [set?.columns, sampledRows, setId, store]);
  const widths=useMemo(()=>sampledWidths.map((width,index)=>resized[index]??width),[sampledWidths,resized]);
  const editingRow=edits.editor?rowIndex(edits.editor.row):-1;
  const rows = useVirtualizer({ enabled:active, initialOffset:()=>Math.max(0,position.current.top+(position.current.base-rowBase)*30), count: totalRows - rowBase, getScrollElement: () => scroller.current, estimateSize: () => 30, overscan: 6,rangeExtractor:range=>[...new Set([...defaultRangeExtractor(range),...(editingRow>=0&&editingRow<totalRows-rowBase?[editingRow]:[])])].sort((a,b)=>a-b) });
  const columns = useVirtualizer({ enabled:active, initialOffset:()=>position.current.left, horizontal: true, count: widths.length, getScrollElement: () => scroller.current, estimateSize: index => widths[index], overscan: 2, paddingStart:gutter, scrollPaddingStart:gutter+widths.slice(0,pinned).reduce((sum,width)=>sum+width,0), rangeExtractor: range=>[...new Set([...Array.from({length:pinned},(_,i)=>i),...(edits.editor?[edits.editor.column]:[]),...defaultRangeExtractor(range)])].sort((a,b)=>a-b) });
  useEffect(()=>columns.measure(),[widths,columns,gutter]);
  const priorInserted=useRef(0);
  useEffect(()=>{
    if(active&&edits.inserted.length>priorInserted.current){const id=edits.inserted[edits.inserted.length-1];setSelection({anchor:[id,0],focus:[id,0]});rows.scrollToIndex(totalRows-rowBase-1,{align:'auto'});scroller.current?.focus({preventScroll:true});}
    priorInserted.current=edits.inserted.length;
  },[active,edits.inserted.length]);
  useEffect(()=>{
    const valid=(id:number)=>id>=rowBase&&id<(set?.rows??0)||edits.inserted.includes(id);
    setSelectedRows(previous=>[...previous].every(valid)?previous:new Set([...previous].filter(valid)));
    const remaining=[...selectedRows].filter(valid);
    if(rowAnchor.current!==null&&!valid(rowAnchor.current))rowAnchor.current=remaining[remaining.length-1]??null;
    if(rowDrag.current&&!valid(rowDrag.current.anchor))rowDrag.current=null;
    if(selection&&(!valid(selection.anchor[0])||!valid(selection.focus[0]))){
      setSelection(remaining.length?{anchor:[remaining[0],0],focus:[remaining[remaining.length-1],0]}:null);
    }
  },[rowBase,set?.rows,edits.inserted.join(',')]);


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
  const offsets=useMemo(()=>{let total=0;return widths.map(width=>{const start=total+gutter;total+=width;return start;});},[widths,gutter]);
  const visualSelection:GridSelection|null=selection?{anchor:[rowIndex(selection.anchor[0])+rowBase,selection.anchor[1]],focus:[rowIndex(selection.focus[0])+rowBase,selection.focus[1]]}:null;
  const bounds=visualSelection?selectionBounds(visualSelection):null;
  function selectionValues(){
    if(selectedRows.size&&set){const ids=[...selectedRows].filter(id=>rowIndex(id)>=0).sort((a,b)=>rowIndex(a)-rowIndex(b));if(!ids.length)return [];return selectedCells({anchor:[0,0],focus:[ids.length-1,set.columns.length-1]},(row,col)=>edits.cell(ids[row],col));}
    return visualSelection?selectedCells(visualSelection,(row,col)=>edits.cell(actualRow(row-rowBase),col)):[];
  }
  const clampWidth=(width:number)=>Math.max(80,Math.min(720,width));
  const resize=(index:number,width:number)=>setResized(old=>({...old,[index]:clampWidth(width)}));
  const cellStyle=(index:number,start:number,size:number)=>({top:0,left:index<pinned?offsets[index]:start,width:size,...(index<pinned?{position:"sticky" as const,display:"inline-block",verticalAlign:"top",zIndex:3}:{})});
  function select(point:GridPoint,extend:boolean){setSelectedRows(new Set());setSelection(old=>({anchor:extend&&old?old.anchor:point,focus:point}));scroller.current?.focus({preventScroll:true});}
  const stopAnalysis=()=>{analysis.current?.terminate();analysis.current=null;clearTimeout(analysisTimer.current);};
  useEffect(()=>{stopAnalysis();setStatistics(null);setAnalyzing(false);return stopAnalysis;},[selection,active,setId]);
  function analyze(){
    if(!selection || !set || analysis.current)return;
    try{
      const cells=selectionValues();
      const {left,right}=selectedRows.size?{left:0,right:set.columns.length-1}:selectionBounds(visualSelection!);const numericColumns=set.columns.slice(left,right+1).map(col=>/^(int[248]?|integer|smallint|bigint|numeric|decimal|float[48]?|real|double precision)(?:\(|$)/i.test(col.typeName));
      const w=new Worker(new URL("./resultAnalysis.worker.ts",import.meta.url),{type:"module"});analysis.current=w;setAnalyzing(true);setError("");
      const fail=()=>{stopAnalysis();setAnalyzing(false);setError("选区统计未完成，请缩小范围。");};
      w.onerror=fail;w.onmessage=event=>{if(event.data.error){fail();return;}setStatistics(event.data.value);stopAnalysis();setAnalyzing(false);};
      analysisTimer.current=setTimeout(fail,3000);w.postMessage({kind:"statistics",cells,numericColumns});
    }catch(error){setError(error instanceof Error?error.message:"无法统计选区。");stopAnalysis();setAnalyzing(false);}
  }
  async function copy() {
    if (!selection) return;
    try { const text=selectionTsv(selectionValues());if(await copyWithFeedback(text))setError(""); }
    catch(error){setError(error instanceof Error?error.message:"无法写入剪贴板。");}
  }
  function openRelatedRow(){
    if(!selection||!set||!foreignKeys)return;
    const [row]=selection.anchor;
    if(edits.rows.some(item=>item.row===row)){setJumpError("请先提交或还原当前行更改，再打开关联行。");return;}
    const cells=store.rowCells(setId,row);
    if(!cells){setJumpError("该结果行已从缓存淘汰，无法读取外键值。");return;}
    const result=relatedRowJump(foreignKeys.edges,set.columns,cells);
    if(!result.ok){setJumpError(result.message);return;}
    setJumpError("");foreignKeys.open(result.edge,result.values);
  }
  function findNext(){
    if(!search||!set)return;const from=selection?rowIndex(selection.focus[0])+1:0;
    let inspected=0;
    for(let step=0;step<totalRows-rowBase;step++){
      const row=actualRow((from+step)%(totalRows-rowBase));
      for(let col=0;col<set.columns.length;col++){
        if(++inspected>100000){setError("搜索范围超过 100,000 格，请缩小查询结果。");return;}
        const value=edits.cell(row,col);if(value?.value.toLocaleLowerCase().includes(search.toLocaleLowerCase())){select([row,col],false);rows.scrollToIndex(rowIndex(row),{align:"auto"});columns.scrollToIndex(col,{align:"auto"});setError("");return;}
      }
    }setError("当前已加载结果中没有匹配项。");
  }
  const current=selection?.focus;
  function contextItems():EditorMenuItem[]{return [
    {id:'copy',label:'复制选区',icon:'copy',disabled:!selection,run:()=>void copy()},
    {id:'view',label:'查看值',icon:'eye',disabled:!current,run:()=>current&&setDetail(edits.cell(...current))},
    {id:'edit',label:'编辑值',icon:'edit',disabled:!edits.enabled||!current,run:()=>current&&edits.edit(...current)},
    {id:'null',label:'设为 NULL',icon:'edit',disabled:!edits.enabled||!current,run:()=>current&&edits.setCellMode(...current,'null')},
    {id:'empty',label:'设为空字符串',icon:'edit',disabled:!edits.enabled||!current,run:()=>current&&edits.setCellMode(...current,'text')},
    {id:'default',label:'使用数据库默认值',icon:'restore',disabled:!edits.enabled||!current||!edits.inserted.includes(current[0]),run:()=>current&&edits.setCellMode(...current,'default')},
    {id:'add',label:'添加行',icon:'plus',disabled:!edits.enabled,section:'修改',run:edits.add},
    {id:'delete',label:'删除行',icon:'minus',danger:true,disabled:!edits.enabled||!current,run:deleteSelection},
    {id:'reset',label:'还原当前行',icon:'undo',disabled:!current||edits.busy||!edits.rows.some(row=>row.row===current[0]),run:()=>current&&edits.reset(current[0])},
    {id:'preview',label:'预览待提交更改',icon:'eye',disabled:!edits.hasChanges||edits.busy,run:()=>void edits.preview()},
    {id:'related',label:'打开关联行',icon:'gitBranch',section:'工具',disabled:!selection||!foreignKeys?.edges.length,run:openRelatedRow},
    {id:'statistics',label:'统计选区',icon:'gauge',disabled:!selection||analyzing,run:analyze},
    {id:'export',label:'导出已加载范围',icon:'download',disabled:!set?.rows||rowBase>0||edits.hasChanges,run:()=>setExporting(true)},
    ...Array.from({length:Math.min(4,set?.columns.length??0)+1},(_,count)=>({id:`pin-${count}`,label:count?`固定前 ${count} 列`:"不固定列",icon:'pin' as const,section:'列',run:()=>setPinned(count)})),
  ];}
  if (!set) return null;
  return <div className="database-results">
    {filterColumn!==null?<Dialog title={`筛选 · ${set.columns[filterColumn].name}`} onClose={()=>setFilterColumn(null)} initialFocusSelector="input" footer={<><Button onClick={()=>{setFilters(old=>({...old,[filterColumn]:''}));setFilterColumn(null);}}>清除</Button><Button variant="primary" onClick={()=>{setFilters(old=>({...old,[filterColumn]:filterDraft}));setFilterColumn(null);}}>应用</Button></>}><label className="database-filter-value">包含<input value={filterDraft} onChange={event=>setFilterDraft(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){setFilters(old=>({...old,[filterColumn]:filterDraft}));setFilterColumn(null);}}}/></label></Dialog>:null}
    <div className="database-result-actions database-result-toolbar" role="toolbar" aria-label="结果表格操作">
      <span className="database-result-table-mode" title="表格"><DatabaseTreeGlyph name="table"/></span>
      <span className="database-toolbar-separator"/>
      {onRefresh?<Button variant="ghost" className="database-icon-only" aria-label="刷新结果" title="刷新结果" busy={running} disabled={running||edits.hasChanges||edits.busy} onClick={onRefresh}><Icon name="refresh"/></Button>:null}
      {onCancel?<Button variant="ghost" className="database-icon-only" aria-label="取消结果查询" title={stopTitle} aria-description={stopTitle} disabled={!running||cancelling} onClick={onCancel}><Icon name="stop"/></Button>:null}
      <span className="database-toolbar-separator"/>
      <Button variant="ghost" className="database-icon-only" aria-label="添加行" title={edits.eligible?"添加行":"需要单表结果及完整主键"} disabled={!edits.enabled} onClick={edits.add}><Icon name="plus"/></Button>
      <Button variant="ghost" className="database-icon-only" aria-label="删除行" title="删除行" disabled={!edits.enabled||!current} onClick={deleteSelection}><Icon name="minus"/></Button>
      <Button variant="ghost" className="database-icon-only" aria-label="还原所有更改" title="还原所有更改" disabled={!edits.hasChanges||edits.busy} onClick={()=>edits.reset()}><Icon name="undo"/></Button>
      <Button variant="ghost" className="database-icon-only" aria-label="预览待提交更改" title="预览待提交更改" disabled={!edits.hasChanges||edits.busy} onClick={()=>void edits.preview()}><Icon name="eye"/></Button>
      <Button variant="ghost" className="database-icon-only database-grid-submit" aria-label="提交更改" title="预览并提交更改" disabled={!edits.hasChanges||edits.busy} onClick={()=>void edits.preview()}><Icon name="upload"/></Button>
      <span className="database-toolbar-separator"/>
      <Button variant="ghost" className="database-icon-only" aria-label="查找结果" title="在已加载结果中查找" aria-pressed={searchOpen} onClick={()=>setSearchOpen(value=>!value)}><Icon name="search"/></Button>
      <Button variant="ghost" disabled={!selection} onClick={()=>void copy()} className="database-icon-only" aria-label="复制选区" title="复制选区"><Icon name="copy"/></Button>
      <span className="database-result-row-count">{set.rows.toLocaleString()} 行{edits.rows.length?` · ${edits.rows.length} 行待提交`:''}{rowBase?` · 前 ${rowBase.toLocaleString()} 行已淘汰`:''}</span>
      <Button variant="ghost" disabled={set.rows===0||rowBase>0||edits.hasChanges} onClick={()=>setExporting(true)} className="database-icon-only" aria-label="导出已加载范围" title="导出已加载范围"><Icon name="download"/></Button>
      <EditorActionMenu label="结果表格选项" icon="ellipsis" items={contextItems}/>
    </div>
    {searchOpen?<form className="database-result-search" onSubmit={event=>{event.preventDefault();findNext();}}><input autoFocus aria-label="查找结果文本" value={search} onChange={event=>setSearch(event.target.value)}/><Button type="submit" className="database-icon-only" aria-label="下一个匹配" title="下一个匹配"><Icon name="chevron-down"/></Button></form>:null}
    {edits.error?<p className="database-error" role="alert">{edits.error}</p>:null}

    {error ? <p className="database-error" role="alert">{error}</p> : null}
    {jumpError ? <p className="database-error" role="alert">{jumpError}</p> : null}
    <div ref={scroller} className="database-grid-scroll" role="grid" aria-label="查询结果" aria-multiselectable="true" aria-activedescendant={selection?`${gridId}-${selection.focus[0]}-${selection.focus[1]}`:undefined} aria-rowcount={totalRows + 1} aria-colcount={set.columns.length} tabIndex={0} onScroll={rememberPosition} onWheelCapture={stopRestore} onPointerDownCapture={stopRestore} onKeyDownCapture={stopRestore} onKeyDown={event => {
      if ((event.key==='F10'&&event.shiftKey)||event.key==='ContextMenu'){event.preventDefault();const box=event.currentTarget.getBoundingClientRect();setMenu({x:box.x+60,y:box.y+60,target:event.currentTarget});return;}
      if (event.key==='F2'&&current){event.preventDefault();edits.edit(...current);return;}
      if (event.key==='Delete'&&current&&edits.enabled){event.preventDefault();deleteSelection();return;}
      if (event.nativeEvent.isComposing || event.target!==event.currentTarget) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==="a") {event.preventDefault();setSelectedRows(new Set());if(totalRows>rowBase)setSelection({anchor:[actualRow(0),0],focus:[actualRow(totalRows-rowBase-1),set.columns.length-1]});return;}
      if(event.key==="Escape"){setSelectedRows(new Set());setSelection(null);return;}
      if(totalRows<=rowBase || !set.columns.length)return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") { event.preventDefault(); void copy(); return; }
      const [row, col] = selection?.focus??[rowBase,0]; let next:GridPoint = [row,col];
      if(event.key===" "&&!event.ctrlKey&&!event.metaKey&&!event.altKey){event.preventDefault();select([row,col],event.shiftKey);return;}
      const index=rowIndex(row);
      if (event.key === "ArrowDown") next = [actualRow(Math.min(totalRows-rowBase-1,index+1)), col];
      else if (event.key === "ArrowUp") next = [actualRow(Math.max(0,index-1)), col];
      else if (event.key === "ArrowLeft") next = [row, Math.max(0, col - 1)];
      else if (event.key === "ArrowRight") next = [row, Math.min(set.columns.length - 1, col + 1)];
      else if (event.key === "Enter") { setDetail(edits.cell(row,col)); event.preventDefault(); return; }
      else return;
      event.preventDefault(); select(next,event.shiftKey); rows.scrollToIndex(rowIndex(next[0]),{align:"auto"}); if(next[1]>=pinned)columns.scrollToIndex(next[1],{align:"auto"});
    }}>
      <div style={{ width: columns.getTotalSize(), minWidth: "100%" }}>
        <div role="row" className="database-grid-header" style={{ height: 34 }}><span className="database-grid-row-number database-grid-corner" style={{width:gutter}} aria-hidden="true">#</span>{columns.getVirtualItems().map(column => <div key={column.index} role="columnheader" className={column.index<pinned?"database-pinned-cell":""} aria-sort={sort?.column===column.index?sort.direction===1?"ascending":"descending":"none"} aria-colindex={column.index + 1} style={cellStyle(column.index,column.start,column.size)} title={set.columns[column.index].typeName}><DatabaseTreeGlyph name="field" primary={edits.primary.includes(set.columns[column.index].origin?.column??'')}/><span>{set.columns[column.index].name}</span><button type="button" className={`database-browse-grid__filter${filters[column.index]?' is-filtered':''}`} aria-label={`筛选 ${set.columns[column.index].name}`} title="筛选已加载结果" aria-pressed={!!filters[column.index]} onClick={()=>{setFilterColumn(column.index);setFilterDraft(filters[column.index]??'');}}><Icon name="filter" width="13" height="13"/></button><button type="button" className={`database-browse-grid__sort${sort?.column===column.index?' is-sorted':''}`} aria-label={`排序 ${set.columns[column.index].name}`} title="排序已加载结果" onClick={()=>setSort(old=>old?.column!==column.index?{column:column.index,direction:1}:old.direction===1?{...old,direction:-1}:null)}><svg aria-hidden="true" width="10" height="14" viewBox="0 0 10 14" fill="currentColor"><path d="m2 5 3-3 3 3Z" opacity={sort?.column===column.index&&sort.direction===-1?.3:1}/><path d="m2 9 3 3 3-3Z" opacity={sort?.column===column.index&&sort.direction===1?.3:1}/></svg></button><span className="database-column-resize" role="separator" aria-label={`调整 ${set.columns[column.index].name} 列宽`} aria-orientation="vertical" aria-valuemin={80} aria-valuemax={720} aria-valuenow={Math.round(column.size)} tabIndex={0}
          onKeyDown={event=>{if(event.key!=="ArrowLeft"&&event.key!=="ArrowRight")return;event.preventDefault();event.stopPropagation();resize(column.index,column.size+(event.key==="ArrowRight"?10:-10));}}
          onPointerDown={event=>{if(event.button!==0)return;event.preventDefault();const element=event.currentTarget;const origin=event.clientX,width=column.size;element.setPointerCapture(event.pointerId);element.onpointermove=move=>resize(column.index,width+move.clientX-origin);const stop=()=>{element.onpointermove=null;element.onpointerup=null;element.onpointercancel=null;};element.onpointerup=stop;element.onpointercancel=stop;}} /></div>)}</div>
        <div style={{ position: "relative", height: rows.getTotalSize() }}>{rows.getVirtualItems().map(row => <div role="row" aria-selected={selectedRows.has(actualRow(row.index))} aria-rowindex={row.index + rowBase + 2} key={row.index} className={`database-grid-row ${edits.rows.find(item=>item.row===actualRow(row.index))?.change.kind?'database-grid-pending-'+edits.rows.find(item=>item.row===actualRow(row.index))!.change.kind:''}`} style={{ position: "absolute", top: row.start, height: row.size, width: "100%" }}><span className="database-grid-row-number" role="rowheader" style={{width:gutter}} onPointerDown={event=>{if(event.button===0){event.preventDefault();chooseRow(actualRow(row.index),event);}}} onPointerEnter={event=>{if(event.buttons===1)dragRow(actualRow(row.index));}}>{row.index+rowBase+1}</span>{columns.getVirtualItems().map(column => {
          const actual = actualRow(row.index); const cell = edits.cell(actual,column.index);
          return <div key={column.index} role="gridcell" id={`${gridId}-${actual}-${column.index}`} aria-colindex={column.index + 1} aria-selected={selectedRows.has(actual)||(!selectedRows.size&&!!bounds && row.index+rowBase>=bounds.top && row.index+rowBase<=bounds.bottom && column.index>=bounds.left && column.index<=bounds.right)} className={`${cell?.isNull?"database-null":""} ${column.index<pinned?"database-pinned-cell":""} ${edits.editor?.row===actual&&edits.editor.column===column.index?'is-editing':''}`} style={cellStyle(column.index,column.start,column.size)} onPointerDown={event=>{if(event.button===0)select([actual,column.index],event.shiftKey);}} onPointerEnter={event=>{if(event.buttons===1)select([actual,column.index],true);}} onContextMenu={event=>{event.preventDefault();if(!selectedRows.has(actual))select([actual,column.index],false);setMenu({x:event.clientX,y:event.clientY,target:scroller.current!});}} onDoubleClick={()=>edits.enabled?edits.edit(actual,column.index):setDetail(cell)}>{edits.editor?.row===actual&&edits.editor.column===column.index?<DatabaseInlineCellEditor key={`${actual}:${column.index}`} draft={edits.editor} label={set.columns[column.index].name} invalid={!!edits.error}
            onChange={edits.changeEdit} onCommit={edits.saveEdit} onFinish={()=>scroller.current?.focus({preventScroll:true})}
            onCancel={()=>{edits.cancelEdit();scroller.current?.focus({preventScroll:true});}}
            onNext={backward=>{const index=row.index+rowBase;const next=index*set.columns.length+column.index+(backward?-1:1);const count=totalRows*set.columns.length;
              if(next>=rowBase*set.columns.length&&next<count){const visibleRow=Math.floor(next/set.columns.length)-rowBase;const col=next%set.columns.length;select([actualRow(visibleRow),col],false);rows.scrollToIndex(visibleRow,{align:'auto'});columns.scrollToIndex(col,{align:'auto'});}else scroller.current?.focus({preventScroll:true});}}/>
            :cell ? cell.isNull ? "NULL" : `${cell.binary ? "\\x" : ""}${cell.value}${cell.truncated ? "… [预览]" : ""}` : "已淘汰"}</div>;
        })}</div>)}</div>
      </div>
    </div>
    {statistics?<p className="database-selection-statistics" role="status">选区 {statistics.cells} 格 · NULL {statistics.nulls} · 空字符串 {statistics.empty}{statistics.numeric?` · 数值 ${statistics.numeric} · 合计 ${statistics.sum} · 最小 ${statistics.min} · 最大 ${statistics.max}`:""}{statistics.excluded?` · ${statistics.excluded} 个数值超出统计范围`:""}</p>:null}
    {active&&menu?<EditorContextMenu anchor={menu} ariaLabel="结果表格操作" items={contextItems()} onClose={()=>setMenu(null)}/>:null}
    {edits.dialogs}
    {active && detail ? <DatabaseValueDialog cell={detail} onClose={()=>setDetail(null)} /> : null}
    {active && exporting ? <DatabaseExportDialog source={set} sourceLabel={`结果 ${set.id}`} rowsTruncated={!!store.terminal?.truncation} valuesTruncated={set.blocks.some(blockHasTruncatedValues)} cell={(row,column)=>store.cell(setId,row,column)} row={row=>store.rowCells(setId,row)} full={exportFull} onClose={()=>setExporting(false)} /> : null}
  </div>;
}
