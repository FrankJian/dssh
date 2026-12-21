import {useLayoutEffect,useRef,useState,type ReactNode,type PointerEvent,type KeyboardEvent,type CSSProperties} from 'react';
import {Dialog} from '../ui/Dialog';
import {Button} from '../ui/Button';

type Box={left:number;top:number;width:number;height:number};
type Edge='n'|'e'|'s'|'w'|'ne'|'se'|'sw'|'nw';
type Mode=Edge|'move';
const edges:Edge[]=['n','e','s','w','ne','se','sw','nw'];
const edgeLabels:Record<Edge,string>={n:'上',e:'右',s:'下',w:'左',ne:'右上',se:'右下',sw:'左下',nw:'左上'};
const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));
function viewport(){return {width:Math.max(1,innerWidth-24),height:Math.max(1,innerHeight-24)};}
function bounded(box:Box):Box{
 const view=viewport();const width=clamp(box.width,Math.min(360,view.width),view.width);const height=clamp(box.height,Math.min(260,view.height),view.height);
 return {width,height,left:clamp(box.left,12,innerWidth-12-width),top:clamp(box.top,12,innerHeight-12-height)};
}
function read(dialog:HTMLDialogElement):Box{const box=dialog.getBoundingClientRect();return {left:box.left,top:box.top,width:box.width,height:box.height};}
function adjusted(box:Box,mode:Mode,dx:number,dy:number):Box{
 if(mode==='move')return bounded({...box,left:box.left+dx,top:box.top+dy});
 const view=viewport();let {left,top,width,height}=box;const right=left+width,bottom=top+height;
 if(mode.includes('w')){left=clamp(left+dx,12,right-Math.min(360,view.width));width=right-left;}
 if(mode.includes('e'))width=clamp(width+dx,Math.min(360,view.width),innerWidth-12-left);
 if(mode.includes('n')){top=clamp(top+dy,12,bottom-Math.min(260,view.height));height=bottom-top;}
 if(mode.includes('s'))height=clamp(height+dy,Math.min(260,view.height),innerHeight-12-top);
 return bounded({left,top,width,height});
}
export function ResponseResultDialog({toolbar,children,onClose}:{toolbar:ReactNode;children:ReactNode;onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null);const [box,setBox]=useState<Box|null>(null);
 const drag=useRef<{x:number;y:number;box:Box;mode:Mode}|null>(null);
 useLayoutEffect(()=>{
  if(dialog.current)setBox(bounded(read(dialog.current)));
  const resize=()=>{drag.current=null;setBox(current=>current?bounded(current):current);};
  window.addEventListener('resize',resize);return()=>window.removeEventListener('resize',resize);
 },[]);
 function start(event:PointerEvent<HTMLElement>,mode:Mode){
  if(event.button!==0||!dialog.current)return;
  if(mode==='move'&&(event.target as Element).closest('button,input,select,textarea,a'))return;
  event.preventDefault();event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);
  drag.current={x:event.clientX,y:event.clientY,box:bounded(read(dialog.current)),mode};
 }
 function move(event:PointerEvent<HTMLElement>){const current=drag.current;if(current&&event.currentTarget.hasPointerCapture(event.pointerId))setBox(adjusted(current.box,current.mode,event.clientX-current.x,event.clientY-current.y));}
 function stop(event:PointerEvent<HTMLElement>){if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);drag.current=null;}
 function keyboard(event:KeyboardEvent<HTMLElement>,mode:Mode){
  if(event.target!==event.currentTarget||!dialog.current||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;event.preventDefault();
  const current=bounded(read(dialog.current));
  if(event.key==='Home'){const view=viewport();const width=mode==='move'?current.width:Math.min(1000,view.width);const height=mode==='move'?current.height:Math.min(720,view.height);setBox(bounded({left:(innerWidth-width)/2,top:(innerHeight-height)/2,width,height}));return;}
  if(event.key==='End'){const view=viewport();setBox({left:12,top:12,...view});return;}
  setBox(adjusted(current,mode,event.key==='ArrowLeft'?-20:event.key==='ArrowRight'?20:0,event.key==='ArrowUp'?-20:event.key==='ArrowDown'?20:0));
 }
 const pointer={onPointerMove:move,onPointerUp:stop,onPointerCancel:stop,onLostPointerCapture:()=>{drag.current=null;}};
 const style:CSSProperties|undefined=box?{position:'fixed',inset:'auto',margin:0,left:`clamp(12px, ${box.left}px, calc(100vw - min(${box.width}px, calc(100vw - 24px)) - 12px))`,top:`clamp(12px, ${box.top}px, calc(100dvh - min(${box.height}px, calc(100dvh - 24px)) - 12px))`,width:box.width,height:box.height}:undefined;
 return <Dialog title="响应结果" className="api-result-dialog" dialogRef={dialog} style={style} onClose={onClose} initialFocusSelector=".api-response-content"
  headerProps={{...pointer,tabIndex:0,role:'group','aria-label':'移动响应弹窗',title:'拖动标题栏移动弹窗',onPointerDown:event=>start(event,'move'),onKeyDown:event=>keyboard(event,'move')}}
  chrome={edges.map(edge=><div key={edge} className={`api-result-edge api-result-edge--${edge}`} role={edge.length===1?'separator':undefined} aria-hidden={edge.length>1?true:undefined} aria-label={edge.length===1?`调整响应弹窗${edgeLabels[edge]}边缘`:undefined} aria-orientation={edge==='e'||edge==='w'?'vertical':edge.length===1?'horizontal':undefined} aria-valuemin={edge.length===1?(edge==='e'||edge==='w'?Math.min(360,viewport().width):Math.min(260,viewport().height)):undefined} aria-valuemax={edge.length===1?(edge==='e'||edge==='w'?viewport().width:viewport().height):undefined} aria-valuenow={edge.length===1&&box?Math.round(edge==='e'||edge==='w'?box.width:box.height):undefined} tabIndex={edge.length===1?0:-1} {...pointer} onPointerDown={event=>start(event,edge)} onKeyDown={event=>keyboard(event,edge)}/>)}
  footer={<Button onClick={onClose}>关闭</Button>}>
  {toolbar}<div className="api-response-content" tabIndex={0}>{children}</div>
 </Dialog>;
}
