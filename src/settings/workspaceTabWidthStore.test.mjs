import assert from "node:assert/strict";
import test from "node:test";

let instance = 0;
async function withStore(raw, run) {
  const previous = ["localStorage", "window"].map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  const key = "dssh.workspace.tabWidth";
  const values = new Map(raw === null ? [] : [[key, raw]]);
  const events = [];
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { addEventListener: (name, handler) => { if (name === "storage") events.push(handler); } } });
  try { await run(await import(`./workspaceTabWidthStore.ts?test=${++instance}`), { values, events, storage, key }); }
  finally {
    ["localStorage", "window"].forEach((key, index) => {
      if (previous[index]) Object.defineProperty(globalThis, key, previous[index]);
      else delete globalThis[key];
    });
  }
}

test("tab width defaults safely and bounds old or corrupt stored values", async () => {
  for (const [raw, expected] of [[null, 150], ["", 150], ["bad", 150], ["Infinity", 150], ["240", 240], ["20", 120], ["900", 320]]) {
    await withStore(raw, store => assert.equal(store.getWorkspaceTabWidth(), expected));
  }
});

test("tab width publishes successful saves, synchronizes storage changes and resets on clearing", async () => {
  await withStore(null, (store, env) => {
    let updates = 0;
    const unsubscribe = store.subscribeWorkspaceTabWidth(() => updates++);
    store.setWorkspaceTabWidth(240);
    assert.equal(env.values.get(env.key), "240");
    assert.equal(store.getWorkspaceTabWidth(), 240);
    store.setWorkspaceTabWidth(240);
    assert.equal(updates, 1);
    env.values.set(env.key, "320");
    env.events.forEach(handler => handler({ key: env.key }));
    assert.equal(store.getWorkspaceTabWidth(), 320);
    env.values.clear();
    env.events.forEach(handler => handler({ key: null }));
    assert.equal(store.getWorkspaceTabWidth(), 150);
    assert.equal(updates, 3);
    unsubscribe(); store.setWorkspaceTabWidth(180);
    assert.equal(updates, 3);
  });
});

test("storage failure preserves effective width and does not publish a false save", async () => {
  await withStore("240", (store, env) => {
    let updates = 0;
    store.subscribeWorkspaceTabWidth(() => updates++);
    env.storage.setItem = () => { throw new Error("quota"); };
    assert.throws(() => store.setWorkspaceTabWidth(150), /保存标签宽度失败/);
    assert.equal(store.getWorkspaceTabWidth(), 240);
    assert.equal(updates, 0);
  });
});
