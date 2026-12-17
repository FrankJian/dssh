import { bridgeRequest } from "./bridge.mjs";

export const name = "duo-ssh-host";
export const inject = ["tools"];

export async function apply(ctx) {
  const endpoint = JSON.parse(process.env.DSSH_AGENT_BRIDGE);
  const approved = new Map();
  const bridgeNames = new Set(["ask_user_question"]);
  ctx.tools.guard((exec) => approved.has(exec.token) ? undefined : "操作尚未获得 Duo SSH 批准");
  ctx.on("tools/pre-execute", async (exec) => {
    if (exec.signal.aborted) return { kind: "cancel" };
    if (bridgeNames.has(exec.name)) { approved.set(exec.token, null); return { kind: "allow" }; }
    const result = await bridgeRequest(endpoint, {
      kind: "nativeTool", name: exec.name, args: exec.arguments, callId: exec.callId,
    }).catch(() => ({ approved: false }));
    if (!result.approved || exec.signal.aborted) return { kind: "deny", reason: "用户未批准本次操作" };
    approved.set(exec.token, result.callId);
    return { kind: "allow" };
  });
  ctx.on("tools/result", (exec, result) => {
    const callId = approved.get(exec.token);
    approved.delete(exec.token);
    if (callId) void bridgeRequest(endpoint, { kind: "nativeFinished", callId, isError: result.isError }).catch(() => {});
  });
  const streams = new Map();
  ctx.on("agent/assistant-stream", ({ agent, frame }) => {
    if (frame.type === "start") {
      streams.set(frame.attemptId, { sessionId: String(agent.session.id), id: `${agent.session.id}:${frame.turn}:${frame.step}`, text: "", revision: frame.revision, pending: false });
      return;
    }
    const stream = streams.get(frame.attemptId);
    if (!stream) return;
    if (frame.type === "chunk" && frame.chunk.type === "text-delta") {
      stream.text += frame.chunk.text;
      stream.revision = frame.revision;
      if (Buffer.byteLength(stream.text) > 768 * 1024) { streams.delete(frame.attemptId); return; }
      if (!stream.pending) {
        stream.pending = true;
        setTimeout(() => {
          stream.pending = false;
          void bridgeRequest(endpoint, { kind: "nativeStream", sessionId: stream.sessionId, id: stream.id, text: stream.text, revision: stream.revision }).catch(() => {});
        }, 60).unref();
      }
    } else if (frame.type === "end") {
      streams.delete(frame.attemptId);
    }
  });
  const { tools } = await bridgeRequest(endpoint, { kind: "definitions" });
  for (const tool of tools.filter((tool) => tool.name !== "dssh_native_approval")) {
    bridgeNames.add("duo_ssh_" + tool.name);
    ctx.tools.register({
      name: "duo_ssh_" + tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      output: { schema: { type: "string" }, render: (_args, value) => [{ type: "text", text: value }] },
      execute: async (args) => {
        const result = await bridgeRequest(endpoint, { kind: "tool", name: tool.name, args });
        if (result.isError) throw new Error(result.result || "Duo SSH 工具执行失败");
        return result.result ?? "";
      },
    });
  }
  await bridgeRequest(endpoint, { kind: "dshReady", selection: ctx.get("agentDefaultModel")?.currentSelection() ?? null });
}
