/** A session-only policy. Never trust or rewrite the user's other hooks. */
export const CODEX_HOOK = [{ matcher: ".*", hooks: [{
  type: "mcp_tool", server: "duo_ssh", tool: "dssh_native_approval",
  input: { tool_name: "${tool_name}", tool_input: "${tool_input}", tool_use_id: "${tool_use_id}" },
  onFailure: "block", timeout: 1800,
}] }];
function toml(value) {
  if (Array.isArray(value)) return "[" + value.map(toml).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.entries(value).map(([key, entry]) => JSON.stringify(key) + "=" + toml(entry)).join(",") + "}";
  return JSON.stringify(value);
}
export const CODEX_POLICY_TOML = toml(CODEX_HOOK);
export function policyTrust(list, requireTrusted = false) {
  const key = "/<session-flags>/config.toml:pre_tool_use:0:0";
  const hook = list?.data?.flatMap((entry) => entry.hooks ?? []).find((hook) =>
    hook.key === key && hook.source === "sessionFlags" && hook.eventName === "preToolUse" &&
    hook.handlerType === "mcpTool" && hook.server === "duo_ssh" && hook.tool === "dssh_native_approval" &&
    hook.matcher === ".*" && hook.enabled && /^sha256:[0-9a-f]{64}$/.test(hook.currentHash));
  if (!hook || (requireTrusted && hook.trustStatus !== "trusted")) {
    throw new Error("Codex 未启用 Duo SSH 的执行前批准策略，请检查版本或管理员 hook 限制");
  }
  return { [key]: { enabled: true, trusted_hash: hook.currentHash } };
}
