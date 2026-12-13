import type {AppAppearance} from './appPalette';

export type AppPalettePresetId='datagrip'|'pure-white'|'pure-black';
export const appPalettePresetStorageKey='dssh.app.palettePreset';
export const APP_PALETTE_PRESETS:readonly {id:AppPalettePresetId;name:string;appearance?:AppAppearance}[]=[
 {id:'datagrip',name:'晴岚（蓝灰）'},
 {id:'pure-white',name:'纯白（浅色）',appearance:'light'},
 {id:'pure-black',name:'纯黑（深色）',appearance:'dark'},
];
export function normalizeAppPalettePreset(value:unknown):AppPalettePresetId|null {
 return APP_PALETTE_PRESETS.some(item=>item.id===value)?value as AppPalettePresetId:null;
}
/** Full semantic palettes, independent from a single accent hue. */
export function appPalettePresetTokens(preset:AppPalettePresetId,appearance:AppAppearance):Record<string,string>{
 const light=appearance==='light';
 const neutral=preset!=='datagrip';
 const bg=light?(neutral?'#ffffff':'#f2f3f5'):(neutral?'#000000':'#191a1d');
 const panel=light?'#ffffff':neutral?'#000000':'#1e1f22';
 const toolbar=light?(neutral?'#f5f5f5':'#f7f8fa'):(neutral?'#0b0b0d':'#2b2d30');
 const elevated=light?'#ffffff':neutral?'#171719':'#35373b';
 return {
  '--bg-app':bg,'--bg-activity':toolbar,'--bg-titlebar':toolbar,'--bg-toolbar':toolbar,
  '--bg-panel':panel,'--bg-panel-muted':toolbar,'--bg-sunken':panel,'--bg-elevated':elevated,
  '--bg-sidebar':light?(neutral?panel:toolbar):(neutral?'#050505':toolbar),
  '--bg-hover':light?'#ebeff7':'#34373e','--bg-selected':light?'#e4ecff':'#31496f',
  '--bg-empty-area':bg,'--bg-empty-panel':panel,'--bg-modal-header':toolbar,'--bg-modal-footer':toolbar,
  '--border-subtle':light?'#dedfe4':'#45484f','--border-strong':light?'#b9bec9':'#626975',
  '--divider':light?'#e8e9ee':'#373a40',
  '--text-strong':light?'#16191f':'#f2f3f5','--text-base':light?'#23252a':'#dfe1e5',
  '--text-muted':light?'#505866':'#c4cad4','--text-faint':light?'#5b6370':'#b8bec9',
  '--accent':light?'#315fbd':'#8ab4f8','--accent-strong':light?'#244a9e':'#bed3ff',
  '--accent-soft':light?'#eef3ff':'#293b59','--accent-border':light?'#5d83ca':'#7399da',
  '--accent-fg':light?'#ffffff':'#111827','--accent-warm':light?'#9b651c':'#d6a563',
  '--selection':light?'#e4ecff':'#31496f','--btn-primary-bg':light?'#315fbd':'#2d63c8',
  '--btn-primary-bg-hover':light?'#254f9f':'#2858b2','--btn-primary-fg':'#ffffff',
  '--glass-fallback-bg':elevated,
  '--code-comment':light?'#707070':'#93999f','--code-keyword':light?'#0033b3':'#7aa2f7',
  '--code-string':light?'#067d17':'#6aab73','--code-number':light?'#1750b3':'#4db5c4',
  '--code-type':light?'#871094':'#b995ed','--code-line-highlight':light?'#f7f8fe':'#26282e',
  '--code-selection':light?'#d5e3ff':'#2e436b','--code-selection-inactive':light?'#e7ecf5':'#303848',
  '--code-indent':light?'#e1e3e9':'#3b3e47',
  '--database-console-background':panel,'--database-console-line-highlight':light?'#f7f8fe':'#22252d',
  '--icon-run':light?'#20823e':'#6aab73','--icon-object':light?'#316bd7':'#76a9fa',
  '--icon-relation':light?'#8054b5':'#b995ed','--icon-key':light?'#9b651c':'#d6a563',
  '--icon-muted':light?'#697180':'#a0a7b4',
 };
}
