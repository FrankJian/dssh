import {useEffect,useRef,useState,type CSSProperties,type KeyboardEvent,type MouseEvent} from 'react';
import {createPortal} from 'react-dom';
import {Icon,type IconName} from '../ui/Icon';
import {IconButton} from '../ui/IconButton';
import {dismissMenu,handleMenuNavigation} from '../ui/menuNavigation';
import type {Collection} from './workspaceDocument';
import type {Request} from './model';
import {folderPaths,inside} from './scopeTree';
export type TreeTarget={collection:string;path:string;request?:string};
export type TreeAction='newRequest'|'newFolder'|'rename'|'clone'|'run'|'settings'|'delete'|'export'|'docs'|'copy'|'ignore'|'info'|'collapse'|'newCollection';
export function CollectionTree({collections,requests,selected,query,onSelect,onAction,running,onTarget,dirtyIds}:{collections:Collection[];requests:Request[];selected:string;query:string;onSelect:(id:string)=>void;onAction:(action:TreeAction,target:TreeTarget)=>void;running:boolean;onTarget?:(target:TreeTarget)=>void;dirtyIds?:ReadonlySet<string>}){
 const [collapsed,setCollapsed]=useState(new Set<string>());
 const [menu,setMenu]=useState<{target:TreeTarget;x:number;y:number}|null>(null);
 const root=useRef<HTMLElement>(null);const popup=useRef<HTMLDivElement>(null);const trigger=useRef<HTMLElement|null>(null);
 const key=(t:TreeTarget)=>`${t.collection}:${t.path}`;
 const close=()=>dismissMenu(()=>setMenu(null),trigger.current);
 useEffect(()=>{if(!menu)return;const el=popup.current;if(el){const rect=el.getBoundingClientRect();el.style.left=`${Math.max(8,Math.min(menu.x,window.innerWidth-rect.width-8))}px`;el.style.top=`${Math.max(8,Math.min(menu.y,window.innerHeight-rect.height-8))}px`;el.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true});}const outside=(e:PointerEvent)=>{if(!popup.current?.contains(e.target as Node))setMenu(null);};const dismiss=()=>setMenu(null);const anchor=trigger.current?.getBoundingClientRect();const scrolled=()=>{const next=trigger.current?.getBoundingClientRect();if(!anchor||!next||Math.abs(next.top-anchor.top)>.5||Math.abs(next.left-anchor.left)>.5)dismiss();};document.addEventListener('pointerdown',outside);window.addEventListener('resize',dismiss);root.current?.addEventListener('scroll',scrolled,true);return()=>{document.removeEventListener('pointerdown',outside);window.removeEventListener('resize',dismiss);root.current?.removeEventListener('scroll',scrolled,true);};},[menu]);
 useEffect(()=>{const r=requests.find(r=>r.id===selected);const c=collections.find(c=>c.name===r?.collection);if(!r||!c)return;setCollapsed(current=>{const next=new Set(current);next.delete(c.id+':');let path='';for(const name of r.folder.split('/').filter(Boolean)){path=path?path+'/'+name:name;next.delete(c.id+':'+path);}return next;});},[selected,requests.some(request=>request.id===selected)]);
 const open=(e:MouseEvent<HTMLElement>,target:TreeTarget)=>{e.preventDefault();e.stopPropagation();onTarget?.(target);trigger.current=e.currentTarget instanceof HTMLButtonElement?e.currentTarget:e.currentTarget.querySelector<HTMLButtonElement>('button');setMenu({target,x:e.clientX,y:e.clientY});};
 const toggle=(target:TreeTarget,closed?:boolean)=>setCollapsed(current=>{const next=new Set(current);if(closed??!next.has(key(target)))next.add(key(target));else next.delete(key(target));return next;});
 function keyboard(e:KeyboardEvent<HTMLButtonElement>,target:TreeTarget,closed:boolean){
  if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){e.preventDefault();e.stopPropagation();const rect=e.currentTarget.getBoundingClientRect();trigger.current=e.currentTarget;setMenu({target,x:rect.left,y:rect.bottom});return;}
  const buttons=[...root.current?.querySelectorAll<HTMLButtonElement>('button[data-tree-node]')??[]].filter(el=>el.getClientRects().length);const index=buttons.indexOf(e.currentTarget);let next:number|undefined;
  if(e.key==='ArrowDown')next=Math.min(index+1,buttons.length-1);if(e.key==='ArrowUp')next=Math.max(index-1,0);if(e.key==='Home')next=0;if(e.key==='End')next=buttons.length-1;
  if(e.key==='ArrowRight'&&!target.request){if(closed)toggle(target,false);else next=index+1;}
  if(e.key==='ArrowLeft'){if(!target.request&&!closed)toggle(target,true);else {const level=Number(e.currentTarget.dataset.level);for(let i=index-1;i>=0;i--)if(Number(buttons[i].dataset.level)<level){next=i;break;}}}
  if(next!==undefined){buttons[next]?.focus();}if(['ArrowDown','ArrowUp','Home','End','ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();e.stopPropagation();}
 }
 const match=(r:Request)=>`${r.name} ${r.url}`.toLowerCase().includes(query.trim().toLowerCase());
 function branch(c:Collection,path:string,level:number){
  const target={collection:c.id,path};const closed=collapsed.has(key(target))&&!query;
  const paths=folderPaths(c);const children=paths.filter(p=>(p.includes('/')?p.slice(0,p.lastIndexOf('/')):'')===path);
  const list=requests.filter(r=>r.collection===c.name&&r.folder===path&&match(r));
  if(query&&!requests.some(r=>r.collection===c.name&&inside(r.folder,path)&&match(r))&&!`${c.name}/${path}`.toLowerCase().includes(query.toLowerCase()))return null;
  const name=path?path.split('/').slice(-1)[0]!:c.name;
  return <div key={key(target)} className={path?'api-tree-branch':'api-collection'} role="treeitem" aria-expanded={!closed} aria-label={name}>
   <div className="api-tree-row" data-ignored={c.folders.some(f=>f.ignored&&inside(path,f.name))} style={{paddingLeft:level*14}} onContextMenu={e=>open(e,target)}>
    <button data-tree-node data-level={level} className="api-tree-label" aria-label={name} aria-expanded={!closed} onKeyDown={e=>keyboard(e,target,closed)} onClick={()=>{onTarget?.(target);toggle(target);}} onDoubleClick={()=>onAction('settings',target)}><Icon className="api-tree-chevron" name={closed?'chevron-right':'chevron-down'}/><Icon name={closed?'folder':'folderOpen'}/><span>{name}</span><small>{requests.filter(r=>r.collection===c.name&&inside(r.folder,path)).length}</small></button>
    <IconButton label={`${name} 的操作`} aria-haspopup="menu" onClick={e=>{const rect=e.currentTarget.getBoundingClientRect();trigger.current=e.currentTarget;setMenu({target,x:rect.right,y:rect.bottom});}}><Icon name="ellipsis"/></IconButton>
   </div>
   {!closed&&<div role="group" className="api-tree-group" style={{'--api-tree-guide':`${level*14+7}px`} as CSSProperties}>{children.map(p=>branch(c,p,level+1))}{list.map(r=>{const t={...target,request:r.id};return <div key={r.id} role="treeitem" aria-selected={r.id===selected} onContextMenu={e=>open(e,t)}><button data-tree-node data-level={level+1} style={{paddingLeft:(level+1)*14+18}} className="api-request-item" aria-current={r.id===selected?'page':undefined} onKeyDown={e=>keyboard(e,t,true)} onClick={()=>onSelect(r.id)}><span className="api-method" data-method={r.method}>{r.method}</span><span>{r.name||'未命名请求'}</span>{dirtyIds?.has(r.id)&&<span className="api-dirty-dot" aria-label="未保存"/>}</button></div>;})}</div>}
  </div>;
 }
 const target=menu?.target;
 const actions:Array<[TreeAction,string,IconName]>=target?.request?[['run','发送请求','send'],['clone','克隆请求','copy'],['rename','重命名','edit'],['delete','删除请求','trash']]:[['newRequest','新建请求','filePlus'],['newFolder','新建文件夹','folderPlus'],['run','运行','play'],['clone','克隆','copy'],['copy','复制配置','copy'],['rename','重命名','edit'],...(!target?.path?[['export','导出 OpenAPI','fileCode'] as [TreeAction,string,IconName]]:[]),['docs','生成文档','fileText'],...(target?.path?[['ignore',collections.find(c=>c.id===target.collection)?.folders.find(f=>f.name===target.path)?.ignored?'取消忽略':'忽略','eyeOff'] as [TreeAction,string,IconName]]:[]),['info','信息','info'],['settings','设置','settings'],['collapse','折叠','chevron-right'],['delete',target?.path?'删除文件夹':'移除集合','trash']];
 return <><nav ref={root} aria-label="请求集合"><div role="tree" aria-label="集合树">{collections.map(c=>branch(c,'',0))}</div>{query&&!requests.some(match)&&<div className="api-library-empty">没有匹配的请求</div>}</nav>{menu&&createPortal(<div ref={popup} className="context-menu is-glass-overlay api-tree-menu" role="menu" aria-label={target?.request?'请求操作':target?.path?'文件夹操作':'集合操作'} style={{left:menu.x,top:menu.y}} onKeyDown={e=>handleMenuNavigation(e,close)}>{actions.map(([action,label,icon])=><button type="button" role="menuitem" className="context-menu__item" key={action} disabled={action==='run'&&running} data-destructive={action==='delete'} onClick={()=>{if(action==='collapse'){toggle(menu.target,true);close();}else{if(action==='newFolder'||action==='newRequest')toggle(menu.target,false);close();onAction(action,menu.target);}}}><Icon name={icon}/>{label}</button>)}</div>,document.body)}</>;
}
