import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button} from '../../src/ui/Button';
import {IconButton} from '../../src/ui/IconButton';
import {Icon} from '../../src/ui/Icon';
import {ToastHost,toast} from '../../src/ui/ToastHost';
import {copyWithFeedback} from '../../src/ui/copyWithFeedback';
import {useAppPalette} from '../../src/theme/useAppPalette';
import '../../src/theme/global.css';
function App(){
 const [busy,setBusy]=useState(false);const [count,setCount]=useState(0);const {setPaletteColor}=useAppPalette();
 async function refresh(){setBusy(true);setCount(value=>value+1);try{await new Promise<void>((resolve,reject)=>{Object.assign(window,{finishRefresh:resolve,failRefresh:reject});});toast('已刷新','success');}catch{toast('刷新失败，请重试。','error');}finally{setBusy(false);}}
 return <div style={{padding:24,background:'var(--bg-app)',minHeight:'100vh',color:'var(--text-base)'}}><div style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap'}}><IconButton label="复制内容" onClick={()=>void copyWithFeedback('test content')}><Icon name="copy"/></IconButton><IconButton label="刷新内容" busy={busy} onClick={()=>void refresh()}><Icon name="refresh"/></IconButton><Button disabled onClick={()=>setCount(value=>value+1)}>不可用</Button><Button onClick={()=>setCount(value=>value+1)}>普通操作</Button><Button onClick={()=>setPaletteColor('#536eb5')}>自定义配色</Button></div><output aria-label="执行次数">{count}</output><ToastHost/></div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
