import * as headless from "@xterm/headless";
import { AgentAttentionLatch, AgentNoticeParser, agentScreenIdentity, classifyAgentScreen, claudeScreenCompletion, type AgentKind, type AgentPrompt } from "./agentAttention.ts";
import { programStatusReply, type AgentProgramStatus } from "./agentProgramStatus.ts";
const Terminal = headless.Terminal ?? (headless as unknown as { default: typeof headless }).default.Terminal;
const stripControls = (text: string) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, " ");

/** One bounded screen per live PTY. The OSC detector remains usable if the
 * shadow screen falls behind; neither parser can write to the real terminal. */
export class AgentAttentionDetector {
  private readonly screen = new Terminal({ cols: 100, rows: 30, scrollback: 0, allowProposedApi: true });
  private readonly latch = new AgentAttentionLatch();
  private readonly parser: AgentNoticeParser;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private queued = 0;
  private previousEndedLine = false;
  private disposed = false;
  private replay = false;
  private invalid = false;
  private atShellPrompt = false;
  private identityTail = "";
  private agent: AgentKind | null = null;
  private hadScreenPrompt = false;
  private completed = false;
  private lastQueryReply = -Infinity;
  private screenCompletion: string | null = null;
  private screenWasWorking = false;
  private readonly notify: (prompt: AgentPrompt) => void;
  private readonly ended: (clearCompletion?: boolean) => void;
  constructor(notify: (prompt: AgentPrompt) => void, ended: (clearCompletion?: boolean) => void = () => {}, reply: (data: string) => void = () => {}) {
    this.notify = notify;
    this.ended = ended;
    this.parser = new AgentNoticeParser(prompt => {
      if (this.replay) return;
      this.agent = prompt.agent;
      this.atShellPrompt = false;
      if (prompt.kind === "completion") {
        this.screenWasWorking = true;
        if (!this.completed) { this.completed = true; this.latch.end(); this.hadScreenPrompt = false; this.notify(prompt); }
      } else {
        this.completed = false;
        if (this.latch.notice(prompt)) this.notify(prompt);
      }
    }, () => this.agent, () => this.end(), () => this.shellPrompt(), terminator => {
      if (this.replay || this.disposed || Date.now() - this.lastQueryReply < 1000) return;
      this.lastQueryReply = Date.now();
      reply(programStatusReply(terminator));
    }, status => this.programStatus(status));
  }
  private programStatus(status: AgentProgramStatus) {
    if (this.replay || this.disposed) return;
    if (status.state === "clear") { this.agent = null; this.completed = false; this.end(true); return; }
    if (!status.agent) return;
    this.agent = status.agent;
    this.atShellPrompt = false;
    if (status.state === "done") {
      this.screenWasWorking = true;
      if (!this.completed) { this.completed = true; this.latch.end(); this.hadScreenPrompt = false; this.notify({ agent: status.agent, kind: "completion" }); }
    } else if (status.state === "blocked") {
      if (!["permission", "question", "auth"].includes(status.kind ?? "")) return;
      this.completed = false;
      const prompt: AgentPrompt = { agent: status.agent, kind: status.kind === "permission" ? "approval" : "question" };
      if (this.latch.notice(prompt)) this.notify(prompt);
    } else {
      this.completed = false; this.hadScreenPrompt = false; this.end(true);
    }
  }
  private shellPrompt() {
    this.agent = null;
    this.atShellPrompt = true;
    this.identityTail = "";
    this.hadScreenPrompt = false;
    this.screenCompletion = null;
    this.screenWasWorking = false;
    this.end();
  }
  private end(clearCompletion = false) { if (!this.replay) { this.latch.end(); this.ended(clearCompletion); } }
  private candidate(prompt: AgentPrompt) {
    if (!this.replay && !this.completed && this.latch.observe(prompt)) this.notify(prompt);
  }
  resize(cols: number, rows: number) { this.screen.resize(Math.max(2, Math.min(240, cols)), Math.max(2, Math.min(100, rows))); }
  input(data: string) { this.latch.input(data); if (/[\r\n\x03]/.test(data)) this.completed = false; }
  async restore(data: string, waiting: boolean, completed = false) {
    this.previousEndedLine = false;
    this.replay = true;
    if (data) await new Promise<void>(resolve => this.screen.write(data, resolve));
    this.replay = false;
    // A shell boundary forbids recognizing an old CLI header still above the
    // prompt. Only a new header after that boundary may establish identity.
    let afterBoundary: number | undefined;
    for (const match of data.matchAll(/\x1b\]133;A(?:\x07|\x1b\\)/g)) afterBoundary = match.index + match[0].length;
    const screenText = this.text();
    this.agent = afterBoundary === undefined
      ? agentScreenIdentity(screenText) : agentScreenIdentity(stripControls(data.slice(afterBoundary)));
    this.atShellPrompt = afterBoundary !== undefined && this.agent === null;
    this.hadScreenPrompt = !this.atShellPrompt && classifyAgentScreen(screenText, this.agent) !== null;
    this.latch.restore(waiting || this.hadScreenPrompt);
    const baseline = new AgentNoticeParser(prompt => { this.completed = prompt.kind === "completion"; }, () => this.agent, () => {}, () => { this.completed = false; }, () => {}, status => {
      if (status.agent) this.agent = status.agent;
      if (status.agent || status.state === "clear") this.completed = status.state === "done";
    });
    baseline.write(data);
    this.screenCompletion = this.atShellPrompt ? null : claudeScreenCompletion(screenText, this.agent);
    if (this.screenCompletion) this.completed = true;
    if (completed) this.completed = true;
  }
  private text() {
    const buffer = this.screen.buffer.active;
    const lines = [];
    for (let row = 0; row < this.screen.rows; row++) lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
    return lines.join("\n");
  }
  output(data: string) {
    if (this.disposed) return;
    if (!this.invalid && this.queued + data.length > 65536) {
      this.invalid = true;
      if (this.timer) clearTimeout(this.timer);
      this.hadScreenPrompt = false;
      this.end();
    }
    if (this.atShellPrompt) {
      this.identityTail = (this.identityTail + data).slice(-2048);
      const identity = agentScreenIdentity(stripControls(this.identityTail));
      if (identity) { this.agent = identity; this.atShellPrompt = false; this.identityTail = ""; }
    }
    // Independent, bounded control parsing continues even during a screen gap.
    this.parser.write(data);
    if (this.invalid) return;
    // Only skip intermediate scans for ordinary complete ASCII log lines.
    // A split header, cursor movement, Unicode panel or escape must still be
    // inspected before the next write can scroll it out of the viewport.
    const endedLine = data.endsWith("\r\n");
    const plainLines = this.previousEndedLine && endedLine
      && /^(?:[ -~]*\r\n)+$/.test(data) && !/Claude Code|OpenAI Codex|codex>/.test(data);
    this.previousEndedLine = endedLine;
    this.queued += data.length;
    this.screen.write(data, () => {
      this.queued -= data.length;
      if (this.disposed || this.invalid) return;
      // Keep looking for the initial banner before it scrolls away. Once
      // identified, inspect the last screen of a burst. OSC stays synchronous.
      if (this.queued > 0 && (this.agent || plainLines || this.atShellPrompt)) return;
      if (!this.atShellPrompt) this.agent = agentScreenIdentity(this.text()) ?? this.agent;
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        if (this.disposed || this.invalid || this.queued > 0) return;
        const text = this.text();
        if (!this.atShellPrompt && this.agent === "claude" && !this.screenWasWorking && /esc to interrupt/i.test(text.trimEnd().split("\n").slice(-5).join("\n"))) {
          this.screenWasWorking = true;
          this.completed = false;
          this.end(true);
        }
        const completion = this.atShellPrompt ? null : claudeScreenCompletion(text, this.agent);
        if (completion) {
          const fresh = completion !== this.screenCompletion || this.screenWasWorking;
          this.screenCompletion = completion;
          this.screenWasWorking = false;
          if (fresh && !this.completed) {
            this.completed = true; this.latch.end(); this.hadScreenPrompt = false;
            this.notify({ agent: "claude", kind: "completion" });
          }
        }
        const current = this.atShellPrompt ? null : classifyAgentScreen(text, this.agent);
        if (current) { this.hadScreenPrompt = true; this.candidate(current); }
        else if (this.hadScreenPrompt) { this.hadScreenPrompt = false; this.end(); }
      }, 300);
    });
  }
  dispose() { this.disposed = true; if (this.timer) clearTimeout(this.timer); this.screen.dispose(); }
}
