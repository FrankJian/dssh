import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { claudeQuestionPanel, claudeCompletedTurn } from './samples.ts';
async function ready(page, query='') {
  await page.goto('/tests/agent-attention/index.html'+query);
  await page.waitForFunction(()=>Boolean(window.attentionQA));
  await page.getByRole('tab',{name:'终端 a',exact:true}).click();
}
test('background prompt marks the correct tab; click navigates and redraw never re-notifies',async({page})=>{
  await ready(page);
  await page.evaluate(()=>window.attentionQA.prompt('b'));
  await expect(page.getByRole('tab',{name:'需要处理，终端 b'})).toBeVisible();
  const open=page.getByRole('button',{name:'需要你处理，前往终端 终端 b'});
  await expect(open).toBeVisible();await open.click();
  await expect(page.getByRole('tab',{name:'终端 b',exact:true})).toHaveAttribute('aria-selected','true');
  await page.getByRole('tab',{name:'终端 a',exact:true}).click();
  await page.evaluate(()=>window.attentionQA.prompt('b'));
  await expect(open).toHaveCount(0);
  await page.evaluate(()=>{window.attentionQA.submit('b');window.attentionQA.prompt('b');});
  await expect(open).toBeVisible();
  expect(await page.evaluate(()=>window.attentionQA.errors)).toEqual([]);
});
test('dismiss retains pending mark; lock hides content; close invalidates target',async({page})=>{
  await ready(page);await page.evaluate(()=>window.attentionQA.prompt('c'));
  await page.getByRole('button',{name:'关闭 终端 c 的交互提醒'}).click();
  await expect(page.getByRole('tab',{name:'需要处理，终端 c'})).toBeVisible();
  await page.evaluate(()=>window.attentionQA.lock(true));
  await expect(page.getByRole('tab',{name:'需要处理，终端 c'})).toHaveCount(0);
  await page.evaluate(()=>{window.attentionQA.close('c');window.attentionQA.lock(false);});
  await expect(page.getByRole('tab',{name:/终端 c/})).toHaveCount(0);
});
test('settings persist independently and disable pending marks',async({page})=>{
  await ready(page);await page.evaluate(()=>window.attentionQA.prompt('b'));
  await page.getByRole('switch',{name:'编程智能体通知',exact:true}).uncheck();
  await expect(page.getByRole('tab',{name:'需要处理，终端 b'})).toHaveCount(0);
  await expect(page.getByRole('switch',{name:'智能体后台桌面通知'})).toBeDisabled();
  await page.reload();await page.waitForFunction(()=>Boolean(window.attentionQA));
  await expect(page.getByRole('switch',{name:'编程智能体通知',exact:true})).not.toBeChecked();
});
for(const [theme,width,color] of [['dark',1100,null],['light',640,null],['dark',640,'#6b7eb8'],['light',1100,'#b57f69']]){
  test(`visual and keyboard ${theme} ${width} ${color??'default'}`,async({page})=>{
    await page.setViewportSize({width,height:720});await ready(page,`?native&theme=${theme}${color?"&detached&solid":""}${color?'&color='+encodeURIComponent(color):''}`);
    await page.evaluate(()=>window.attentionQA.prompt('b'));
    const open=page.getByRole('button',{name:'需要你处理，前往终端 终端 b'});await expect(open).toBeVisible();
    const box=await open.boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(width);
    await page.screenshot({path:join(tmpdir(), `dssh-agent-attention-${theme}-${width}.png`),animations:"disabled"});
    await open.focus();await page.keyboard.press('Enter');await expect(page.getByRole('tab',{name:'终端 b',exact:true})).toHaveAttribute('aria-selected','true');
    expect(await page.evaluate(()=>window.attentionQA.errors)).toEqual([]);
  });
}

