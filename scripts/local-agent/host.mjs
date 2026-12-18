import { safeDiagnostic, safeArguments, errorCategory } from "./diagnostics.mjs";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { RpcPeer } from "./protocol.mjs";
import { StringDecoder } from "node:string_decoder";
import { serveMcp } from "./bridge.mjs";
import { CODEX_HOOK, CODEX_POLICY_TOML, policyTrust } from "./codex-policy.mjs";

const MAX_FRAME = 1024 * 1024;
const textRevisions = new Map();
const send = (message) => {
  if (message.type === "text" && message.revision !== undefined) {
    if ((textRevisions.get(message.id) ?? -1) >= message.revision) return;
    textRevisions.set(message.id, message.revision);
  }
  process.stdout.write(JSON.stringify(message) + "\n");
};
let sequence = 0;
const waiting = new Map();
const nativeCalls = new Map();
async function nativeApproval(name, args, toolId) {
  const result = await hostRequest("nativeTool", { name, args: safeArguments(args) });
  if (result.approved && toolId && result.callId) {
    const calls = nativeCalls.get(toolId) ?? [];
    calls.push(result.callId);
    nativeCalls.set(toolId, calls);
  }
  return result;
}
function nativeCompleted(toolId, isError) {
  for (const callId of nativeCalls.get(toolId) ?? []) {
    send({ type: "nativeResult", callId, isError, result: isError ? "工具执行失败或被中断" : "工具执行完成" });
  }
  nativeCalls.delete(toolId);
}
const children = new Set();
const abort = new AbortController();
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
let begin;
const configuration = new Promise((resolve) => { begin = resolve; });
input.on("line", (line) => {
  if (Buffer.byteLength(line) > MAX_FRAME) { abort.abort(); return; }
  let message;
  try { message = JSON.parse(line); } catch { abort.abort(); return; }
  if (message.type === "start") begin(message);
  else if (message.type === "answer" && waiting.has(message.id)) {
    waiting.get(message.id)(message.result);
    waiting.delete(message.id);
  } else if (message.type === "cancel") abort.abort();
});
input.on("close", () => abort.abort());
function hostRequest(kind, data) {
  if (kind === "nativeTool") {
    if (Buffer.byteLength(JSON.stringify(data.args ?? {})) > 128 * 1024) return Promise.reject(new Error("工具参数过大，无法完整显示供批准，已阻止本次操作"));
    data = { ...data, args: safeArguments(data.args) };
  }
  if (abort.signal.aborted) return Promise.reject(new Error("已取消"));
  if (waiting.size >= 32) return Promise.reject(new Error("待处理工具请求过多"));
  const id = String(++sequence);
  return new Promise((resolve, reject) => {
    const finish = (result) => { abort.signal.removeEventListener("abort", cancelled); resolve(result); };
    const cancelled = () => { waiting.delete(id); reject(new Error("已取消")); };
    abort.signal.addEventListener("abort", cancelled, { once: true });
    waiting.set(id, finish);
    send({ type: "request", id, kind, ...data });
  });
}

