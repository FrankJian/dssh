import {useLayoutEffect,useRef} from 'react';
import type {GridCellEdit} from './useGridEditing';

/** Remains in the virtual cell; committing only stages a local change. */
export function DatabaseInlineCellEditor({draft,label,invalid,onChange,onCommit,onCancel,onNext,onFinish}:{
 draft:GridCellEdit;label:string;invalid:boolean;onChange(value:string):void;
 onCommit():boolean;onCancel():void;onFinish():void;onNext(backward:boolean):void;
}){
 const input=useRef<HTMLTextAreaElement>(null);
 const finished=useRef(false);
 useLayoutEffect(()=>{input.current?.focus({preventScroll:true});input.current?.select();},[]);
 function commit(){if(finished.current)return true;finished.current=true;const saved=onCommit();finished.current=saved;return saved;}
 return <textarea ref={input} className="database-grid-cell-input" aria-label={`编辑 ${label}`} aria-invalid={invalid||undefined}
  rows={1} wrap="off" spellCheck={false} maxLength={1024*1024} value={draft.value}
  placeholder={draft.mode==='null'?'<null>':draft.mode==='default'?'<default>':undefined}
  onChange={event=>onChange(event.target.value)}
  onPointerDown={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()} onContextMenu={event=>event.stopPropagation()}
  onBlur={()=>{if(!commit())requestAnimationFrame(()=>{if(input.current?.isConnected&&input.current.getClientRects().length)input.current.focus({preventScroll:true});});}}
  onKeyDown={event=>{
   event.stopPropagation();
   if(event.nativeEvent.isComposing||event.keyCode===229)return;
   if((event.key==='Backspace'||event.key==='Delete')&&draft.mode!=='text'&&!draft.value){event.preventDefault();onChange('');}
   else if(event.key==='Escape'){event.preventDefault();finished.current=true;onCancel();}
   else if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();if(commit())onFinish();}
   else if(event.key==='Tab'){event.preventDefault();if(commit())onNext(event.shiftKey);}
  }}/>
}