test('permission denial never enables desktop notifications or repeats an authorization request',async({page})=>{
  await ready(page,'?native=1');
  await expect(page.getByText('系统通知未允许',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.permissionQA.calls)).toEqual([false]);
  const toggle=page.getByRole('switch',{name:'智能体后台桌面通知'});
  await toggle.click();await expect(page.getByRole('alert')).toContainText('系统未允许通知');
  await expect(toggle).not.toBeChecked();
  expect(await page.evaluate(()=>window.permissionQA.calls.filter(Boolean).length)).toBe(1);
  await page.evaluate(()=>{window.permissionQA.state='granted';});
  await page.getByRole('button',{name:'重新检查'}).click();
  await expect(page.getByText('系统通知已允许',{exact:true})).toBeVisible();
  await toggle.click();await expect(toggle).toBeChecked();
  await page.evaluate(()=>{window.permissionQA.state='denied';});
  await page.getByRole('button',{name:'重新检查'}).click();
  await expect(page.getByText('系统通知未允许',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.permissionQA.calls.filter(Boolean).length)).toBe(2);
  await page.evaluate(()=>window.attentionQA.prompt('b'));
  await expect(page.getByRole('tab',{name:'需要处理，终端 b'})).toBeVisible();
});
test('native click while locked waits for unlock and checks the original live target again',async({page})=>{
  await ready(page,'?native=1');
  await page.evaluate(()=>window.attentionQA.prompt('b'));
  await page.evaluate(()=>window.attentionQA.lock(true));
  await page.evaluate(()=>window.attentionQA.nativeClick('b'));
  await expect(page.getByRole('tab',{name:'终端 a',exact:true})).toHaveAttribute('aria-selected','true');
  await page.evaluate(()=>window.attentionQA.lock(false));
  await expect(page.getByRole('tab',{name:'终端 b',exact:true})).toHaveAttribute('aria-selected','true');
  expect(await page.evaluate(()=>window.attentionQA.errors)).toEqual([]);
});

test('split navigation reveals the target pane and leaves a file view and zoomed sibling',async({page})=>{
  await ready(page,'?split=1');
  await page.evaluate(()=>window.attentionQA.prompt('b'));
  await expect(page.getByRole('tab',{name:'需要处理，终端 a'})).toBeVisible();
  await page.getByRole('button',{name:'需要你处理，前往终端 终端 b'}).click();
  await expect(page.getByTestId('navigation-state')).toContainText('"active":"b"');
  await expect(page.getByTestId('navigation-state')).toContainText('"focused":"b"');
  await expect(page.getByTestId('navigation-state')).toContainText('"cover":null');
  await expect(page.getByTestId('navigation-state')).toContainText('"zoom":null');
  await expect(page.getByRole('tab',{name:'终端 a',exact:true})).toHaveAttribute('aria-selected','true');
});
test('reattach keeps the backend request id but never repeats its announcement',async({page})=>{
  await ready(page,'?native=1');await page.evaluate(()=>window.attentionQA.prompt('b'));
  await page.getByRole('button',{name:'关闭 终端 b 的交互提醒'}).click();
  const result=await page.evaluate(()=>window.attentionQA.reattach('b'));
  expect(result.before).toBeTruthy();expect(result.before).toBe(result.after);
  await expect(page.getByRole('tab',{name:'需要处理，终端 b'})).toBeVisible();
  await expect(page.getByRole('button',{name:'需要你处理，前往终端 终端 b'})).toHaveCount(0);
  await page.evaluate(()=>window.attentionQA.nativeClick('b'));
  await expect(page.getByRole('tab',{name:'终端 b',exact:true})).toHaveAttribute('aria-selected','true');
});

test('same-named tabs route by session identity',async({page})=>{
  await ready(page,'?same=1');await page.evaluate(()=>window.attentionQA.prompt('b'));
  await page.getByRole('button',{name:'需要你处理，前往终端 重复终端'}).click();
  await expect(page.getByTestId('navigation-state')).toContainText('"active":"b"');
  await expect(page.locator('[role="tab"][data-tab-id="b"]')).toHaveAttribute('aria-selected','true');
  await expect(page.locator('[role="tab"][data-tab-id="c"]')).toHaveAttribute('aria-selected','false');
});

