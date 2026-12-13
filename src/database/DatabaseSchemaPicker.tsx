import {useEffect,useState} from 'react';
import type {DatabaseSession} from '../models/database';
import {SelectMenu} from '../ui/SelectMenu';
import {DatabaseTreeGlyph} from './DatabaseTreeGlyph';
import * as api from '../services/database';

export function DatabaseSchemaPicker({session,value,disabled,onChange}:{session:DatabaseSession;value:string;disabled:boolean;onChange:(schema:string)=>void}) {
  const [requested,setRequested]=useState(false);
  const [names,setNames]=useState<string[]>([]);
  const [next,setNext]=useState<string|null>(null);
  const [cursor,setCursor]=useState<string|null>(null);
  const [revision,setRevision]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!requested)return;
    let current=true;
    setBusy(true);setError('');
    void api.getDatabaseCatalog({target:{sessionId:session.id,sessionGeneration:session.generation},query:{section:'schemas',schema:null,object:null,search:'',after:cursor,limit:200},refresh:revision>0}).then(page=>{
      if(!current)return;
      if(page.status!=='complete'&&!(page.status==='truncated'&&page.next))throw new Error(page.note??'无法读取数据库目录。');
      const entries=page.rows.flatMap(row=>row[0]?.text&&!row[0].truncated?[row[0].text]:[]);
      setNames(old=>[...new Set(cursor?[...old,...entries]:entries)]);
      setNext(page.next);
    }).catch(reason=>{if(current)setError(reason instanceof Error?reason.message:'无法读取数据库目录。');}).finally(()=>{if(current)setBusy(false);});
    return()=>{current=false;};
  },[requested,cursor,revision,session.id,session.generation]);
  const options=[...new Set([value,...names])].filter(Boolean).map(name=>({value:`schema:${name}`,label:name}));
  if(!value)options.unshift({value:'none',label:'选择数据库'});
  if(busy)options.push({value:'loading',label:'加载中…'});
  if(error)options.push({value:'retry',label:'读取失败，点击重试'});
  if(next&&!busy&&!error)options.push({value:'more',label:'加载更多…'});
  return <div className="database-schema-selector" onPointerDown={()=>setRequested(true)} onFocus={()=>setRequested(true)}>
    <DatabaseTreeGlyph name="schema"/>
    <SelectMenu ariaLabel="当前数据库 / 架构" value={value?`schema:${value}`:'none'} disabled={disabled} searchable searchPlaceholder="搜索数据库 / 架构" options={options.map(option=>({...option,disabled:option.value==='loading'}))} onChange={selected=>{
      if(selected==='more'){setCursor(next);return;}
      if(selected==='retry'){setRevision(old=>old+1);return;}
      if(selected.startsWith('schema:'))onChange(selected.slice(7));
    }}/>
    {error?<span className="database-schema-selector__error" role="status">{error}</span>:null}
  </div>;
}
