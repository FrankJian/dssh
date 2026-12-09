import {layoutRelationGraph,type RelationGraph} from "./relationGraph.ts";

interface LayoutRequest {generation:number;nodes:RelationGraph["nodes"];edges:RelationGraph["edges"]}

self.onmessage=(event:MessageEvent<LayoutRequest>)=>{
 const {generation,nodes,edges}=event.data;
 const controller=new AbortController();
 self.onmessage=(next:MessageEvent<LayoutRequest>)=>{if(next.data.generation!==generation)controller.abort();};
 try{
  const layout=layoutRelationGraph({nodes,edges},controller.signal);
  self.postMessage({generation,positions:[...layout.positions],width:layout.width,height:layout.height});
 }catch{
  self.postMessage({generation,error:"无法计算关系图布局；当前视图保持不变。"});
 }
};