test('late focus queries cannot mark a minimized active terminal request as viewed',async({page})=>{
  await ready(page,'?native=1');
  await page.evaluate(async()=>{window.nativeQA.holdFocus=true;await window.attentionQA.nativeFocus(true);});
  await page.waitForFunction(()=>window.nativeQA.focusReplies.length>0);
  await page.evaluate(async()=>{await window.attentionQA.nativeFocus(false,true);for(const reply of window.nativeQA.focusReplies.splice(0))reply();window.attentionQA.prompt('a');});
  await expect(page.getByRole('tab',{name:'需要处理，终端 a'})).toBeVisible();
  await expect(page.getByRole('button',{name:'需要你处理，前往终端 终端 a'})).toHaveCount(0);
  await page.evaluate(async()=>{window.nativeQA.holdFocus=false;await window.attentionQA.nativeFocus(true,false);});
  await expect(page.getByRole('tab',{name:'终端 a',exact:true})).toBeVisible();
});
test('locking during native click validation prevents a delayed navigation',async({page})=>{
  await ready(page,'?native=1');await page.evaluate(()=>window.attentionQA.prompt('b'));
  await page.evaluate(()=>{window.nativeQA.holdOpen=true;});
  await page.getByRole('button',{name:'需要你处理，前往终端 终端 b'}).click();
  await page.waitForFunction(()=>window.nativeQA.openReplies.length>0);
  await page.evaluate(()=>{window.attentionQA.lock(true);});
  await expect(page.getByRole('status').filter({hasText:'当前终端'})).toContainText('已锁定');
  await page.evaluate(()=>{for(const reply of window.nativeQA.openReplies.splice(0))reply();});
  await expect(page.getByTestId('navigation-state')).toContainText('"active":"a"');
  await page.evaluate(()=>window.attentionQA.lock(false));
  await expect(page.getByRole('tab',{name:'需要处理，终端 b'})).toBeVisible();
});
test('a clicked request that closes while locked never opens another session on unlock',async({page})=>{
  await ready(page,'?native=1');await page.evaluate(()=>window.attentionQA.prompt('b'));
  await page.evaluate(async()=>{window.attentionQA.lock(true);await window.attentionQA.nativeClick('b');});
  await page.evaluate(()=>{window.attentionQA.close('b');window.attentionQA.lock(false);});
  await expect(page.getByTestId('navigation-state')).toContainText('"active":"a"');
  await expect(page.getByRole('tab',{name:/终端 b/})).toHaveCount(0);
  expect(await page.evaluate(()=>window.attentionQA.errors)).toEqual([]);
});


test('a native click arriving during async attachment is retained for the matching request',async({page})=>{
  await ready(page,'?native=1');await page.evaluate(()=>window.attentionQA.prompt('b'));
  await expect(page.getByRole('tab',{name:'需要处理，终端 b'})).toBeVisible();
  await page.evaluate(()=>{window.nativeQA.holdAttach=true;window.pendingReattach=window.attentionQA.reattach('b');});
  await page.waitForFunction(()=>window.nativeQA.attachReplies.length===1);
  await page.evaluate(()=>window.attentionQA.nativeClick('b'));
  await page.evaluate(async()=>{for(const reply of window.nativeQA.attachReplies.splice(0))reply();await window.pendingReattach;});
  await expect(page.getByRole('tab',{name:'终端 b',exact:true})).toHaveAttribute('aria-selected','true');
  expect(await page.evaluate(()=>window.attentionQA.errors)).toEqual([]);
});
test('expired native targets give generic feedback only in an unlocked foreground workbench',async({page})=>{
  await ready(page,'?native=1');await page.evaluate(()=>window.attentionQA.expired());
  await expect(page.getByText('该交互提醒已失效。',{exact:true})).toBeVisible();
  await page.locator('.toast-host').getByRole('button',{name:'关闭',exact:true}).click();
  await page.evaluate(()=>window.attentionQA.lock(true));
  await expect(page.getByRole('status').filter({hasText:'当前终端'})).toContainText('已锁定');
  await page.evaluate(()=>window.attentionQA.expired());
  await expect(page.getByText('该交互提醒已失效。',{exact:true})).toHaveCount(0);
  await page.evaluate(()=>window.attentionQA.lock(false));
  await page.evaluate(()=>window.attentionQA.nativeFocus(false,true));
  await page.evaluate(()=>window.attentionQA.expired());
  await expect(page.getByText('该交互提醒已失效。',{exact:true})).toHaveCount(0);
  await expect(page.getByTestId('navigation-state')).toContainText('"active":"a"');
  expect(await page.evaluate(()=>window.attentionQA.errors)).toEqual([]);
});


