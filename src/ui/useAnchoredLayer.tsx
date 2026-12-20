import {useLayoutEffect,useRef,type ReactNode,type RefObject} from 'react';
import {createPortal} from 'react-dom';

/** Keep popup content in its styling scope when the WebView supports top-layer popovers. */
export function useAnchoredLayer({open,anchor,popup,onClose,maxHeight=280}:{open:boolean;anchor:RefObject<HTMLElement|null>;popup:RefObject<HTMLElement|null>;onClose:()=>void;maxHeight?:number}){
 const native=typeof HTMLElement!=='undefined'&&typeof HTMLElement.prototype.showPopover==='function';
 const close=useRef(onClose);close.current=onClose;
 useLayoutEffect(()=>{
  const element=popup.current,trigger=anchor.current;if(!open||!element||!trigger)return;
  const dialog=trigger.closest<HTMLElement>('dialog[open], [role="dialog"], [role="alertdialog"]');const oldOverflow=dialog?.style.overflow;
  if(!native&&dialog)dialog.style.overflow='visible';
  if(native){try{element.showPopover();}catch{/* A disconnected owner is dismissed below. */}}
  let frame=0;let anchorRect=trigger.getBoundingClientRect();
  function position(){
   if(!element||!trigger||!trigger.isConnected){close.current();return;}
   const view=window.visualViewport;
   const left=(view?.offsetLeft??0)+8,top=(view?.offsetTop??0)+8;
   const right=left+(view?.width??window.innerWidth)-16,bottom=top+(view?.height??window.innerHeight)-16;
   const rect=trigger.getBoundingClientRect();anchorRect=rect;
   if(rect.bottom<top||rect.top>bottom||rect.right<left||rect.left>right){close.current();return;}
   Object.assign(element.style,{position:'fixed',inset:'auto',margin:'0',left:'0px',top:'0px',boxSizing:'border-box',width:'max-content',minWidth:`${Math.min(rect.width,right-left)}px`,maxWidth:`${Math.min(360,right-left)}px`,maxHeight:`${Math.min(maxHeight,bottom-top)}px`,overflow:'auto',zIndex:'1000'});
   if(!native)element.style.font=getComputedStyle(trigger).font;
   const natural=element.getBoundingClientRect();
   const below=Math.max(0,bottom-rect.bottom-4),above=Math.max(0,rect.top-top-4);
   const upward=natural.height>below&&above>below;
   element.style.maxHeight=`${Math.max(1,Math.min(maxHeight,upward?above:below))}px`;
   const size=element.getBoundingClientRect();
   const x=Math.max(left,Math.min(rect.left,right-size.width));
   const y=Math.max(top,Math.min(upward?rect.top-4-size.height:rect.bottom+4,bottom-size.height));
   // Native popovers use viewport coordinates; legacy dialog portals can have a containing block.
   element.style.left=`${x-size.left}px`;element.style.top=`${y-size.top}px`;
   element.dataset.side=upward?'top':'bottom';
  }
  const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(position);};
  const scroll=(event:Event)=>{
   if(event.target instanceof Node&&element.contains(event.target))return;
   const rect=trigger.getBoundingClientRect();
   // A focus/click can queue a scroll event before opening the menu. Only dismiss
   // when the anchor actually moves after opening, not for that stale event.
   if(Math.abs(rect.top-anchorRect.top)>.5||Math.abs(rect.left-anchorRect.left)>.5)close.current();
  };
  const observer=new ResizeObserver(schedule);observer.observe(trigger);observer.observe(element);
  const changes=new MutationObserver(schedule);changes.observe(element,{childList:true,subtree:true,characterData:true});
  position();
  window.addEventListener('resize',schedule);window.visualViewport?.addEventListener('resize',schedule);
  document.addEventListener('scroll',scroll,true);dialog?.addEventListener('close',onOwnerClose);
  function onOwnerClose(){close.current();}
  return()=>{cancelAnimationFrame(frame);observer.disconnect();changes.disconnect();window.removeEventListener('resize',schedule);window.visualViewport?.removeEventListener('resize',schedule);document.removeEventListener('scroll',scroll,true);dialog?.removeEventListener('close',onOwnerClose);if(native){try{element.hidePopover();}catch{/* Owner can already be unmounted. */}}else if(dialog)dialog.style.overflow=oldOverflow??'';};
 },[open,native,maxHeight,anchor,popup]);
 return {popover:native?'manual' as const:undefined,render:(node:ReactNode)=>native||typeof document==='undefined'?node:createPortal(node,anchor.current?.closest('dialog[open], [role="dialog"], [role="alertdialog"]')??document.body)};
}
