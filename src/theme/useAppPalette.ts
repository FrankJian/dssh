import {useCallback,useLayoutEffect,useState} from 'react';
import {appPaletteStorageKey,appPaletteTokens,normalizeAppPaletteColor,type AppAppearance} from './appPalette';
import {appPalettePresetStorageKey,appPalettePresetTokens,normalizeAppPalettePreset,type AppPalettePresetId} from './appPalettePresets';

function storedPalette(){
 try{return {color:normalizeAppPaletteColor(localStorage.getItem(appPaletteStorageKey)),preset:normalizeAppPalettePreset(localStorage.getItem(appPalettePresetStorageKey))};}
 catch{return {color:null,preset:null};}
}
const tokenNames=[...new Set([...Object.keys(appPaletteTokens('#84c6ae','dark')),...Object.keys(appPalettePresetTokens('datagrip','dark'))])];
export function useAppPalette(){
 const [preference,setPreference]=useState(storedPalette);
 const [appearance,setAppearance]=useState<AppAppearance>(()=>typeof document!=='undefined'&&document.documentElement.dataset.theme==='light'?'light':'dark');
 useLayoutEffect(()=>{
  const root=document.documentElement;
  const apply=()=>{
   const mode:AppAppearance=root.dataset.theme==='light'?'light':'dark';setAppearance(mode);
   const tokens=preference.preset?appPalettePresetTokens(preference.preset,mode):preference.color?appPaletteTokens(preference.color,mode):{};
   for(const name of tokenNames)root.style.removeProperty(name);
   for(const [name,value]of Object.entries(tokens))root.style.setProperty(name,value);
  };
  const observer=new MutationObserver(apply);observer.observe(root,{attributes:true,attributeFilter:['data-theme']});apply();
  const sync=(event:StorageEvent)=>{if(event.key===null||event.key===appPaletteStorageKey||event.key===appPalettePresetStorageKey)setPreference(storedPalette());};
  window.addEventListener('storage',sync);return()=>{observer.disconnect();window.removeEventListener('storage',sync);};
 },[preference]);
 const setPaletteColor=useCallback((color:string|null)=>{
  const normalized=color===null?null:normalizeAppPaletteColor(color);
  if(color!==null&&!normalized)throw new Error('请输入 #RGB 或 #RRGGBB 色值。');
  let previous:string|null=null;let captured=false;
  try{
   previous=localStorage.getItem(appPaletteStorageKey);captured=true;
   if(normalized)localStorage.setItem(appPaletteStorageKey,normalized);else localStorage.removeItem(appPaletteStorageKey);
   localStorage.removeItem(appPalettePresetStorageKey);
  }catch{
   try{if(captured){if(previous!==null)localStorage.setItem(appPaletteStorageKey,previous);else localStorage.removeItem(appPaletteStorageKey);}}catch{/* Keep the active in-memory palette if storage cannot be restored. */}
   throw new Error('保存应用配色失败，请检查本机存储权限。');
  }
  setPreference({color:normalized,preset:null});
 },[]);
 const setPalettePreset=useCallback((preset:AppPalettePresetId|null)=>{
  if(preset!==null&&!normalizeAppPalettePreset(preset))throw new Error('请选择有效的配色方案。');
  try{if(preset)localStorage.setItem(appPalettePresetStorageKey,preset);else localStorage.removeItem(appPalettePresetStorageKey);}
  catch{throw new Error('保存应用配色失败，请检查本机存储权限。');}
  setPreference(previous=>({...previous,preset}));
 },[]);
 const palettePreset:AppPalettePresetId|null=preference.preset==='pure-white'||preference.preset==='pure-black'?(appearance==='light'?'pure-white':'pure-black'):preference.preset;
 return {paletteColor:preference.color,palettePreset,setPaletteColor,setPalettePreset};
}