test('screenshot panel produces an in-app message and navigates without any OSC signal',async({page})=>{
  await ready(page);
  await page.evaluate(text=>window.attentionQA.screen('b','\x1b[2J\x1b[H'+text),claudeQuestionPanel);
  const open=page.getByRole('button',{name:'需要你处理，前往终端 终端 b'});
  await expect(open).toBeVisible();await open.click();
  await expect(page.getByRole('tab',{name:'终端 b',exact:true})).toHaveAttribute('aria-selected','true');
  expect(await page.evaluate(()=>window.attentionQA.errors)).toEqual([]);
});
test('screenshot panel in a minimized active terminal requests a generic native notification',async({page})=>{
  await ready(page,'?native=1');
  await page.evaluate(()=>{window.permissionQA.state='granted';});
  await page.getByRole('switch',{name:'智能体后台桌面通知'}).check();
  await page.evaluate(()=>window.attentionQA.nativeFocus(false,true));
  await page.evaluate(text=>window.attentionQA.screen('a','\x1b[2J\x1b[H'+text),claudeQuestionPanel);
  await expect(page.getByRole('tab',{name:'需要处理，终端 a'})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>window.nativeQA.updates.filter(u=>u.pending&&u.desktop).length)).toBe(1);
  const request=await page.evaluate(()=>window.nativeQA.updates.find(u=>u.pending&&u.desktop));
  expect(Object.keys(request).sort()).toEqual(['desktop','generation','kind','pending','requestId','sessionId']);
  expect(JSON.stringify(request)).not.toContain('中午');
  await expect(page.getByRole('button',{name:'需要你处理，前往终端 终端 a'})).toHaveCount(0);
  expect(await page.evaluate(()=>window.attentionQA.errors)).toEqual([]);
});


test('native authorization errors remain visible and leave the notification toggle off',async({page})=>{
  await ready(page,'?native=1');
  const message='macOS 通知授权请求失败（UNErrorDomain/1）。请检查 Duo SSH 应用包签名及系统通知设置后重新检查。';
  await page.evaluate(message=>{window.permissionQA.state='prompt';window.permissionQA.failure=message;},message);
  const toggle=page.getByRole('switch',{name:'智能体后台桌面通知'});
  await toggle.click();await expect(page.getByRole('alert')).toHaveText(message);
  await expect(toggle).not.toBeChecked();await expect(toggle).toBeEnabled();
});


test('waiting authorization explains the next action and can open OS settings',async({page})=>{
  await ready(page,'?native=1');
  await page.evaluate(()=>{window.permissionQA.state='prompt';window.permissionQA.hold=true;});
  await page.getByRole('switch',{name:'智能体后台桌面通知'}).click();
  await expect(page.getByText(/正在等待系统通知授权/)).toBeVisible();
  await page.getByRole('button',{name:'打开系统通知设置',exact:true}).click();
  expect(await page.evaluate(()=>window.permissionQA.settingsOpened)).toBe(1);
  await page.evaluate(()=>{window.permissionQA.state='granted';for(const reply of window.permissionQA.replies.splice(0))reply();});
  await expect(page.getByRole('switch',{name:'智能体后台桌面通知'})).toBeChecked();
});


test('Windows notification diagnostics retain stage and HRESULT in the settings error',async({page})=>{
  await ready(page,'?native=1');
  const message='Windows 创建通知身份失败（HRESULT 0x80070490）。请使用安装版并检查开始菜单中的 Duo SSH（dssh）快捷方式；必要时使用安装程序修复安装。';
  await page.evaluate(message=>{window.permissionQA.failure=message;},message);
  await page.getByRole('switch',{name:'智能体后台桌面通知'}).click();
  await expect(page.getByRole('alert')).toHaveText(message);
  await expect(page.getByRole('switch',{name:'智能体后台桌面通知'})).not.toBeChecked();
  await expect(page.getByRole('button',{name:'打开系统通知设置',exact:true})).toBeEnabled();
});

