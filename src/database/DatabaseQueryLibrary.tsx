import {useEffect,useRef,useState} from 'react';
import type {DatabaseHistorySummary,DatabaseProfile,DatabaseSpace,SavedDatabaseQuery,SavedDatabaseQuerySummary} from '../models/database';
import * as api from '../services/database';
import {Button} from '../ui/Button';
import {Dialog} from '../ui/Dialog';
import {SelectMenu} from '../ui/SelectMenu';
import {SegmentedControl} from '../ui/SegmentedControl';
import {SettingsSwitch} from '../ui/SettingsSwitch';

type Confirmation={text:string;label:string;operation:()=>Promise<void>};
const outcomes={done:'完成',failed:'失败',cancelled:'已取消',unknown:'结果未知'};
const message=(error:unknown)=>error instanceof Error?error.message:'查询库操作失败。';
export function DatabaseQueryLibrary({profile,spaces,spaceId,initialSql,readDraft,onOpen,onClose}:{profile:DatabaseProfile;spaces:DatabaseSpace[];spaceId:string;initialSql:string|null;readDraft:()=>{version:number|null;hasText:boolean};onOpen:(sql:string,version:number|null)=>void;onClose:()=>void}){
 const [tab,setTab]=useState<'saved'|'history'>('saved');
 const [search,setSearch]=useState('');const [cursors,setCursors]=useState<(string|null)[]>([null]);
 const [saved,setSaved]=useState<SavedDatabaseQuerySummary[]>([]);const [history,setHistory]=useState<DatabaseHistorySummary[]>([]);const [next,setNext]=useState<string|null>(null);
 const [loading,setLoading]=useState(false);const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [revision,setRevision]=useState(0);
 const [enabled,setEnabled]=useState<boolean|null>(null);const [confirmation,setConfirmation]=useState<Confirmation|null>(null);
 const [form,setForm]=useState<SavedDatabaseQuery|null>(()=>initialSql===null?null:{id:crypto.randomUUID(),spaceId:spaces.some(s=>s.id===spaceId)?spaceId:spaces[0]?.id??'',profileId:profile.id,name:'',sql:initialSql});
 const preferenceEpoch=useRef(0);
 const mounted=useRef(true);const epoch=useRef(0);const operation=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;epoch.current++;};},[]);
 useEffect(()=>{let live=true;const refresh=()=>{const current=++preferenceEpoch.current;void api.getDatabaseSqlHistoryEnabled().then(value=>{if(live&&current===preferenceEpoch.current)setEnabled(value);}).catch(error=>{if(live&&current===preferenceEpoch.current)setError(message(error));});};refresh();window.addEventListener('focus',refresh);return()=>{live=false;window.removeEventListener('focus',refresh);};},[]);
 useEffect(()=>{
  if(form)return;const current=++epoch.current;setLoading(true);setError('');setSaved([]);setHistory([]);setNext(null);
  const timer=setTimeout(()=>{const request={profileId:profile.id,spaceId:null,search,cursor:cursors[cursors.length-1],limit:50};
   const load=tab==='saved'?api.listSavedDatabaseQueries(request).then(page=>{if(mounted.current&&current===epoch.current){setSaved(page.items);setNext(page.nextCursor);}}):api.listDatabaseHistory(request).then(page=>{if(mounted.current&&current===epoch.current){setHistory(page.items);setNext(page.nextCursor);}});
   void load.catch(error=>{if(mounted.current&&current===epoch.current)setError(message(error));}).finally(()=>{if(mounted.current&&current===epoch.current)setLoading(false);});
  },150);return()=>{clearTimeout(timer);epoch.current++;};
 },[tab,search,cursors,revision,profile.id,!!form]);
 async function act(work:()=>Promise<void>){if(operation.current)return;operation.current=true;setBusy(true);setError('');try{await work();}catch(error){if(mounted.current)setError(message(error));}finally{operation.current=false;if(mounted.current)setBusy(false);}}
 function refresh(){setCursors([null]);setRevision(v=>v+1);}
 async function openBody(kind:'saved'|'history',id:string,edit=false){
  const before=readDraft();await act(async()=>{
   const item=kind==='saved'?await api.getSavedDatabaseQuery(id):await api.getDatabaseHistoryEntry(id);
   if(!mounted.current)return;if(item.profileId!==profile.id)throw new Error('查询所属连接已变化，请刷新列表。');
   if(edit&&'name'in item){setForm(item);return;}
   if(item.sql===null)throw new Error('此条历史未保存 SQL 正文。');
   const sql=item.sql;
   const apply=async()=>{onOpen(sql,before.version);onClose();};
   if(before.hasText)setConfirmation({text:'替换当前编辑器中的 SQL？替换后可通过编辑器撤销恢复。此操作不会执行查询。',label:'替换 SQL',operation:apply});
   else await apply();
  });
 }
 async function save(){if(!form)return;const snapshot={...form};await act(async()=>{await api.saveDatabaseQuery(snapshot);if(!mounted.current)return;if(initialSql!==null)onClose();else{setForm(null);refresh();}});}
 const title=confirmation?'确认查询库操作':form?(initialSql!==null?'保存 SQL 收藏':'编辑 SQL 收藏'):'查询收藏与历史';
 return <Dialog title={title} className="database-query-library-dialog" onClose={onClose} busy={busy&&!!form} footer={confirmation?<><Button disabled={busy} onClick={()=>setConfirmation(null)}>取消</Button><Button variant="primary" disabled={busy} onClick={()=>{const selected=confirmation;void act(async()=>{await selected.operation();if(mounted.current)setConfirmation(null);});}}>{confirmation.label}</Button></>:form?<><Button disabled={busy} onClick={()=>initialSql!==null?onClose():setForm(null)}>取消</Button><Button variant="primary" disabled={busy||!form.name.trim()||!form.spaceId} onClick={()=>void save()}>保存</Button></>:<Button onClick={onClose}>关闭</Button>}>
  {error?<p role="alert" className="database-error">{error}</p>:null}
  {confirmation?<p className="database-library-confirmation">{confirmation.text}</p>:form?<fieldset className="database-form" disabled={busy}>
   <label>名称<input value={form.name} maxLength={256} onChange={e=>setForm({...form,name:e.target.value})}/></label>
   <label>空间<SelectMenu ariaLabel="收藏所属空间" value={form.spaceId} onChange={spaceId=>setForm({...form,spaceId})} options={spaces.map(space=>({value:space.id,label:space.name}))}/></label>
   <p className="database-muted">{profile.config.name}</p>
   <label>SQL 正文<textarea aria-label="SQL 正文" value={form.sql} rows={10} spellCheck={false} onChange={e=>setForm({...form,sql:e.target.value})}/></label>
   {!spaces.length?<p className="database-warning">请先在连接管理中新建空间。</p>:null}
  </fieldset>:<>
   <div className="database-library-controls"><SegmentedControl label="查询库分类" value={tab} options={[{value:'saved',label:'收藏',disabled:busy},{value:'history',label:'历史',disabled:busy}]} onChange={value=>{setTab(value);setCursors([null]);}}/><span className="database-muted">{profile.config.name}</span><Button disabled={busy||loading} variant="ghost" onClick={refresh}>刷新</Button></div>
   <input type="search" aria-label="搜索查询库" placeholder={tab==='saved'?'搜索收藏名称…':'搜索连接名称或状态…'} value={search} disabled={busy} maxLength={256} onChange={e=>{setSearch(e.target.value);setCursors([null]);}}/>
   {tab==='history'?<div className="database-history-preferences"><label>保存 SQL 正文到历史<SettingsSwitch checked={enabled??false} disabled={enabled===null||busy} onChange={e=>{const value=e.target.checked;if(value)setConfirmation({text:'在本机保存今后提交的完整 SQL？正文可能包含敏感字面量。最多保留 30 天、1,000 条和 8 MiB，可随时关闭或清除。',label:'启用 SQL 历史',operation:async()=>{preferenceEpoch.current++;await api.setDatabaseSqlHistoryEnabled(true);if(mounted.current)setEnabled(true);}});else void act(async()=>{preferenceEpoch.current++;await api.setDatabaseSqlHistoryEnabled(false);if(mounted.current)setEnabled(false);});}}/></label><Button disabled={busy} variant="ghost" onClick={()=>setConfirmation({text:'清除本机所有数据库连接的查询历史？运行中的任务完成后也不会恢复已清除的记录。',label:'清除全部历史',operation:async()=>{await api.clearDatabaseHistory();if(mounted.current)refresh();}})}>清除全部历史</Button></div>:null}
   <div className="database-library-index" aria-label={tab==='saved'?'SQL 收藏列表':'查询历史列表'} aria-busy={loading}>
    {loading?<p role="status">正在读取…</p>:tab==='saved'?saved.length?saved.map(item=><div key={item.id} className="database-library-index-row"><div><strong>{item.name}</strong><span>{profile.config.name} · {spaces.find(space=>space.id===item.spaceId)?.name??'空间已删除'}</span></div><div className="database-library-row-actions"><Button disabled={busy} variant="ghost" onClick={()=>void openBody('saved',item.id)}>打开</Button><Button disabled={busy} variant="ghost" onClick={()=>void openBody('saved',item.id,true)}>编辑</Button><Button disabled={busy} variant="ghost" onClick={()=>setConfirmation({text:`删除收藏“${item.name}”？当前编辑器内容保留。`,label:'删除收藏',operation:async()=>{await api.deleteSavedDatabaseQuery(item.id);if(mounted.current)refresh();}})}>删除</Button></div></div>):<p>没有匹配的收藏</p>:history.length?history.map(item=><div key={item.id} className="database-library-index-row"><div><strong>{new Date(item.createdAt).toLocaleString()} · {outcomes[item.outcome]}</strong><span>{profile.config.name} · {item.elapsedMicros} μs{item.hasSql?'':' · 未保存 SQL'}</span></div><Button disabled={busy||!item.hasSql} variant="ghost" onClick={()=>void openBody('history',item.id)}>打开</Button></div>):<p>没有匹配的历史</p>}
   </div>
   <div className="database-library-pagination"><Button disabled={busy||loading||cursors.length===1} onClick={()=>setCursors(previous=>previous.slice(0,-1))}>上一页</Button><span>第 {cursors.length} 页</span><Button disabled={busy||loading||next===null} onClick={()=>setCursors(previous=>[...previous,next])}>下一页</Button></div>
  </>}
 </Dialog>;
}
