import {Icon} from '../ui/Icon';
import {IconButton} from '../ui/IconButton';
import {ComboBox} from '../ui/ComboBox';
import {headerNames,headerValues} from './headerSuggestions';
import type {Pair} from './model';
export function Rows({rows,onChange,label,headers=false}:{rows:Pair[];onChange:(rows:Pair[])=>void;label:string;headers?:boolean}){
 const visible=rows.length<200?[...rows,{key:'',value:'',description:'',enabled:true}]:rows;
 const change=(index:number,patch:Partial<Pair>)=>{
  if(index===rows.length)onChange([...rows,{...visible[index],...patch}]);
  else onChange(rows.map((row,i)=>i===index?{...row,...patch}:row));
 };
 return <div className="api-rows"><div className="api-row-heading"><span>{label}<span className="api-section-count">{rows.filter(row=>row.enabled&&row.key).length}</span></span></div>
  <div className="api-pair-table"><div className="api-pair api-pair--head" aria-hidden="true"><span className="api-pair-name-heading">名称</span><span>值</span><span>描述</span><span/></div>{visible.map((row,index)=>{const draft=index===rows.length;return <div className="api-pair" key={index} data-disabled={!row.enabled} data-draft={draft}>
   {draft?<span/>:<input className="api-row-checkbox" type="checkbox" aria-label={`启用第 ${index+1} 行`} checked={row.enabled} onChange={e=>change(index,{enabled:e.target.checked})}/>}
   {headers?<ComboBox ariaLabel={`${label}名称 ${index+1}`} placeholder="名称" value={row.key} options={headerNames} emptyMessage="可直接输入自定义请求头" onChange={key=>change(index,{key})}/>:<input aria-label={`${label}名称 ${index+1}`} placeholder="名称" value={row.key} onChange={e=>change(index,{key:e.target.value})}/>}
   {headers?<ComboBox ariaLabel={`${label}值 ${index+1}`} placeholder="值" value={row.value} options={headerValues(row.key)} emptyMessage="可直接输入自定义值" singleLabel onChange={value=>change(index,{value})}/>:<input aria-label={`${label}值 ${index+1}`} placeholder="值" value={row.value} onChange={e=>change(index,{value:e.target.value})}/>}
   <input aria-label={`${label}描述 ${index+1}`} placeholder="描述" value={row.description??''} onChange={e=>change(index,{description:e.target.value})}/>
   {draft?<span/>:<IconButton label={`移除第 ${index+1} 行`} onClick={()=>onChange(rows.filter((_,i)=>i!==index))}><Icon name="trash"/></IconButton>}
  </div>;})}</div>
 </div>;
}
