import { test, expect } from "@playwright/test";

async function chooseCodex(page) {
  await page.getByLabel("选择助手引擎").click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await expect(page.getByRole("button", { name: "Agent 设置", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

for (const theme of ["light", "dark"]) {
  test(`Harness model menu searches Magpie and preserves full routes (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 760 });
    await page.goto(`/tests/local-agents/index.html?theme=${theme}&color=%23347983`);
    await page.getByLabel("选择助手引擎").click();
    await page.getByRole("option", { name: "DeepSeek Harness", exact: true }).click();
    await page.getByRole("button", { name: "Agent 设置", exact: true }).click();
    await page.getByRole("button", { name: "Harness 模型", exact: true }).click();
    await expect(page.getByRole("option", { name: "Magpie · DeepSeek Pro" })).toBeVisible();
    await page.screenshot({ path: `test-results/harness-model-menu-${theme}.png`, animations: "disabled" });
    await page.getByRole("searchbox", { name: "Harness 模型搜索" }).fill("deepseek pro");
    await expect(page.getByRole("option", { name: "Magpie · DeepSeek Flash" })).toHaveCount(0);
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option", { name: "Magpie · DeepSeek Pro" })).toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "保存设置", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.agentQA.state()[0].localAgent.model)).toBe("magpie/vendor/deepseek/pro");
    await page.getByRole("button", { name: "Agent 设置", exact: true }).click();
    await expect(page.getByRole("button", { name: "Harness 模型", exact: true })).toContainText("Magpie · DeepSeek Pro");
    await page.getByRole("button", { name: "Harness 模型", exact: true }).click();
    await page.getByRole("option", { name: "手动填写…", exact: true }).click();
    await page.getByRole("textbox", { name: "模型（provider/model）", exact: true }).fill("other/vendor/custom");
    await page.getByRole("button", { name: "保存设置", exact: true }).click();
    await page.getByRole("button", { name: "Agent 设置", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "模型（provider/model）", exact: true })).toHaveValue("other/vendor/custom");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `test-results/harness-model-${theme}.png` });
    expect(await page.evaluate(() => window.agentQA.errors)).toEqual([]);
  });
}

test("Harness model read errors retain manual entry and default selection", async ({ page }) => {
  await page.goto("/tests/local-agents/index.html?modelError=1");
  await page.getByLabel("选择助手引擎").click();
  await page.getByRole("option", { name: "DeepSeek Harness", exact: true }).click();
  await page.getByRole("button", { name: "Agent 设置", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("无法读取 Harness 模型配置");
  await page.getByRole("button", { name: "Harness 模型", exact: true }).click();
  await page.getByRole("option", { name: "手动填写…", exact: true }).click();
  await page.getByRole("textbox", { name: "模型（provider/model）", exact: true }).fill("magpie/vendor/model");
  await page.getByRole("button", { name: "Harness 模型", exact: true }).click();
  await page.getByRole("option", { name: "沿用 Agent 配置", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "模型（provider/model）", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.agentQA.state()[0].localAgent.model)).toBe("");
});

test("Harness global settings save the selected model with the requested profile", async ({ page }) => {
  await page.goto("/tests/local-agents/index.html?settings=1");
  await page.getByRole("button", { name: "配置", exact: true }).nth(2).click();
  await page.getByLabel("Profile", { exact: true }).fill("custom-sdk");
  await expect.poll(() => page.evaluate(() => window.agentQA.calls.filter((c) => c.command === "ai_local_agent_models").at(-1)?.args.config.profile)).toBe("custom-sdk");
  await page.getByRole("button", { name: "Harness 模型", exact: true }).click();
  await page.getByRole("option", { name: "Magpie · DeepSeek Flash", exact: true }).click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.agentQA.calls.findLast((c) => c.command === "ai_save_local_agent")?.args.config.model)).toBe("magpie/vendor/deepseek/flash");
  expect(await page.evaluate(() => window.agentQA.errors)).toEqual([]);
});

for (const engine of ["api", "codex"]) {
  for (const phase of ["active", "native", "ended"]) {
    test(`${engine} IME Enter (${phase}) commits text without sending the existing draft`, async ({ page }) => {
      await page.goto(`/tests/local-agents/index.html?api=1`);
      if (engine === "codex") await chooseCodex(page);
      const input = page.getByLabel("向 AI 提问");
      await input.fill("检查服务器，");
      const accepted = await input.evaluate((element, phase) => {
        if (phase !== "native") {
          element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          element.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: "nihao" }));
        }
        if (phase === "ended") {
          element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "你好" }));
        }
        const event = new KeyboardEvent("keydown", {
          bubbles: true, cancelable: true, key: "Enter", code: "Enter",
          keyCode: phase === "ended" ? 229 : 13, isComposing: phase === "native",
        });
        return element.dispatchEvent(event);
      }, phase);
      expect(accepted).toBe(true); // The input method retains the default action.
      expect(await page.evaluate(() => window.agentQA.calls.filter((call) => call.command === "ai_send_message"))).toHaveLength(0);
      await expect(input).toHaveValue("检查服务器，");

      // Synthetic events cannot operate the OS IME: apply its committed value.
      if (phase !== "ended") await input.dispatchEvent("compositionend", { data: "你好" });
      await input.fill("检查服务器，你好");
      await input.dispatchEvent("keyup", { key: "Enter", code: "Enter" });
      await input.press("Shift+Enter");
      await expect(input).toHaveValue("检查服务器，你好\n");
      expect(await page.evaluate(() => window.agentQA.run())).toBeNull();
      await input.press("Enter");
      await expect.poll(() => page.evaluate(() => window.agentQA.calls.filter((call) => call.command === "ai_send_message").length)).toBe(1);
      expect(await page.evaluate(() => window.agentQA.run()?.message)).toBe("检查服务器，你好");
      expect(await page.evaluate(() => window.agentQA.errors)).toEqual([]);
    });
  }
}

test("a local agent can send without an API provider, with streamed content merged once", async ({ page }) => {
  await page.goto("/tests/local-agents/index.html");
  await chooseCodex(page);
  await page.getByLabel("向 AI 提问").fill("检查项目");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.agentQA.run()?.localAgent)).toBe(true);
  await expect(page.getByLabel("选择助手引擎")).toBeDisabled();
  await page.evaluate(async () => {
    await window.agentQA.sendEvent({ kind: "localText", messageId: "m1", text: "正在", finalMessage: false });
    await window.agentQA.sendEvent({ kind: "localText", messageId: "m1", text: "正在检查", finalMessage: false });
    await window.agentQA.sendEvent({ kind: "localText", messageId: "m1", text: "检查完成", finalMessage: true });
    await window.agentQA.sendEvent({ kind: "done" });
  });
  await expect(page.getByText("检查完成", { exact: true })).toHaveCount(1);
  await expect(page.getByLabel("选择助手引擎")).toBeEnabled();
  expect(await page.evaluate(() => window.agentQA.errors)).toEqual([]);
});

test("native approvals and questions preserve explicit decisions and custom input", async ({ page }) => {
  await page.goto("/tests/local-agents/index.html");
  await chooseCodex(page);
  await page.getByLabel("向 AI 提问").fill("检查项目");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.evaluate(() => window.agentQA.sendEvent({ kind: "toolCall", callId: "approval-a", toolName: "local_agent_tool", args: { agentTool: "Bash", input: { command: "mock operation" } }, needsApproval: true }));
  await page.getByRole("button", { name: "拒绝", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.agentQA.calls.some((call) => call.command === "ai_approve_tool" && call.args.request.approved === false))).toBe(true);
  await page.evaluate(() => window.agentQA.sendEvent({ kind: "toolCall", callId: "question-a", toolName: "ask_user_question", args: { question: "处理哪台服务器？", options: [], allow_multiple: false }, needsApproval: false }));
  await page.locator(".ai-question textarea, .ai-question input").fill("使用我指定的另一台服务器");
  await page.getByRole("button", { name: "提交回答", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.agentQA.calls.some((call) => call.command === "ai_answer_question" && call.args.request.customText === "使用我指定的另一台服务器"))).toBe(true);
});

for (const theme of ["light", "dark"]) {
  test(`settings and narrow composer fit ${theme} palettes`, async ({ page }) => {
    await page.setViewportSize({ width: 420, height: 760 });
    await page.goto(`/tests/local-agents/index.html?theme=${theme}&color=%23347983&dock=left`);
    await chooseCodex(page);
    await expect(page.getByRole("button", { name: "Agent 设置", exact: true })).toBeVisible();
    await expect(page.getByText("工作目录", { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `/tmp/dssh-local-agent-${theme}.png` });
    await page.goto(`/tests/local-agents/index.html?settings=1&theme=${theme}`);
    await page.getByRole("button", { name: "配置", exact: true }).first().click();
    await expect(page.getByLabel("程序路径")).toBeVisible();
    await page.getByLabel("程序路径").fill("/custom/claude");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => window.agentQA.errors)).toEqual([]);
  });
}

test("automatic workspace failure is reported and retry needs no directory selection", async ({ page }) => {
  await page.goto("/tests/local-agents/index.html?workspaceError=1");
  await page.getByRole("button", { name: "选择助手引擎" }).click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await expect(page.getByText("无法准备 AI 会话专属目录，请检查应用数据目录的访问权限。", { exact: true })).toBeVisible();
  await expect(page.getByPlaceholder("选择本地目录")).toHaveCount(0);
  await chooseCodex(page);
  await expect(page.getByText("无法准备 AI 会话专属目录，请检查应用数据目录的访问权限。", { exact: true })).toHaveCount(0);
});

for (const dock of ["left", "right", "bottom"]) {
  test(`local agent controls fit the ${dock} dock and keyboard dialog navigation`, async ({ page }) => {
    await page.setViewportSize(dock === "bottom" ? { width: 1100, height: 430 } : { width: 380, height: 740 });
    await page.goto(`/tests/local-agents/index.html?dock=${dock}&theme=dark&color=%238d7868`);
    await chooseCodex(page);
    const settings = page.getByRole("button", { name: "Agent 设置", exact: true });
    await settings.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByPlaceholder("沿用 Agent 配置").focus();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "取消", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(settings).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("native runs retain their engine and output when another conversation is active", async ({ page }) => {
  await page.goto("/tests/local-agents/index.html?layout=window&window=detached-fixture");
  await chooseCodex(page);
  await page.getByLabel("向 AI 提问").fill("first conversation");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const first = await page.evaluate(() => window.agentQA.run());
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await expect(page.getByLabel("向 AI 提问")).toHaveValue("");
  await chooseCodex(page);
  await page.getByLabel("向 AI 提问").fill("second conversation");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const second = await page.evaluate(() => window.agentQA.run());
  expect(second.conversationId).not.toBe(first.conversationId);
  const selections = await page.evaluate(() => window.agentQA.state().map((c) => c.localAgent));
  expect(new Set(selections.map((s) => s.cwd)).size).toBe(2);
  expect(await page.evaluate(() => window.agentQA.calls.filter((c) => c.command === "ai_select_local_agent").every((c) => !("cwd" in c.args.selection)))).toBe(true);
  await page.evaluate(async (run) => {
    await window.agentQA.sendFor(run.runId, { kind: "localText", messageId: "first-text", text: "first result", finalMessage: true });
    await window.agentQA.sendFor(run.runId, { kind: "done" });
  }, first);
  await expect(page.getByText("first result", { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate((id) => window.agentQA.state().find((c) => c.id === id)?.items.some((item) => item.text === "first result"), first.conversationId)).toBe(true);
  const state = await page.evaluate(() => window.agentQA.state());
  expect(state.find((c) => c.id === first.conversationId).items.some((item) => item.text === "first result")).toBe(true);
  expect(state.find((c) => c.id === second.conversationId).items.some((item) => item.text === "first result")).toBe(false);
});

test("starting a new native session preserves visible history and requires confirmation", async ({ page }) => {
  await page.goto("/tests/local-agents/index.html");
  await chooseCodex(page);
  await page.getByLabel("向 AI 提问").fill("保留可见历史");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await page.evaluate(async () => {
    await window.agentQA.sendEvent({ kind: "localText", messageId: "one", text: "已有答案", finalMessage: true });
    await window.agentQA.sendEvent({ kind: "done" });
  });
  await expect(page.getByText("已有答案", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Agent 设置", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCSS("opacity", "1");
  const label = await page.getByText("带入已有聊天记录", { exact: true }).boundingBox();
  const toggle = await page.getByRole("switch", { name: "带入已有聊天记录", exact: true }).boundingBox();
  expect(Math.abs(label.y + label.height / 2 - toggle.y - toggle.height / 2)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: "/tmp/dssh-assistant-agent-settings.png" });
  await page.getByRole("switch", { name: "开始新的 Agent 会话" }).check();
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await page.getByRole("button", { name: "开始新会话", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.agentQA.calls.some((call) => call.command === "ai_select_local_agent" && call.args.newSession === true))).toBe(true);
  await expect(page.getByText("已有答案", { exact: true })).toBeVisible();
});

for (const dock of ["left", "right", "bottom"]) {
  for (const theme of ["light", "dark"]) {
    test(`engine menu stays visible in the ${dock} dock (${theme})`, async ({ page }) => {
      await page.setViewportSize(dock === "bottom" ? { width: 1100, height: 260 } : { width: 380, height: 640 });
      await page.goto(`/tests/local-agents/index.html?dock=${dock}&theme=${theme}&color=%23347983`);
      const trigger = page.getByRole("button", { name: "选择助手引擎", exact: true });
      await trigger.click();
      const popup = page.locator(".ai-chat__engine-select .select-menu__popover");
      await expect(popup).toHaveCSS("opacity", "1");
      const bounds = await popup.boundingBox();
      const anchor = await trigger.boundingBox();
      const viewport = page.viewportSize();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(anchor.y);
      if (dock === "bottom") await page.screenshot({ path: `/tmp/dssh-engine-menu-${theme}.png` });
      const last = page.getByRole("option", { name: "DeepSeek Harness", exact: true });
      await last.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("button", { name: "选择助手引擎", exact: true })).toContainText("DeepSeek Harness");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    });
  }
}

for (const dock of ["left", "right", "bottom"]) {
  for (const theme of ["light", "dark"]) {
    test(`built-in composer groups model and engine controls in the ${dock} dock (${theme})`, async ({ page }) => {
      await page.setViewportSize(dock === "bottom" ? { width: 1100, height: 380 } : { width: 380, height: 740 });
      await page.goto(`/tests/local-agents/index.html?api=1&dock=${dock}&theme=${theme}&color=%238d7868`);
      const engine = page.getByRole("button", { name: "选择助手引擎", exact: true });
      const model = page.getByRole("button", { name: "切换厂商与模型", exact: true });
      const send = page.getByRole("button", { name: "发送", exact: true });
      await expect(engine).toContainText("内置");
      await expect(model).toContainText("长名称模型");
      const modelBounds = await model.boundingBox();
      const engineBounds = await engine.boundingBox();
      const sendBounds = await send.boundingBox();
      expect(Math.abs(modelBounds.y - engineBounds.y)).toBeLessThanOrEqual(1);
      expect(engineBounds.x + engineBounds.width).toBeLessThanOrEqual(sendBounds.x);
      expect(Math.abs(engineBounds.y - sendBounds.y)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const body = await page.locator(".ai-chat__body").boundingBox();
      const composer = await page.locator(".ai-chat__composer").boundingBox();
      if (dock === "bottom") expect(body.x + body.width).toBeLessThanOrEqual(composer.x);
      await page.screenshot({ path: `/tmp/dssh-assistant-layout-${dock}-${theme}.png` });
      await model.click();
      const popup = page.locator(".ai-chat__model-select .select-menu__popover");
      await expect(popup).toHaveCSS("opacity", "1");
      const menu = await popup.boundingBox();
      expect(menu.x).toBeGreaterThanOrEqual(0);
      expect(menu.x + menu.width).toBeLessThanOrEqual(page.viewportSize().width);
      expect(menu.y).toBeGreaterThanOrEqual(0);
      await page.keyboard.press("Escape");
      await expect(model).toBeFocused();
    });
  }
}

for (const width of [300, 340, 350, 365, 380]) {
  test("compact composer uses one row with icon actions at " + width, async ({page}) => {
    await page.setViewportSize({width,height:640});
    await page.goto("/tests/local-agents/index.html?api=1&mcp=1&theme=light&close");
    const toolbar = page.locator(".ai-chat__toolbar");
    const header = page.locator(".ai-chat__header");
    const actions = header.locator(".ai-chat__header-actions");
    const mcp = actions.getByRole("button",{name:"MCP"});
    await expect(actions.getByLabel("工具权限",{exact:false})).toBeVisible();
    await expect(actions.getByLabel("助手偏好与快捷指令")).toBeVisible();
    await expect(toolbar.getByRole("button",{name:/MCP|设置|助手偏好/})).toHaveCount(0);
    await expect(actions.getByLabel("关闭 AI 助手")).toBeVisible();
    expect(await header.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await expect(toolbar.getByRole("button",{name:"仅规划"})).toHaveCount(0);
    await expect(mcp).toHaveAttribute("title",/MCP.*选择/);
    await expect(mcp).toHaveText("");
    await expect(mcp).toBeEnabled();
    await mcp.click();
    await page.getByRole("switch",{name:"监控"}).check();
    await page.getByRole("button",{name:"确定"}).click();
    await expect(mcp).toHaveAttribute("title",/已启用 1/);
    await expect(mcp).toHaveAttribute("aria-pressed","true");
    await page.mouse.move(0,0);
    await header.screenshot({path:"/tmp/duo-header-"+width+".png",animations:"disabled"});
    const centers = await toolbar.getByRole("button").evaluateAll(buttons=>buttons.map(button=>{
      const rect=button.getBoundingClientRect();
      return rect.y+rect.height/2;
    }));
    expect(Math.max(...centers)-Math.min(...centers)).toBeLessThanOrEqual(1);
    expect(await toolbar.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    expect((await toolbar.getByRole("button",{name:"切换厂商与模型"}).boundingBox()).width).toBeGreaterThanOrEqual(50);
    await page.locator(".ai-chat__composer").screenshot({path:"/tmp/duo-toolbar-"+width+".png",animations:"disabled"});
  });
}

test("compact model path stays searchable and shares the toolbar on wide panels",async ({page})=>{
  await page.setViewportSize({width:500,height:600});
  await page.goto("/tests/local-agents/index.html?api=1&pathModel=1&theme=light");
  const model=page.getByRole("button",{name:"切换厂商与模型"});
  const send=page.getByRole("button",{name:"发送",exact:true});
  await expect(model).toHaveText("deepseek-v4.1-flash-fast");
  await expect(model).toHaveAttribute("title",/commandcode\/deepseek\/deepseek-v4/);
  const box=await model.boundingBox();
  expect(box.width).toBeLessThanOrEqual(138);
  expect(Math.abs(box.y-(await send.boundingBox()).y)).toBeLessThanOrEqual(1);
  await page.locator(".ai-chat__composer").screenshot({path:"/tmp/duo-compact-wide.png"});
  await model.click();
  await page.getByPlaceholder("搜索厂商或模型…").fill("commandcode");
  await expect(page.getByRole("option",{name:/commandcode/})).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({width:300,height:600});
  await expect.poll(()=>page.locator(".ai-chat__toolbar").evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
});

test("quick tasks stay editable and omit unselected MCP services", async ({page}) => {
  await page.goto("/tests/local-agents/index.html?api=1&width=380px&theme=light");
  await expect(page.getByRole("button", { name: "MCP" })).toBeEnabled();
  await page.getByRole("button", { name: "检查磁盘空间" }).click();
  const input = page.getByLabel("向 AI 提问");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(/磁盘/);
  expect(await page.evaluate(() => window.agentQA.run())).toBeNull();
  await input.press("Enter");
  await expect.poll(() => page.evaluate(() => window.agentQA.run()?.message)).toMatch(/磁盘/);
  expect(await page.evaluate(() => window.agentQA.run())).not.toHaveProperty("planOnly");
  expect(await page.evaluate(() => window.agentQA.run().mcp)).toBeUndefined();
});

test("chat selects only saved MCP references and approval shows the destination", async ({page}) => {
  await page.goto("/tests/local-agents/index.html?api=1&mcp=1&width=380px");
  await page.getByRole("button", {name:"MCP"}).click();
  await expect(page.getByLabel("服务地址")).toHaveCount(0);
  await page.getByRole("switch",{name:"监控"}).check();
  await page.getByRole("switch",{name:"日志"}).check();
  await page.screenshot({path:"/tmp/duo-mcp-picker.png",animations:"disabled"});
  await page.getByRole("button",{name:"确定"}).click();
  await page.getByLabel("向 AI 提问").fill("查询工单");
  await page.getByLabel("向 AI 提问").press("Enter");
  await expect.poll(() => page.evaluate(() => window.agentQA.run()?.mcp)).toEqual([{id:"first",revision:"v1"},{id:"second",revision:"v2"}]);
  const url="https://example.invalid/mcp";
  await page.evaluate(service => window.agentQA.sendEvent({kind:"toolCall",callId:"a",toolName:"mcp__0_lookup",args:{service,tool:"lookup",arguments:{id:7}},needsApproval:true}), url);
  await expect(page.locator(".ai-tool__command")).toContainText(url);
  await page.getByRole("button",{name:"拒绝"}).click();
  await expect.poll(() => page.evaluate(() => window.agentQA.calls.some(c => c.command==="ai_approve_tool" && c.args.request.approved===false))).toBe(true);
});

test("local agent settings replace built-in controls and omit selected MCP services", async ({page}) => {
  await page.goto("/tests/local-agents/index.html?api=1&mcp=1&width=300px&close");
  const header = page.locator(".ai-chat__header-actions");
  await header.getByRole("button",{name:"MCP"}).click();
  await page.getByRole("switch",{name:"监控"}).check();
  await page.getByRole("button",{name:"确定"}).click();
  await expect(header.getByLabel("MCP · 1")).toBeVisible();
  await chooseCodex(page);
  await expect(header.getByLabel("Agent 设置")).toBeVisible();
  await expect(page.getByRole("button",{name:/MCP|助手偏好/})).toHaveCount(0);
  await page.locator(".ai-chat__header").screenshot({path:"/tmp/duo-local-header.png",animations:"disabled"});
  await page.getByLabel("向 AI 提问").fill("本地回答");
  await page.getByLabel("向 AI 提问").press("Enter");
  await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.message)).toBe("本地回答");
  expect(await page.evaluate(()=>window.agentQA.run().mcp)).toBeUndefined();
});

test("new conversations do not inherit MCP services", async ({page}) => {
  await page.goto("/tests/local-agents/index.html?api=1&mcp=1&theme=light");
  await page.getByRole("button", {name:"MCP"}).click();
  await page.getByRole("switch",{name:"监控"}).check();
  await page.getByRole("button",{name:"确定"}).click();
  await expect(page.getByRole("button", {name:"MCP · 1"})).toBeVisible();
  await page.getByRole("button", {name:"新建会话", exact:true}).click();
  await page.getByRole("button", {name:"MCP",exact:true}).click();
  await expect(page.getByRole("switch",{name:"监控"})).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", {name:"MCP"})).toBeFocused();
});

test("settings manage MCP headers without returning saved values",async({page})=>{
  await page.goto("/tests/local-agents/index.html?api=1&width=380px&theme=light&color=%233b7e83");
  await page.getByRole("button",{name:"MCP"}).click();
  await page.getByText("管理服务").click();
  await page.getByRole("button",{name:"添加 MCP 服务"}).click();
  await page.getByLabel("服务名称",{exact:true}).fill("指标");
  const address = page.getByLabel("服务地址");
  const warning = page.getByText(/HTTP 会明文传输/);
  await address.fill("http://example.invalid:8080/mcp");
  await expect(warning).toBeVisible();
  await page.getByRole("dialog").getByText("添加请求头",{exact:true}).click();
  await page.getByLabel("请求头 1 名称").fill("X-Route");
  await page.getByLabel("请求头 1 值").fill("fixture-route");
  await page.getByText("检测工具",{exact:true}).click();
  await page.getByLabel("lookup").check();
  await page.getByText("保存服务").click();
  await page.getByRole("region",{name:"MCP 服务管理"}).getByText("编辑").click();
  await expect(address).toHaveValue("http://example.invalid:8080/mcp");
  await expect(page.getByLabel("请求头 1 值")).toHaveValue("");
  await expect(page.getByLabel("请求头 1 值")).toHaveAttribute("placeholder",/已保存/);
  await page.screenshot({path:"/tmp/duo-mcp-settings.png",animations:"disabled"});
  await page.getByText("检测工具",{exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.agentQA.calls.filter(c=>c.command==="ai_mcp_tools").length)).toBe(2);
  const headers=await page.evaluate(()=>window.agentQA.calls.filter(c=>c.command==="ai_mcp_tools").map(c=>c.args.service.headers[0]));
  expect(headers[0].value).toBe("fixture-route");
  expect(headers[1].value).toBeUndefined();
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("fixture-route");
  await address.fill("https://example.invalid:8080/mcp");
  await expect(warning).toHaveCount(0);
  await expect(page.getByLabel("请求头 1 值")).toHaveCount(0);
  await page.getByRole("dialog").getByText("删除服务",{exact:true}).click();
  await page.getByRole("button",{name:"删除",exact:true}).click();
  await expect(page.getByText("指标",{exact:true})).toHaveCount(0);
});

test("shortcuts, file references and transient streaming preview",async({page})=>{
  await page.goto("/tests/local-agents/index.html?api=1&width=380px");
  const input=page.getByLabel("向 AI 提问");
  await input.fill("/磁盘");
  await input.press("Enter");
  await expect(input).toHaveValue(/inode/);
  expect(await page.evaluate(()=>window.agentQA.run())).toBeNull();
  await input.fill("分析 @");
  await page.getByLabel("选择本地文件").setInputFiles({name:"example.log",mimeType:"text/plain",buffer:Buffer.from("example error")});
  await expect(input).toHaveValue(/example error/);
  await input.press("Enter");
  await expect.poll(()=>page.evaluate(()=>!!window.agentQA.run())).toBe(true);
  await page.evaluate(()=>window.agentQA.sendEvent({kind:"preview",step:2,tokens:780,text:"正在输出"}));
  await expect(page.locator(".ai-preview")).toHaveText("正在输出");
  await page.evaluate(()=>window.agentQA.sendEvent({kind:"final",text:"最终结果"}));
  await expect(page.locator(".ai-preview")).toHaveCount(0);
});

test("saved templates and preferences can be used with images",async({page})=>{
  await page.goto("/tests/local-agents/index.html?api=1&width=380px&theme=light");
  await page.getByLabel("助手偏好与快捷指令",{exact:true}).click();
  await page.getByLabel("长期偏好").fill("用中文回复");
  await page.getByText("添加模板").click();
  await page.getByLabel("指令名称").fill("排错");
  await page.getByLabel("提示词").fill("分析报错");
  await page.screenshot({path:"/tmp/duo-extras.png"});
  await page.getByRole("button",{name:"保存",exact:true}).click();
  await page.reload();
  const input=page.getByLabel("向 AI 提问");
  await input.fill("/排错");
  await input.press("Enter");
  await expect(input).toHaveValue("分析报错");
  await input.fill("分析报错 @");
  await page.getByLabel("选择本地文件").setInputFiles({name:"image.png",mimeType:"image/png",buffer:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64")});
  await expect(page.getByAltText("图片预览")).toBeVisible();
  await input.press("Enter");
  await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.image?.mime)).toBe("image/png");
  expect(await page.evaluate(()=>window.agentQA.run().preference)).toBe("用中文回复");
});

test("scheduled inspection stays on its target and waits for a free composer",async({page})=>{
  await page.clock.install();
  await page.goto("/tests/local-agents/index.html?api=1&width=380px");
  const input=page.getByLabel("向 AI 提问");
  await input.fill("保留草稿");
  await page.getByLabel("助手偏好与快捷指令",{exact:true}).click();
  await page.getByLabel("巡检服务器").click();
  await page.getByRole("option",{name:"测试服务器"}).click();
  await page.getByRole("button",{name:"保存",exact:true}).click();
  await page.clock.fastForward(3601000);
  await expect(input).toHaveValue("保留草稿");
  expect(await page.evaluate(()=>window.agentQA.run())).toBeNull();
  await input.fill("");
  await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.inspectionServer)).toBe("test-profile");
  expect(await page.evaluate(()=>window.agentQA.run().currentServer)).toBeNull();
});

for (const theme of ["light","dark"]) {
  test("inline mentions preserve typing, deletion and submitted identity in "+theme, async({page})=>{
    await page.setViewportSize({width:360,height:650});
    await page.goto("/tests/local-agents/index.html?api=1&theme="+theme);
    const input=page.getByLabel("向 AI 提问");
    await input.fill("@测试");
    await expect(page.locator(".ai-quick-menu button")).toHaveCount(1);
    await page.locator(".ai-quick-menu button").first().click();
    await expect(input).toBeFocused();
    await expect(input.locator(".ai-mention")).toHaveText("测试服务器");
    await input.press("Backspace");
    await expect(input).toHaveValue("");
    await expect(input).toBeFocused();
    await input.fill("@测试");
    await input.press("Enter");
    await expect(input).toBeFocused();
    await page.keyboard.insertText("这台机器的负载");
    await expect(input).toContainText("这台机器的负载");
    await input.dispatchEvent("compositionstart");
    await input.dispatchEvent("keydown",{key:"Enter",isComposing:true});
    await input.dispatchEvent("compositionend");
    expect(await page.evaluate(()=>window.agentQA.run())).toBeNull();
    await page.locator(".ai-chat__composer").screenshot({path:"/tmp/duo-mention-"+theme+".png",animations:"disabled"});
    await input.press("Enter");
    await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.message)).toBe("@[服务器 · 测试服务器] 这台机器的负载");
    await expect(page.locator(".ai-msg--user .ai-mention")).toHaveText("测试服务器");
  });
}

for (const local of [false, true]) {
  test("database mention and explicit approval " + (local ? "local" : "api"), async ({ page }) => {
    await page.setViewportSize({ width: local ? 360 : 840, height: 700 });
    await page.goto("/tests/local-agents/index.html?api=1&color=%23347983&theme=" + (local ? "dark" : "light"));
    if (local) await chooseCodex(page);
    const input = page.getByLabel("向 AI 提问");
    await input.fill("@库存");
    await expect(page.locator(".ai-quick-menu button")).toHaveCount(2);
    await expect(page.locator(".ai-quick-menu")).toContainText("postgres · two");
    await input.fill("@报表");
    await expect(page.locator(".ai-quick-menu button")).toHaveCount(1);
    await input.press("Enter");
    await expect(input.locator(".ai-mention")).toHaveText("报表库");
    await page.keyboard.insertText("查看订单数量");
    await input.press("Enter");
    await expect.poll(() => page.evaluate(() => window.agentQA.run()?.message)).toBe("@[数据库 · 报表库] 查看订单数量");
    await page.evaluate(() => window.agentQA.sendEvent({ kind:"toolCall", callId:"read", toolName:"database_query",
      args:{ database:"报表库", engine:"sqlite", target:"reports.db", sql:"SELECT COUNT(*) FROM orders" }, needsApproval:true }));
    const tool = page.locator(".ai-tool");
    await expect(tool).toContainText("只读查询数据库");
    await expect(tool).toContainText("reports.db");
    await expect(tool).toContainText("SELECT COUNT(*) FROM orders");
    await expect(tool).toContainText("将结果发送给当前 AI 模型");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await tool.getByRole("button", { name: local ? "允许" : "拒绝", exact:true }).click();
    await expect.poll(() => page.evaluate(() => window.agentQA.calls.find(c=>c.command==="ai_approve_tool")?.args.request.approved)).toBe(local);
    expect(await page.evaluate(() => window.agentQA.errors)).toEqual([]);
  });
}

test("adjacent mentions survive edits and switching sessions", async({page})=>{
  await page.goto("/tests/local-agents/index.html?api=1&width=320px");
  const input=page.getByLabel("向 AI 提问");
  await input.fill("检查@测试");
  await input.press("Enter");
  await expect(input.locator(".ai-mention")).toHaveCount(1);
  await page.keyboard.insertText("对比@日志");
  await expect(page.locator(".ai-quick-menu button")).toHaveCount(1);
  await input.press("Enter");
  await expect(input.locator(".ai-mention")).toHaveCount(2);
  await expect(input).toBeFocused();
  await input.press("Shift+Enter");
  await page.keyboard.insertText("检查状态");
  await page.getByRole("button",{name:"新建会话",exact:true}).click();
  await expect(input).toHaveValue("");
  await page.getByRole("button",{name:"切换 AI 会话"}).click();
  await page.getByRole("option",{name:"会话 1"}).click();
  await expect(input.locator(".ai-mention")).toHaveCount(2);
  await input.press("Enter");
  await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.message)).toBe("检查@[服务器 · 测试服务器] 对比@[终端 · 日志窗口] \n检查状态");
});

test("request error details support selection and copying",async({page})=>{
  await page.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.copiedError=text;}}}));
  await page.goto("/tests/local-agents/index.html?api=1&width=380px&theme=light");
  await page.getByLabel("向 AI 提问").fill("检查负载");
  await page.getByRole("button",{name:"发送",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>!!window.agentQA.run())).toBe(true);
  const details={httpStatus:502,apiUrl:"https://example.invalid/v1/responses",responseError:{message:"fixture failure"}};
  await page.evaluate(details=>window.agentQA.sendEvent({kind:"error",message:"模型请求失败",details}),details);
  await page.getByText("查看错误详情（已脱敏）").click();
  const pre=page.getByLabel("脱敏错误详情");
  await expect(pre).toHaveCSS("user-select","text");
  await page.getByRole("button",{name:"复制错误详情"}).click();
  await expect(page.getByRole("button",{name:"已复制"})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>window.copiedError)).toBe("模型请求失败\n\n"+JSON.stringify(details,null,2));
  await page.locator(".ai-msg--error").screenshot({path:"/tmp/duo-request-error.png",animations:"disabled"});
});

test("general shortcuts prepare editable requests",async({page})=>{
  await page.goto("/tests/local-agents/index.html?api=1&width=380px");
  const input=page.getByLabel("向 AI 提问");
  for (const name of ["总结","翻译","润色","代码解释","方案比较"]) {
    await input.fill("/"+name);
    await input.press("Enter");
    expect(await page.evaluate(()=>window.agentQA.run())).toBeNull();
    await expect(input).not.toHaveValue("/"+name);
  }
  await input.fill("/翻译");
  await input.press("Enter");
  await input.press("End");
  await input.press("Enter");
  await expect.poll(()=>page.evaluate(()=>window.agentQA.run())).not.toBeNull();
  expect(await page.evaluate(()=>window.agentQA.run().message)).toContain("保留原意");
});

test("first request after switching from Codex back to built-in uses the API",async({page})=>{
  await page.goto("/tests/local-agents/index.html?api=1&slowSwitch=1");
  await chooseCodex(page);
  const input=page.getByLabel("向 AI 提问");
  await input.fill("用第三方回答");
  await input.press("Enter");
  await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.localAgent)).toBe(true);
  await page.evaluate(async()=>{
    await window.agentQA.sendEvent({kind:"localText",messageId:"native",text:"第三方回答",finalMessage:true});
    await window.agentQA.sendEvent({kind:"done"});
  });
  await page.getByLabel("选择助手引擎").click();
  await page.getByRole("option",{name:"内置",exact:true}).click();
  await input.fill("现在由内置回答");
  await input.press("Enter");
  expect(await page.evaluate(()=>window.agentQA.run()?.message)).toBe("用第三方回答");
  await expect(page.getByLabel("选择助手引擎")).toContainText("内置");
  await expect(page.getByRole("button",{name:"发送",exact:true})).toBeEnabled();
  await input.press("Enter");
  await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.message)).toBe("现在由内置回答");
  expect(await page.evaluate(()=>window.agentQA.run().localAgent)).toBe(false);
  expect(await page.evaluate(()=>window.agentQA.run().providerId)).toBe("fixture-service");
  expect(await page.evaluate(()=>window.agentQA.state()[0].localAgent)).toBeNull();
});

for (const theme of ["light","dark"]) {
  test("command grants follow only the approved conversation and target "+theme, async({page})=>{
    await page.setViewportSize({width:theme==="light"?300:720,height:700});
    await page.goto("/tests/local-agents/index.html?api=1&theme="+theme);
    const send = async message => {
      const input = page.getByLabel("向 AI 提问");
      await input.fill(message);
      await input.press("Enter");
      await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.message)).toBe(message);
    };
    const event = value => page.evaluate(e=>window.agentQA.sendEvent(e),value);
    const request = (callId,target="a",command="tail -n 20 /var/log/app.log") => event({
      kind:"toolCall",callId,toolName:"run_command",needsApproval:true,args:{command,server_id:target},
      commandScope:target ? {target,label:"ops@"+target,family:"tail /var/log/app.log（最多 1000 行）"} : undefined,
    });
    const remember=page.getByRole("button",{name:"本对话允许同类命令"});
    const reject=page.getByRole("button",{name:"拒绝",exact:true});
    const decisions=()=>page.evaluate(()=>window.agentQA.calls.filter(c=>c.command==="ai_approve_tool").map(c=>c.args.request.approved));
    const finish=async()=>{await event({kind:"done"});await expect(page.getByLabel("选择助手引擎")).toBeEnabled();};
    await send("检查日志");
    await request("first");
    await expect(remember).toBeVisible();
    await expect(page.getByText(/同类范围 · ops@a/)).toBeVisible();
    await page.locator(".ai-tool__approval").screenshot({path:"/tmp/duo-command-"+theme+".png",animations:"disabled"});
    await remember.click();
    await expect.poll(decisions).toEqual([true]);
    await request("second","a","tail -n 50 /var/log/app.log");
    await expect.poll(decisions).toEqual([true,true]);
    await request("other","b");
    await reject.click();
    await request("danger","","rm example");
    await expect(reject).toBeVisible();
    await expect(remember).toHaveCount(0);
    await reject.click();
    await finish();
    await send("再次检查");
    await request("next");
    await expect.poll(decisions).toEqual([true,true,false,false,true]);
    await finish();
    const mode=page.getByRole("button",{name:"工具权限 · 帮我决策"});
    await page.getByRole("button",{name:"新建会话",exact:true}).click();
    await mode.click();
    await expect(page.getByText(/撤销本对话/)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await send("新对话检查");
    await request("new");
    await reject.click();
    await finish();
    await page.getByRole("button",{name:"切换 AI 会话"}).click();
    await page.getByRole("option").first().click();
    await mode.click();
    await page.getByText(/撤销本对话的命令授权/).click();
    await send("撤销后检查");
    await request("revoked");
    await expect(remember).toBeVisible();
    await expect.poll(decisions).toEqual([true,true,false,false,true,false]);
  });
}

for (const theme of ["light","dark"]) {
  test(`tool permissions are explicit and isolated by conversation (${theme})`,async({page})=>{
    await page.setViewportSize({width:theme==="light"?340:800,height:680});
    await page.goto(`/tests/local-agents/index.html?api=1&theme=${theme}&width=300px`);
    const mode = name => page.getByRole("button",{name:"工具权限 · "+name});
    await mode("帮我决策").click();
    await page.getByRole("radio",{name:"Bypass"}).check();
    await expect(page.getByRole("status")).toContainText("删除文件");
    await page.screenshot({path:`test-results/duo-permissions-${theme}.png`,animations:"disabled"});
    await page.keyboard.press("Escape");
    await mode("帮我决策").click();
    await page.getByRole("radio",{name:"Bypass"}).check();
    await page.getByRole("button",{name:"允许 Bypass"}).click();
    await expect(mode("Bypass")).toBeVisible();
    await page.getByRole("button",{name:"新建会话",exact:true}).click();
    await mode("帮我决策").click();
    await page.getByRole("radio",{name:"永远问我"}).check();
    await page.getByRole("button",{name:"应用",exact:true}).click();
    if(theme==="dark") await chooseCodex(page);
    const input=page.getByLabel("向 AI 提问");
    await input.fill("检查负载");
    await input.press("Enter");
    await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.options.approvalMode)).toBe("ask");
    await expect(mode("永远问我")).toBeDisabled();
    await page.evaluate(()=>window.agentQA.sendEvent({kind:"done"}));
    await page.getByRole("button",{name:"切换 AI 会话"}).click();
    await page.getByRole("option",{name:"会话 1"}).click();
    await expect(mode("Bypass")).toBeEnabled();
    await input.fill("再次检查");
    await input.press("Enter");
    await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.options.approvalMode)).toBe("bypass");
    await page.reload();
    await expect(mode("帮我决策")).toBeEnabled();
  });
}

for (const dock of ["left","right"]) {
  test(`assistant dock drags past 640px and restores the preferred width (${dock})`, async ({page})=>{
    await page.setViewportSize({width:1600,height:760});
    await page.addInitScript(side=>localStorage.setItem("dssh.ai.dockPosition",side),dock);
    await page.goto("/tests/local-agents/index.html?resize&api=1&dock="+dock);
    const divider=page.getByRole("separator",{name:"调整面板宽度"});
    await expect(divider).toHaveAttribute("aria-valuenow","360");
    const {x,y,width}=await divider.boundingBox();
    await page.mouse.move(x+width/2,y+100);
    await page.mouse.down();
    await page.mouse.move(x+width/2+(dock==="left"?540:-540),y+100,{steps:8});
    await page.mouse.up();
    await expect(divider).toHaveAttribute("aria-valuenow","900");
    await page.reload();
    await expect(divider).toHaveAttribute("aria-valuenow","900");
    await page.setViewportSize({width:960,height:760});
    await expect.poll(async()=>Number(await divider.getAttribute("aria-valuenow"))).toBeLessThan(640);
    expect((await page.locator(".main-column").boundingBox()).width).toBeGreaterThanOrEqual(320);
    await page.setViewportSize({width:1600,height:760});
    await expect(divider).toHaveAttribute("aria-valuenow","900");
    await divider.press("End");
    await expect.poll(async()=>Number(await divider.getAttribute("aria-valuenow"))).toBeGreaterThan(1500);
    await expect.poll(async()=>(await page.locator(".ai-chat__input").boundingBox()).width).toBeGreaterThan(1400);
    await divider.press("Home");
    await expect(divider).toHaveAttribute("aria-valuenow","280");
  });
}

test("default tool permission survives reopening settings", async ({page})=>{
  await page.goto("/tests/local-agents/index.html?settings&theme=light");
  await page.getByText("助手设置",{exact:true}).click();
  await page.getByRole("radio",{name:"永远问我"}).check();
  await page.goto("/tests/local-agents/index.html?api=1");
  await expect(page.getByRole("button",{name:"工具权限 · 永远问我"})).toBeEnabled();
});

for (const [mode, theme, extra] of [["直接转写","light",""],["智能整理","dark",""],["智能整理","light","&voiceFail"]]) {
  test("dictation "+mode+" "+theme+" replaces draft without sending", async ({page})=>{
    await page.setViewportSize({width:theme==="light"?350:700,height:660});
    const url="/tests/local-agents/index.html?cloudVoice&api=1&width=300px&theme="+theme+extra;
    await page.goto(url+"&settings");
    await page.getByRole("radio",{name:mode}).check();
    await page.getByLabel("语音模型 ID").fill("test-asr");
    await page.getByRole("region",{name:"语音输入设置"}).screenshot({path:"/tmp/voice-options-"+theme+".png"});
    await page.goto(url);
    const input=page.getByLabel("向 AI 提问");
    await input.fill("原草稿");
    await page.getByRole("button",{name:"语音输入"}).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const wave=page.getByRole("img",{name:"正在录音 0:03"});
    await expect(wave).toBeVisible();
    await expect(wave.locator("i")).toHaveCount(15);
    const bar=page.locator(".ai-voice__status");
    expect(await bar.evaluate(el=>el.clientWidth>=el.scrollWidth)).toBe(true);
    await page.screenshot({path:"/tmp/duo-voice-"+theme+".png",animations:"disabled"});
    await page.getByRole("button",{name:"完成录音"}).click();
    const original="嗯 明天 明天开会";
    const polished=mode==="智能整理" && !extra;
    await expect(input).toHaveValue(polished?"明天开会。":original);
    if(extra) await expect(page.getByText("整理失败，已保留原始转写。")).toBeVisible();
    if(polished) {
      await page.getByRole("button",{name:"恢复原文"}).click();
      await expect(input).toHaveValue(original);
    }
    const calls=await page.evaluate(()=>window.agentQA.calls.filter(c=>c.command.startsWith("ai_voice_")).map(c=>[c.command,c.args.request?.model,c.args.text]));
    expect(calls.find(([command])=>command==="ai_voice_record")?.[1]).toBe("test-asr");
    expect(calls.filter(c=>c[0]==="ai_voice_polish")).toEqual(mode==="智能整理"?[["ai_voice_polish","fixture-model","嗯 明天 明天开会"]]:[]);
    expect(await page.evaluate(()=>window.agentQA.run())).toBeNull();
    await page.goto(url+"&settings");
    await expect(page.getByRole("radio",{name:mode})).toBeChecked();
    await expect(page.getByLabel("语音模型 ID")).toHaveValue("test-asr");
  });
}
for (const denied of [true,false]) {
  test("dictation keeps draft after "+(denied?"permission denial":"cancel with late result"),async({page})=>{
    await page.goto("/tests/local-agents/index.html?cloudVoice&api=1"+(denied?"&voiceDenied":""));
    const input=page.getByLabel("向 AI 提问");
    await input.fill("已有草稿");
    await page.getByRole("button",{name:"语音输入"}).click();

    if(denied) await expect(page.getByRole("alert")).toContainText("麦克风权限");
    else await expect(page.getByRole("button",{name:"完成录音"})).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(input).toHaveValue("已有草稿");
    expect(await page.evaluate(()=>window.agentQA.calls.some(c=>c.command==="ai_voice_polish"))).toBe(false);
  });
}

test("voice is hidden until enabled",async({page})=>{
  await page.goto("/tests/local-agents/index.html?api=1");
  await expect(page.getByLabel("向 AI 提问")).toBeEnabled();
  await expect(page.getByRole("button",{name:"语音输入"})).toHaveCount(0);
  expect(await page.evaluate(()=>window.agentQA.calls.some(c=>c.command==="ai_voice_record"))).toBe(false);
});

for(const theme of ["dark","light"]) {
  test("voice settings allow configuring a mirror before enabling "+theme,async({page})=>{
    await page.setViewportSize({width:theme==="dark"?380:900,height:760});
    await page.goto("/tests/local-agents/index.html?settings&theme="+theme);
    const settings=page.getByRole("region",{name:"语音输入设置"});
    const enable=settings.getByRole("switch",{name:"启用语音输入"});
    await expect(enable).not.toBeChecked();
    await settings.getByText("下载地址 · 官方").click();
    await settings.getByLabel("模型下载地址").fill("http://intranet.test/asr.tar.bz2");
    await enable.check();
    await expect(settings.getByText(/下载中 25%/)).toBeVisible();
    await expect(settings.getByLabel("模型下载地址")).toBeDisabled();
    await settings.screenshot({path:"/tmp/duo-voice-settings-"+theme+".png",animations:"disabled"});
    const saves=await page.evaluate(()=>window.agentQA.calls.filter(c=>c.command==="ai_voice_settings" && c.args.change?.action==="save"));
    expect(saves[0].args.change.preferences).toEqual({enabled:true,cloud:false,mirror:"http://intranet.test/asr.tar.bz2"});
    await settings.getByRole("button",{name:"取消下载"}).click();
    await expect(settings.getByRole("button",{name:"下载模型"})).toBeVisible();
    await enable.uncheck();
    await expect(enable).not.toBeChecked();
  });
}

for(const polish of [false,true]) {
  test("offline speech never needs a transcription provider, polish="+polish, async({page})=>{
    if (polish) {
      await page.goto("/tests/local-agents/index.html?offlineVoice&api=1&settings");
      await page.getByRole("radio",{name:"智能整理"}).check();
    }
    await page.goto("/tests/local-agents/index.html?offlineVoice&width=300px"+(polish?"&api=1":""));
    await page.getByRole("button",{name:"语音输入"}).click();
    await expect(page.getByRole("img",{name:/正在录音/})).toBeVisible();
    await expect(page.getByLabel("语音模型 ID")).toHaveCount(0);

    await page.getByRole("button",{name:"完成录音"}).click();
    const draft=page.getByLabel("向 AI 提问");
    await expect(draft).toBeEnabled();
    await expect(draft).toHaveValue(polish?"明天开会。":"嗯 明天 明天开会");
    const calls=await page.evaluate(()=>window.agentQA.calls.filter(c=>c.command==="ai_voice_record"||c.command==="ai_voice_polish"));
    expect(calls[0].args.offline).toBe(true);
    expect(calls[0].args.request.providerId).toBe("");
    expect(calls).toHaveLength(polish?2:1);
    if(polish) expect(calls[1].args.text).toBe("嗯 明天 明天开会");
  });
}

test("dictation arrow submits only the new transcript",async({page})=>{
  await page.goto("/tests/local-agents/index.html?offlineVoice&api=1&layout=window&width=700px");
  await page.getByLabel("向 AI 提问").fill("原草稿");
  await page.getByRole("button",{name:"语音输入"}).click();
  await expect(page.getByRole("button",{name:"取消录音"})).toBeFocused();
  await page.locator(".ai-voice__status").screenshot({path:"/tmp/voice-wide.png"});
  await page.getByRole("button",{name:"转写并发送"}).click();
  await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.message)).toBe("嗯 明天 明天开会");
  expect(await page.evaluate(()=>window.agentQA.calls.filter(c=>c.command==="ai_voice_record").length)).toBe(1);
});

for (const [width,theme] of [[300,"dark"],[720,"light"]]) {
  test("composer grows for numbered speech and supports manual height "+theme, async({page})=>{
    const url="/tests/local-agents/index.html?offlineVoice&api=1&listVoice&width="+width+"px&theme="+theme;
    await page.goto(url+"&settings");
    await page.getByRole("radio",{name:"智能整理"}).check();
    await page.goto(url);
    const input=page.getByLabel("向 AI 提问");
    const resize=page.getByRole("separator",{name:"调整输入框高度"});
    await page.getByRole("button",{name:"语音输入"}).click();
    await page.getByRole("button",{name:"完成录音"}).click();
    await expect(input).toHaveValue(/3\. 界面直观易用/);
    await expect.poll(()=>input.evaluate(e=>e.scrollHeight-e.clientHeight)).toBeLessThanOrEqual(1);
    const box=page.locator(".ai-chat__input-surface");
    await expect(page.getByRole("button",{name:"恢复原文"})).toBeVisible();
    await box.screenshot({path:"/tmp/duo-list-"+theme+".png"});
    expect(await box.evaluate(el=>el.clientWidth>=el.scrollWidth)).toBe(true);
    const initial=(await input.boundingBox()).height;
    const {x,y,width:w}=await resize.boundingBox();
    await page.mouse.move(x+w/2,y+6);
    await page.mouse.down();
    await page.mouse.move(x+w/2,y-94,{steps:6});
    await page.mouse.up();
    await expect.poll(async()=>(await input.boundingBox()).height).toBe(initial+100);
    await page.reload();
    await expect.poll(async()=>(await input.boundingBox()).height).toBe(initial+100);
    await resize.press("ArrowUp");
    await expect.poll(async()=>(await input.boundingBox()).height).toBe(initial+120);
    await resize.dblclick();
    await expect.poll(async()=>(await input.boundingBox()).height).toBeLessThan(initial);
  });
}

test("long drafts and bottom dock keep controls accessible after resizing", async ({page})=>{
  await page.setViewportSize({width:1024,height:320});
  await page.goto("/tests/local-agents/index.html?api=1&dock=bottom");
  const input=page.getByLabel("向 AI 提问");
  const handle=page.getByRole("separator",{name:"调整输入框高度"});
  const long="这是一条较长的需求。\n".repeat(36);
  await input.fill(long);
  await expect(page.getByRole("button",{name:"发送"})).toBeInViewport();
  await handle.press("Home");
  await expect(handle).toHaveAttribute("aria-valuenow","56");
  await handle.press("Enter");
  await expect.poll(async()=>(await input.boundingBox()).height).toBeGreaterThan(120);
  await page.setViewportSize({width:540,height:260});
  await expect(page.getByRole("button",{name:"发送"})).toBeInViewport();
  await expect(input).toHaveValue(long);
  expect(await input.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
});

test("repeating voice input replaces the last transcript", async ({page})=>{
  await page.goto("/tests/local-agents/index.html?offlineVoice&api=1");
  for (let i=0;i<2;i++) {
    await page.getByRole("button",{name:"语音输入"}).click();
    await page.getByRole("button",{name:"完成录音"}).click();
    await expect(page.getByLabel("向 AI 提问")).toHaveValue("嗯 明天 明天开会");
  }
});

for (const dock of ["left","right"]) {
  test("recent connections adapt to a wide assistant on the "+dock, async ({page})=>{
    await page.setViewportSize({width:1440,height:720});
    await page.addInitScript(side=>localStorage.setItem("dssh.ai.dockPosition",side),dock);
    await page.goto("/tests/local-agents/index.html?resize&api=1&dock="+dock+
      (dock==="right"?"&theme=light&color=%233765cb":"&window=detached"));
    const divider=page.getByRole("separator",{name:"调整面板宽度"});
    const main=page.locator(".main-column");
    const recent=page.getByRole("region",{name:"最近连接"});
    const sign=dock==="right"?-1:1;
    for (const width of [420,280,220,168,144]) {
      const bar=await divider.boundingBox();
      const delta=(await main.boundingBox()).width-width;
      await page.mouse.move(bar.x+bar.width/2,bar.y+60);
      await page.mouse.down();
      await page.mouse.move(bar.x+bar.width/2+sign*delta,bar.y+60,{steps:3});
      await page.mouse.up();
      await expect.poll(async()=>(await main.boundingBox()).width).toBe(width);
      await expect(recent).toBeVisible();
      expect(await recent.evaluate(el=>{
        const title=el.querySelector("h1");
        const all=el.querySelector(".terminal-empty__all");
        const a=title.getBoundingClientRect(), b=all.getBoundingClientRect();
        return a.height<30 && (a.right<=b.left || a.bottom<=b.top) &&
          [...el.querySelectorAll("button, h1")].every(node=>node.scrollWidth<=node.clientWidth+1) &&
          el.querySelector(".terminal-empty__recent-name").clientWidth>30 &&
          el.querySelector(".conn-card__host").clientWidth>50;
      })).toBe(true);
      if(width===168) await main.screenshot({path:"/tmp/duo-compact-"+dock+".png"});
    }
    await divider.press(dock==="right"?"ArrowLeft":"ArrowRight");
    await expect(main).toHaveAttribute("inert","");
    await divider.press(dock==="right"?"ArrowRight":"ArrowLeft");
    await expect.poll(async()=>(await main.boundingBox()).width).toBe(144);
    await expect(recent.getByRole("button",{name:"全部连接"})).toBeVisible();
    await divider.press("End");
    const edge=await divider.boundingBox();
    await page.mouse.move(edge.x+edge.width/2,edge.y+80);
    await page.mouse.down();
    await page.mouse.move(edge.x+edge.width/2-sign*30,edge.y+80);
    await page.mouse.up();
    await expect.poll(async()=>(await main.boundingBox()).width).toBe(144);
    await divider.dblclick();
    await expect(divider).toHaveAttribute("aria-valuenow","360");
    await expect(recent.locator(".terminal-empty__recent-open")).toBeVisible();
  });
}

for (const theme of ["light","dark"]) {
  test("assistant code blocks keep source selectable and copy only one block "+theme, async ({page})=>{
    await page.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{
      if (window.failCopy) throw new Error("unavailable");
      window.codeCopy=text;
    }}}));
    await page.goto("/tests/local-agents/index.html?api=1&theme="+theme+"&width="+(theme==="dark"?"300":"660")+"px");
    await page.getByLabel("向 AI 提问").fill("查看代码示例");
    await page.getByRole("button",{name:"发送",exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>!!window.agentQA.run())).toBe(true);
    const source='def greet(name):\n    # 问候\n    print("你好", name)\n\n    return 42';
    const markup='<img src=x onerror="throw 1">'+ "x".repeat(100);
    const text=['执行 `greet` 查看结果。','```python',source,'```','','```html',markup,'```','','```unknown','a\tb  ','```','','```','echo hello','```'].join("\n");
    await page.evaluate(({text,local})=>window.agentQA.sendEvent(local?
      {kind:"localText",messageId:"code",text,finalMessage:true}:{kind:"final",text}),{text,local:theme==="dark"});
    const blocks=page.locator(".ai-code-block");
    await expect(blocks).toHaveCount(4);
    await expect(blocks.first().locator(".hljs-keyword").first()).toHaveText("def");
    await expect(blocks.first().locator(".hljs-number")).toHaveText("42");
    await expect(blocks.first().locator("pre")).toHaveCSS("user-select","text");
    await expect(page.locator(".ai-markdown p code")).toHaveText("greet");
    await expect(blocks.nth(1).locator("img")).toHaveCount(0);
    await expect(blocks.nth(1).locator("pre")).toHaveText(markup);
    expect(await blocks.nth(1).locator("pre").evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
    expect(await page.locator(".ai-chat__body").evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await page.locator(".ai-markdown").screenshot({path:"/tmp/duo-code-"+theme+".png",animations:"disabled"});
    await blocks.first().getByRole("button",{name:"复制代码"}).click();
    await expect(blocks.first().getByRole("button",{name:"已复制"})).toBeVisible();
    expect(await page.evaluate(()=>window.codeCopy)).toBe(source);
    await blocks.nth(2).getByRole("button",{name:"复制代码"}).click();
    expect(await page.evaluate(()=>window.codeCopy)).toBe("a\tb  ");
    await page.evaluate(()=>{window.failCopy=true;});
    await blocks.last().getByRole("button",{name:"复制代码"}).click();
    await expect(blocks.last().getByText("复制失败")).toBeVisible();
    await expect(blocks.last().locator("code")).toHaveText("echo hello");
  });
}

test("assistant highlights streaming scripts and leaves oversized blocks readable", async({page})=>{
  await page.goto("/tests/local-agents/index.html?api=1&width=380px");
  await page.getByLabel("向 AI 提问").fill("脚本");
  await page.getByRole("button",{name:"发送",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>!!window.agentQA.run())).toBe(true);
  const text=['```shell','if true; then echo "ok"; fi','```','','```ps1','Write-Output "ok"','```'].join("\n");
  await page.evaluate(text=>window.agentQA.sendEvent({kind:"preview",step:1,tokens:20,text}),text);
  await expect(page.locator(".ai-preview .hljs-keyword").first()).toHaveText("if");
  await expect(page.locator(".ai-preview .ai-code-block").last().locator(".hljs-string")).toHaveText('"ok"');
  const large='const output = "'+"x".repeat(50000)+'";';
  await page.evaluate(large=>window.agentQA.sendEvent({kind:"final",text:"```js\n"+large+"\n```"}),large);
  await expect(page.locator(".ai-preview")).toHaveCount(0);
  await expect(page.locator(".ai-code-block pre code")).toHaveText(large);
  await expect(page.locator(".ai-code-block pre span")).toHaveCount(0);
  await expect(page.getByRole("button",{name:"复制代码"})).toBeEnabled();
});

for(const [theme,width] of [["light",1100],["dark",300]]) {
  test("terminal reply layout "+theme, async({page})=>{
    await page.setViewportSize({width:width+32,height:980});
    await page.addInitScript(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.replyCopy=text;}}}));
    await page.goto("/tests/local-agents/index.html?api=1&terminal&theme="+theme+"&width="+width+"px"+(theme==="light"?"&color=%233765cb":"&layout=window"));
    if(theme==="dark") await page.locator("html").evaluate(el=>el.dataset.reducedTransparency="true");
    await expect(page.getByLabel("向 AI 提问")).toBeVisible();
    await expect(page.getByText(/测试活动终端/)).toHaveCount(0);
    await page.getByLabel("向 AI 提问").fill("查看当前终端内容");
    await page.getByRole("button",{name:"发送",exact:true}).click();
    await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.currentServer?.sessionId)).toBe("session-test");
    const text=["终端 `192.0.2.8`（admin@dev-server）的当前内容如下。","","**登录信息**","",
      "- 登录横幅提示可用 `systemctl enable --now cockpit.socket` 启用 Web 控制台。",
      "- 上次登录时间为 `Sat Dec 26 12:06:41 2026`，来源 IP 为 `192.0.2.15`。","","### 已执行的命令","","```bash","ls","```","",
      "**输出（家目录内容）**","","```","app-1.10.28-linux-amd64          application","app-1.10.28-linux-amd64.tar.gz   quick_start.sh","```","",
      "### 当前状态","","终端停在 shell 提示符，正在等待输入。","",
      "目录中有 **应用程序** 和安装包。"].join("\n");
    await page.evaluate(text=>window.agentQA.sendEvent({kind:"final",text}),text);
    await page.evaluate(()=>window.agentQA.sendEvent({kind:"done"}));
    const reply=page.locator(".ai-msg--assistant");
    const command=reply.locator(".ai-code-block").first();
    await expect(command.getByText("Bash")).toBeVisible();
    await expect(reply.locator(".ai-section-label")).toHaveCount(2);
    expect((await command.boundingBox()).height).toBeLessThan(52);
    await expect(reply.locator(".ai-code-block").last().locator(".ai-code-language")).toHaveCount(0);
    expect(await reply.evaluate(e=>e.scrollWidth<=e.clientWidth)).toBe(true);
    await page.locator(".ai-chat__body").screenshot({path:"/tmp/duo-apple-"+theme+".png",animations:"disabled"});
    const button=command.getByRole("button",{name:"复制代码"});
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(command.getByRole("button",{name:"已复制"})).toBeVisible();
    expect(await page.evaluate(()=>window.replyCopy)).toBe("ls");
  });
}

for (const [theme,width] of [["dark",300],["light",780]]) {
  test("turn markers preview, jump and preserve reading position "+theme, async({page})=>{
    await page.setViewportSize({width:width+24,height:700});
    await page.goto("/tests/local-agents/index.html?api=1&turns=12&theme="+theme+"&width="+width+"px");
    const nav=page.getByRole("navigation",{name:"对话轮次，共 12 轮"});
    const marks=nav.getByRole("button");
    await expect(marks).toHaveCount(12);
    await expect(marks.last()).toHaveAttribute("aria-current","step");
    const measure = mark => mark.evaluate(el => {
      const style=getComputedStyle(el,"::before");
      return [style.width,style.height];
    });
    await expect.poll(() => measure(marks.first())).toEqual(["6px","2px"]);
    expect(await measure(marks.last())).toEqual(["6px","2px"]);
    await marks.last().hover();
    await marks.last().focus();
    await expect(page.getByRole("tooltip")).toContainText("12 / 12");
    const widths = () => marks.evaluateAll(nodes => nodes.map(el => Math.round(parseFloat(getComputedStyle(el,"::before").width))));
    const [peak, near, middle, far] = width === 300 ? [16,13,10,8] : [24,19,13,10];
    await expect.poll(widths).toEqual([...Array(8).fill(6),far,middle,near,peak]);
    await page.mouse.move(0,0);
    await expect.poll(widths).toEqual(Array(12).fill(6));
    await marks.last().blur();
    await marks.nth(5).hover();
    await expect.poll(widths).toEqual([6,6,far,middle,near,peak,near,middle,far,6,6,6]);
    await nav.screenshot({path:"/tmp/duo-wave-"+theme+".png",animations:"disabled"});
    await marks.nth(2).hover();
    await expect.poll(widths).toEqual([middle,near,peak,near,middle,far,6,6,6,6,6,6]);
    const tip=page.getByRole("tooltip");
    await expect(tip).toContainText("3 / 12");
    await expect(tip).toContainText("第 3 次检查");
    await expect(tip).not.toContainText("检查运行状态");
    const history=page.locator(".ai-chat__history");
    await history.screenshot({path:"/tmp/duo-turns-"+theme+".png",animations:"disabled"});
    await marks.nth(2).click();
    await expect(marks.nth(2)).toHaveAttribute("aria-current","step");
    const turns=history.locator(".ai-chat__turn");
    await expect(turns.nth(2)).toBeInViewport();
    const box=await turns.nth(2).boundingBox();
    expect((await turns.nth(3).boundingBox()).y-box.y-box.height).toBeGreaterThan(24);
    await page.mouse.move(0,0);
    await expect.poll(()=>measure(marks.nth(2))).toEqual(["6px","2px"]);
    await marks.nth(2).press("ArrowDown");
    await expect(tip).toContainText("4 / 12");
    expect(await measure(marks.nth(3))).toEqual(["6px","2px"]);
    await page.keyboard.press("Enter");
    await expect(marks.nth(3)).toHaveAttribute("aria-current","step");
    const input=page.getByLabel("向 AI 提问");
    await input.fill("继续检查");
    await input.press("Enter");
    await expect.poll(()=>page.evaluate(()=>!!window.agentQA.run())).toBe(true);
    const current=page.locator(".ai-turn-mark");
    await expect(current.last()).toHaveAttribute("aria-label","第 13 轮，共 13 轮");
    expect(await measure(current.last())).toEqual(["6px","2px"]);
    await expect.poll(() => measure(current.nth(11))).toEqual(["6px","2px"]);
    const latest=history.getByRole("button",{name:"回到最新对话"});
    await expect(latest).toBeHidden();
    await current.first().click();
    await expect(latest).toBeVisible();
    const body=history.locator(".ai-chat__body");
    const before=await body.evaluate(el=>el.scrollTop);
    await page.evaluate(()=>window.agentQA.sendEvent({kind:"preview",step:4,tokens:80,text:"运行状态\n".repeat(40)}));
    await expect(page.locator(".ai-preview")).toBeAttached();
    expect(await body.evaluate(el=>el.scrollTop)).toBe(before);
    await current.last().click();
    await expect(turns.last()).toBeInViewport();
    await latest.click();
    await expect(latest).toBeHidden();
    const distance=()=>body.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop);
    await expect.poll(distance).toBeLessThan(3);
    await page.evaluate(()=>window.agentQA.sendEvent({kind:"preview",step:4,tokens:100,text:"更多内容\n".repeat(70)}));
    await expect(page.locator(".ai-preview")).toContainText("更多内容");
    await expect.poll(distance).toBeLessThan(3);
    await body.evaluate(el=>el.scrollTop-=250);
    await expect(latest).toBeVisible();
    await history.screenshot({path:"/tmp/duo-latest-"+theme+".png",animations:"disabled"});
    await body.evaluate(el=>el.scrollTop=el.scrollHeight);
    await expect(latest).toBeHidden();
    await page.getByRole("button",{name:"新建会话",exact:true}).click();
    await expect(latest).toBeHidden();
    await expect(page.locator(".ai-turn-mark")).toHaveCount(0);
  });
}

test("long turn rail scrolls independently in the bottom dock", async({page})=>{
  await page.setViewportSize({width:1000,height:340});
  await page.goto("/tests/local-agents/index.html?api=1&turns=80&theme=light&color=%233765cb&dock=bottom&window=detached");
  const rail=page.getByRole("navigation",{name:"对话轮次，共 80 轮"});
  const marks=rail.getByRole("button");
  await expect(marks.last()).toBeInViewport();
  await expect(marks.last()).toHaveAttribute("aria-current","step");
  await marks.last().press("Home");
  await expect(marks.first()).toBeFocused();
  await expect(page.getByRole("tooltip")).toContainText("1 / 80");
  await expect(page.locator(".ai-chat__turn").last()).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page.locator(".ai-chat__turn").first()).toBeInViewport();
  const latest=page.getByRole("button",{name:"回到最新对话"});
  await latest.press("Enter");
  await expect(latest).toBeHidden();
  await expect(marks.last()).toHaveAttribute("aria-current","step");
  await expect(marks.last()).toBeInViewport();
});
