// Native protocol fixture: no model/network, credentials or shell execution.
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { RpcPeer } from "../../scripts/local-agent/protocol.mjs";
import { bridgeRequest } from "../../scripts/local-agent/bridge.mjs";
import { apply } from "../../scripts/local-agent/dsh-plugin.mjs";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const reply = (id, result) => send({ id, result });
const notify = (method, params) => send({ method, params });
const waiting = new Map();
let serial = 100;
const reverse = (method, params) => new Promise((resolve) => { const id = ++serial; waiting.set(id, resolve); send({ id, method, params }); });
const isCodex = process.argv.includes("app-server");
const scenario = process.env.DSSH_NATIVE_FIXTURE_CASE ?? "normal";
if (scenario === "desktop") assert.equal(process.env.ELECTRON_RUN_AS_NODE, "1");
let config;
let endpoint;
let mcp;
let tools;
const listeners = new Map();
const registered = new Map();
let guard;
if (!isCodex) {
  await apply({
    tools: { guard: (fn) => { guard = fn; }, register: (tool) => registered.set(tool.name, tool) },
    on: (name, fn) => listeners.set(name, fn),
    get: () => ({ currentSelection: () => ({ provider: "fixture", model: "fixture-model" }) }),
  });
}
const policy = (trusted) => ({ data: [{ hooks: [{
  key: "/<session-flags>/config.toml:pre_tool_use:0:0", eventName: "preToolUse", source: "sessionFlags", handlerType: "mcpTool", server: "duo_ssh", tool: "dssh_native_approval", matcher: ".*", enabled: true, currentHash: "sha256:" + "a".repeat(64), trustStatus: trusted ? "trusted" : "untrusted",
}] }] });
async function codexTurn() {
  if (scenario === "empty") { notify("turn/completed", { turn: { status: "completed" } }); return; }
  const bridgeConfig = config.config.mcp_servers.duo_ssh;
  endpoint = JSON.parse(bridgeConfig.env.DSSH_AGENT_BRIDGE);
  await assert.rejects(bridgeRequest({ ...endpoint, token: "invalid-capability" }, { kind: "definitions" }));
  const child = spawn(bridgeConfig.command, bridgeConfig.args, { env: { ...process.env, ...bridgeConfig.env }, stdio: ["pipe", "pipe", "ignore"] });
  mcp = child;
  const peer = new RpcPeer(child, () => {}, async () => { throw Error("unexpected"); });
  await peer.request("initialize", { protocolVersion: "2024-11-05" });
  tools = (await peer.request("tools/list", {})).tools;
  assert.equal(tools[0].name, "list_servers");
  const result = await peer.request("tools/call", { name: "list_servers", arguments: {} });
  assert.equal(result.content[0].text, "fixture servers");
  const policyResult = await peer.request("tools/call", { name: "dssh_native_approval", arguments: { tool_name: "Bash", tool_input: { command: "fixture no-op" }, tool_use_id: "native-tool-owned" } });
  if (scenario === "approve") {
    assert.deepEqual(JSON.parse(policyResult.content[0].text), {});
    notify("item/completed", { item: { id: "native-tool-owned", type: "commandExecution", status: "completed" } });
  } else assert.equal(JSON.parse(policyResult.content[0].text).hookSpecificOutput.permissionDecision, "deny");
  const answer = await reverse("tool/requestUserInput", { questions: [{ id: "q1", question: "Fixture question", options: [] }] });
  assert.equal(answer.answers.q1.answers[0], "custom answer");
  notify("item/agentMessage/delta", { itemId: "owned-message", delta: "连接" });
  notify("item/agentMessage/delta", { itemId: "owned-message", delta: "完成" });
  notify("item/completed", { item: { id: "owned-message", type: "agentMessage", text: "连接完成", phase: "final_answer" } });
  notify("turn/completed", { turn: { status: scenario === "failure" ? "failed" : "completed", error: { message: "fixture failure api_key=fictional-secret" } } });
  child.kill();
}
async function dshTurn(id) {
  notify("session.status", { sessionId: id, status: "running" });
  if (scenario === "failure") {
    notify("session.event", { sessionId: id, event: { type: "turn/end", data: { reason: { kind: "error", error: { message: "fixture auth error api_key=fictional-secret" } } } } });
  } else {
    const exec = { token: {}, name: "shell", arguments: { command: "fixture no-op" }, signal: new AbortController().signal };
    assert.match(guard(exec), /批准/);
    const verdict = await listeners.get("tools/pre-execute")(exec);
    assert.equal(verdict.kind, "deny");
    assert.match(guard(exec), /批准/);
    const question = await reverse("user-question/ask", { questions: [{ id: "q1", question: "Fixture question", options: [] }] });
    assert.deepEqual(question.answers, [{ id: "q1", selected: [], custom: "custom answer" }]);
    const appTool = registered.get("duo_ssh_list_servers");
    assert.equal(await appTool.execute({}), "fixture servers");
    const frame = (frame) => listeners.get("agent/assistant-stream")({ agent: { session: { id } }, frame });
    frame({ type: "start", attemptId: "a1", turn: 1, step: 1, revision: 1 });
    frame({ type: "chunk", attemptId: "a1", revision: 2, chunk: { type: "text-delta", text: "连接" } });
    await new Promise((resolve) => setTimeout(resolve, 90));
    frame({ type: "chunk", attemptId: "a1", revision: 3, chunk: { type: "text-delta", text: "完成" } });
    notify("session.event", { sessionId: id, event: { type: "assistant/message", data: { turn: 1, step: 1, message: { content: [{ type: "thinking", text: "hidden reasoning" }, { type: "text", text: "连接完成" }] } } } });
    notify("session.event", { sessionId: id, event: { type: "turn/end", data: { reason: { kind: "completed" } } } });
  }
  notify("session.status", { sessionId: id, status: "idle" });
}
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (!message.method) { waiting.get(message.id)?.(message.result); waiting.delete(message.id); continue; }
  const { id, method, params } = message;
  if (id === undefined) continue;
  if (method === "initialize") reply(id, {});
  else if (method === "hooks/list") reply(id, policy(Boolean(params.threadId) && scenario !== "untrusted"));
  else if (method === "thread/start" || method === "thread/resume") {
    if (method === "thread/resume") assert.equal(params.threadId, "native-thread-owned");
    assert.equal(params.config.hooks.state["/<session-flags>/config.toml:pre_tool_use:0:0"].trusted_hash, "sha256:" + "a".repeat(64));
    assert.equal(params.sandbox, "workspace-write");
    config = params; reply(id, { thread: { id: "native-thread-owned" } });
  } else if (method === "turn/start") { reply(id, { turn: { id: "turn-owned" } }); void codexTurn().catch((e) => { console.error(e.message); process.exit(1); }); }
  else if (method === "session/resume") { assert.equal(params.sessionId, "native-session-owned"); reply(id, {}); }
  else if (method === "session/prompt") { reply(id, {}); void dshTurn(params.sessionId).catch((e) => { console.error(e.message); process.exit(1); }); }
  else if (method === "shutdown") { reply(id, {}); break; }
  else if (method === "turn/interrupt") reply(id, {});
  else { send({ id, error: { code: -32601, message: "unknown fixture method" } }); }
}
mcp?.kill();
