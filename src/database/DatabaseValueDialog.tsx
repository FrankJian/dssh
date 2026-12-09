import {useEffect,useRef,useState} from "react";
import {Button} from "../ui/Button";
import {Dialog} from "../ui/Dialog";
import type {Cell} from "./resultStore";
export function DatabaseValueDialog({cell,onClose}:{cell:Cell;onClose:()=>void}){
 const [value,setValue]=useState(cell.value),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const worker=useRef<Worker|null>(null);const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const stop=()=>{worker.current?.terminate();worker.current=null;clearTimeout(timer.current);};
 useEffect(()=>stop,[]);
 function show(mode:"text"|"json"|"hex"){
  stop();setBusy(false);setError("");
  if(mode==="text"){setValue(cell.value);return;}
  if(mode==="hex"){setValue(cell.binary?cell.value:Array.from(new TextEncoder().encode(cell.value),b=>b.toString(16).padStart(2,"0")).join(""));return;}
  if(cell.truncated||cell.binary||cell.isNull){setError("只有完整文本值可解析 JSON。");return;}
  try{
   const w=new Worker(new URL("./resultAnalysis.worker.ts",import.meta.url),{type:"module"});worker.current=w;setBusy(true);
   const fail=()=>{stop();setBusy(false);setError("无法解析此 JSON，原值已保留。");setValue(cell.value);};
   w.onerror=fail;w.onmessage=event=>{if(typeof event.data.value!=="string"){fail();return;}setValue(event.data.value);stop();setBusy(false);};
   timer.current=setTimeout(fail,3000);w.postMessage({kind:"json",value:cell.value});
  }catch{setError("JSON 解析不可用，原值已保留。");setBusy(false);}
 }
 return <Dialog className="database-value-dialog" title="单元格详情" onClose={onClose} footer={<Button onClick={onClose}>关闭</Button>}>
  <p>{cell.isNull?"NULL":cell.binary?"二进制 · hex":"文本"}{cell.truncated?" · 截断预览，完整值未保留":""}</p>
  <div className="database-result-actions"><Button variant="ghost" onClick={()=>show("text")}>原值</Button><Button variant="ghost" disabled={cell.isNull} onClick={()=>show("hex")}>Hex</Button><Button variant="ghost" disabled={cell.binary||cell.isNull||cell.truncated||busy} onClick={()=>show("json")}>{busy?"正在解析…":"JSON"}</Button></div>
  {error?<p role="alert" className="database-error">{error}</p>:null}<textarea className="database-value-detail" readOnly aria-label="单元格内容" value={cell.isNull?"NULL":value}/>
 </Dialog>;
}
