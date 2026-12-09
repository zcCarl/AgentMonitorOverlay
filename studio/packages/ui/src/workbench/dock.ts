import type { Scope } from "../board/Board.js";
import type { View } from "../shell/views.js";
import type { SshTarget } from "./ConnectSshDialog.js";

export type WorkbenchTarget =
  | { kind: "page"; view: View; scope: Scope }
  | { kind: "overview" }
  | { kind: "bots" }
  | { kind: "sources" }
  | { kind: "git"; workspaceId?: string }
  | { kind: "terminal"; workspaceId: string }
  | { kind: "terminal-session"; sessionId: string }
  | { kind: "ssh"; workspaceId: string; target: SshTarget }
  | { kind: "browser"; url?: string }
  | { kind: "files"; workspaceId: string };

export interface WorkbenchTab { id: string; target: WorkbenchTarget }
export interface DockPane { kind: "pane"; id: string; tabs: WorkbenchTab[]; activeId?: string }
export type SplitDirection = "horizontal" | "vertical";
export interface DockSplit { kind: "split"; id: string; direction: SplitDirection; ratio: number; first: DockNode; second: DockNode }
export type DockNode = DockPane | DockSplit;
export interface DockLayout { root: DockNode; activePaneId: string }

export type DockAction =
  | { type: "open"; tab: WorkbenchTab; paneId?: string }
  | { type: "select"; paneId: string; tabId?: string }
  | { type: "update"; tabId: string; target: WorkbenchTarget }
  | { type: "close"; paneId: string; tabId: string }
  | { type: "move"; fromPaneId: string; toPaneId: string; tabId: string; beforeId?: string }
  | { type: "split"; paneId: string; splitId: string; newPaneId: string; direction: SplitDirection; moveTabId?: string }
  | { type: "resize"; splitId: string; ratio: number }
  | { type: "remove-pane"; paneId: string };

export const MAX_DOCK_PANES = 6;
export const MIN_DOCK_PANE_WIDTH = 280;
export const MIN_SPLIT_RATIO = 1 / MAX_DOCK_PANES;
const MAX_PERSISTED_TABS = 80;
const clampRatio = (n: number) => Number.isFinite(n) ? Math.max(MIN_SPLIT_RATIO, Math.min(1 - MIN_SPLIT_RATIO, n)) : 0.5;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export function pageTab(view: View, scope: Scope): WorkbenchTab {
  const key = scope.kind === "all" ? "all" : `${scope.kind}:${scope.id}`;
  const id = view.kind === "task" ? `task:${view.taskId}:${view.sessionId ?? ""}`
    : view.kind === "squad" ? `squad:${view.squadId}`
    : view.kind === "desk" ? "desk"
    : view.kind === "new" ? `new:${view.desk ? "desk" : view.squad ? "squad" : view.topicId ?? key}:${view.remote?.device ?? ""}`
    : `${view.kind}:${key}`;
  return { id, target: { kind: "page", view, scope } };
}

export function boardTab(scope: Scope = { kind: "all" }): WorkbenchTab {
  return pageTab({ kind: "board" }, scope);
}

export function createDock(tab: WorkbenchTab): DockLayout {
  return { root: { kind: "pane", id: "main", tabs: [tab], activeId: tab.id }, activePaneId: "main" };
}

export function allPanes(node: DockNode): DockPane[] {
  return node.kind === "pane" ? [node] : [...allPanes(node.first), ...allPanes(node.second)];
}

export function findPane(root: DockNode, id: string): DockPane | undefined {
  return allPanes(root).find((pane) => pane.id === id);
}

function taskViewOf(target: WorkbenchTarget) {
  return target.kind === "page" && target.view.kind === "task" ? target.view : undefined;
}

export function findConversationTab(root: DockNode, view: Extract<View, { kind: "task" }>, exceptId?: string) {
  for (const pane of allPanes(root)) {
    const tab = pane.tabs.find((tab) => {
      const current = taskViewOf(tab.target);
      return tab.id !== exceptId && current?.taskId === view.taskId
        && (!view.sessionId || current.sessionId === view.sessionId);
    });
    if (tab) return { paneId: pane.id, tab };
  }
}

