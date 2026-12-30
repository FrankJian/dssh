import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { mockWindows, mockIPC } from "@tauri-apps/api/mocks";
import { LazyTerminalView } from "../../src/terminal/LazyTerminalView";
import { hasTerminalInstance, restoreTerminalSnapshot, serializeTerminal } from "../../src/terminal/terminalInstances";
import { lazyFeature } from "../../src/ui/lazyFeature";
import type { TerminalOutputListener } from "../../src/terminal/useTerminalSessions";
import { Button } from "../../src/ui/Button";
import { useAppPalette } from "../../src/theme/useAppPalette";
import "../../src/theme/global.css";
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
mockWindows("main");
mockIPC(command => { throw new Error(`No native calls permitted in startup fixture: ${command}`); });
restoreTerminalSnapshot("startup-fixture", { data: "restored-before-load\r\n", cols: 80, rows: 24 });
let outputListener: TerminalOutputListener | undefined;
function subscribeFixtureOutput(_sessionId: string, listener: TerminalOutputListener) {
  outputListener = listener;
  return () => { if (outputListener === listener) outputListener = undefined; };
}
let attempts = 0;
const Recovery = lazyFeature("测试功能", async () => {
  if (++attempts === 1) throw new TypeError("Synthetic module failure");
  return { default: () => <p>功能重试成功</p> };
});
function Fixture() {
  const { setPaletteColor } = useAppPalette();
  const [opened, setOpened] = useState(false), [failure, setFailure] = useState(false);
  const [ready, setReady] = useState(false), [restored, setRestored] = useState(false), [input, setInput] = useState("");
  const [engineResources, setEngineResources] = useState(0);
  const [gpu, setGpu] = useState(true);
  const [scrollReport, setScrollReport] = useState("");
  useEffect(() => {
    const timer = window.setInterval(() => {
      const slider = document.querySelector<HTMLElement>(".scrollbar.vertical .slider");
      if (slider) {
        const rect = slider.getBoundingClientRect();
        setScrollReport(`滑块位置 ${Math.round(rect.top)}；高度 ${Math.round(rect.height)}`);
      }
      setReady(hasTerminalInstance("startup-fixture"));
      setRestored(serializeTerminal("startup-fixture")?.data.includes("restored-before-load") ?? false);
      setEngineResources(performance.getEntriesByType("resource").filter(entry => /terminalAddons|@xterm|xterm_/.test(entry.name)).length);
    }, 200);
    return () => clearInterval(timer);
  }, []);
  return <main style={{ height: "100vh", display: "flex", flexDirection: "column", padding: 20, gap: 12 }}>
    <nav style={{ display: "flex", flexWrap: "wrap", gap: 12 }}><Button onClick={() => setOpened(true)}>首次打开模拟终端</Button><Button disabled={!ready} onClick={() => void outputListener?.(Array.from({ length: 200 }, (_, index) => `scrollback-line-${index + 1}\r\n`).join(""))}>生成模拟历史输出</Button><Button onClick={() => setFailure(true)}>测试功能导入失败</Button></nav>
    {new URLSearchParams(location.search).has("scroll") ? <nav style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
      <Button onClick={() => {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = "/src/theme/global.css?scroll-regression";
        document.head.appendChild(link);
      }}>在引擎后加载应用样式</Button>
      <Button onClick={() => setGpu(value => !value)}>切换渲染器：{gpu ? "GPU" : "DOM"}</Button>
      <Button onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; }}>切换深浅</Button>
      <Button onClick={() => setPaletteColor("#6b72c4")}>自定义配色</Button>
    </nav> : null}
    <output aria-label="引擎加载状态">引擎资源 {engineResources}；实例 {String(ready)}；快照恢复 {String(restored)}</output>
    {new URLSearchParams(location.search).has("scroll") ? <output aria-label="滚动检查">{scrollReport}</output> : null}
    <output aria-label="终端输入">输入：{input}</output>
    {failure ? <Recovery /> : null}
    {opened ? <section style={{ flex: 1, minHeight: 0 }}><LazyTerminalView sessionId="startup-fixture" isLocalShell autoFocus gpuAcceleration={gpu} onData={data => setInput(value => value + data)} onResize={() => {}} getBacklog={() => ""} subscribeOutput={subscribeFixtureOutput} /></section> : <p>首屏未请求终端引擎。</p>}
  </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
