import { useState } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { BrowserWorkspace } from "../../src/browser/BrowserWindow";
import { Dialog } from "../../src/ui/Dialog";
import { useTheme } from "../../src/theme/useTheme";
import { useAppPalette } from "../../src/theme/useAppPalette";
import "../../src/theme/global.css";

const query = new URLSearchParams(location.search);
localStorage.setItem("dssh.theme", query.get("theme") ?? "light");
if (query.has("color")) localStorage.setItem("dssh.app.paletteColor", query.get("color")!);
mockWindows("main");
const reads: Record<string, number> = {};
const resizes: Array<{ id: string; visible: boolean }> = [];
const measure = Element.prototype.getBoundingClientRect;
Element.prototype.getBoundingClientRect = function () {
  if (this.matches(".browser-content")) {
    const id = this.closest("[data-browser-id]")?.getAttribute("data-browser-id") ?? "unknown";
    reads[id] = (reads[id] ?? 0) + 1;
  }
  return measure.call(this);
};
Object.assign(window, { browserFixtureMetrics: {
  reset: () => { for (const key of Object.keys(reads)) delete reads[key]; resizes.length = 0; },
  snapshot: () => ({ reads: { ...reads }, resizes: [...resizes] }),
} });
mockIPC((command, args) => {
  if (command === "resize_browser") { resizes.push({ id: args?.id as string, visible: args?.visible as boolean }); return; }
  if (command === "mount_browser") {
    if (query.has("failure") && args?.navigate) throw { code: "browser_navigation", message: "synthetic private token=fixture-secret" };
    return;
  }
  if (command === "browser_action") return;
  if (command === "detach_browser_tab") throw { code: "browser_window", message: "synthetic private token=fixture-secret" };
  throw new Error(`Unexpected fixture command: ${command}`);
});

function Fixture() {
  useTheme(); useAppPalette();
  const [active, setActive] = useState("front");
  const [modal, setModal] = useState(false);
  return <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
    <nav aria-label="验收导航"><button onClick={() => setActive(active === "front" ? "back" : "front")}>切换页面</button><button onClick={() => setModal(true)}>打开对话框</button></nav>
    {["front", "back"].map(id => <div data-browser-id={id} key={id} hidden={active !== id} style={{ flex: 1, minHeight: 0 }}>
      <BrowserWorkspace tab={{ id, owner: "main", title: id, url: "https://fixture.invalid", loading: false }} visible={active === id} />
    </div>)}
    <div id="fixture-output" />
    {modal ? <Dialog title="验收对话框" onClose={() => setModal(false)}><p>模拟原生浏览器上方的应用对话框。</p></Dialog> : null}
  </div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
