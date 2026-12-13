export async function editorAction(page,label){
 const actions={'运行当前语句':'current','格式化':'format','执行分析':'analyze','查询库':'library','保存收藏':'save','对象浏览器':'objects','表数据/结构':'structure'};
 await page.evaluate(async id=>{
   const {loadMonaco}=await import('/src/sftp/monacoLoader.ts');
   const editor=(await loadMonaco()).editor.getEditors().find(item=>item.getModel()?.uri.authority==='dssh-database');
   editor.focus();
   await editor.getAction(`dssh.database.${id}`).run();
 },actions[label]);
}

export async function editorHasFocus(page){
 return page.evaluate(async()=>{
   const {loadMonaco}=await import('/src/sftp/monacoLoader.ts');
   return (await loadMonaco()).editor.getEditors().some(editor=>editor.getModel()?.uri.authority==='dssh-database'&&editor.hasTextFocus());
 });
}
