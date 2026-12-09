import {useRef} from "react";
import {useVirtualizer} from "@tanstack/react-virtual";
import type {DatabaseResultStore} from "./resultStore";
export function DatabaseMessages({store,active}:{store:DatabaseResultStore;active:boolean}){
 const host=useRef<HTMLDivElement>(null);
 const rows=useVirtualizer({count:active?store.messages.length:0,getScrollElement:()=>host.current,estimateSize:()=>62,overscan:4});
 const terminal=store.terminal;
 return <div className="database-messages" hidden={!active}>
  <div ref={host} className="database-messages-scroll" role="log" aria-label="SQL 执行消息" tabIndex={0}>
   {store.messages.length?<div style={{height:rows.getTotalSize(),position:"relative"}}>{rows.getVirtualItems().map(row=>{const message=store.messages[row.index];return <div key={row.index} className="database-message-row" style={{position:"absolute",top:row.start,height:row.size,width:"100%"}}><strong>语句 {message.statement+1}</strong><pre tabIndex={0}>{message.kind==="affected"?`已完成 · ${message.rows} 行`:message.message}</pre></div>;})}</div>:<p className="database-empty">{store.phase==="queued"?"正在排队…":store.phase==="running"?"等待执行消息…":"暂无执行消息"}</p>}
  </div>
  {terminal?<p className="database-message-summary">{terminal.failure?.message??(terminal.outcome==="done"?"本次执行已结束。":terminal.outcome==="unknown"?"本次结果未知，请核对服务端状态；不会自动重发。":"本次执行已停止；停止前的语句可能已产生副作用。")}</p>:null}
 </div>;
}