for (const [theme, width, color] of [['dark', 1100, null], ['light', 640, null], ['dark', 640, '#6b7eb8'], ['light', 1100, '#b57f69']]) {
  test(`completion navigation and deduplication ${theme} ${width}`, async ({page}) => {
    await page.setViewportSize({width, height:720});
    await ready(page, `?theme=${theme}${color ? '&color='+encodeURIComponent(color) : ''}`);
    const complete = () => page.evaluate(() => window.attentionQA.screen('b', '\x1b]9;Codex: agent-turn-complete\x07'));
    await complete();
    const open = page.getByRole('button', {name:'任务已完成，前往终端 终端 b'});
    await expect(open).toBeVisible();
    await page.screenshot({path:join(tmpdir(), `dssh-agent-completion-${theme}-${width}.png`), animations:'disabled'});
    await expect(page.getByRole('tab', {name:'需要处理，终端 b'})).toHaveCount(0);
    const box = await open.boundingBox(); expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x+box.width).toBeLessThanOrEqual(width);
    await open.focus(); await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', {name:'终端 b', exact:true})).toHaveAttribute('aria-selected','true');
    await page.getByRole('tab', {name:'终端 a', exact:true}).click(); await complete(); await expect(open).toHaveCount(0);
    await page.evaluate(() => window.attentionQA.submit('b')); await complete(); await expect(open).toBeVisible();
    await page.getByRole('switch', {name:'编程智能体通知', exact:true}).uncheck(); await expect(open).toHaveCount(0);
  });
}
test('minimized completion uses typed private payload and native click navigation', async ({page}) => {
  await ready(page, '?native=1');
  await page.evaluate(() => { window.permissionQA.state='granted'; });
  await page.getByRole('switch', {name:'智能体后台桌面通知'}).check();
  await page.evaluate(() => window.attentionQA.nativeFocus(false, true));
  await page.evaluate(() => window.attentionQA.screen('b', '\x1b]9;Codex: agent-turn-complete\x07'));
  await expect.poll(() => page.evaluate(() => window.nativeQA.updates.filter(u => u.pending && u.kind==='completion' && u.desktop).length)).toBe(1);
  await page.evaluate(() => window.attentionQA.nativeClick('b'));
  await expect(page.getByRole('tab', {name:'终端 b', exact:true})).toHaveAttribute('aria-selected','true');
});

test('completion remains deduplicated after handoff, and lock defers native navigation', async ({page}) => {
  await ready(page, '?native=1');
  await page.evaluate(() => window.attentionQA.screen('b', '\x1b]9;Codex: agent-turn-complete\x07'));
  const before = await page.evaluate(() => window.attentionQA.reattach('b'));
  expect(before.after).toBe(before.before);
  const count = await page.evaluate(() => window.nativeQA.updates.filter(u => u.pending && u.kind==='completion').length);
  await page.evaluate(() => window.attentionQA.screen('b', '\x1b]9;Codex: agent-turn-complete\x07'));
  expect(await page.evaluate(() => window.nativeQA.updates.filter(u => u.pending && u.kind==='completion').length)).toBe(count);
  await page.evaluate(() => window.attentionQA.submit('b'));
  await page.evaluate(() => window.attentionQA.reattach('b'));
  await page.evaluate(() => window.attentionQA.screen('b', '\x1b]9;Codex: agent-turn-complete\x07'));
  await expect.poll(() => page.evaluate(() => window.nativeQA.updates.filter(u => u.pending && u.kind==='completion').length)).toBe(count + 1);
  await page.evaluate(() => window.attentionQA.lock(true));
  await page.evaluate(() => window.attentionQA.nativeClick('b'));
  await expect(page.getByRole('status').filter({hasText:'当前终端 a'})).toBeVisible();
  await expect(page.getByRole('button', {name:'任务已完成，前往终端 终端 b'})).toHaveCount(0);
  await page.evaluate(() => window.attentionQA.lock(false));
  await expect(page.getByRole('tab', {name:'终端 b', exact:true})).toHaveAttribute('aria-selected','true');
});