async function bridgeServer(config) {
  const token = randomBytes(32).toString("hex");
  const sockets = new Set();
  let ready;
  const readyPromise = new Promise((resolve) => { ready = resolve; });
  const server = createServer((socket) => {
    if (sockets.size >= 64) { socket.destroy(); return; }
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.setTimeout(30 * 60 * 1000, () => socket.destroy());
    let data = "";
    const decoder = new StringDecoder("utf8");
    socket.on("data", async (chunk) => {
      data += decoder.write(chunk);
      if (Buffer.byteLength(data) > MAX_FRAME) return socket.destroy();
      const end = data.indexOf("\n");
      if (end < 0) return;
      socket.pause();
      try {
        const request = JSON.parse(data.slice(0, end));
        if (request.token !== token || abort.signal.aborted) return socket.destroy();
        let result;
        if (request.kind === "definitions") result = { tools: config.tools };
        else if (request.kind === "nativeStream") {
          if (request.sessionId !== config.activeSessionId) { socket.end('{"ok":true}\n'); return; }
          send({ type: "text", id: request.id, text: request.text, revision: request.revision, final: false });
          result = { ok: true };
        } else if (request.kind === "dshReady") { ready(request.selection); result = { ok: true }; }
        else if (request.kind === "nativeHook") {
          const args = request.args?.input ?? request.args;
          result = await nativeApproval(args?.tool_name ?? "本地工具", args?.tool_input ?? args, args?.tool_use_id);
        } else if (request.kind === "nativeFinished") {
          send({ type: "nativeResult", callId: request.callId, isError: Boolean(request.isError), result: request.isError ? "工具执行失败或被中断" : "工具执行完成" });
          result = { ok: true };
        } else if (["tool", "nativeTool"].includes(request.kind)) {
          result = await hostRequest(request.kind, { name: request.name, args: request.args ?? {} });
        } else return socket.destroy();
        socket.end(JSON.stringify(result) + "\n");
      } catch { socket.destroy(); }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  abort.signal.addEventListener("abort", () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  }, { once: true });
  return { endpoint: { port: server.address().port, token }, ready: readyPromise, close: () => { for (const socket of sockets) socket.destroy(); server.close(); } };
}

function startChild(config, args, extraEnv = {}) {
  const cliArgs = [...(config.launchArgs ?? []), ...args];
  const child = spawn(config.executable, cliArgs, {
    cwd: config.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    env: { ...process.env, ...(config.electronNode ? { ELECTRON_RUN_AS_NODE: "1" } : {}), ...extraEnv },
  });
  child.safeStderr = "";
  let stderrPrefix = "";
  const stderrDecoder = new StringDecoder("utf8");
  child.stderr.on("data", (chunk) => {
    stderrPrefix = (stderrPrefix + stderrDecoder.write(chunk)).slice(0, 4096);
  });
  child.once("exit", () => { child.safeStderr = safeDiagnostic(stderrPrefix); });
  children.add(child);
  child.once("exit", () => children.delete(child));
  return child;
}

async function askQuestions(questions) {
  const answers = {};
  for (const question of questions) {
    const result = await hostRequest("question", {
      question: question.question ?? question.prompt ?? "",
      options: (question.options ?? []).map((option, index) => ({ id: String(index), label: option.label ?? String(option), description: option.description ?? "" })),
      allowMultiple: Boolean(question.multiSelect ?? question.allowMultiple),
    });
    answers[question.id ?? question.question] = result.text;
  }
  return answers;
}

async function runClaude(config, endpoint) {
  const q = query({
    prompt: config.message,
    options: {
      cwd: config.cwd, pathToClaudeCodeExecutable: config.cliPath,
      resume: config.sessionId || undefined, model: config.model || undefined,
      abortController: abort, includePartialMessages: true,
      permissionMode: "default",
      mcpServers: { duo_ssh: { command: process.execPath, args: [fileURLToPath(import.meta.url), "--mcp"], env: { DSSH_AGENT_BRIDGE: JSON.stringify(endpoint) } } },
      hooks: {
        PreToolUse: [{ hooks: [async (event) => {
          if (event.tool_name === "AskUserQuestion") return {};
          // Application tools perform their own target-bound approval in Rust.
          if (event.tool_name?.startsWith("mcp__duo_ssh__")) return {};
          const result = await nativeApproval(event.tool_name, event.tool_input ?? {}, event.tool_use_id);
          return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: result.approved ? "allow" : "deny", permissionDecisionReason: result.approved ? "用户已批准" : "用户已拒绝" } };
        }] }],
        PostToolUse: [{ hooks: [async (event) => { nativeCompleted(event.tool_use_id, false); return {}; }] }],
        PostToolUseFailure: [{ hooks: [async (event) => { nativeCompleted(event.tool_use_id, true); return {}; }] }],
      },
      canUseTool: async (name, args, context) => {
        if (name.startsWith("mcp__duo_ssh__")) return { behavior: "allow", updatedInput: args };
        if (name === "AskUserQuestion") {
          const answers = await askQuestions(args.questions ?? []);
          return { behavior: "allow", updatedInput: { ...args, answers } };
        }
        const result = await nativeApproval(name, args, context.toolUseID);
        return result.approved ? { behavior: "allow", updatedInput: args } : { behavior: "deny", message: "用户已拒绝" };
      },
    },
  });
  let resultSeen = false;
  let streamed = "";
  let messageId = "claude-response";
  let sessionId;
  for await (const event of q) {
    if (event.session_id && event.session_id !== sessionId) {
      sessionId = event.session_id;
      send({ type: "session", id: sessionId });
      send({ type: "accepted" });
    }
    if (event.type === "stream_event" && event.event?.type === "message_start") {
      streamed = "";
      messageId = event.event.message?.id ?? event.uuid ?? "claude-response";
    }
    if (event.type === "stream_event" && event.event?.type === "content_block_delta" && event.event.delta?.type === "text_delta") {
      streamed += event.event.delta.text;
      send({ type: "text", id: messageId, text: streamed, final: false });
    } else if (event.type === "assistant") {
      const text = (event.message?.content ?? []).filter((block) => block.type === "text").map((block) => block.text).join("\n");
      if (text) send({ type: "text", id: event.message?.id ?? messageId, text, final: false });
      streamed = "";
    } else if (event.type === "result") {
      resultSeen = true;
      if (event.is_error) throw new Error((event.errors ?? []).join("\n") || "Claude Code 未完成本次任务");
      send({ type: "final", text: event.result ?? "" });
    }
  }
  if (!resultSeen && !abort.signal.aborted) throw new Error("Claude Code 未返回最终结果");
}

async function runCodex(config, endpoint) {
  const child = startChild(config, ["app-server", "--listen", "stdio://", "-c", "features.hooks=true", "-c", "hooks.PreToolUse=" + CODEX_POLICY_TOML]);
  let finish;
  const completed = new Promise((resolve, reject) => { finish = { resolve, reject }; });
  const messages = new Map();
  let threadId;
  let turnId;
  const rpc = new RpcPeer(child, (method, params) => {
    if (method === "transport/error") return finish.reject(new Error(params.message));
    if (method === "item/agentMessage/delta") {
      const text = (messages.get(params.itemId) ?? "") + params.delta;
      messages.set(params.itemId, text);
      send({ type: "text", id: params.itemId, text, final: false });
    } else if (method === "item/completed" && ["commandExecution", "fileChange", "mcpToolCall"].includes(params.item?.type)) {
      nativeCompleted(params.item.id, ["failed", "declined", "aborted"].includes(params.item.status));
    } else if (method === "item/completed" && params.item?.type === "agentMessage") {
      messages.set(params.item.id, params.item.text ?? "");
      send({ type: "text", id: params.item.id, text: params.item.text ?? "", final: params.item.phase === "final_answer" });
    } else if (method === "turn/completed") {
      if (params.turn?.status === "completed") {
        finish.resolve();
      } else finish.reject(new Error(params.turn?.error?.message ?? "Codex 运行已中断"));
    } else if (method === "error" && !params.willRetry) finish.reject(new Error(params.error?.message ?? "Codex 请求失败"));
  }, async (method, params) => {
    if (method === "tool/requestUserInput") {
      const answers = await askQuestions(params.questions ?? []);
      return { answers: Object.fromEntries(Object.entries(answers).map(([id, text]) => [id, { answers: [text] }])) };
    }
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
      const result = await nativeApproval(method.includes("fileChange") ? "修改文件" : "执行命令", params, params.itemId);
      return { decision: result.approved ? "accept" : "decline" };
    }
    throw new Error("不支持的 Agent 请求，已拒绝");
  });
  completed.catch(() => {});
  await rpc.request("initialize", { clientInfo: { name: "duo_ssh", title: "Duo SSH", version: "1.0.0" }, capabilities: { experimentalApi: true } });
  rpc.send({ jsonrpc: "2.0", method: "initialized", params: {} });
  const discovered = await rpc.request("hooks/list", { cwds: [config.cwd] });
  const trust = policyTrust(discovered);
  const threadConfig = {
    cwd: config.cwd, approvalPolicy: "on-request", approvalsReviewer: "user",
    sandbox: "workspace-write", model: config.model || null,
    config: {
      features: { hooks: true },
      hooks: { PreToolUse: CODEX_HOOK, state: trust },
      mcp_servers: { duo_ssh: {
        command: process.execPath, args: [fileURLToPath(import.meta.url), "--mcp"],
        env: { DSSH_AGENT_BRIDGE: JSON.stringify(endpoint) },
        startup_timeout_sec: 30, tool_timeout_sec: 1800, required: true,
      } },
    },
  };
  const thread = await rpc.request(config.sessionId ? "thread/resume" : "thread/start", {
    ...threadConfig, ...(config.sessionId ? { threadId: config.sessionId, excludeTurns: true } : {}),
  });
  threadId = thread.thread.id;
  policyTrust(await rpc.request("hooks/list", { threadId }), true);
  send({ type: "session", id: threadId });
  const turn = await rpc.request("turn/start", { threadId, input: [{ type: "text", text: config.message, text_elements: [] }] });
  turnId = turn.turn.id;
  send({ type: "accepted" });
  abort.signal.addEventListener("abort", () => {
    void rpc.request("turn/interrupt", { threadId, turnId }, 2500).catch(() => {});
    finish.reject(new Error("已取消"));
  }, { once: true });
  await completed;
  if (![...messages.values()].some((text) => text.trim())) throw new Error("Codex 未返回答复，请检查该引擎的模型配置与认证");
  send({ type: "final", text: "" });
  child.stdin.end();
}

