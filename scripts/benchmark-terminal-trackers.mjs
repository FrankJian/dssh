// Run: node --experimental-strip-types scripts/benchmark-terminal-trackers.mjs
// Optional comparison: append --baseline <git-ref> (record the ref with results).
// Measures the tracker alone, not xterm, IPC, React rendering or input latency.
import { execFileSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { performance } from "node:perf_hooks";
import { TerminalCommandActivityTracker } from "../src/terminal/commandActivity.ts";
import { TerminalTargetTracker } from "../src/terminal/terminalTarget.ts";
import { CommandOutputTracker } from "../src/terminal/commandOutput.ts";

const implementations = [];
const refIndex = process.argv.indexOf("--baseline");
if (refIndex !== -1) {
  const ref = process.argv[refIndex + 1];
  if (!ref || ref.startsWith("-")) throw new Error("Pass a git ref after --baseline");
  const trackers = {};
  const modules = [["commandActivity", "TerminalCommandActivityTracker"], ["terminalTarget", "TerminalTargetTracker"]];
  // The original documented baseline predates command output recording.
  if (execFileSync("git", ["ls-tree", "--name-only", ref, "src/terminal/commandOutput.ts"]).length) {
    modules.push(["commandOutput", "CommandOutputTracker"]);
  }
  for (const [file, name] of modules) {
    const source = execFileSync("git", ["show", `${ref}:src/terminal/${file}.ts`], { encoding:"utf8" });
    let code = stripTypeScriptTypes(source);
    if (code.includes("./terminalText.ts")) {
      const helper = execFileSync("git", ["show", `${ref}:src/terminal/terminalText.ts`], { encoding: "utf8" });
      code = code.replace("./terminalText.ts", `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(helper)).toString("base64")}`);
    }
    const baseline = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
    trackers[name] = baseline[name];
  }
  implementations.push([ref, trackers]);
}
implementations.push(["current", { TerminalCommandActivityTracker, TerminalTargetTracker, CommandOutputTracker }]);
for (const [implementation, trackers] of implementations) {
  const { CommandOutputTracker: Output, ...observers } = trackers;
  for (const [trackerName, Tracker] of Object.entries(observers)) {
    for (const [scenario, data] of [["long lines", "x".repeat(16384)], ["short lines", ("x".repeat(79)+"\n").repeat(204)]]) {
      const repetitions = Math.floor(50_000_000 / data.length);
      const tracker = new Tracker();
      const start = performance.now();
      for (let index = 0; index < repetitions; index++) tracker.observeOutput(data);
      console.log(JSON.stringify({ implementation, trackerName, scenario, bytes:repetitions * data.length,
        ms:Math.round((performance.now()-start)*100)/100 }));
    }
  }

  const osc = code => `\x1b]133;${code}\x07`;
  const line = "\x1b[32m" + "中文English 123 ".repeat(6) + "\x1b[0m\r\n";
  const logs = line.repeat(1200);
  const paste = "中文English".repeat(15000);
  for (const scenario of ["colored capture", "mixed paste"]) {
    if (!Output && scenario === "colored capture") continue;
    const samples = [];
    for (let i = 0; i < 7; i++) {
      const output = scenario === "colored capture" ? new Output("demo") : null;
      const activity = new observers.TerminalCommandActivityTracker();
      output?.output(osc("A") + "$ " + osc("B") + "demo");
      output?.input("\r");
      output?.output(osc("C"));
      const start = performance.now();
      if (scenario === "mixed paste") activity.observeInput(paste);
      else output.output(logs);
      samples.push(performance.now() - start);
      if (scenario === "colored capture") {
        output.output(osc("D;0"));
        if (output.snapshot()[0]?.output !== ("中文English 123 ".repeat(6) + "\n").repeat(1200)) {
          throw new Error("Unexpected capture");
        }
      }
    }
    console.log(JSON.stringify({ implementation, scenario, medianMs: samples.sort((a, b) => a - b)[3] }));
  }
}
