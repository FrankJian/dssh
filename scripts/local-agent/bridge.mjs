import { connect } from "node:net";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";

const LIMIT = 1024 * 1024;

export function bridgeRequest(endpoint, request) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port: endpoint.port });
    let pending = "";
    const decoder = new StringDecoder("utf8");
    socket.setTimeout(30 * 60 * 1000, () => socket.destroy(new Error("操作等待已超时")));
    socket.on("connect", () => socket.write(JSON.stringify({ token: endpoint.token, ...request }) + "\n"));
    socket.on("data", (chunk) => {
      pending += decoder.write(chunk);
      if (Buffer.byteLength(pending) > LIMIT) return socket.destroy(new Error("工具响应超过限制"));
      const newline = pending.indexOf("\n");
      if (newline >= 0) {
        try { resolve(JSON.parse(pending.slice(0, newline))); }
        catch { reject(new Error("工具响应格式无效")); }
        socket.end();
      }
    });
    socket.on("error", reject);
    socket.on("end", () => { if (!pending.includes("\n")) reject(new Error("工具连接已关闭")); });
  });
}

export async function serveMcp(endpoint) {
  const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (Buffer.byteLength(line) > LIMIT) throw new Error("MCP 请求超过限制");
    let request;
    try { request = JSON.parse(line); } catch { continue; }
    if (request.id === undefined) continue;
    try {
      if (request.method === "initialize") {
        send(request.id, { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "duo-ssh", version: "1.0.0" } });
      } else if (request.method === "tools/list") {
        send(request.id, { tools: (await bridgeRequest(endpoint, { kind: "definitions" })).tools });
      } else if (request.method === "tools/call") {
        const name = request.params?.name;
        const result = await bridgeRequest(endpoint, {
          kind: name === "dssh_native_approval" ? "nativeHook" : "tool",
          name,
          args: request.params?.arguments ?? {},
        });
        send(request.id, name === "dssh_native_approval"
          ? { content: [{ type: "text", text: JSON.stringify(result.approved ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "用户未批准本次操作" } }) }] }
          : { content: [{ type: "text", text: result.result ?? "" }], isError: Boolean(result.isError) });
      } else if (request.method === "ping") send(request.id, {});
      else process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not supported" } }) + "\n");
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: "Duo SSH 工具调用失败或已取消" } }) + "\n");
    }
  }
}
