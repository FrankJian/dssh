import {test,expect} from '@playwright/test';
import {expectOpaqueGridSurfaces} from './gridAppearance.mjs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
async function open(page,extra=""){await page.goto(`/tests/database/index.html?${extra}`);await page.getByRole('button',{name:'连接',exact:true}).first().click();const dialog=page.getByRole('dialog',{name:'连接 · Synthetic 0'});await dialog.getByLabel('本次密码').fill('synthetic-only');await dialog.getByRole('button',{name:'连接',exact:true}).click();await expect(page.locator('.database-sql-editor .monaco-editor')).toBeVisible();await page.evaluate(()=>window.databaseFixture.setSql('SELECT * FROM synthetic'));await page.getByRole('button',{name:'运行选区 / 脚本',exact:true}).click();await expect(page.getByRole('status')).toContainText('完成');}
for(const theme of ['dark','light'])test(`${theme}: pinned columns and resized headers stay aligned with bounded DOM`,async({page})=>{
 await open(page);await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
 const separator=page.getByRole('separator',{name:'调整 column_0 列宽',exact:true});const before=Number(await separator.getAttribute('aria-valuenow'));await separator.focus();await page.keyboard.press('ArrowRight');await expect(separator).toHaveAttribute('aria-valuenow',String(before+10));
 const box=await separator.boundingBox();await page.mouse.move(box.x+3,box.y+10);await page.mouse.down();await page.mouse.move(box.x+63,box.y+10);await page.mouse.up();await expect(separator).toHaveAttribute('aria-valuenow',String(before+70));
 await page.getByRole('button',{name:'结果表格选项',exact:true}).click();await page.getByRole('menuitem',{name:'固定前 4 列',exact:true}).click();
 const grid=page.getByRole('grid',{name:'查询结果'});await grid.evaluate(el=>el.scrollLeft=el.scrollWidth);
 const header=page.getByRole('columnheader').filter({hasText:'column_0'});const cell=page.getByRole('gridcell',{name:'9007199254740993',exact:true});await expect(cell).toBeVisible();const h=await header.boundingBox(),c=await cell.boundingBox(),g=await grid.boundingBox();const gutter=await grid.locator('.database-grid-corner').boundingBox();expect(Math.abs(h.x-c.x)).toBeLessThan(1);expect(Math.abs(h.x-g.x-gutter.width)).toBeLessThan(2);expect(Math.abs(h.y-g.y)).toBeLessThan(2);expect(await grid.evaluate(el=>document.elementFromPoint(el.getBoundingClientRect().x+56,el.getBoundingClientRect().y+15)?.closest('[role="columnheader"]')!==null)).toBe(true);expect(await page.getByRole('gridcell').count()).toBeLessThan(1800);
 await grid.evaluate(el=>el.scrollTop=el.scrollHeight);await expect(page.getByRole('gridcell',{name:'r9999:c99',exact:true})).toBeVisible();expect(await page.getByRole('columnheader').count()).toBeLessThan(24);const lastHeader=await page.getByRole('columnheader').filter({hasText:'column_99'}).boundingBox();expect(Math.abs(lastHeader.y-g.y)).toBeLessThan(2);expect(await grid.evaluate(el=>document.elementFromPoint(el.getBoundingClientRect().x+56,el.getBoundingClientRect().y+15)?.closest('[role=columnheader]')!==null)).toBe(true);await page.screenshot({path:join(tmpdir(),`dssh-database-grid-pinned-${theme}.png`),animations:'disabled'});
 const number=page.getByRole('rowheader',{name:'10000',exact:true});await expect(number).toBeVisible();
 const fits=await number.evaluate(node=>{const range=document.createRange();range.selectNodeContents(node);const text=range.getBoundingClientRect(),box=node.getBoundingClientRect();return text.left>=box.left-.5&&text.right<=box.right+.5;});
 expect.soft(fits,'末行行号应完整位于行号栏内').toBe(true);
 await expectOpaqueGridSurfaces(grid.locator('.database-pinned-cell,.database-grid-row-number'));
});
test('keyboard ranges copy exact values and oversized full selection stays bounded',async({page})=>{
 await open(page);await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedDatabaseText=text;}}}));
 await page.getByRole('gridcell',{name:'9007199254740993',exact:true}).click();await page.keyboard.press('Shift+ArrowRight');await page.keyboard.press('Shift+ArrowDown');expect(await page.locator('[role=gridcell][aria-selected=true]').count()).toBe(4);
 await page.keyboard.press('ControlOrMeta+c');expect(await page.evaluate(()=>window.copiedDatabaseText)).toBe('9007199254740993\tr0:c1\n9007199254740994\tr1:c1');
 await page.keyboard.press('ControlOrMeta+a');await page.getByRole('button',{name:'复制选区',exact:true}).click();await expect(page.locator('.database-results .database-error')).toContainText('10,000');expect(await page.getByRole('gridcell').count()).toBeLessThan(1600);
});

test('bounded background statistics stay precise and details parse only on request with focus restored',async({page})=>{
 await open(page,'details=1');const grid=page.getByRole('grid',{name:'查询结果'});
 await page.getByRole('gridcell',{name:'9007199254740993',exact:true}).click();await page.keyboard.press('Shift+ArrowDown');await page.getByRole('button',{name:'结果表格选项',exact:true}).click();await page.getByRole('menuitem',{name:'统计选区',exact:true}).click();await expect(page.locator('.database-selection-statistics')).toContainText('合计 18014398509481987');
 const json=page.getByRole('gridcell').filter({hasText:'9007199254740993,"text"'});await json.dblclick();
 const dialog=page.getByRole('dialog',{name:'单元格详情'});expect(await dialog.evaluate(el=>getComputedStyle(el).backgroundColor)).not.toContain('rgba');await expect(dialog.getByLabel('单元格内容')).toHaveValue('{"integer":9007199254740993,"text":"<img src=x onerror=alert(1)>"}');
 await dialog.getByRole('button',{name:'JSON',exact:true}).click();await expect(dialog.getByLabel('单元格内容')).toHaveValue(/\n.*9007199254740993/);expect(await dialog.locator('img').count()).toBe(0);await expect(dialog).toHaveCSS('opacity','1');await page.screenshot({path:join(tmpdir(),'dssh-database-value-detail.png'),animations:'disabled'});
 await dialog.getByRole('button',{name:'Hex',exact:true}).click();await expect(dialog.getByLabel('单元格内容')).toHaveValue(/^7b22/);
 await dialog.getByRole('button',{name:'关闭',exact:true}).last().click();await expect(grid).toBeFocused();
 await grid.press('Enter');const valueDialog=page.getByRole('dialog',{name:'单元格详情'});await valueDialog.getByRole('button',{name:'JSON',exact:true}).click();await valueDialog.getByRole('button',{name:'关闭',exact:true}).last().click();await expect(grid).toBeFocused();
});