/**
 * The panes along the window's top edge, whose tab strips are the title row (2026-12-08, Orca's window): every pane
 * there, the one at the top left (it takes the sidebar's toggle while the sidebar is hidden) and the one at the top
 * right (it leaves the window buttons room).
 */
export function topPanes(node: DockNode): { top: Set<string>; left: string; right: string } {
  if (node.kind === "pane") return { top: new Set([node.id]), left: node.id, right: node.id };
  if (node.direction === "vertical") return topPanes(node.first);
  const first = topPanes(node.first);
  const second = topPanes(node.second);
  return { top: new Set([...first.top, ...second.top]), left: first.left, right: second.right };
}

/**
 * Panes side by side in one direction share it equally (2026-12-08): splitting halved only the pane split, so a fourth
 * column came out at an eighth of the width. Each split's ratio is its first side's share of the panes in a row.
 */
export function balance(node: DockNode): DockNode {
  if (node.kind === "pane") return node;
  const along = (child: DockNode): number => (child.kind === "split" && child.direction === node.direction ? along(child.first) + along(child.second) : 1);
  const first = balance(node.first);
  const second = balance(node.second);
  const ratio = along(node.first) / (along(node.first) + along(node.second));
  return { ...node, first, second, ratio };
}

function editPane(node: DockNode, id: string, change: (pane: DockPane) => DockNode): DockNode {
  if (node.kind === "pane") return node.id === id ? change(node) : node;
  const first = editPane(node.first, id, change);
  const second = editPane(node.second, id, change);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

function deletePane(node: DockNode, paneId: string): DockNode | null {
  if (node.kind === "pane") return node.id === paneId ? null : node;
  const first = deletePane(node.first, paneId);
  const second = deletePane(node.second, paneId);
  return first && second ? { ...node, first, second } : first ?? second;
}

function resize(node: DockNode, id: string, ratio: number): DockNode {
  if (node.kind === "pane") return node;
  if (node.id === id) return { ...node, ratio: clampRatio(ratio) };
  return { ...node, first: resize(node.first, id, ratio), second: resize(node.second, id, ratio) };
}

function withoutTab(pane: DockPane, id: string): DockPane {
  const at = pane.tabs.findIndex((tab) => tab.id === id);
  if (at < 0) return pane;
  const tabs = pane.tabs.filter((tab) => tab.id !== id);
  const activeId = pane.activeId === id ? tabs[Math.min(at, tabs.length - 1)]?.id : pane.activeId;
  return { kind: "pane", id: pane.id, tabs, ...(activeId ? { activeId } : {}) };
}

export function persistedDock(layout: DockLayout): DockLayout {
  let root = layout.root;
  for (const pane of allPanes(root)) {
    for (const tab of pane.tabs) {
      if (tab.target.kind === "terminal-session") root = editPane(root, pane.id, (item) => withoutTab(item, tab.id));
    }
  }
  return root === layout.root ? layout : { ...layout, root };
}

function withTab(pane: DockPane, tab: WorkbenchTab, beforeId?: string): DockPane {
  const tabs = pane.tabs.filter((item) => item.id !== tab.id);
  const before = tabs.findIndex((item) => item.id === beforeId);
  tabs.splice(before === -1 ? tabs.length : before, 0, tab);
  return { ...pane, tabs, activeId: tab.id };
}

function keepActive(root: DockNode, activePaneId: string): DockLayout {
  return { root, activePaneId: findPane(root, activePaneId)?.id ?? allPanes(root)[0]!.id };
}

export function dockReducer(layout: DockLayout, action: DockAction): DockLayout {
  const { root, activePaneId } = layout;
  switch (action.type) {
    case "open": {
      // Portal keys stay stable when a task tab switches sessions. Match conversations by their current target.
      const opened = taskViewOf(action.tab.target);
      const panes = allPanes(root);
      const byId = new Map(panes.flatMap((pane) => pane.tabs.map((tab) => [tab.id, { paneId: pane.id, tab }] as const)));
      const exact = byId.get(action.tab.id);
      const existing = opened?.sessionId ? findConversationTab(root, opened)
        : exact ?? (opened ? findConversationTab(root, opened) : undefined);
      const paneId = existing?.paneId ?? findPane(root, action.paneId ?? activePaneId)?.id ?? activePaneId;
      if (existing) {
        // A task link with no session brings the existing tab forward on the session it already shows.
        const target = opened && !opened.sessionId ? existing.tab.target : action.tab.target;
        const activeId = existing.tab.id;
        return { root: editPane(root, paneId, (pane) => ({ ...pane, activeId,
          tabs: pane.tabs.map((tab) => tab.id === activeId ? { ...tab, target } : tab),
        })), activePaneId: paneId };
      }
      let id = action.tab.id;
      for (let suffix = 2; byId.has(id); suffix++) id = `${action.tab.id}:${suffix}`;
      return { root: editPane(root, paneId, (pane) => withTab(pane, { ...action.tab, id })), activePaneId: paneId };
    }
    case "select": {
      const pane = findPane(root, action.paneId);
      if (!pane || (action.tabId && !pane.tabs.some((tab) => tab.id === action.tabId))) return layout;
      const next = action.tabId ? editPane(root, pane.id, (item) => ({ ...item, activeId: action.tabId ?? item.activeId! })) : root;
      return { root: next, activePaneId: pane.id };
    }
    case "update": {
      const pane = allPanes(root).find((p) => p.tabs.some((tab) => tab.id === action.tabId));
      if (!pane) return layout;
      const view = taskViewOf(action.target);
      const existing = view?.sessionId ? findConversationTab(root, view, action.tabId) : undefined;
      if (existing) return pane.id === activePaneId && pane.activeId === action.tabId
        ? dockReducer(layout, { type: "select", paneId: existing.paneId, tabId: existing.tab.id }) : layout;
      return { ...layout, root: editPane(root, pane.id, (item) => ({ ...item, tabs: item.tabs.map((tab) => tab.id === action.tabId ? { ...tab, target: action.target } : tab) })) };
    }
    case "close": {
      const pane = findPane(root, action.paneId);
      if (!pane) return layout;
      const next = withoutTab(pane, action.tabId);
      if (next === pane) return layout;
      if (next.tabs.length === 0 && root.kind === "split") return keepActive(deletePane(root, pane.id) ?? next, activePaneId);
      return { ...layout, root: editPane(root, pane.id, () => next) };
    }
    case "move": {
      const from = findPane(root, action.fromPaneId);
      const to = findPane(root, action.toPaneId);
      const tab = from?.tabs.find((item) => item.id === action.tabId);
      if (!from || !tab || !to || (from.id === to.id && action.tabId === action.beforeId)) return layout;
      if (from.id === to.id) return { root: editPane(root, to.id, (pane) => withTab(pane, tab, action.beforeId)), activePaneId: to.id };
      const remaining = withoutTab(from, tab.id);
      const moved = editPane(root, to.id, (pane) => withTab(pane, tab, action.beforeId));
      const changed = remaining.tabs.length ? editPane(moved, from.id, () => remaining) : deletePane(moved, from.id) ?? moved;
      return keepActive(changed, to.id);
    }
    case "split": {
      const pane = findPane(root, action.paneId);
      if (allPanes(root).length >= MAX_DOCK_PANES || !pane) return layout;
      const tab = pane.tabs.find((item) => item.id === action.moveTabId);
      const second: DockPane = { kind: "pane", id: action.newPaneId, tabs: [] };
      return {
        root: balance(editPane(root, action.paneId, (first) => ({
          kind: "split", id: action.splitId, direction: action.direction, ratio: 0.5,
          first: tab ? withoutTab(first, tab.id) : first,
          second: tab ? withTab(second, tab) : second,
        }))),
        activePaneId: action.newPaneId,
      };
    }
    case "resize":
      return { ...layout, root: resize(root, action.splitId, action.ratio) };
    case "remove-pane": {
      const closing = findPane(root, action.paneId);
      if (!closing || closing.tabs.length || root.kind !== "split") return layout;
      return keepActive(deletePane(root, closing.id) ?? root, activePaneId);
    }
  }
}

function readScope(value: unknown): Scope | null {
  if (!isRecord(value)) return null;
  if (value.kind === "all") return { kind: "all" };
  return (value.kind === "workspace" || value.kind === "topic") && string(value.id) ? { kind: value.kind, id: value.id } : null;
}

function readView(value: unknown): View | null {
  if (!isRecord(value)) return null;
  const { kind, taskId, squadId, desk, squad, sessionId, topicId, remote, callout } = value;
  if (kind === "board" || kind === "panorama" || kind === "desk") return { kind };
  if (kind === "canvas") return { kind, ...(string(callout) ? { callout } : {}) };
  if (kind === "task" && string(taskId)) return { kind, taskId, ...(string(sessionId) ? { sessionId } : {}) };
  if (kind === "squad" && typeof squadId === "string") return { kind, squadId, ...(string(sessionId) ? { sessionId } : {}) };
  if (kind === "new") return { kind, ...(desk === true ? { desk } : {}), ...(squad === true ? { squad } : {}), ...(string(topicId) ? { topicId } : {}), ...(isRecord(remote) && string(remote.account) && string(remote.device) ? { remote: { account: remote.account, device: remote.device } } : {}) };
  return null;
}

function readTarget(value: unknown): WorkbenchTarget | null {
  if (!isRecord(value)) return null;
  const { kind, workspaceId, url } = value;
  if (kind === "overview" || kind === "bots" || kind === "sources") return { kind };
  if (kind === "git") return { kind, ...(string(workspaceId) ? { workspaceId } : {}) };
  if ((kind === "terminal" || kind === "files") && string(workspaceId)) return { kind, workspaceId };
  if (kind === "browser") return { kind, ...(string(url) ? { url } : {}) };
  if (kind === "ssh" && string(workspaceId) && isRecord(value.target) && string(value.target.host)) {
    const { host, user, port } = value.target;
    return { kind, workspaceId, target: { host, ...(string(user) ? { user } : {}), ...(typeof port === "number" ? { port } : {}) } };
  }
  if (kind === "page") {
    const view = readView(value.view);
    const scope = readScope(value.scope);
    if (view && scope) return { kind, view, scope };
  }
  return null;
}

export function readDock(value: unknown, initial: WorkbenchTab): DockLayout {
  const fallback = createDock(initial);
  if (!isRecord(value)) return fallback;
  const nodes = new Set<string>();
  const tabIds = new Set<string>();
  let panes = 0;
  function readNode(raw: unknown, depth = 0): DockNode | null {
    if (!isRecord(raw) || !string(raw.id) || nodes.has(raw.id) || depth >= MAX_DOCK_PANES) return null;
    nodes.add(raw.id);
    if (raw.kind === "pane" && Array.isArray(raw.tabs)) {
      if (++panes > MAX_DOCK_PANES) return null;
      const tabs: WorkbenchTab[] = [];
      for (const tab of raw.tabs.slice(0, MAX_PERSISTED_TABS)) {
        if (!isRecord(tab) || !string(tab.id) || tabIds.has(tab.id)) continue;
        const target = readTarget(tab.target);
        if (!target) continue;
        tabIds.add(tab.id);
        tabs.push({ id: tab.id, target });
      }
      if (raw.tabs.length && tabs.length === 0) return null;
      const activeId = tabs.find((tab) => tab.id === raw.activeId)?.id ?? tabs[0]?.id;
      return { kind: "pane", id: raw.id, tabs, ...(activeId ? { activeId } : {}) };
    }
    if (raw.kind !== "split" || (raw.direction !== "horizontal" && raw.direction !== "vertical")) return null;
    const first = readNode(raw.first, depth + 1);
    const second = readNode(raw.second, depth + 1);
    return first && second ? { kind: "split", id: raw.id, direction: raw.direction, ratio: clampRatio(typeof raw.ratio === "number" ? raw.ratio : 0.5), first, second } : null;
  }

  let root = readNode(value.root);
  if (!root) return fallback;
  const panesByFocus = allPanes(root);
  panesByFocus.sort((a, b) => Number(b.id === value.activePaneId) - Number(a.id === value.activePaneId));
  const seen = new Set<string>();
  for (const pane of panesByFocus) {
    const tabsByFocus = [...pane.tabs].sort((a, b) => Number(b.id === pane.activeId) - Number(a.id === pane.activeId));
    for (const tab of tabsByFocus) {
      const view = taskViewOf(tab.target);
      if (!view?.sessionId) continue;
      const key = JSON.stringify([view.taskId, view.sessionId]);
      if (seen.has(key)) root = editPane(root, pane.id, (item) => withoutTab(item, tab.id));
      else seen.add(key);
    }
  }
  return keepActive(root, string(value.activePaneId) ? value.activePaneId : "");
}
