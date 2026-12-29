import { StrictMode, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceTabStrip, type WorkspaceTabItem } from "../../src/app/WorkspaceTabStrip";
import { useTerminalCloseGuard } from "../../src/terminal/useTerminalCloseGuard";
import { useWorkspace } from "../../src/app/useWorkspace";
import { reconcileWorkspaceTabOrder } from "../../src/app/workspaceTabOrder";
import { useAppPalette } from "../../src/theme/useAppPalette";
import { Icon } from "../../src/ui/Icon";
import "../../src/theme/global.css";

let sequence = 2;
function ssh(id: string, connection: string): WorkspaceTabItem {
  return { id, kind: "ssh", icon: "connections", title: id, renameValue: id, active: false,
    connectionKey: `ssh:${connection}`, sourceLabel: `server · ${connection}@example.test:22` };
}
const initial = [ssh("A1", "A"), ssh("B1", "B"),
  { id: "editor", kind: "editor" as const, icon: "editor" as const, title: "project", renameValue: "project", active: false },
  { id: "browser", kind: "browser" as const, icon: "globe" as const, title: "Browser", renameValue: "Browser", active: false }];
function Fixture() {
  const [tabs, setTabs] = useState<WorkspaceTabItem[]>(initial);
  const [disconnected, setDisconnected] = useState<ReadonlySet<string>>(new Set());
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set());
  const { confirmClose, closeDialog } = useTerminalCloseGuard(running);
  const [active, setActive] = useState("A1");
  const [mounted, setMounted] = useState(true);
  const [, redraw] = useState(0);
  const { tabOrder, syncTabOrder, reorderTab } = useWorkspace();
  const palette = useAppPalette();
  const order = reconcileWorkspaceTabOrder(tabOrder, tabs);
  const key = JSON.stringify(order);
  useLayoutEffect(() => syncTabOrder(order), [key, syncTabOrder]);
  const ordered = order.map(id => ({ ...tabs.find(tab => tab.id === id)!, active: id === active, running: running.has(id), terminalConnected: !disconnected.has(id) }));
  const close = (ids: string[]) => setTabs(current => current.filter(tab => !ids.includes(tab.id)));
  const closeMany = async (items: WorkspaceTabItem[]) => {
    const ids = items.map(tab => tab.id);
    const remote = new Set(items.filter(tab => tab.kind === "ssh" && !disconnected.has(tab.id)).map(tab => tab.id));
    if (await confirmClose(ids, "标签", remote)) close(ids);
  };
  Object.assign(window, { tabFixture: {
    closeWindow: async () => { if (await confirmClose(["A1"], "应用窗口", new Set(["A1"]), true)) close(["A1"]); },
    add: (connection = "A") => { const id = `${connection}${sequence++}`; setTabs(current => [...current, ssh(id, connection)]); },
    running: (ids: string[]) => setRunning(new Set(ids)),
    disconnected: (ids: string[]) => setDisconnected(new Set(ids)),
    close, unmount: () => setMounted(false), redraw: () => redraw(value => value + 1),
    palette: palette.setPaletteColor, active, order,
  } });
  return <main style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
    <header className="titlebar"><div className="titlebar__workspace">{mounted && <WorkspaceTabStrip tabs={ordered}
      onSelect={tab => setActive(tab.id)} onDuplicate={tab => { if (tab.connectionKey) { const id = `${tab.connectionKey.slice(4)}${sequence++}`; setTabs(current => [...current, { ...tab, id, title: id, renameValue: id }]); } }}
      onRename={(tab, title) => setTabs(current => current.map(item => item.id === tab.id ? { ...item, title, renameValue: title } : item))}
      onClose={tab => { void closeMany([tab]); }} onCloseMany={items => { void closeMany(items); }}
      onRegroup={syncTabOrder}
      onReorder={(source, target, side) => reorderTab(source, target, order, side)} />}</div>
      <div className="titlebar__drag" data-tauri-drag-region /><button className="tab-action" aria-label="新建终端" onClick={() => { const id = `A${sequence++}`; setTabs(current => [...current, ssh(id, "A")]); }}><Icon name="plus" width="16" height="16" /></button>
    </header>
    {closeDialog}
    <section style={{ flex: 1, padding: "var(--space-4)" }}><textarea aria-label="保留的工作区内容" defaultValue="unchanged workspace" /><p>模拟工作区</p></section>
  </main>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><Fixture /></StrictMode>);
