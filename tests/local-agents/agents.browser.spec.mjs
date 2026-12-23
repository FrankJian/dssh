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
      expect(modelBounds.y + modelBounds.height).toBeLessThanOrEqual(engineBounds.y);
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
