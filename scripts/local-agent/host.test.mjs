import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { readLines } from "./framing.mjs";
const host = fileURLToPath(new URL("./host.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("../../tests/local-agents/native-fixture.mjs", import.meta.url));
async function run(engine, scenario = "normal", cancel = false) {
  const child = spawn(process.execPath, [host], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, DSSH_NATIVE_FIXTURE_CASE: scenario } });
  const events = [];
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const write = (data) => child.stdin.write(JSON.stringify(data) + "\n");
  const timer = setTimeout(() => child.kill(), 10000);
  readLines(child.stdout, (line) => {
    const event = JSON.parse(line); events.push(event);
    if (event.type !== "request") return;
    if (cancel) { write({ type: "cancel" }); return; }
    write({ type: "answer", id: event.id, result: event.kind === "nativeTool" ? { approved: scenario === "approve", callId: "owned-native-approval" } : event.kind === "question" ? { text: "custom answer" } : { result: "fixture servers", isError: false } });
  }, assert.fail);
  write({ type: "start", engine, executable: process.execPath, cliPath: fixture, launchArgs: [fixture], electronNode: scenario === "desktop", cwd: process.cwd(), profile: "sdk", model: "", sessionId: engine === "codex" ? "native-thread-owned" : "native-session-owned", message: "fixture request", tools: [{ name: "list_servers", description: "fixture servers", inputSchema: { type: "object" } }, { name: "dssh_native_approval", inputSchema: { type: "object", additionalProperties: true } }] });
  const [code] = await once(child, "exit");
  clearTimeout(timer);
  assert.equal(stderr, "");
  return { events, code };
}
for (const engine of ["codex", "dsh"]) {
  test(`${engine} adapter restores the exact session, bridges tools, rejects native execution and accepts custom answers`, async () => {
    const { events, code } = await run(engine);
    assert.equal(code, 0, JSON.stringify(events));
    assert.equal(events.at(-1).type, "done");
    assert.ok(events.some((e) => e.kind === "nativeTool"));
    assert.ok(events.some((e) => e.kind === "question"));
    assert.ok(events.some((e) => e.kind === "tool" && e.name === "list_servers"));
    assert.equal(events.filter((e) => e.type === "session")[0].id, engine === "codex" ? "native-thread-owned" : "native-session-owned");
    const text = events.filter((e) => e.type === "text");
    assert.equal(text.at(-1).text, "连接完成");
    assert.equal(new Set(text.map((e) => e.id)).size, 1);
    assert.ok(!JSON.stringify(events).includes("hidden reasoning"));
  });
  test(`${engine} native failure cannot become a successful task and secrets stay hidden`, async () => {
    const { events, code } = await run(engine, "failure");
    assert.equal(code, 1);
    assert.equal(events.at(-1).type, "error");
    assert.match(events.at(-1).message, /fixture (failure|auth error)/);
    assert.ok(!events.some((e) => e.type === "done"));
    assert.ok(!JSON.stringify(events).includes("fictional-secret"));
  });
  test(`${engine} cancellation while awaiting approval revokes pending native calls`, async () => {
    const { events, code } = await run(engine, "normal", true);
    assert.equal(code, 1);
    assert.ok(events.some((e) => e.type === "request"));
    assert.ok(!events.some((e) => e.type === "done"));
    assert.ok(!events.some((e) => e.type === "nativeResult" && !e.isError));
  });
}
test("Codex refuses to send a model request when the host approval hook is untrusted", async () => {
  const { events, code } = await run("codex", "untrusted");
  assert.equal(code, 1);
  assert.match(events.at(-1).message, /批准策略/);
  assert.ok(!events.some((e) => e.type === "accepted"));
});

test("Codex accepted hooks return a nonblocking result and only actual completion finishes the tool", async () => {
  const { events, code } = await run("codex", "approve");
  assert.equal(code, 0);
  const result = events.find((e) => e.type === "nativeResult");
  assert.equal(result?.callId, "owned-native-approval");
  assert.equal(result?.isError, false);
});

test("a completed Codex turn with no reply cannot claim a successful answer", async () => {
  const { events, code } = await run("codex", "empty");
  assert.equal(code, 1);
  assert.match(events.at(-1).message, /未返回答复/);
  assert.ok(!events.some((e) => e.type === "done"));
});

test("DSH Desktop runtime receives Electron Node mode through the helper", async () => {
  const { events, code } = await run("dsh", "desktop");
  assert.equal(code, 0, JSON.stringify(events));
  assert.equal(events.at(-1).type, "done");
});
