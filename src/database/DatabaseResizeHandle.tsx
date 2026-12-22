import {useEffect,useRef,type PointerEvent} from 'react';
/** Keyboard-accessible, cancellable splitter for either workbench axis. */
export function DatabaseResizeHandle({axis,value,min,max,label,onChange,onCommit,resetValue,reverse=false}:{axis:'x'|'y';value:number;min:number;max:number;label:string;reverse?:boolean;resetValue?:number;onChange:(value:number)=>void;onCommit:(value:number)=>void}){
 const drag=useRef<{pointer:number;origin:number;initial:number;value:number}|null>(null);
 const clamp=(value:number)=>Math.max(min,Math.min(max,Math.round(value)));
 const frame=useRef<number|null>(null);
 const latest=useRef(onChange);latest.current=onChange;
 useEffect(()=>()=>{if(frame.current!==null)cancelAnimationFrame(frame.current);if(drag.current)latest.current(drag.current.initial);},[]);
 function end(element:HTMLElement,cancel=false){const current=drag.current;if(!current)return;drag.current=null;if(frame.current!==null){cancelAnimationFrame(frame.current);frame.current=null;}const next=cancel?current.initial:current.value;onChange(next);if(!cancel)onCommit(next);if(element.hasPointerCapture(current.pointer))element.releasePointerCapture(current.pointer);}
 function reset(){
   if(resetValue===undefined||drag.current)return;
   const next=clamp(resetValue);
   onChange(next);onCommit(next);
 }
 function move(event:PointerEvent<HTMLDivElement>){const current=drag.current;if(!current||current.pointer!==event.pointerId)return;current.value=clamp(current.initial+((axis==='x'?event.clientX:event.clientY)-current.origin)*(reverse?-1:1));
   // The pointer can reach the window edge before the bottom of the grip.
   if(min===0&&current.value<event.currentTarget.offsetHeight)current.value=0;
   if(frame.current===null)frame.current=requestAnimationFrame(()=>{frame.current=null;if(drag.current)latest.current(drag.current.value);});}
 return <div role="separator" tabIndex={0} className={`database-resize-handle axis-${axis}`} aria-label={label} aria-orientation={axis==='x'?'vertical':'horizontal'} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value}
 title={resetValue===undefined?undefined:"拖动调整高度，双击恢复默认高度"}
 aria-valuetext={value===0?"已收起":undefined} onDoubleClick={reset}
 onPointerDown={event=>{if(event.button!==0)return;event.preventDefault();event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);drag.current={pointer:event.pointerId,origin:axis==='x'?event.clientX:event.clientY,initial:value,value};}} onPointerMove={move} onPointerUp={event=>end(event.currentTarget)} onPointerCancel={event=>end(event.currentTarget,true)} onLostPointerCapture={event=>end(event.currentTarget,true)} onBlur={event=>end(event.currentTarget,true)} onKeyDown={event=>{if(event.key==='Escape'&&drag.current){event.preventDefault();event.stopPropagation();end(event.currentTarget,true);return;}if(event.key==='Enter'&&resetValue!==undefined){event.preventDefault();event.stopPropagation();reset();return;}const next=event.key==='Home'?min:event.key==='End'?max:['ArrowLeft','ArrowUp'].includes(event.key)?clamp(value+(reverse?16:-16)):['ArrowRight','ArrowDown'].includes(event.key)?clamp(value+(reverse?-16:16)):null;if(next!==null){event.preventDefault();onChange(next);onCommit(next);}}}><span/></div>;
}