test('Claude program status is enabled without hooks and root done announces completion', async ({page}) => {
  await ready(page, '?native=1');
  await page.evaluate(() => window.attentionQA.screen('b', '\x1b]7501;?\x07'));
  await expect.poll(() => page.evaluate(() => window.nativeQA.replies.length)).toBe(1);
  expect(await page.evaluate(() => window.nativeQA.replies[0])).toEqual({sessionId:'b',generation:1,terminator:'bell'});
  await page.evaluate(() => window.attentionQA.screen('b', '\x1b]7501;state=working:app=claude-code\x07'));
  await page.evaluate(() => window.attentionQA.screen('b', '\x1b]7501;state=done:app=claude-code:id=task/one\x07'));
  const open=page.getByRole('button',{name:'任务已完成，前往终端 终端 b'});
  await expect(open).toHaveCount(0);
  await page.evaluate(() => window.attentionQA.screen('b', '\x1b]7501;state=done:app=claude-code\x07'));
  await expect(open).toBeVisible();
  await page.evaluate(() => window.attentionQA.screen('b', '\x1b]7501;state=working:app=claude-code\x07'));
  await expect(open).toHaveCount(0);
  await page.evaluate(() => window.attentionQA.screen('b', '\x1b]7501;state=done:app=claude-code\x07'));
  await expect(open).toBeVisible(); await open.click();
  await expect(page.getByRole('tab',{name:'终端 b',exact:true})).toHaveAttribute('aria-selected','true');
  expect(await page.evaluate(() => window.attentionQA.errors)).toEqual([]);
});

for(const minimized of [false,true])test('Claude 2.1.357 completion screen notifies without OSC; minimized='+minimized,async({page})=>{
  await ready(page,'?native=1');
  if(minimized){
    await page.evaluate(()=>{window.permissionQA.state='granted';});
    await page.getByRole('switch',{name:'智能体后台桌面通知'}).check();
    await page.evaluate(()=>window.attentionQA.nativeFocus(false,true));
  }
  await page.evaluate(text=>window.attentionQA.screen('b','\x1b[2J\x1b[H'+text),claudeCompletedTurn);
  await expect.poll(()=>page.evaluate(()=>window.nativeQA.updates.filter(u=>u.pending&&u.kind==='completion').length)).toBe(1);
  if(minimized)expect(await page.evaluate(()=>window.nativeQA.updates.find(u=>u.pending&&u.kind==='completion').desktop)).toBe(true);
  else await expect(page.getByRole('button',{name:'任务已完成，前往终端 终端 b'})).toBeVisible();
  await page.evaluate(text=>window.attentionQA.screen('b','\x1b[2J\x1b[H'+text),claudeCompletedTurn);
  await page.waitForTimeout(380);
  expect(await page.evaluate(()=>window.nativeQA.updates.filter(u=>u.pending&&u.kind==='completion').length)).toBe(1);
  await page.evaluate(()=>window.attentionQA.nativeClick('b'));
  await expect(page.getByRole('tab',{name:'终端 b',exact:true})).toHaveAttribute('aria-selected','true');
});

test('visible prompts stay quiet while a covered foreground pane still alerts', async ({page}) => {
  await ready(page, '?native=1');
  await page.evaluate(() => window.attentionQA.prompt("a"));
  await page.waitForFunction(() => window.nativeQA.updates.some(t => t.sessionId === "a" && !t.pending));
  await expect(page.getByRole("button", { name: /需要你处理/ })).toHaveCount(0);
  expect(await page.evaluate(() => window.nativeQA.updates.some(t => t.desktop))).toBe(false);
  await ready(page, '?native=1&split=1');
  await page.evaluate(() => window.attentionQA.prompt("a"));
  await expect(page.getByRole("button", { name: "需要你处理，前往终端 终端 a" })).toBeVisible();
});
