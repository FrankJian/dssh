import {test,expect} from '@playwright/test';
import {expectEditorHost} from './readiness.mjs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
const url='/tests/database/index.html?paletteControls=1&savedPassword=1&editableResult=1';
const token=(page,name)=>page.evaluate(name=>getComputedStyle(document.documentElement).getPropertyValue(name).trim(),name);
async function choose(page,label){await page.getByRole('button',{name:'应用配色方案',exact:true}).click();await page.getByRole('option',{name:label,exact:true}).click();}
async function connect(page){await page.getByRole('button',{name:'连接',exact:true}).first().click();await expectEditorHost(page.locator('.database-sql-editor .monaco-editor'));await page.evaluate(()=>window.databaseFixture.setSql('SELECT * FROM public.orders;'));await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();await expect(page.getByRole('gridcell',{name:'alice',exact:true})).toBeVisible();}

test('named presets persist, preserve custom colors and do not rebuild or run the Console',async({page})=>{
 await page.goto(url);await page.getByRole('radio',{name:'浅色',exact:true}).click();
 await page.getByRole('textbox',{name:'应用配色 HEX 色值',exact:true}).fill('#936ac4');const custom=await token(page,'--bg-app');await connect(page);
 const uri=()=>page.evaluate(async()=>{const{loadMonaco}=await import('/src/sftp/monacoLoader.ts');return (await loadMonaco()).editor.getModels().find(model=>model.uri.authority==='dssh-database').uri.toString();});const before=await uri();
 await choose(page,'晴岚（蓝灰）');await expect.poll(()=>token(page,'--bg-app')).toBe('#f2f3f5');
 const roles=await page.locator('.database-query-toolbar [data-icon]').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).color));expect(new Set(roles).size).toBeGreaterThanOrEqual(3);
 await choose(page,'纯白（浅色）');await expect(page.locator('html')).toHaveAttribute('data-theme','light');await expect.poll(()=>token(page,'--bg-panel')).toBe('#ffffff');
 await choose(page,'纯黑（深色）');await expect(page.locator('html')).toHaveAttribute('data-theme','dark');await expect.poll(()=>token(page,'--bg-panel')).toBe('#000000');
 expect(await page.evaluate(()=>localStorage.getItem('dssh.app.paletteColor'))).toBe('#936ac4');expect(await uri()).toBe(before);
 expect(await page.evaluate(()=>window.databaseFixture.calls.filter(call=>call.command==='database_execute_query').length)).toBe(1);
 await page.reload();await expect(page.locator('html')).toHaveAttribute('data-theme','dark');await expect(page.getByRole('button',{name:'应用配色方案',exact:true})).toContainText('纯黑');
 await page.getByRole('radio',{name:'浅色',exact:true}).click();await expect(page.getByRole('button',{name:'应用配色方案',exact:true})).toContainText('纯白');
 await choose(page,'自定义主色');await expect.poll(()=>token(page,'--bg-app')).toBe(custom);await expect(page.getByRole('textbox',{name:'应用配色 HEX 色值',exact:true})).toHaveValue('#936ac4');
 expect(await token(page,'--code-keyword')).not.toBe('#0033b3');
});

for(const [name,theme,background]of [['晴岚（蓝灰）','light','rgb(255, 255, 255)'],['晴岚（蓝灰）','dark','rgb(30, 31, 34)'],['纯白（浅色）','light','rgb(255, 255, 255)'],['纯黑（深色）','dark','rgb(0, 0, 0)']])test(`${name} ${theme}: semantic icons, actual editor backgrounds and narrow settings stay readable`,async({page})=>{
 await page.setViewportSize({width:1180,height:850});await page.goto(url);await page.getByRole('radio',{name:theme==='light'?'浅色':'深色',exact:true}).click();await choose(page,name);await connect(page);
 await expect(page.locator('.database-sql-editor .monaco-editor')).toHaveCSS('background-color',background);
 await expect(page.locator('.database-sql-editor .margin').first()).toHaveCSS('background-color',background);
 await page.screenshot({path:join(tmpdir(),`dssh-palette-${name.startsWith('晴岚')?'datagrip':name.startsWith('纯白')?'white':'black'}-${theme}.png`),animations:'disabled'});
 await page.setViewportSize({width:490,height:760});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.getByRole('button',{name:'应用配色方案',exact:true}).focus();await page.keyboard.press('ArrowDown');await expect(page.getByRole('listbox')).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'应用配色方案',exact:true})).toBeFocused();
});

