import assert from "node:assert/strict";
import { test } from "node:test";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { readLines } from "./framing.mjs";
import { RpcPeer } from "./protocol.mjs";

test("framing preserves UTF-8 split across chunks and caps unterminated output", () => {
  const stream = new PassThrough();
  const frames = [];
  const failures = [];
  readLines(stream, (line) => frames.push(JSON.parse(line)), (error) => failures.push(error));
  const bytes = Buffer.from('{"text":"连接成功"}\n{"id":2}\n');
  for (const byte of bytes) stream.write(Buffer.from([byte]));
  assert.deepEqual(frames, [{ text: "连接成功" }, { id: 2 }]);
  stream.write(Buffer.alloc(1024 * 1024 + 1, 65));
  assert.equal(failures.length, 1);
  stream.write(Buffer.from("\n"));
  assert.equal(frames.length, 2);
});

test("a reverse approval request is answered while an outbound request is pending", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => {};
  const sent = [];
  readLines(child.stdin, (line) => sent.push(JSON.parse(line)), assert.fail);
  const approvals = [];
  const peer = new RpcPeer(child, () => {}, async (method, params) => {
    approvals.push({ method, params });
    return { decision: "decline" };
  });
  const request = peer.request("turn/start", { threadId: "thread-a" });
  child.stdout.write(JSON.stringify({ id: "approval-a", method: "item/commandExecution/requestApproval", params: { command: "mock-operation" } }) + "\n");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(approvals.length, 1);
  assert.deepEqual(sent[1], { jsonrpc: "2.0", id: "approval-a", result: { decision: "decline" } });
  child.stdout.write('{"id":1,"result":{"turn":{"id":"turn-a"}}}\n');
  assert.deepEqual(await request, { turn: { id: "turn-a" } });
});

test("invalid JSON and process exit fail pending requests without claiming success", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => {};
  const events = [];
  const peer = new RpcPeer(child, (method) => events.push(method), async () => ({}));
  const pending = peer.request("initialize", {});
  child.stdout.write("unexpected banner\n");
  await assert.rejects(pending, /JSON/);
  assert.deepEqual(events, ["transport/error"]);
});

test("unknown reverse requests return a protocol error and do not grant execution", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => {};
  const replies = [];
  readLines(child.stdin, (line) => replies.push(JSON.parse(line)), assert.fail);
  new RpcPeer(child, () => {}, async () => { throw new Error("unsupported"); });
  child.stdout.write('{"id":"unknown","method":"unsupported/action","params":{}}\n');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(replies[0].error.code, -32603);
  assert.equal(replies[0].result, undefined);
});

test("closed input rejects pending RPC and emits one failure without an unhandled EPIPE", async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => {};
  const failures = [];
  const peer = new RpcPeer(child, (method) => failures.push(method), async () => ({}));
  const pending = peer.request("session/prompt", {});
  child.stdin.destroy(new Error("EPIPE fixture"));
  await assert.rejects(pending, /EPIPE/);
  child.emit("exit", 1);
  assert.deepEqual(failures, ["transport/error"]);
  await assert.rejects(peer.request("shutdown", {}), /EPIPE/);
});
