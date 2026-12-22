import {useEffect,useMemo,useState} from 'react';
import {sqlOutputTokens} from './sqlOutput';

export function DatabaseSqlOutput({sql,engine}:{sql:string;engine:string}){
 const [formatted,setFormatted]=useState<{source:string;text:string}|null>(null);
 useEffect(()=>{
  let current=true;
  if(sql.length<=16384)void import('sql-formatter').then(({format})=>{
   const text=format(sql,{language:engine==='mysql'||engine==='mariadb'?'mysql':engine==='sqlite'?'sqlite':'postgresql'});
   if(current)setFormatted({source:sql,text});
  }).catch(()=>{});
  return()=>{current=false;};
 },[sql,engine]);
 const text=formatted?.source===sql?formatted.text:sql;
 const tokens=useMemo(()=>sqlOutputTokens(text),[text]);
 return <pre className="database-sql-output">{tokens.map((token,index)=>token.kind?<span key={index} style={{color:`var(--code-${token.kind})`}}>{token.text}</span>:token.text)}</pre>;
}
