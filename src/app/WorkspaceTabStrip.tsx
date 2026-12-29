import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { IconName } from "../ui/Icon";
import { Icon } from "../ui/Icon";
import { groupWorkspaceTabs, hasConnectionBoundary, type TabDropSide } from "./workspaceTabOrder";
import { useWorkspaceTabDrag } from "./useWorkspaceTabDrag";
import { useWorkspaceConnectionBackgrounds } from "./useWorkspaceConnectionBackgrounds";
import { useWorkspaceTabMotion } from "./useWorkspaceTabMotion";
import { handleMenuNavigation } from "../ui/menuNavigation";
import { getWorkspaceTabWidth, subscribeWorkspaceTabWidth } from "../settings/workspaceTabWidthStore";
import { containsIpAddress } from "./workspaceTabTitle";

export type WorkspaceTabKind = "ssh" | "local" | "sftp" | "browser" | "editor" | "database";

// Nested translucent strokes form a soft trail. All inherit one linear dash
// offset, measured in thousandths of the actual rounded perimeter.
const runningBorder = (
  <svg className="tab__running-border" aria-hidden="true" focusable="false">
    {Array.from({ length: 12 }, (_, i) => (
      <rect key={i} pathLength="1000" strokeDasharray={`0 ${i * 18} ${300 - i * 24} ${700 + i * 6}`}
        strokeOpacity={0.05 + i * 0.025} />
    ))}
  </svg>
);

export interface WorkspaceTabItem {
  id: string;
  kind: WorkspaceTabKind;
  icon: IconName;
  title: string;
  sourceLabel?: string;
  connectionKey?: string;
  description?: string;
  /** The user-editable name, without display-only decorations such as the SFTP prefix. */
  renameValue: string;
  active: boolean;
  /** True while the surface is running a terminal command or database query. */
  running?: boolean;
  terminalConnected?: boolean;
  attention?: boolean;
  detachable?: boolean;
}

interface WorkspaceTabStripProps {
  tabs: WorkspaceTabItem[];
  onSelect: (tab: WorkspaceTabItem) => void;
  onDuplicate: (tab: WorkspaceTabItem) => void;
  onRename: (tab: WorkspaceTabItem, name: string) => void;
  onClose: (tab: WorkspaceTabItem) => void;
  onCloseMany: (tabs: WorkspaceTabItem[]) => void;
  /** Move the whole terminal window (including its panes) or SFTP tab to a native window. */
  onDetach?: (tab: WorkspaceTabItem) => void;
  /** Insert a tab before or after the target in this window's visible order. */
  onRegroup?: (ids: string[]) => void;
  onReorder?: (draggedId: string, targetId: string, side: TabDropSide) => void;
}

function TabKindIcon({ icon, running = false, kind, completed = false }: Pick<WorkspaceTabItem, "icon" | "running" | "kind"> & { completed?: boolean }) {
  const [sustained, setSustained] = useState(false);
  useEffect(() => {
    if (!running || kind !== "database") {
      setSustained(false);
      return;
    }
    // Filter quick commands in the presentation only. Close confirmations and
    // accessible status still use the immediate command activity signal.
    const timer = window.setTimeout(() => setSustained(true), 300);
    return () => window.clearTimeout(timer);
  }, [running, kind]);
  return <span
    className="tab__kind-icon"
    title={running ? kind==="database"?"查询正在运行":"命令正在运行" : undefined}
  ><Icon name={icon} className={kind === "database" && running && sustained ? "is-running" : undefined} />{completed ? <span className="tab__completion-dot" aria-hidden="true" title="任务已完成" /> : null}</span>;
}

