import {useEffect,useState} from 'react';
import {DEFAULT_APP_PALETTE_COLOR,normalizeAppPaletteColor} from '../theme/appPalette';
import {APP_PALETTE_PRESETS,type AppPalettePresetId} from '../theme/appPalettePresets';
import {Button} from '../ui/Button';
import {SelectMenu} from '../ui/SelectMenu';
import type {ThemeMode} from '../theme/useTheme';

interface AppPaletteSettingsProps {
 color:string|null;preset:AppPalettePresetId|null;
 onChange(color:string|null):void;onPresetChange(preset:AppPalettePresetId|null):void;onThemeChange(mode:ThemeMode):void;
}
export function AppPaletteSettings({color,preset,onChange,onPresetChange,onThemeChange}:AppPaletteSettingsProps){
 const [draft,setDraft]=useState(color??DEFAULT_APP_PALETTE_COLOR);
 const [error,setError]=useState<string|null>(null);
 useEffect(()=>setDraft(color??DEFAULT_APP_PALETTE_COLOR),[color]);
 function apply(next:string|null){try{onChange(next);setError(null);}catch(cause){setError(cause instanceof Error?cause.message:String(cause));}}
 function select(value:string){
  if(value==='default'){apply(null);return;}
  if(value==='custom'){apply(color??DEFAULT_APP_PALETTE_COLOR);return;}
  const scheme=APP_PALETTE_PRESETS.find(item=>item.id===value);if(!scheme)return;
  try{onPresetChange(scheme.id);if(scheme.appearance)onThemeChange(scheme.appearance);setError(null);}
  catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
 }
 return <section className="app-palette-settings" aria-label="应用整体配色">
  <div className="settings-section__head"><h3>整体配色</h3></div>
  <div className="settings-control-row app-palette-settings__scheme"><span className="settings-field__label">配色方案</span>
   <SelectMenu ariaLabel="应用配色方案" value={preset??(color?'custom':'default')} onChange={select} options={[
    {value:'default',label:'海玻璃绿（默认）'},...APP_PALETTE_PRESETS.map(item=>({value:item.id,label:item.name})),{value:'custom',label:'自定义主色'},
   ]}/>
  </div>
  <div className="app-palette-settings__preview" aria-hidden="true"><span/><span/><span/><span/><span/></div>
  {!preset?<div className="app-palette-settings__controls">
   <input aria-label="应用配色色板" onChange={event=>apply(event.currentTarget.value)} type="color" value={color??DEFAULT_APP_PALETTE_COLOR}/>
   <input aria-label="应用配色 HEX 色值" aria-invalid={normalizeAppPaletteColor(draft)===null} className="settings-number" maxLength={7}
    onBlur={()=>{const normalized=normalizeAppPaletteColor(draft);if(normalized)apply(normalized);else setDraft(color??DEFAULT_APP_PALETTE_COLOR);}}
    onChange={event=>{const next=event.currentTarget.value;setDraft(next);const normalized=normalizeAppPaletteColor(next);if(/^#[\da-f]{6}$/i.test(next)&&normalized)apply(normalized);}} spellCheck={false} value={draft}/>
   <Button disabled={!color} onClick={()=>apply(null)} variant="ghost">恢复海玻璃绿</Button>
  </div>:null}
  {error?<p className="app-palette-settings__error" role="alert">{error}</p>:null}
 </section>;
}
