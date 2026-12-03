import test from "node:test";
import assert from "node:assert/strict";
import { CommandError } from "../services/tauri.ts";
import { fileFailure, isFileCancellation } from "./fileFailure.ts";

test("unknown errors expose only the reviewed fallback and code", () => {
  assert.deepEqual(fileFailure(new Error("fixture-secret"), "操作未完成，请重试。", "file_action_failed"), { summary: "操作未完成，请重试。", code: "file_action_failed" });
});

test("transport failures retain a useful reviewed classification", () => {
  const failure = fileFailure(new CommandError("fixture-secret", "ssh_transport_reconnecting"), "fallback", "file_transfer_failed");
  assert.equal(failure.code, "ssh_transport_reconnecting");
  assert.match(failure.summary, /正在恢复/);
  assert.doesNotMatch(failure.summary, /fixture-secret/);
});

test("cancellation uses error codes before legacy text", () => {
  assert.equal(isFileCancellation(new CommandError("anything", "sftp_cancelled")), true);
  assert.equal(isFileCancellation(new Error("传输已取消。")), true);
  assert.equal(isFileCancellation(new CommandError("传输已取消。", "sftp_copy_cleanup")), false);
  assert.equal(isFileCancellation(new Error("other failure")), false);
});

test("copy cleanup failure retains the partial-file warning", () => {
  const failure = fileFailure(new CommandError("fixture-secret", "sftp_copy_cleanup"), "fallback", "file_transfer_failed");
  assert.match(failure.summary, /部分文件/);
  assert.equal(failure.code, "sftp_copy_cleanup");
});
