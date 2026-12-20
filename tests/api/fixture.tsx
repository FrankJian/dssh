import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import ApiWorkspace from '../../src/api/ApiWorkspace';
import {useAppPalette} from '../../src/theme/useAppPalette';
import '../../src/theme/global.css';
declare global {interface Window {setApiTestPalette:(value:string|null)=>void;setApiTestSidebar:(visible:boolean)=>void}}
function Fixture(){
 const [sidebarVisible,setSidebarVisible]=useState(true);
 const {setPaletteColor}=useAppPalette();
 useEffect(()=>{window.setApiTestPalette=setPaletteColor;window.setApiTestSidebar=setSidebarVisible;},[setPaletteColor]);
 return <div style={{padding:20,containerType:'inline-size',containerName:'toolbox',height:'100vh',overflow:'auto'}}><ApiWorkspace sidebarVisible={sidebarVisible}/></div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
