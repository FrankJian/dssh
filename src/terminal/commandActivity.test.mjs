import assert from "node:assert/strict";
import { test } from "node:test";
import { TerminalCommandActivityTracker } from "./commandActivity.ts";

test("CMD returns to idle after changing drives and directories", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeOutput("C:\\Users\\demo>");
  assert.equal(tracker.observeInput("d:\r"), "running");
  assert.equal(tracker.observeOutput("d:\r\n\r\nD:\\work\\"), null);
  assert.equal(tracker.observeOutput("dssh>"), "idle");
  assert.equal(tracker.observeInput("cd \\项目 A\r"), "running");
  assert.equal(tracker.observeOutput("cd \\项目 A\r\n\r\nD:\\项目 A>"), "idle");
  assert.equal(tracker.observeInput("cd \\\r"), "running");
  assert.equal(tracker.observeOutput("cd \\\r\n\r\nD:\\>"), "idle");
  assert.equal(tracker.observeInput("build\r"), "running");
  assert.equal(tracker.observeOutput("build\r\nprogress>"), null);
  assert.equal(tracker.observeOutput("\r\nD:\\>"), "idle");
});

test("OSC 133 command markers track command completion", () => {
  const tracker = new TerminalCommandActivityTracker();
  assert.equal(tracker.observeOutput("\x1b]133;C\x07"), "running");
  assert.equal(tracker.observeOutput("working\r\n\x1b]133;D;0\x1b\\"), "idle");
});

test("split OSC 133 markers are recognised without leaking into the prompt fallback", () => {
  const tracker = new TerminalCommandActivityTracker();
  assert.equal(tracker.observeOutput("\x1b]133;"), null);
  assert.equal(tracker.observeOutput("C\x1b\\"), "running");
  assert.equal(tracker.observeOutput("\r\nuser@host:~$ "), "idle");
});

test("ordinary shells use command submission and prompt fallback", () => {
  const tracker = new TerminalCommandActivityTracker();
  assert.equal(tracker.observeInput("sleep 10\r"), "running");
  assert.equal(tracker.observeOutput("done\r\nuser@host:~$ "), "idle");
});

test("split CSI sequences after a prompt do not keep a finished command running", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeOutput("user@host:~$ ");
  assert.equal(tracker.observeInput("sleep 1\r"), "running");
  tracker.observeOutput("sleep 1\r\n");
  tracker.observeOutput("\x1b[?2004");
  assert.equal(tracker.observeOutput("huser@host:~$ "), "idle");
});

test("a custom prompt is recognised when it returns", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeOutput("[myhost] » ");
  tracker.observeInput("l");
  assert.equal(tracker.observeInput("s\r"), "running");
  tracker.observeOutput("ls\r\nfile\r\n");
  assert.equal(tracker.observeOutput("[myhost] » "), "idle");
});

test("a silent command stays active after its echoed input until the prompt returns", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeOutput("user@host:~$ ");
  assert.equal(tracker.observeInput("sleep 30\r"), "running");
  assert.equal(tracker.observeOutput("sleep 30\r\n"), null);
  assert.equal(tracker.observeOutput("\x1b[?2004h"), null);
  assert.equal(tracker.observeOutput("user@host:~$ "), "idle");
});

test("an interactive child shell does not keep the tab marked as running", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeOutput("user@host:~$ ");

  assert.equal(tracker.observeInput("bash -l\r"), null);
  // The parent shell can emit this after receiving Enter. It describes the
  // child-shell launch, not a blocking command that should animate the tab.
  assert.equal(tracker.observeOutput("\x1b]133;C\x07"), null);

  assert.equal(tracker.observeInput("sleep 30\r"), "running");
  assert.equal(tracker.observeOutput("done\r\nuser@host:~$ "), "idle");
});

test("sudo su login shell stays idle through the parent command marker", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeOutput("[user@host ~]$ ");

  assert.equal(tracker.observeInput("sudo su -\r"), null);
  assert.equal(tracker.observeOutput("\x1b]133;C\x07"), null);
  assert.equal(tracker.observeOutput("\r\n[root@host ~]# "), null);

  assert.equal(tracker.observeInput("sleep 30\r"), "running");
  assert.equal(tracker.observeOutput("\r\n[root@host ~]# "), "idle");
});

test("other user-switching interactive shells stay idle", () => {
  for (const command of ["su -", "su - deploy", "sudo -i", "sudo -s", "sudo -u deploy su -", "sudo -u deploy bash -l"]) {
    const tracker = new TerminalCommandActivityTracker();
    assert.equal(tracker.observeInput(`${command}\r`), null, command);
  }
});

test("sudo and su commands that execute work still show activity", () => {
  for (const command of ["sudo su -c 'sleep 30'", "su -c 'sleep 30'", "sudo bash deploy.sh", "sudo -i sleep 30", "sudo sleep 30"]) {
    const tracker = new TerminalCommandActivityTracker();
    assert.equal(tracker.observeInput(`${command}\r`), "running", command);
  }
});

