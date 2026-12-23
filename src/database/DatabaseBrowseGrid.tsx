import {useEffect,useRef,useState} from 'react';
import {defaultRangeExtractor,useVirtualizer} from '@tanstack/react-virtual';
import {DatabaseInlineCellEditor} from './DatabaseInlineCellEditor';
import type {useGridEditing} from './useGridEditing';
import {Icon} from '../ui/Icon';
import {DatabaseTreeGlyph} from './DatabaseTreeGlyph';
import type {DatabaseBrowsePage,DatabaseBrowseSort} from '../models/databaseBrowse';
import type {BrowseSortDraft} from './catalogView';

interface DatabaseBrowseGridProps {
  editing?:ReturnType<typeof useGridEditing>;
  page:DatabaseBrowsePage;
  active?:boolean;
  sorts?:readonly DatabaseBrowseSort[];
  draftSorts?:readonly BrowseSortDraft[];
  onSort?:(column:string,additive:boolean)=>void;
  onFilter?:(column:string)=>void;
  filteredColumns?:readonly string[];
  primaryKey?:readonly string[];
  rowNumbers?:boolean;
  rowOffset?:number;
  disabled?:boolean;
}

/** All rows in the bounded page remain reachable; only viewport cells are mounted. */
export function DatabaseBrowseGrid({
  editing,page,active=true,sorts=[],draftSorts,onSort,onFilter,filteredColumns=[],
  primaryKey=[],rowNumbers=false,rowOffset=0,disabled=false,
}:DatabaseBrowseGridProps){
  const host=useRef<HTMLDivElement>(null);
  const [selected,setSelected]=useState<{row:number;column:number}|null>(null);
  const gutter=rowNumbers?36:0;
  const visibleSorts=draftSorts??sorts;
  const sortState=new Map(visibleSorts.map((sort,index)=>[sort.column,{sort,rank:index+1}]));
  const rows=useVirtualizer({enabled:active,count:page.rows.length,getScrollElement:()=>host.current,estimateSize:()=>30,rangeExtractor:range=>{const items=defaultRangeExtractor(range);const row=editing?.editor?.row;return row!==undefined&&!items.includes(row)?[...items,row].sort((a,b)=>a-b):items;},overscan:5});
  const columns=useVirtualizer({enabled:active,horizontal:true,count:page.columns.length,getScrollElement:()=>host.current,estimateSize:()=>180,rangeExtractor:range=>{const items=defaultRangeExtractor(range);const column=editing?.editor?.column;return column!==undefined&&!items.includes(column)?[...items,column].sort((a,b)=>a-b):items;},overscan:2});
  useEffect(()=>{
    host.current?.scrollTo(0,0);
    rows.scrollToOffset(0);
    columns.scrollToOffset(0);
    setSelected(null);
  },[page,rows,columns]);

  return <div ref={host} className="database-grid-scroll database-browse-grid" role="grid"
    aria-label="表浏览数据" aria-rowcount={page.rows.length+1}
    aria-colcount={page.columns.length+(rowNumbers?1:0)} tabIndex={0}>
    <div className="database-browse-grid__columns" style={{width:columns.getTotalSize()+gutter,minWidth:'100%'}}>
      <div role="row" className="database-grid-header database-browse-grid__header" style={{height:32}}>
        {rowNumbers?<div className="database-browse-grid__row-number" role="columnheader" aria-label="行号"/>:null}
        {columns.getVirtualItems().map(column=>{
          const name=page.columns[column.index];
          const state=sortState.get(name);
          const direction=state?.sort.direction;
          const sortLabel=state?`${direction==='asc'?'升序':'降序'}，点击切换`:'排序';
          return <div key={column.index} role="columnheader"
            aria-colindex={column.index+1+(rowNumbers?1:0)}
            aria-sort={state?direction==='asc'?'ascending':'descending':undefined}
            className="database-browse-grid__title"
            style={{position:'absolute',left:column.start+gutter,width:column.size}}>
            {rowNumbers?<DatabaseTreeGlyph name={primaryKey.includes(name)?'key':'column'} primary={primaryKey.includes(name)}/>:null}
            <span>{name}</span>
            {onFilter?<button type="button" disabled={disabled}
              className={`database-browse-grid__filter${filteredColumns.includes(name)?' is-filtered':''}`}
              aria-label={`筛选 ${name}`} title={`筛选 ${name}`}
              aria-pressed={filteredColumns.includes(name)} onClick={()=>onFilter(name)}>
              <Icon name="filter" width="13" height="13"/>
            </button>:null}
            {state&&visibleSorts.length>1?<small>{state.rank}</small>:null}
            {onSort?<button type="button" disabled={disabled}
              className={`database-browse-grid__sort${state?` is-sorted is-${direction}`:''}`}
              aria-label={`${sortLabel} ${name}`} title={`${sortLabel}；Shift 点击追加排序`}
              onClick={event=>onSort(name,event.shiftKey)}>
              <svg aria-hidden="true" width="10" height="14" viewBox="0 0 10 14" fill="none"
                stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
                <path d="m2 5 3-3 3 3" opacity={direction==='desc'?0.3:1}/>
                <path d="m2 9 3 3 3-3" opacity={direction==='asc'?0.3:1}/>
              </svg>
            </button>:null}
          </div>;
        })}
      </div>
      <div style={{position:'relative',height:rows.getTotalSize()}}>
        {rows.getVirtualItems().map(row=><div key={row.index} role="row" aria-rowindex={row.index+2}
          className={`database-grid-row${editing?.rows.some(item=>item.row===row.index)?' database-grid-pending-update':''}`} style={{position:'absolute',top:row.start,height:row.size,width:'100%'}}>
          {rowNumbers?<div className="database-browse-grid__row-number" role="rowheader">{rowOffset+row.index+1}</div>:null}
          {columns.getVirtualItems().map(column=>{
            const original=page.rows[row.index][column.index];
            const pending=editing?.cell(row.index,column.index);
            const cell=pending?{text:pending.isNull?null:pending.value,truncated:pending.truncated}:original;
            const draft=editing?.editor?.row===row.index&&editing.editor.column===column.index?editing.editor:null;
            const activeCell=selected?.row===row.index&&selected.column===column.index;
            return <div key={column.index} role="gridcell"
              aria-colindex={column.index+1+(rowNumbers?1:0)} aria-selected={activeCell}
              className={`${cell.text===null?'database-null':''}${activeCell?' is-selected':''}`}
              style={{position:'absolute',left:column.start+gutter,width:column.size}}
              title={cell.truncated?'截断预览':undefined}
              onDoubleClick={()=>{if(!disabled)editing?.edit(row.index,column.index);}}
              onPointerDown={()=>setSelected({row:row.index,column:column.index})}>
              {draft&&editing?<DatabaseInlineCellEditor draft={draft} label={page.columns[column.index]} invalid={!!editing.error} onChange={editing.changeEdit} onCommit={editing.saveEdit} onCancel={editing.cancelEdit} onFinish={()=>host.current?.focus()} onNext={()=>host.current?.focus()}/>:cell.text===null?'NULL':`${cell.text}${cell.truncated?'… [预览]':''}`}
            </div>;
          })}
        </div>)}
      </div>
    </div>
  </div>;
}
