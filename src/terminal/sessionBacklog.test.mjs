import test from "node:test";
import assert from "node:assert/strict";
import { appendToBacklog, createBacklog, readBacklog } from "./sessionBacklog.ts";
import { RETAINED_OUTPUT_CHARS as limit } from "../settings/settings.ts";

test("reading history does not change eviction granularity", () => {
  const backlog = createBacklog();
  const chunk = "中😀\x1b[31m".repeat(200);
  for (let index = 0; index < 500; index++) {
    appendToBacklog(backlog, chunk);
    assert.equal(readBacklog(backlog), chunk.repeat(backlog.length / chunk.length));
    assert.ok(backlog.length < limit + chunk.length);
  }
});

test("small chunks compact without losing order or retaining evicted strings", () => {
  const backlog = createBacklog();
  for (let index = 0; index < limit * 3; index++) appendToBacklog(backlog, String(index % 10));
  assert.equal(backlog.length, limit);
  assert.equal(readBacklog(backlog), "0123456789".repeat(limit / 10));
  assert.ok(backlog.chunks.length < 2048);
  assert.ok(backlog.chunks.slice(0, backlog.head).every((chunk) => chunk === ""));
});

test("empty writes and oversized chunks preserve whole input", () => {
  const initial = "x".repeat(limit + 1);
  const backlog = createBacklog(initial);
  appendToBacklog(backlog, "");
  assert.equal(readBacklog(backlog), initial);
  appendToBacklog(backlog, "z".repeat(limit));
  assert.equal(readBacklog(backlog), "z".repeat(limit));
});

test("packed history evicts exactly the same mixed fragments independently per session", () => {
  const sessions = Array.from({ length: 4 }, () => ({ backlog: createBacklog(), raw: [], length: 0, head: 0 }));
  for (let i = 0; i < 80000; i++) {
    const session = sessions[i % sessions.length];
    const chunk = i % 1201 === 0 ? "Z".repeat(4096) : i % 11 === 0 ? "😀\x1b[31m" : "中".repeat(1 + i % 71);
    appendToBacklog(session.backlog, chunk);
    session.raw.push(chunk);
    session.length += chunk.length;
    while (session.length - session.raw[session.head].length >= limit) {
      session.length -= session.raw[session.head++].length;
    }
    if (i % 997 === 0 || i >= 79996) {
      assert.equal(session.backlog.length, session.length);
      assert.equal(readBacklog(session.backlog), session.raw.slice(session.head).join(""));
    }
  }
});
