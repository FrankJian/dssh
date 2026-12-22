import {useEffect,useRef,useState,type MouseEventHandler} from 'react';

/** Acknowledges activation only; completion remains owned by the actual operation. */
export function usePressFeedback(onClick?:MouseEventHandler<HTMLButtonElement>){
 const [pressed,setPressed]=useState(false);
 const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 return {pressed,onClick:((event)=>{
  setPressed(true);clearTimeout(timer.current);
  timer.current=setTimeout(()=>setPressed(false),450);
  onClick?.(event);
 }) as MouseEventHandler<HTMLButtonElement>};
}
