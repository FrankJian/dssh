import {useEffect,useRef,type PointerEvent as ReactPointerEvent} from 'react';
import {defaultDatabaseEditorRatio} from './layoutPreferences';
const bounded=(ratio:number)=>Math.round(Math.min(.75,Math.max(.2,ratio))*1000)/1000;
export function DatabaseSplitter({value,container,controls,onPreview,onCommit}:{value:number;container:()=>HTMLElement|null;controls:string;onPreview:(ratio:number)=>void;onCommit:(ratio:number)=>void}){
 const drag=useRef<{pointer:number;start:number;current:number;top:number;height:number}|null>(null);const frame=useRef<number|null>(null);
 const preview=useRef(onPreview);preview.current=onPreview;
 useEffect(()=>()=>{if(frame.current!==null)cancelAnimationFrame(frame.current);},[]);
 function update(event:ReactPointerEvent<HTMLDivElement>){const current=drag.current;if(!current||current.pointer!==event.pointerId)return;current.current=bounded((event.clientY-current.top)/current.height);if(frame.current===null)frame.current=requestAnimationFrame(()=>{frame.current=null;if(drag.current)preview.current(drag.current.current);});}
 function end(pointer:number,element:HTMLElement,cancel=false){const current=drag.current;if(!current||current.pointer!==pointer)return;if(frame.current!==null){cancelAnimationFrame(frame.current);frame.current=null;}drag.current=null;const ratio=cancel?current.start:current.current;onPreview(ratio);if(!cancel)onCommit(ratio);if(element.hasPointerCapture(pointer))element.releasePointerCapture(pointer);}
 function finish(event:ReactPointerEvent<HTMLDivElement>,cancel=false){end(event.pointerId,event.currentTarget,cancel);}

 return <div className="database-query-splitter" role="separator" tabIndex={0} aria-label="调整 SQL 编辑器高度" aria-orientation="horizontal" aria-controls={controls} aria-valuemin={20} aria-valuemax={75} aria-valuenow={Math.round(value*100)} aria-valuetext={`编辑器 ${Math.round(value*100)}%`}
  onPointerDown={event=>{if(event.button!==0)return;const box=container()?.getBoundingClientRect();if(!box||box.height<=0)return;event.preventDefault();event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);drag.current={pointer:event.pointerId,start:value,current:value,top:box.top,height:box.height};}}
  onPointerMove={update} onPointerUp={event=>finish(event)} onPointerCancel={event=>finish(event,true)} onLostPointerCapture={event=>finish(event,true)}
  onDoubleClick={()=>{onPreview(defaultDatabaseEditorRatio);onCommit(defaultDatabaseEditorRatio);}}
  onBlur={event=>{if(drag.current)end(drag.current.pointer,event.currentTarget,true);}} onKeyDown={event=>{if(drag.current){if(event.key==='Escape'){event.preventDefault();event.stopPropagation();end(drag.current.pointer,event.currentTarget,true);}return;}if(event.ctrlKey||event.metaKey||event.altKey)return;const ratio=event.key==='ArrowUp'?bounded(value-.02):event.key==='ArrowDown'?bounded(value+.02):event.key==='Home'?.2:event.key==='End'?.75:event.key==='Enter'?defaultDatabaseEditorRatio:null;if(ratio===null)return;event.preventDefault();event.stopPropagation();onPreview(ratio);onCommit(ratio);}}><span/></div>;
}
