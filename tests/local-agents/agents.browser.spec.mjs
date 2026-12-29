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
    await page.goto("/tests/local-agents/index.html?api=1&mcp=1&theme=light");
    const toolbar = page.locator(".ai-chat__toolbar");
    const plan = toolbar.getByRole("button",{name:"仅规划"});
    const mcp = toolbar.getByRole("button",{name:"MCP"});
    await expect(plan).toHaveAttribute("title",/仅规划.*不调用工具/);
    await expect(mcp).toHaveAttribute("title",/MCP.*选择/);
    await expect(plan).toHaveText("");
    await expect(mcp).toHaveText("");
    await plan.click();
    await expect(plan).toHaveAttribute("aria-pressed","true");
    await expect(mcp).toBeDisabled();
    await expect(mcp).toHaveAttribute("title",/暂停/);
    await plan.click();
    await mcp.click();
    await page.getByRole("switch",{name:"监控"}).check();
    await page.getByRole("button",{name:"确定"}).click();
    await expect(mcp).toHaveAttribute("title",/已启用 1/);
    await expect(mcp).toHaveAttribute("aria-pressed","true");
    await page.mouse.move(0,0);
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

test("planning keeps a quick task editable and sends no MCP selection", async ({page}) => {
  await page.goto("/tests/local-agents/index.html?api=1&width=380px&theme=light");
  await page.getByRole("button", { name: "仅规划" }).click();
  await expect(page.getByRole("button", { name: "MCP" })).toBeDisabled();
  await page.screenshot({path:"/tmp/duo-plan.png"});
  await page.getByRole("button", { name: "规划磁盘排查" }).click();
  const input = page.getByLabel("向 AI 提问");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(/磁盘/);
  expect(await page.evaluate(() => window.agentQA.run())).toBeNull();
  await input.press("Enter");
  await expect.poll(() => page.evaluate(() => window.agentQA.run()?.planOnly)).toBe(true);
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

test("new conversations do not inherit MCP services or planning mode", async ({page}) => {
  await page.goto("/tests/local-agents/index.html?api=1&mcp=1&theme=light");
  await page.getByRole("button", {name:"MCP"}).click();
  await page.getByRole("switch",{name:"监控"}).check();
  await page.getByRole("button",{name:"确定"}).click();
  await expect(page.getByRole("button", {name:"MCP · 1"})).toBeVisible();
  await page.getByRole("button", {name:"仅规划"}).click();
  await page.getByRole("button", {name:"新建会话", exact:true}).click();
  await expect(page.getByRole("button", {name:"仅规划"})).toHaveAttribute("aria-pressed","false");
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
  await page.getByLabel("服务地址").fill("https://example.invalid/mcp");
  await page.getByRole("dialog").getByText("添加请求头",{exact:true}).click();
  await page.getByLabel("请求头 1 名称").fill("X-Route");
  await page.getByLabel("请求头 1 值").fill("fixture-route");
  await page.getByText("检测工具",{exact:true}).click();
  await page.getByLabel("lookup").check();
  await page.getByText("保存服务").click();
  await page.getByRole("region",{name:"MCP 服务管理"}).getByText("编辑").click();
  await expect(page.getByLabel("请求头 1 值")).toHaveValue("");
  await expect(page.getByLabel("请求头 1 值")).toHaveAttribute("placeholder",/已保存/);
  await page.screenshot({path:"/tmp/duo-mcp-settings.png",animations:"disabled"});
  await page.getByText("检测工具",{exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.agentQA.calls.filter(c=>c.command==="ai_mcp_tools").length)).toBe(2);
  const headers=await page.evaluate(()=>window.agentQA.calls.filter(c=>c.command==="ai_mcp_tools").map(c=>c.args.service.headers[0]));
  expect(headers[0].value).toBe("fixture-route");
  expect(headers[1].value).toBeUndefined();
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("fixture-route");
  await page.getByLabel("服务地址").fill("https://example.org/mcp");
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

test("general shortcuts prepare editable requests in planning mode",async({page})=>{
  await page.goto("/tests/local-agents/index.html?api=1&width=380px");
  const input=page.getByLabel("向 AI 提问");
  await page.getByRole("button",{name:"仅规划",exact:true}).click();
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
  await expect.poll(()=>page.evaluate(()=>window.agentQA.run()?.planOnly)).toBe(true);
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