async function runDsh(config, bridge, scratch) {
  const endpoint = bridge.endpoint;
  const plugin = fileURLToPath(new URL("./dsh-plugin.mjs", import.meta.url));
  const patch = join(scratch, "duo-ssh.patch.json");
  await writeFile(patch, JSON.stringify([{ insert: [{ id: "duo-ssh-host", name: plugin, inject: ["tools"] }] }]));
  const child = startChild(config, ["--profile", config.profile || "sdk", "--patch", patch], { DSSH_AGENT_BRIDGE: JSON.stringify(endpoint) });
  let finish;
  let running = false;
  let lastText = "";
  const completed = new Promise((resolve, reject) => { finish = { resolve, reject }; });
  completed.catch(() => {});
  const id = config.sessionId || "session-" + randomUUID();
  config.activeSessionId = id;
  const rpc = new RpcPeer(child, (method, params) => {
    if (method === "transport/error") return finish.reject(new Error(params.message));
    if (params.sessionId !== id) return;
    if (method === "session.status" && params.status === "running") running = true;
    if (method === "session.status" && params.status === "idle" && running) finish.resolve();
    if (method === "session.event" && params.event?.type === "turn/end") {
      const reason = params.event.data?.reason;
      if (reason?.kind === "error") finish.reject(new Error(reason.error?.message ?? "DSH 模型请求失败"));
      else if (reason?.kind && reason.kind !== "completed") finish.reject(new Error("DSH 运行已中断：" + reason.kind));
    }
    if (method === "session.event" && params.event?.type === "assistant/message") {
      const blocks = params.event.data?.message?.content ?? params.event.message?.content ?? [];
      const text = blocks.filter((block) => block.type === "text").map((block) => block.text).join("\n");
      if (text) { lastText = text; send({ type: "text", id: `${id}:${params.event.data.turn}:${params.event.data.step}`, text, revision: Number.MAX_SAFE_INTEGER, final: false }); }
    }
  }, async (method, params) => {
    if (method === "user-question/ask") {
      const answers = await askQuestions(params.questions ?? []);
      return { answers: Object.entries(answers).map(([id, text]) => ({ id, selected: [], custom: text })) };
    }
    if (method === "approval/request") {
      // Calls are already inspected by the session's mandatory tools guard.
      // Additional native escalation still needs its own user decision.
      const result = await hostRequest("nativeTool", { name: params.toolName, args: { reason: params.reason, callId: params.callId } });
      return { outcome: result.approved ? "allowed-once" : "rejected" };
    }
    throw new Error("不支持的 DSH 请求");
  });
  const defaultSelection = await Promise.race([
    bridge.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error("DSH 工作区工具桥接未就绪，请检查 SDK profile 和版本")), 30000).unref()),
    completed.then(() => { throw new Error("DSH 在初始化前退出"); }),
  ]);
  const split = config.model.indexOf("/");
  if (config.model && split < 1) throw new Error("DeepSeek Harness 模型须填写 provider/model");
  const provider = config.model ? config.model.slice(0, split) : defaultSelection?.provider;
  const model = config.model ? config.model.slice(split + 1) : defaultSelection?.model;
  if (!provider || !model) throw new Error("请在 DeepSeek Harness 配置默认模型，或填写 provider/model");
  await rpc.request("initialize", { cwd: config.cwd, provider, model, approvalRequests: true, capabilities: { userQuestions: true } });
  if (config.sessionId) await rpc.request("session/resume", { sessionId: id });
  send({ type: "session", id });
  await rpc.request("session/prompt", { sessionId: id, contentBlocks: [{ type: "text", text: config.message }] });
  send({ type: "accepted" });
  abort.signal.addEventListener("abort", () => {
    void rpc.request("shutdown", {}, 2500).catch(() => {});
    finish.reject(new Error("已取消"));
  }, { once: true });
  await completed;
  if (!lastText.trim()) throw new Error("DSH 未返回最终答复，请检查该 profile 的模型配置与认证");
  send({ type: "final", text: lastText });
  await rpc.request("shutdown", {}, 5000).catch(() => {});
}

async function main() {
  if (process.argv.includes("--mcp")) {
    input.close();
    await serveMcp(JSON.parse(process.env.DSSH_AGENT_BRIDGE));
    return;
  }
  const config = await configuration;
  process.env.PATH = [dirname(process.execPath), dirname(config.executable), process.env.PATH ?? ""].join(delimiter);
  const bridge = await bridgeServer(config);
  const scratch = await mkdtemp(join(tmpdir(), "duo-ssh-agent-"));
  try {
    if (config.engine === "claude") await runClaude(config, bridge.endpoint);
    else if (config.engine === "codex") await runCodex(config, bridge.endpoint);
    else if (config.engine === "dsh") await runDsh(config, bridge, scratch);
    else throw new Error("未知本地 Agent");
  } finally {
    bridge.close();
    for (const child of children) child.kill();
    await rm(scratch, { recursive: true, force: true });
  }
  if (!abort.signal.aborted) send({ type: "done" });
  else process.exitCode = 1;
}
main().catch((error) => {
  if (!abort.signal.aborted) send({ type: "error", category: errorCategory(error.message), message: safeDiagnostic(error.message) });
  process.exitCode = 1;
}).finally(() => { input.close(); });
