import { expect, test } from "@playwright/test";

const state = page => page.getByLabel("配置状态");
const snapshot = async page => JSON.parse(await state(page).textContent());
async function ready(page, query = "race") {
  await page.goto(`/tests/ssh-profiles/index.html?${query}`);
  await expect.poll(async () => (await snapshot(page)).profiles.length).toBe(2);
}
async function release(page, name = "fixture:release-profiles") {
  await page.evaluate(async name => {
    window.dispatchEvent(new Event(name));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, name);
}

for (const [action, matches] of [
  ["删除首项", value => value.profiles.map(profile => profile.id).join() === "b"],
  ["修改首项", value => value.profiles[0].name === "修改后的 SSH"],
  ["新建连接", value => value.profiles[0].id === "new"],
  ["克隆连接", value => value.profiles[0].id === "new"],
  ["收藏", value => value.profiles[0].favorite === true],
  ["重命名标签", value => value.profiles[0].tags[0] === "新标签"],
]) {
test(`old refresh cannot overwrite ${action}`, async ({ page }) => {
  await ready(page);
  await page.getByRole("button", { name: "刷新配置", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-reads", "2");
  await page.getByRole("button", { name: action, exact: true }).click();
  await expect.poll(async () => matches(await snapshot(page))).toBe(true);
  const changed = await snapshot(page);
  await release(page);
  await expect(page.locator("html")).toHaveAttribute("data-released", "true");
  expect(await snapshot(page)).toEqual(changed);
  expect(changed.loading).toBe(false);
});
}

test("focus refresh with equivalent records preserves snapshot identity", async ({ page }) => {
  await ready(page, "");
  const changes = await page.locator("html").getAttribute("data-revisions");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("html")).toHaveAttribute("data-reads", "2");
  await expect.poll(async () => (await snapshot(page)).loading).toBe(false);
  await expect(page.locator("html")).toHaveAttribute("data-revisions", changes);
});

for (const oldError of [false, true]) {
  test(`newer refresh wins over an older ${oldError ? "error" : "response"}`, async ({ page }) => {
    await ready(page, `race&newer${oldError ? "&oldError" : ""}`);
    await page.getByRole("button", { name: "刷新配置", exact: true }).click();
    await page.getByRole("button", { name: "刷新配置", exact: true }).click();
    await expect.poll(async () => (await snapshot(page)).profiles[0].name).toBe("SSH a refreshed");
    const fresh = await snapshot(page);
    await release(page);
    expect(await snapshot(page)).toEqual(fresh);
    expect(fresh.error).toBeNull();
  });
}

test("old completion cannot clear a newer refresh loading state", async ({ page }) => {
  await ready(page, "race&bothPending");
  await page.getByRole("button", { name: "刷新配置", exact: true }).click();
  await page.getByRole("button", { name: "刷新配置", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-reads", "3");
  await release(page);
  expect((await snapshot(page)).loading).toBe(true);
  await release(page, "fixture:release-newer");
  expect((await snapshot(page)).loading).toBe(false);
});

test("creation before initial loading completes retains unrelated saved profiles", async ({ page }) => {
  await page.goto("/tests/ssh-profiles/index.html?initialPending");
  await expect(page.locator("html")).toHaveAttribute("data-reads", "1");
  expect((await snapshot(page)).profiles).toEqual([]);
  await page.getByRole("button", { name: "新建连接", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).profiles.map(profile => profile.id)).toEqual(["new", "a", "b"]);
  await expect(page.locator("html")).toHaveAttribute("data-reads", "2");
  await release(page);
  expect((await snapshot(page)).profiles.map(profile => profile.id)).toEqual(["new", "a", "b"]);
  expect((await snapshot(page)).selected).toBe("new");
});

test("creation completion after unmount does not start a new list request", async ({ page }) => {
  await page.goto("/tests/ssh-profiles/index.html?initialPending&pendingCreate");
  await expect(page.locator("html")).toHaveAttribute("data-reads", "1");
  await page.getByRole("button", { name: "新建连接", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-create-pending", "true");
  await page.evaluate(() => window.dispatchEvent(new Event("fixture:unmount")));
  await release(page, "fixture:release-create");
  await expect(page.locator("html")).toHaveAttribute("data-reads", "1");
  await release(page);
});
