import {useEffect,useMemo,useState} from 'react';
import {parseTree,type Node} from 'jsonc-parser';
import {Icon} from '../ui/Icon';
import {JsonText} from './CodeInput';

type Line={id:string;depth:number;text:string;node?:Node;collapsed?:boolean};
export function JsonBody({text,fold}:{text:string;fold:'expand'|'collapse'}) {
 const root=useMemo(()=>parseTree(text),[text]);
 const [overrides,setOverrides]=useState<Set<number>>(()=>new Set());
 const [limit,setLimit]=useState(1000);
 useEffect(()=>{setOverrides(new Set());setLimit(1000);},[text,fold]);
 const lines:Line[]=[];
 type Entry={node:Node;depth:number;prefix:string;comma:string;closing?:boolean};
 const stack:Entry[]=root?[{node:root,depth:0,prefix:'',comma:''}]:[];
 while(stack.length&&lines.length<limit){
  const entry=stack.pop()!;const {node,depth,prefix,comma}=entry;
  const container=node.type==='object'||node.type==='array';
  const open=node.type==='array'?'[':'{';const close=node.type==='array'?']':'}';
  if(entry.closing){lines.push({id:`${node.offset}-end`,depth,text:close+comma});continue;}
  const children=node.children??[];
  if(!container||!children.length){lines.push({id:String(node.offset),depth,text:prefix+text.slice(node.offset,node.offset+node.length)+comma});continue;}
  const collapsed=fold==='collapse'?!overrides.has(node.offset):overrides.has(node.offset);
  lines.push({id:String(node.offset),depth,text:prefix+open+(collapsed?` … ${close}${comma}`:''),node,collapsed});
  if(collapsed)continue;
  stack.push({...entry,closing:true});
  // Push only the visible budget. Remaining siblings are revealed by "show more".
  const count=Math.min(children.length,limit-lines.length);
  for(let index=count-1;index>=0;index--){
   const child=children[index];const property=child.type==='property';
   const value=property?child.children?.[1]:child;if(!value)continue;
   const key=property?child.children?.[0]:undefined;
   stack.push({node:value,depth:depth+1,prefix:key?text.slice(key.offset,key.offset+key.length)+': ':'',comma:index<children.length-1?',':''});
  }
 }
 if(!root)return <pre tabIndex={0}><JsonText text={text}/></pre>;
 return <div className="api-json-body" aria-label="JSON 响应" tabIndex={0}>
  {lines.map((line,index)=><div className="api-json-line" key={line.id} style={{paddingInlineStart:44+line.depth*16}}><span className="api-json-line-number" aria-hidden="true">{index+1}</span>{line.node?<button type="button" className="api-json-fold" aria-expanded={!line.collapsed} aria-label={`${line.collapsed?'展开':'折叠'} JSON 节点 ${line.id}`} onClick={()=>setOverrides(current=>{const next=new Set(current);if(next.has(line.node!.offset))next.delete(line.node!.offset);else next.add(line.node!.offset);return next;})}><Icon name={line.collapsed?'chevron-right':'chevron-down'}/></button>:<span className="api-json-fold-spacer"/>}<code><JsonText text={line.text}/></code>{line.collapsed&&<span className="api-json-summary">{line.node?.children?.length} 项</span>}</div>)}
  {(stack.length>0||lines.length>=limit)&&<button type="button" className="api-json-more" onClick={()=>setLimit(current=>current+1000)}>显示更多</button>}
 </div>;
}
