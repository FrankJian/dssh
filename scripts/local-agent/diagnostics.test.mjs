import assert from "node:assert/strict";
import { test } from "node:test";
import { safeArguments, safeDiagnostic } from "./diagnostics.mjs";
import { policyTrust, CODEX_HOOK, CODEX_POLICY_TOML } from "./codex-policy.mjs";

test("diagnostics redact credentials before truncation and recursive permission arguments", () => {
  const values = ["sk-test_fictional_value_1234", "eyJfictional.payload.signature", "fictional-bearer-value"];
  const input = `API_KEY=${values[0]} Authorization: Bearer ${values[2]} ${values[1]}\n-----BEGIN PRIVATE KEY-----\nfictional-pem\n-----END PRIVATE KEY-----`;
  const output = safeDiagnostic(input);
  for (const value of [...values, "fictional-pem"]) assert.ok(!output.includes(value));
  assert.equal(safeDiagnostic("x".repeat(10000)).length, 4096);
  assert.equal(safeArguments("x".repeat(5000) + "; final command").endsWith("; final command"), true);
  assert.deepEqual(safeArguments({ headers: { Authorization: "fictional", "x-api-key": "fictional" }, nested: [{ password: "fictional" }], command: "pwd" }), {
    headers: { Authorization: "[已脱敏]", "x-api-key": "[已脱敏]" }, nested: [{ password: "[已脱敏]" }], command: "pwd",
  });
});

test("Codex only trusts the host's exact session policy and fails closed when skipped", () => {
  const key = "/<session-flags>/config.toml:pre_tool_use:0:0";
  const hook = { key, eventName: "preToolUse", source: "sessionFlags", handlerType: "mcpTool", server: "duo_ssh", tool: "dssh_native_approval", matcher: ".*", enabled: true, currentHash: "sha256:" + "a".repeat(64), trustStatus: "untrusted" };
  const list = { data: [{ hooks: [hook] }] };
  assert.equal(policyTrust(list)[key].trusted_hash, hook.currentHash);
  assert.throws(() => policyTrust(list, true), /批准策略/);
  assert.throws(() => policyTrust({ data: [{ hooks: [{ ...hook, source: "project" }] }] }), /批准策略/);
  hook.trustStatus = "trusted";
  assert.ok(policyTrust(list, true));
  assert.equal(CODEX_HOOK[0].hooks[0].onFailure, "block");
  assert.ok(CODEX_POLICY_TOML.includes('${tool_input}'));
});
