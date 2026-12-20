import {useId,useLayoutEffect,useRef,useState,type CSSProperties} from 'react';
import {IconButton} from '../ui/IconButton';
import {Icon} from '../ui/Icon';
export type ApiTab={value:string;label:string;content?:string;count?:number;modified?:boolean};
/** Native radios provide arrow navigation; the selection rail moves without resizing the tabs. */
export function ApiTabs({label,value,options,onChange}:{label:string;value:string;options:ApiTab[];onChange:(value:string)=>void}){
 const name=useId();const root=useRef<HTMLDivElement>(null);const rail=useRef<HTMLDivElement>(null);const group=useRef<HTMLDivElement>(null);
 const [edges,setEdges]=useState({overflow:false,left:false,right:false});
 const readEdges=()=>{const el=group.current;if(el&&root.current&&rail.current)setEdges({overflow:rail.current.scrollWidth>root.current.clientWidth+1,left:el.scrollLeft>1,right:el.scrollWidth-el.clientWidth-el.scrollLeft>1});};
 const [marker,setMarker]=useState({left:0,width:0});
 useLayoutEffect(()=>{
  const update=()=>{const selected=rail.current?.querySelector<HTMLElement>('[data-selected="true"]');if(!selected)return;setMarker({left:selected.offsetLeft,width:selected.offsetWidth});
   const scroller=group.current;if(scroller){const left=selected.offsetLeft;const right=left+selected.offsetWidth;if(left<scroller.scrollLeft)scroller.scrollLeft=left;else if(right>scroller.scrollLeft+scroller.clientWidth)scroller.scrollLeft=right-scroller.clientWidth;}
   readEdges();
  };update();const observer=new ResizeObserver(update);if(rail.current)observer.observe(rail.current);if(root.current)observer.observe(root.current);return()=>observer.disconnect();
 },[value,options.map(o=>`${o.value}:${o.count??0}`).join('|'),edges.overflow]);
 return <div className="api-tabs" ref={root}>{edges.overflow&&<IconButton className="api-tabs__scroll-arrow api-tabs__scroll-arrow--left" label={`向左滚动${label}`} disabled={!edges.left} aria-hidden={!edges.left} onClick={()=>group.current?.scrollBy({left:-180})}><Icon name="chevrons-right"/></IconButton>}<div className="api-tabs__scroller" role="radiogroup" aria-label={label} ref={group} onScroll={readEdges}><div className="api-tabs__rail" ref={rail}>
  {options.map(option=><label key={option.value} className="api-tabs__tab" data-selected={option.value===value} title={option.label}><input aria-label={option.label} type="radio" name={name} checked={value===option.value} onChange={()=>onChange(option.value)}/><span>{option.content??option.label}</span>{!!option.count&&<span className="api-tabs__count" aria-hidden="true">{option.count}</span>}{option.modified&&<span className="api-tabs__dot" aria-hidden="true"/>}</label>)}
  <span className="api-tabs__indicator" aria-hidden="true" style={{'--tab-left':`${marker.left}px`,'--tab-width':`${marker.width}px`} as CSSProperties}/>
 </div></div>{edges.overflow&&<IconButton className="api-tabs__scroll-arrow" label={`向右滚动${label}`} disabled={!edges.right} aria-hidden={!edges.right} onClick={()=>group.current?.scrollBy({left:180})}><Icon name="chevrons-right"/></IconButton>}</div>;
}