function TabTitle({ value, description }: { value: string; description?: string }) {
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [scrollDistance, setScrollDistance] = useState(0);

  useLayoutEffect(() => {
    const update = () => {
      const container = containerRef.current;
      const text = textRef.current;
      if (container && text) {
        setScrollDistance(Math.max(0, text.scrollWidth - container.clientWidth));
      }
    };
    update();
    const observer = new ResizeObserver(update);
    if (containerRef.current) observer.observe(containerRef.current);
    if (textRef.current) observer.observe(textRef.current);
    return () => observer.disconnect();
  }, [value]);

  return (
    <span
      className={`tab__title${scrollDistance > 0 ? " is-overflowing" : ""}`}
      ref={containerRef}
      style={{ "--tab-title-scroll-distance": `${scrollDistance}px` } as CSSProperties}
      title={description ?? value}
    >
      <span className="tab__title-text" ref={textRef}>{value}</span>
    </span>
  );
}

/**
 * Unified top tab strip: terminal sessions (ssh/local) and SFTP tabs render
 * together, each with its configured icon, title, and close affordance.
 * Middle-click closes the tab.
 */
export function WorkspaceTabStrip({
  tabs,
  onSelect,
  onDuplicate,
  onRename,
  onClose,
  onCloseMany,
  onDetach,
  onReorder,
  onRegroup,
}: WorkspaceTabStripProps) {
  const previousRunning = useRef(new Set<string>());
  const [completedTabs, setCompletedTabs] = useState<ReadonlySet<string>>(new Set());
  useLayoutEffect(() => {
    const previous = previousRunning.current;
    previousRunning.current = new Set(tabs.filter(tab => tab.running).map(tab => tab.id));
    setCompletedTabs(current => {
      const next = new Set<string>();
      for (const tab of tabs) {
        if ((tab.kind === "ssh" || tab.kind === "local") && !tab.active
          && !tab.running && tab.terminalConnected !== false
          && (current.has(tab.id) || previous.has(tab.id))) next.add(tab.id);
      }
      return next.size === current.size && [...next].every(id => current.has(id)) ? current : next;
    });
  }, [tabs]);
  const tabWidth = useSyncExternalStore(subscribeWorkspaceTabWidth, getWorkspaceTabWidth);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameWidth, setRenameWidth] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLDivElement | null>(null);
  const menuAnchorRef = useRef<{ left: number; top: number } | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [manuallyReordered, setManuallyReordered] = useState(false);
  const reorder = useCallback((source: string, target: string, side: TabDropSide) => {
    setManuallyReordered(true);
    onReorder?.(source, target, side);
  }, [onReorder]);
  const drag = useWorkspaceTabDrag(stripRef, tabs.map((tab) => tab.id), onReorder ? reorder : undefined, tabWidth);
  const sshConnectionKeys = tabs.filter(tab => tab.kind === "ssh" && tab.connectionKey).map(tab => tab.connectionKey);
  const groupingEnabled = new Set(sshConnectionKeys).size < sshConnectionKeys.length;
  function startsConnection(index: number) {
    if (!groupingEnabled || tabs[index].id === drag.draggedId) return false;
    // Only the dragged tab can leave the flow. Its original slot remains
    // occupied while it is also the drop target.
    const skipPrevious = drag.draggedId !== null && tabs[index - 1]?.id === drag.draggedId
      && drag.target?.id !== drag.draggedId;
    return hasConnectionBoundary(tabs[index - (skipPrevious ? 2 : 1)], tabs[index]);
  }
  const previewKey = `${drag.draggedId ?? ""}:${drag.target?.id ?? ""}:${drag.target?.side ?? ""}`;
  const orderKey = JSON.stringify(tabs.map((tab) => [tab.id, tab.connectionKey])) + previewKey;
  const connectionBackgrounds = useWorkspaceConnectionBackgrounds(stripRef, orderKey, Boolean(drag.draggedId), groupingEnabled);
  useWorkspaceTabMotion(stripRef, orderKey, Boolean(drag.draggedId));
  const [scrollState, setScrollState] = useState({ overflow: false, left: false, right: false });
  const groupedOrder = onRegroup ? groupWorkspaceTabs(tabs) : [];
  const canRegroup = groupedOrder.some((id, index) => tabs[index]?.id !== id);
  const activeTabId = tabs.find((tab) => tab.active)?.id;
  const tabLayoutKey = JSON.stringify(tabs.map((tab) => [tab.id, tab.title]));
  const contextTab = contextMenu ? tabs.find((tab) => tab.id === contextMenu.tabId) : undefined;
  const connectionTabs = contextTab?.kind === "ssh" && contextTab.connectionKey
    ? tabs.filter(tab => tab.kind === "ssh" && tab.connectionKey === contextTab.connectionKey) : [];
  const contextTabIndex = contextTab ? tabs.findIndex((tab) => tab.id === contextTab.id) : -1;

  const updateScrollState = useCallback(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const overflow = strip.scrollWidth > strip.clientWidth + 1;
    const left = strip.scrollLeft > 1;
    const right = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
    setScrollState((current) => current.overflow === overflow && current.left === left && current.right === right
      ? current : { overflow, left, right });
  }, []);

  const revealTab = useCallback((tab: HTMLElement, closeEdgeOnly = false) => {
    const strip = stripRef.current;
    if (!strip || strip.querySelector(".is-dragging")) return;
    const viewport = strip.getBoundingClientRect();
    const bounds = tab.getBoundingClientRect();
    // Leave a small gutter around the revealed tab and its inline controls.
    const gutter = parseFloat(getComputedStyle(strip).paddingInlineEnd) || 0;
    const rightOverflow = bounds.right + gutter - viewport.right;
    if (closeEdgeOnly) {
      // Hover only supplies a missing few pixels; it must not pull a partly
      // hidden tab into view or disturb the user's scroll position.
      if (bounds.left >= viewport.left && rightOverflow > 0 && rightOverflow <= gutter + 1) strip.scrollLeft += rightOverflow;
    } else if (bounds.left - gutter < viewport.left) strip.scrollLeft += bounds.left - gutter - viewport.left;
    else if (rightOverflow > 0) strip.scrollLeft += rightOverflow;
    updateScrollState();
  }, [updateScrollState]);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const revealActive = () => {
      const focused = document.activeElement instanceof Element && strip.contains(document.activeElement)
        ? document.activeElement.closest<HTMLElement>('[role="tab"]') : null;
      const active = focused ?? (menuRef.current ? menuTriggerRef.current : null)
        ?? strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (active) revealTab(active);
      updateScrollState();
    };
    revealActive();
    const observer = new ResizeObserver(revealActive);
    observer.observe(strip);
    for (const child of strip.querySelectorAll('[role="tab"]')) observer.observe(child);
    return () => observer.disconnect();
  }, [activeTabId, tabLayoutKey, updateScrollState, revealTab]);

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    // A half-clipped close glyph looks like another scroll arrow. Keep the
    // label visible, but only show an icon when its entire outline fits.
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        entry.target.classList.toggle("is-clipped", entry.intersectionRatio < 1);
      }
    }, { root: strip, threshold: [1] });
    for (const icon of strip.querySelectorAll(".tab__kind-icon, .tab__close")) observer.observe(icon);
    return () => observer.disconnect();
  }, [tabLayoutKey]);

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || strip.scrollWidth <= strip.clientWidth) return;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        event.preventDefault();
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1;
        strip.scrollLeft += event.deltaY * unit;
      }
    };
    strip.addEventListener("wheel", wheel, { passive: false });
    return () => strip.removeEventListener("wheel", wheel);
  }, []);

  function scrollTabs(direction: 1 | -1) {
    const strip = stripRef.current;
    if (strip) strip.scrollLeft += direction * Math.max(160, strip.clientWidth * 0.75);
  }

  useEffect(() => {
    if (!contextTab) setContextMenu(null);
  }, [contextTab]);

  useLayoutEffect(() => {
    if (!contextMenu || !menuRef.current) return;
    const menu = menuRef.current;
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(contextMenu.x, window.innerWidth - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(contextMenu.y, window.innerHeight - bounds.height - 8))}px`;
    const anchor = menuTriggerRef.current?.getBoundingClientRect();
    menuAnchorRef.current = anchor ? { left: anchor.left, top: anchor.top } : null;
    menu.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, [contextMenu]);

  useEffect(() => {
    if (!contextMenu) return;
    const dismiss = () => setContextMenu(null);
    const pointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) dismiss();
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
        menuTriggerRef.current?.focus();
      } else if (event.key === "Tab") {
        dismiss();
        menuTriggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("keydown", keyDown, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    const scroll = () => {
      const bounds = menuTriggerRef.current?.getBoundingClientRect();
      const anchor = menuAnchorRef.current;
      // Focus can queue a scroll event before this menu opens. Dismiss only
      // when the trigger actually moves after anchoring the menu.
      if (!bounds || !anchor || Math.abs(bounds.left - anchor.left) > 0.5 || Math.abs(bounds.top - anchor.top) > 0.5) dismiss();
    };
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [contextMenu]);

  function beginRename(tab: WorkspaceTabItem) {
    const element = [...(stripRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])]
      .find((item) => item.dataset.tabId === tab.id);
    setRenameWidth(element?.getBoundingClientRect().width ?? null);
    setEditingTabId(tab.id);
    setRenameValue(tab.renameValue);
  }

  function commitRename(tab: WorkspaceTabItem) {
    const name = renameValue.trim();
    if (name && name !== tab.renameValue) {
      onRename(tab, name);
    }
    setRenameWidth(null);
    setEditingTabId(null);
  }

  return (
    <div className="workspace-tabs" data-tauri-drag-region style={{ "--workspace-tab-width": `${tabWidth}px` } as CSSProperties}>
      {scrollState.overflow ? <button
        aria-label="向左滚动标签"
        className="workspace-tabs__scroll"
        disabled={!scrollState.left}
        onClick={() => scrollTabs(-1)}
        title="向左滚动标签"
        type="button"
      ><Icon name="arrowLeft" height="14" width="14" /></button> : null}
      <div className={`tab-strip${drag.draggedId ? " is-reordering" : ""}`} data-tauri-drag-region role="tablist" aria-label="工作区标签" ref={stripRef} onScroll={updateScrollState}>
      {connectionBackgrounds.map((group) => <span
        aria-hidden="true"
        className="tab-strip__connection-background"
        data-connection-group={group.connectionKey}
        data-first-tab={group.firstId}
        data-last-tab={group.lastId}
        key={group.firstId}
        style={{ left: group.left, top: group.top, width: group.width, height: group.height }}
      />)}
      {drag.target ? <span aria-hidden="true" className="tab-strip__drag-space"
        data-drop-id={drag.target.id} data-drop-side={drag.target.side}
        style={{ width: drag.target.spaceWidth, marginLeft: drag.target.spaceMargin, order: tabs.findIndex(tab => tab.id === drag.target!.id) * 2 + (drag.target.side === "after" ? 1 : -1) }}>
      </span> : null}
      {tabs.map((tab, tabIndex) => (
        <div
          aria-label={`${tab.attention ? "需要处理，" : ""}${tab.title}${(tab.connectionKey||tab.kind==="database") && tab.sourceLabel ? `，${tab.sourceLabel}` : ""}${completedTabs.has(tab.id) ? "，任务已完成" : ""}${tab.running ? tab.kind==="database"?"，查询正在运行":"，命令正在运行" : ""}`}
          aria-selected={tab.active}
          data-tab-id={tab.id}
          style={{
            order: tabIndex * 2,
            ...(editingTabId === tab.id && renameWidth !== null ? { width: renameWidth } : null),
          }}
          data-connection-key={tab.connectionKey}
          data-drop-side={drag.target?.id === tab.id ? drag.target.side : undefined}
          title={tab.description ?? (tab.sourceLabel ? `${tab.sourceLabel} · ${tab.title}` : tab.title)}
          className={`tab ${tab.active ? "is-active" : ""} ${
            drag.target?.id === tab.id ? "is-drop-target" : ""
          } ${drag.draggedId === tab.id ? "is-dragging" : ""} ${containsIpAddress(tab.title) ? "tab--address" : ""} ${startsConnection(tabIndex) ? "tab--connection-start" : ""}`
            .replace(/\s+/g, " ")
            .trim()}
          draggable={false}
          data-reorderable={Boolean(onReorder) && editingTabId !== tab.id}
          data-tauri-drag-region="false"
          onPointerDown={(event) => { if (editingTabId !== tab.id) { setContextMenu(null); drag.pointerDown(event, tab.id); } }}
          onPointerEnter={(event) => { if (event.pointerType === "mouse") revealTab(event.currentTarget, true); }}
          onMouseDown={(event) => event.stopPropagation()}
          onDragStart={(event) => event.preventDefault()}
          key={tab.id}
          onClick={() => { if (!drag.suppressClick()) onSelect(tab); }}
          onDoubleClick={(event) => {
            if (drag.suppressClick() || editingTabId === tab.id || (event.target instanceof Element && event.target.closest(".tab__close"))) return;
            onDuplicate(tab);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            menuTriggerRef.current = event.currentTarget;
            const bounds = event.currentTarget.getBoundingClientRect();
            setContextMenu({
              tabId: tab.id,
              x: event.clientX || bounds.left,
              y: event.clientY || bounds.bottom,
            });
          }}
          onAuxClick={(event) => {
            if (event.button === 1 && !drag.suppressClick()) {
              event.preventDefault();
              onClose(tab);
            }
          }}
          onKeyDown={(event) => {
            const navigationKey = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.nativeEvent.isComposing
              ? event.key : null;
            const nextIndex = navigationKey === "ArrowLeft" ? (tabIndex - 1 + tabs.length) % tabs.length
              : navigationKey === "ArrowRight" ? (tabIndex + 1) % tabs.length
              : navigationKey === "Home" ? 0 : navigationKey === "End" ? tabs.length - 1 : null;
            if (nextIndex !== null) {
              event.preventDefault();
              onSelect(tabs[nextIndex]);
              stripRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[nextIndex]?.focus({ preventScroll: true });
              return;
            }
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              event.stopPropagation();
              menuTriggerRef.current = event.currentTarget;
              const bounds = event.currentTarget.getBoundingClientRect();
              setContextMenu({ tabId: tab.id, x: bounds.left, y: bounds.bottom });
              return;
            }
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onSelect(tab);
            }
          }}
          role="tab"
          tabIndex={0}
        >
          {tab.attention ? <span className="agent-attention-indicator" title="编程智能体需要处理" aria-hidden="true">!</span> : null}
          {tab.running && (tab.kind === "ssh" || tab.kind === "local") ? runningBorder : null}
          <TabKindIcon icon={tab.icon} running={tab.running} kind={tab.kind} completed={completedTabs.has(tab.id)} />
          {editingTabId === tab.id ? (
            <input
              aria-label="标签名称"
              autoFocus
              className="tab__rename"
              onBlur={() => commitRename(tab)}
              onChange={(event) => setRenameValue(event.currentTarget.value)}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onFocus={(event) => event.currentTarget.select()}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitRename(tab);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setRenameWidth(null);
                  setEditingTabId(null);
                }
              }}
              onMouseDown={(event) => event.stopPropagation()}
              value={renameValue}
            />
          ) : (
            <TabTitle value={tab.title} description={tab.description} />
          )}
          <span
            aria-label="关闭"
            className="tab__action tab__close"
            draggable={false}
            onClick={(event) => {
              event.stopPropagation();
              if (!drag.suppressClick()) onClose(tab);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.stopPropagation();
                onClose(tab);
              }
            }}
            role="button"
            tabIndex={tab.active ? 0 : -1}
            title={tab.kind === "ssh" && tab.terminalConnected ? "关闭并结束此终端的前台任务" : "关闭"}
          >
            <Icon name="close" height="13" width="13" />
          </span>
        </div>
      ))}
      </div>
      {scrollState.overflow ? <button
        aria-label="向右滚动标签"
        className="workspace-tabs__scroll"
        disabled={!scrollState.right}
        onClick={() => scrollTabs(1)}
        title="向右滚动标签"
        type="button"
      ><Icon name="arrowRight" height="14" width="14" /></button> : null}
      {onRegroup && manuallyReordered && canRegroup ? <button
        aria-label="按连接重排标签"
        className="tab-action workspace-tabs__regroup"
        data-tauri-drag-region="false"
        disabled={Boolean(drag.draggedId) || editingTabId !== null}
        onClick={() => {
          setContextMenu(null);
          onRegroup(groupedOrder);
          setManuallyReordered(false);
          stripRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
        }}
        title="按连接重排标签"
        type="button"
      ><Icon name="sessions" height="16" width="16" /></button> : null}
      {contextMenu && contextTab ? createPortal(
        <div
          aria-label="标签操作"
          className="context-menu is-glass-overlay"
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={(event) => handleMenuNavigation(event, () => {
            setContextMenu(null);
            menuTriggerRef.current?.focus();
          })}
          ref={menuRef}
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          <button
            className="context-menu__item"
            onClick={() => {
              setContextMenu(null);
              onSelect(contextTab);
              beginRename(contextTab);
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="edit" height="16" width="16" />
            <span>修改标签名称</span>
          </button>
          {onDetach && contextTab.detachable!==false ? (
            <button
              className="context-menu__item"
              onClick={() => {
                setContextMenu(null);
                onDetach(contextTab);
              }}
              role="menuitem"
              type="button"
            >
              <Icon name="externalWindow" height="16" width="16" />
              <span>拆分为独立窗口</span>
            </button>
          ) : null}
          <div className="context-menu__separator" role="separator" />
          <button
            className="context-menu__item"
            onClick={() => {
              setContextMenu(null);
              onClose(contextTab);
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="close" height="16" width="16" />
            <span>关闭标签</span>
          </button>
          {connectionTabs.length > 0 ? <button
            className="context-menu__item"
            onClick={() => {
              setContextMenu(null);
              onCloseMany(connectionTabs);
            }}
            role="menuitem"
            title="关闭当前工作台中此连接的全部终端窗口"
            type="button"
          >
            <Icon name="connections" height="16" width="16" />
            <span>关闭当前连接的所有窗口</span>
          </button> : null}
          <button
            className="context-menu__item"
            disabled={tabs.length === 1}
            onClick={() => {
              setContextMenu(null);
              onCloseMany(tabs.filter((tab) => tab.id !== contextTab.id));
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="close" height="16" width="16" />
            <span>关闭其他标签</span>
          </button>
          <button
            className="context-menu__item"
            disabled={contextTabIndex === 0}
            onClick={() => {
              setContextMenu(null);
              onCloseMany(tabs.slice(0, contextTabIndex));
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="arrowLeft" height="16" width="16" />
            <span>关闭左侧标签</span>
          </button>
          <button
            className="context-menu__item"
            disabled={contextTabIndex === tabs.length - 1}
            onClick={() => {
              setContextMenu(null);
              onCloseMany(tabs.slice(contextTabIndex + 1));
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="arrowRight" height="16" width="16" />
            <span>关闭右侧标签</span>
          </button>
          <div className="context-menu__separator" role="separator" />
          <button
            className="context-menu__item"
            onClick={() => {
              setContextMenu(null);
              onCloseMany([...tabs]);
            }}
            role="menuitem"
            type="button"
          >
            <Icon name="close" height="16" width="16" />
            <span>关闭所有标签</span>
          </button>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
