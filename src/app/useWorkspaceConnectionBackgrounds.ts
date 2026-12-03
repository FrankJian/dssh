import { useLayoutEffect, useState, type RefObject } from "react";

interface ConnectionBackground {
  firstId: string;
  lastId: string;
  connectionKey: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A shared paint layer keeps each tab under its original keyed parent. */
export function useWorkspaceConnectionBackgrounds(stripRef: RefObject<HTMLDivElement | null>, layoutKey: string, dragging = false, enabled = true) {
  const [groups, setGroups] = useState<ConnectionBackground[]>([]);
  useLayoutEffect(() => {
    if (!enabled) {
      setGroups(current => current.length ? [] : current);
      return;
    }
    const strip = stripRef.current;
    // Keep the full pre-drag segment, including its edge tabs, until commit.
    if (!strip || dragging) return;
    const measure = () => {
      const tabs = [...strip.querySelectorAll<HTMLElement>('[role="tab"]')].filter(tab => !tab.classList.contains("is-dragging"));
      const next: ConnectionBackground[] = [];
      for (let index = 0; index < tabs.length; index++) {
        const first = tabs[index];
        const connectionKey = first.dataset.connectionKey;
        if (!connectionKey) continue;
        let last = first;
        while (tabs[index + 1]?.dataset.connectionKey === connectionKey) last = tabs[++index];
        next.push({
          firstId: first.dataset.tabId!, lastId: last.dataset.tabId!, connectionKey,
          left: first.offsetLeft - 2, top: first.offsetTop - 1,
          width: last.offsetLeft + last.offsetWidth - first.offsetLeft + 4,
          height: first.offsetHeight + 2,
        });
      }
      setGroups(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    for (const tab of strip.querySelectorAll('[role="tab"]')) observer.observe(tab);
    return () => observer.disconnect();
  }, [stripRef, layoutKey, dragging, enabled]);
  return enabled ? groups : [];
}