test("shell commands that run a script or -c command remain blocking", () => {
  const tracker = new TerminalCommandActivityTracker();
  assert.equal(tracker.observeInput("bash deploy.sh\r"), "running");
  assert.equal(tracker.observeOutput("done\r\nuser@host:~$ "), "idle");

  assert.equal(tracker.observeInput("bash -c 'sleep 30'\r"), "running");
});

test("Ctrl+C clears an active command immediately", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeInput("top\r");
  assert.equal(tracker.observeInput("\x03"), "idle");
});

test("empty submissions and erased input at a prompt stay idle", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeOutput("user@host:~$ ");
  for (const input of ["\r", "\n", "\r\n", "   \r", "x\x7f\r"]) {
    assert.equal(tracker.observeInput(input), null);
    tracker.observeOutput("\r\nuser@host:~$ ");
  }
  assert.equal(tracker.observeInput("sleep 30\r"), "running");
});

test("Enter in a running program does not claim the command finished", () => {
  const tracker = new TerminalCommandActivityTracker();
  assert.equal(tracker.observeInput("read answer\r"), "running");
  assert.equal(tracker.observeInput("\r"), null);
  assert.equal(tracker.observeOutput("\r\nuser@host:~$ "), "idle");
});

test("shell integration takes priority over prompt-like command output", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeOutput("\x1b]133;A\x07user@host:~$ \x1b]133;B\x07");
  assert.equal(tracker.observeInput("deploy\r"), "running");
  assert.equal(tracker.observeOutput("\x1b]133;C\x07\r\nprogress 50%"), null);
  assert.equal(tracker.observeOutput("\r\nuser@host:~$ "), null);
  assert.equal(tracker.observeOutput("\x1b]133;D;0\x07"), "idle");
});

test("restoring an integrated shell honours command markers rather than output suffixes", () => {
  const running = new TerminalCommandActivityTracker();
  assert.equal(running.restoreFromOutput("\x1b]133;A\x07host$ \x1b]133;B\x07\x1b]133;C\x07\r\nprogress 50%"), "running");
  const idle = new TerminalCommandActivityTracker();
  assert.equal(idle.restoreFromOutput("\x1b]133;D;0\x07\x1b]133;A\x07custom » \x1b]133;B\x07"), "idle");
});

test("a nested shell without integration can fall back after an integrated parent", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeOutput("\x1b]133;A\x07user@host:~$ \x1b]133;B\x07");
  assert.equal(tracker.observeInput("bash\r"), null);
  assert.equal(tracker.observeOutput("\x1b]133;C\x07\r\nchild@host:~$ "), null);
  assert.equal(tracker.observeInput("sleep 30\r"), "running");
  assert.equal(tracker.observeOutput("\r\nchild@host:~$ "), "idle");
});

test("window handoff preserves known activity for custom prompts without overriding newer OSC completion", () => {
  const idle = new TerminalCommandActivityTracker();
  assert.equal(idle.restoreFromOutput("➜  ~ ", "idle"), "idle");
  const busy = new TerminalCommandActivityTracker();
  assert.equal(busy.restoreFromOutput("a progress display", "running"), "running");
  const completed = new TerminalCommandActivityTracker();
  assert.equal(completed.restoreFromOutput("\x1b]133;D;0\x07\x1b]133;A\x07➜  ~ ", "running"), "idle");
  const legacy = new TerminalCommandActivityTracker();
  assert.equal(legacy.restoreFromOutput("unknown screen"), "running");
});

test("large Unicode log lines retain the custom prompt completion fallback", () => {
  const tracker = new TerminalCommandActivityTracker();
  const prompt = "operator 🌊 » ";
  tracker.observeOutput(prompt);
  assert.equal(tracker.observeInput("long-task\r"), "running");
  assert.equal(tracker.observeOutput("日志😀".repeat(100_000) + "\r\n" + prompt), "idle");
});

test("a flood of tabs cannot grow the prompt tracker without a bound", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeOutput("\t".repeat(100_000));
  // This is a retained-memory invariant, not just the returned activity.
  assert.ok(tracker.currentLine.length <= 240);
  assert.equal(tracker.observeInput("work\r"), "running");
  assert.equal(tracker.observeOutput("\r\nhost$ "), "idle");
});

test("control sequences and Unicode retain the same final activity across packet boundaries", () => {
  const transcript = "\x1b]133;C\x07\r\n日志😀\x1b[31mred\x1b[0m\r\n\x1b]133;D;0\x1b\\\x1b]133;A\x07host$ ";
  for (let split = 0; split <= transcript.length; split++) {
    const tracker = new TerminalCommandActivityTracker();
    tracker.observeOutput(transcript.slice(0, split));
    tracker.observeOutput(transcript.slice(split));
    assert.equal(tracker.restoreFromOutput(""), "idle");
  }
});

test("mixed paste and supplementary Han backspace keep shell detection intact", () => {
  const tracker = new TerminalCommandActivityTracker();
  tracker.observeInput("bash𠀀");
  assert.equal(tracker.observeInput("\x7f\r"), null);
  tracker.observeInput("中文".repeat(50000));
  assert.equal(tracker.observeInput("\r"), "running");
});