test('named palettes and appearance changes synchronize across windows',async({page,context})=>{
 await page.goto(url);await page.getByRole('textbox',{name:'应用配色 HEX 色值',exact:true}).fill('#936ac4');await choose(page,'晴岚（蓝灰）');
 const other=await context.newPage();await other.goto(url);await expect(other.getByRole('button',{name:'应用配色方案',exact:true})).toContainText('晴岚');
 await choose(other,'纯黑（深色）');await expect.poll(()=>token(page,'--bg-panel')).toBe('#000000');await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
 await choose(page,'自定义主色');await expect(other.getByRole('button',{name:'应用配色方案',exact:true})).toContainText('自定义主色');await expect(other.getByRole('textbox',{name:'应用配色 HEX 色值',exact:true})).toHaveValue('#936ac4');await other.close();
});

test('storage failures preserve the active named palette and the saved RGB color',async({page})=>{
 await page.goto(url);await page.getByRole('textbox',{name:'应用配色 HEX 色值',exact:true}).fill('#936ac4');await choose(page,'晴岚（蓝灰）');const before=await token(page,'--bg-app');
 await page.evaluate(()=>{const original=Storage.prototype.setItem;window.restorePaletteStorage=()=>{Storage.prototype.setItem=original;};Storage.prototype.setItem=function(key,value){if(key==='dssh.app.palettePreset')throw new DOMException('Synthetic storage failure','QuotaExceededError');return original.call(this,key,value);};});
 await choose(page,'纯黑（深色）');await expect(page.getByRole('alert').filter({hasText:'保存应用配色失败'})).toBeVisible();expect(await token(page,'--bg-app')).toBe(before);expect(await page.evaluate(()=>localStorage.getItem('dssh.app.paletteColor'))).toBe('#936ac4');
 await expect(page.getByRole('button',{name:'应用配色方案',exact:true})).toContainText('晴岚');
 await page.evaluate(()=>{window.restorePaletteStorage();const original=Storage.prototype.removeItem;Storage.prototype.removeItem=function(key){if(key==='dssh.app.palettePreset')throw new DOMException('Synthetic removal failure','SecurityError');return original.call(this,key);};});
 await choose(page,'海玻璃绿（默认）');expect(await token(page,'--bg-app')).toBe(before);expect(await page.evaluate(()=>localStorage.getItem('dssh.app.paletteColor'))).toBe('#936ac4');await expect(page.getByRole('button',{name:'应用配色方案',exact:true})).toContainText('晴岚');
});

test('production settings expose the named schemes and Chinese terminal labels at narrow widths',async({page})=>{
 await page.setViewportSize({width:490,height:820});await page.goto('/tests/sidebar/index.html?reset&theme=light');await page.getByRole('button',{name:'设置',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'设置',exact:true});await dialog.getByRole('button',{name:'设置分类',exact:true}).click();await page.getByRole('option',{name:'外观',exact:true}).click();
 await choose(page,'晴岚（蓝灰）');await expect(dialog.getByRole('button',{name:'应用配色方案',exact:true})).toContainText('晴岚');expect(await dialog.locator('.settings-content').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await dialog.getByRole('radiogroup',{name:'外观设置分组'}).getByRole('radio',{name:'终端配色',exact:true}).check();await dialog.getByRole('button',{name:'终端配色方案',exact:true}).click();
 const list=page.getByRole('listbox');await expect(list).toContainText('晴岚浅色');await expect(list).toContainText('纯白');const options=await list.getByRole('option').allTextContents();expect(options.every(name=>/[\u4e00-\u9fff]/.test(name))).toBe(true);
 await page.keyboard.press('Escape');await dialog.screenshot({path:join(tmpdir(),'dssh-palette-chinese-terminal.png'),animations:'disabled'});
});
