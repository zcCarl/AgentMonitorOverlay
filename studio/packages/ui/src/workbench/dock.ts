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
  | { type: "split"; paneId: string; splitId: string; newPaneId: string; direction: SplitDirection }
  | { type: "resize"; splitId: string; ratio: number }
  | { type: "remove-pane"; paneId: string };

export const MAX_DOCK_PANES = 6;
const MAX_PERSISTED_TABS = 80;
const clampRatio = (n: number) => Number.isFinite(n) ? Math.max(0.2, Math.min(0.8, n)) : 0.5;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export function pageTab(view: View, scope: Scope): WorkbenchTab {
  const key = scope.kind === "all" ? "all" : `${scope.kind}:${scope.id}`;
  const id = view.kind === "task" ? `task:${view.taskId}:${view.sessionId ?? ""}`
    : view.kind === "new" ? `new:${view.topicId ?? key}:${view.remote?.device ?? ""}`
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
      // A task tab keeps the id it was opened with while the session shown in it changes (dock.onSession), so the same
      // task and session can come back under another id: from the nav's one-row task, or a session row. Use that tab.
      const opened = action.tab.target;
      const sameConversation = (tab: WorkbenchTab) => tab.target.kind === "page" && tab.target.view.kind === "task"
        && opened.kind === "page" && opened.view.kind === "task" && tab.target.view.taskId === opened.view.taskId
        && (!opened.view.sessionId || tab.target.view.sessionId === opened.view.sessionId);
      const match = (tab: WorkbenchTab) => tab.id === action.tab.id;
      const existing = allPanes(root).find((pane) => pane.tabs.some(match))
        ?? allPanes(root).find((pane) => pane.tabs.some(sameConversation));
      const paneId = existing?.id ?? findPane(root, action.paneId ?? activePaneId)?.id ?? activePaneId;
      const found = existing?.tabs.find(match) ?? existing?.tabs.find(sameConversation);
      const activeId = found?.id ?? action.tab.id;
      return { root: editPane(root, paneId, (pane) => found
        ? { ...pane, tabs: pane.tabs.map((tab) => tab.id !== activeId ? tab
          // The task alone (no session named) brings its tab forward as it was, on the session shown there.
          : { id: activeId, target: sameConversation(tab) && opened.kind === "page" && opened.view.kind === "task" && !opened.view.sessionId ? tab.target : action.tab.target }), activeId }
        : withTab(pane, action.tab)), activePaneId: paneId };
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
    case "split":
      if (allPanes(root).length >= MAX_DOCK_PANES || !findPane(root, action.paneId)) return layout;
      return {
        root: balance(editPane(root, action.paneId, (first) => ({
          kind: "split", id: action.splitId, direction: action.direction, ratio: 0.5, first,
          second: { kind: "pane", id: action.newPaneId, tabs: [] },
        }))),
        activePaneId: action.newPaneId,
      };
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
  const { kind, taskId, sessionId, topicId, remote, callout } = value;
  if (kind === "board" || kind === "panorama") return { kind };
  if (kind === "canvas") return { kind, ...(string(callout) ? { callout } : {}) };
  if (kind === "task" && string(taskId)) return { kind, taskId, ...(string(sessionId) ? { sessionId } : {}) };
  if (kind === "new") return { kind, ...(string(topicId) ? { topicId } : {}), ...(isRecord(remote) && string(remote.account) && string(remote.device) ? { remote: { account: remote.account, device: remote.device } } : {}) };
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

  const root = readNode(value.root);
  return root ? keepActive(root, string(value.activePaneId) ? value.activePaneId : "") : fallback;
}
