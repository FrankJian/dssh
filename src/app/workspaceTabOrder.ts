export interface OrderedWorkspaceTab {
  id: string;
  connectionKey?: string;
}

export type TabDropSide = "before" | "after";

export function terminalTabConnection(
  session: { kind: "ssh" | "local"; profileId: string; title: string },
  profile?: { name: string; username: string; host: string; port: number },
): { connectionKey?: string; sourceLabel?: string } {
  if (session.kind !== "ssh") return {};
  return {
    connectionKey: `ssh:${session.profileId}`,
    sourceLabel: profile ? `${profile.name} · ${profile.username}@${profile.host}:${profile.port}` : session.title,
  };
}

/** Reconcile membership without undoing an explicit user order. */
export function reconcileWorkspaceTabOrder(order: readonly string[], tabs: readonly OrderedWorkspaceTab[]): string[] {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const next = [...new Set(order)].filter((id) => byId.has(id));
  const known = new Set(next);
  for (const tab of tabs) {
    if (known.has(tab.id)) continue;
    let anchor = -1;
    if (tab.connectionKey) {
      for (let index = next.length - 1; index >= 0; index--) {
        if (byId.get(next[index])?.connectionKey === tab.connectionKey) { anchor = index; break; }
      }
    }
    next.splice(anchor < 0 ? next.length : anchor + 1, 0, tab.id);
    known.add(tab.id);
  }
  return next;
}

export function moveWorkspaceTab(ids: readonly string[], source: string, target: string, side: TabDropSide = "before"): string[] {
  if (source === target || !ids.includes(source) || !ids.includes(target)) return [...ids];
  const next = ids.filter((id) => id !== source);
  next.splice(next.indexOf(target) + (side === "after" ? 1 : 0), 0, source);
  return next;
}

export function hasConnectionBoundary(previous: OrderedWorkspaceTab | undefined, current: OrderedWorkspaceTab): boolean {
  return Boolean(previous && (previous.connectionKey || current.connectionKey) && previous.connectionKey !== current.connectionKey);
}

/** Exactly half does not displace a tab; the overlap must be a majority. */
export function overlapsTabMajority(left: number, width: number, targetLeft: number, targetWidth: number): boolean {
  return Math.min(left + width, targetLeft + targetWidth) - Math.max(left, targetLeft) > targetWidth / 2;
}

/** Regroup on demand, retaining first-seen connection and within-group order. */
export function groupWorkspaceTabs(tabs: readonly OrderedWorkspaceTab[]): string[] {
  const groups = new Map<string, string[]>();
  const units: string[][] = [];
  for (const tab of tabs) {
    if (!tab.connectionKey) { units.push([tab.id]); continue; }
    let group = groups.get(tab.connectionKey);
    if (!group) { group = []; groups.set(tab.connectionKey, group); units.push(group); }
    group.push(tab.id);
  }
  return units.flat();
}
