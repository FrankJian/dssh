import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { OFFLINE_TERMINAL_MODES, RESTORE_CURSOR } from "./terminalRecovery.ts";
const { Terminal } = createRequire(import.meta.url)("@xterm/xterm");
const write = (terminal, data) => new Promise((resolve) => terminal.write(data, resolve));

async function cursorVisible(terminal) {
  let response = "";
  const listener = terminal.onData((data) => { response += data; });
  await write(terminal, "\x1b[?25$p");
  listener.dispose();
  return response === "\x1b[?25;1$y";
}

test("reconnect leaves the old TUI, restores cursor and clears stale reporting", async () => {
  const terminal = new Terminal();
  try {
    await write(terminal, "saved prompt\x1b[?1049h\x1b[?25l\x1b[?1003;1004;2004;2026h");
    assert.equal(await cursorVisible(terminal), false);
    await write(terminal, OFFLINE_TERMINAL_MODES);
    assert.equal(await cursorVisible(terminal), true);
    assert.equal(terminal.buffer.active.type, "normal");
    assert.equal(terminal.modes.sendFocusMode, false);
    assert.equal(terminal.modes.bracketedPasteMode, false);
    assert.equal(terminal.modes.synchronizedOutputMode, false);
    assert.equal(terminal.modes.mouseTrackingMode, "none");
    assert.equal(terminal.buffer.active.getLine(0).translateToString(true), "saved prompt");
  } finally { terminal.dispose(); }
});

for (const partial of ["\x1b[", "\x1b]0;unfinished title"]) {
  test(`manual recovery survives a partial ${JSON.stringify(partial)} without leaving the TUI`, async () => {
    const terminal = new Terminal();
    try {
      await write(terminal, "\x1b[?1049hfull screen\x1b[?25l" + partial);
      await write(terminal, RESTORE_CURSOR);
      assert.equal(await cursorVisible(terminal), true);
      assert.equal(terminal.buffer.active.type, "alternate");
      assert.equal(terminal.buffer.active.getLine(0).translateToString(true), "full screen");
    } finally { terminal.dispose(); }
  });
}

test("offline messages ignore old scroll margins, origin and insert modes", async () => {
  const terminal = new Terminal({ cols: 40, rows: 8 });
  try {
    await write(terminal, "old prompt\x1b[2;4r\x1b[?6h\x1b[4h\x1b[?7l");
    await write(terminal, OFFLINE_TERMINAL_MODES + "\r\n正在重新连接…\r\n");
    assert.equal(terminal.modes.insertMode, false);
    assert.equal(terminal.modes.originMode, false);
    assert.equal(terminal.modes.wraparoundMode, true);
    await write(terminal, "\x1b[8;1Hbottom\r\nnext");
    const text = Array.from({ length: 8 }, (_, i) => terminal.buffer.active.getLine(terminal.buffer.active.baseY + i)?.translateToString(true)).join("\n");
    assert.match(text, /bottom\nnext/);
  } finally { terminal.dispose(); }
});

test("connection screen boundary replays consistently and preserves scrollback", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../../src-tauri/src/ssh/session_manager.rs", import.meta.url), "utf8");
  const encoded = source.match(/const TERMINAL_CONNECTION_SCREEN: &str =\s*"([^"]+)"/)[1];
  const boundary = encoded.replace(/\\x([0-9a-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const terminal = new Terminal({ cols: 40, rows: 8, scrollback: 100 });
  const replay = new Terminal({ cols: 40, rows: 8, scrollback: 100 });
  try {
    const before = "history\r\n".repeat(12) + "old prompt";
    await write(terminal, before + "\x1b[?1049hvim\x1b[2;4r\x1b[?6h\x1b[?25l");
    await write(terminal, OFFLINE_TERMINAL_MODES + "\r\n正在重新连接…\r\n");
    const after = boundary + "Last login\r\n[root@host ~]# ";
    await write(terminal, after);
    await write(replay, before + after);
    for (const t of [terminal, replay]) {
      assert.equal(t.buffer.active.type, "normal");
      const b = t.buffer.active;
      assert.equal(b.getLine(b.baseY).translateToString(true), "Last login");
      assert.equal(b.getLine(b.baseY + 1).translateToString(true).trimEnd(), "[root@host ~]#");
      assert.equal(b.getLine(b.baseY + 2).translateToString(true), "");
      assert.equal(b.cursorY, 1);
      assert.match(b.getLine(0).translateToString(true), /history/);
      assert.equal(await cursorVisible(t), true);
    }
  } finally { terminal.dispose(); replay.dispose(); }
});
