import { test, expect } from "@playwright/test";

// Exercise presentation only. The fixture supplies fixed documentation addresses,
// never contacts a network adapter and does not write the system clipboard.
for (const [theme, width] of [["light", 1280], ["dark", 740]]) {
  test(`address results keep accessible selection and draft (${theme})`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 760 });
    await page.goto(`/tests/sidebar/index.html?reset&theme=${theme}&color=%23347983`);
    await page.getByRole("button", { name: "工具箱", exact: true }).click();
    await page.evaluate(() => {
      document.documentElement.dataset.reducedTransparency = "true";
      const qa = window.addressQA = { runs: 0, copies: 0, connections: [] };
      const original = window.__TAURI_INTERNALS__.invoke;
      window.isTauri = true;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        if (/^(start_ssh_session|reconnect_ssh_session|write_ssh_session|jumpserver_open_ssh_gateway)$/.test(cmd)) qa.connections.push(cmd);
        if (cmd === "list_scan_interfaces") return [{ name: "示例", address: "192.0.2.1", prefix: 24 }];
        if (cmd === "plugin:clipboard-manager|write_text") {
          if (++qa.copies === 1) throw new Error("fixture");
          qa.copied = args.text;
          return;
        }
        if (cmd === "cancel_lan_ip_scan") { qa.finish(); return true; }
        if (cmd !== "start_lan_ip_scan") return original(cmd, args);
        const rows = ["occupied", "unknown", "unresponsive"].map((status, i) => ({
          ip: "192.0.2." + (i + 1), status, source: "示例", evidence: "模拟记录 " + i,
          checkedAt: 1700000000000, responseMs: 2, mac: "02:00:00:00:00:01",
        }));
        const frame = { scanId: args.request.scanId, sequence: 1, range: "示例", rows, completed: 3, total: 3 };
        if (++qa.runs === 1) {
          args.progress.onmessage({ ...frame, phase: "running", completed: 1,
            rows: rows.map((r,i) => i ? { ...r, status: "pending" } : r) });
          return new Promise(resolve => {
            qa.finish = () => resolve({ ...frame, phase: "cancelled", sequence: 2, completed: 1,
              rows: rows.map((r,i) => i ? { ...r, status: "unfinished" } : r) });
          });
        }
        if (qa.runs === 2) return { ...frame, phase: "completed" };
        throw new Error("模拟失败");
      };
    });
    const item = name => page.locator(".tools-workspace__item").getByText(name, { exact: true });
    if (theme === "dark") {
      await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
      await page.locator(".palette__input").fill("IP 地址检测");
      await page.locator(".palette__input").press("Enter");
    } else {
      await item("IP 地址检测").click();
    }
    const tool = page.locator(".ip-scan");
    const button = name => tool.getByRole("button", { name, exact: true });
    await button("刷新网络接口").hover();
    await expect(button("刷新网络接口")).toHaveAttribute("title", "刷新网络接口");
    await button("填入接口所在网段").click();
    const input = tool.getByLabel("IPv4 网段");
    await expect(input).toHaveValue("192.0.2.1/24");
    expect(await page.evaluate(() => window.addressQA.runs)).toBe(0);
    await button("开始扫描").click();
    await expect(tool.locator(".ip-scan__summary")).toContainText("扫描中");
    await button("停止").click();
    await expect(tool.locator(".ip-scan__summary")).toContainText("已停止");
    await button("重新扫描").click();
    await expect(tool.locator(".ip-scan__summary")).toContainText("扫描完成");
    await expect(tool.locator(".ip-scan__metrics strong")).toHaveText(["1", "1", "1"]);
    const first = button("192.0.2.1，检测到占用");
    await first.focus();
    await page.keyboard.press("ArrowRight");
    await expect(button("192.0.2.2，无法确认")).toBeFocused();
    await expect(tool.locator(".ip-scan__details")).toContainText("模拟记录 1");
    await expect(tool.locator(".ip-scan__details")).toContainText("2.00 ms");
    await expect(tool.locator(".ip-scan__details")).toContainText("02:00:00:00:00:01");
    await expect(button("192.0.2.3，未发现占用")).toBeVisible();
    expect(await tool.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath("results.png") });
    const filter = async name => {
      await tool.getByLabel("筛选", { exact: true }).click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    await filter("保留地址");
    await expect(tool).toContainText("当前筛选没有匹配地址");
    await filter("无法确认");
    await expect(tool.locator(".ip-scan__selected")).toContainText("192.0.2.2");
    await button("复制 192.0.2.2").click();
    await expect(tool).toContainText("复制失败");
    await button("复制 192.0.2.2").click();
    expect(await page.evaluate(() => window.addressQA.copied)).toBe("192.0.2.2");
    await item("JSON ↔ YAML").click();
    await item("IP 地址检测").click();
    await expect(tool.locator(".ip-scan__selected")).toContainText("192.0.2.2");
    await button("重新扫描").click();
    await expect(tool).toContainText("扫描失败");
    expect(await page.evaluate(() => window.addressQA.connections)).toEqual([]);
    await expect(input).toHaveValue("192.0.2.1/24");
  });
}
