import {test,expect} from '@playwright/test';
async function pixels(page,bytes){
 return page.evaluate(async data=>{
  const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();
  const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
  const context=canvas.getContext('2d');context.drawImage(image,0,0);
  const pixels=context.getImageData(0,0,image.width,image.height).data;
  let hash=2166136261;for(const byte of pixels)hash=Math.imul(hash^byte,16777619);
  return {width:image.width,height:image.height,hash};
 },bytes.toString('base64'));
}
for(const theme of ['light','dark'])test(`sidebar hover preserves database surfaces (${theme})`,async({page})=>{
 await page.goto(`/tests/database/index.html?rail=1&savedPassword=1&theme=${theme}`);
 await page.getByRole('button',{name:'连接',exact:true}).first().click();
 const tree=page.getByRole('complementary',{name:'数据库资源管理器'});
 await tree.getByRole('button',{name:'展开 Synthetic 0',exact:true}).click();
 await tree.getByRole('button',{name:'public',exact:true}).click();
 await tree.getByRole('button',{name:'orders',exact:true}).click();
 const table=page.getByRole('region',{name:'public.orders 表标签'});
 await expect(table.getByRole('grid')).toBeVisible();
 const rail=page.getByRole('navigation',{name:'主导航'});
 for(const width of [1280,680]){
  await page.setViewportSize({width,height:800});
  await page.evaluate(async()=>{const {appPaletteTokens}=await import('/src/theme/appPalette.ts');for(const [name,value]of Object.entries(appPaletteTokens('#936ac4',document.documentElement.dataset.theme)))document.documentElement.style.setProperty(name,value);});
  await page.mouse.move(width-5,795);
  await page.evaluate(()=>document.fonts.ready);
  const toolbar=table.getByRole('toolbar',{name:'表数据操作'});
  const before=await pixels(page,await toolbar.screenshot({animations:'disabled'}));
  for(const name of ['会话','连接管理','工具箱']){
   await rail.getByRole('button',{name,exact:true}).hover();
   await expect(tree).toBeVisible();
   await expect(table.getByRole('grid')).toBeVisible();
   expect(await pixels(page,await toolbar.screenshot({animations:'disabled'}))).toEqual(before);
  }
  await rail.getByRole('button',{name:'会话',exact:true}).focus();
  await expect(rail.getByRole('button',{name:'会话',exact:true})).toBeFocused();
 }
 expect(await rail.evaluate(el=>getComputedStyle(el).backdropFilter)).toBe('none');
});
