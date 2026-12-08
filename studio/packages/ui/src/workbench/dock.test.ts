import { describe, expect, it } from "vitest";
import { boardTab, createDock, dockReducer, findPane, readDock, type WorkbenchTab } from "./dock.js";

const task = (id: string, sessionId?: string): WorkbenchTab => ({
  id: `task:${id}:${sessionId ?? ""}`,
  target: { kind: "page", scope: { kind: "all" }, view: { kind: "task", taskId: id, ...(sessionId ? { sessionId } : {}) } },
});

describe("workbench dock", () => {
  it("focuses an existing session tab and updates its navigation payload", () => {
    const first = task("a", "s");
    let dock = dockReducer(createDock(boardTab()), { type: "open", tab: first });
    dock = dockReducer(dock, { type: "split", paneId: "main", splitId: "split", newPaneId: "right", direction: "horizontal" });
    const focused = dockReducer(dock, { type: "open", tab: { ...first, target: { kind: "page", scope: { kind: "all" }, view: { kind: "task", taskId: "a", sessionId: "s", nav: 31 } } } });
    expect(focused.activePaneId).toBe("main");
    expect(findPane(focused.root, "main")?.tabs).toHaveLength(2);
    expect(findPane(focused.root, "main")?.tabs[1]?.target).toMatchObject({ view: { nav: 31 } });
  });

  it("brings forward the tab already showing a task's session, whatever id it was opened under", () => {
    let dock = dockReducer(createDock(boardTab()), { type: "open", tab: task("a") });
    // The tab, opened on the task, now shows session s (dock.onSession updates its target, not its id).
    dock = dockReducer(dock, { type: "update", tabId: "task:a:", target: task("a", "s").target });
    dock = dockReducer(dock, { type: "select", paneId: "main", tabId: boardTab().id });
    const again = dockReducer(dock, { type: "open", tab: task("a", "s") });
    expect(findPane(again.root, "main")?.tabs.map((tab) => tab.id)).toEqual([boardTab().id, "task:a:"]);
    expect(findPane(again.root, "main")?.activeId).toBe("task:a:");
    // The task alone keeps the session that tab shows; another session of it is a tab of its own.
    const plain = dockReducer(dock, { type: "open", tab: task("a") });
    expect(findPane(plain.root, "main")?.tabs[1]?.target).toMatchObject({ view: { sessionId: "s" } });
    const other = dockReducer(dock, { type: "open", tab: task("a", "t") });
    expect(findPane(other.root, "main")?.tabs).toHaveLength(3);
  });

  it("gives panes in a row equal shares when one more is split off", () => {
    let dock = createDock(boardTab());
    dock = dockReducer(dock, { type: "split", paneId: "main", splitId: "s1", newPaneId: "p2", direction: "horizontal" });
    dock = dockReducer(dock, { type: "split", paneId: "p2", splitId: "s2", newPaneId: "p3", direction: "horizontal" });
    dock = dockReducer(dock, { type: "split", paneId: "p3", splitId: "s3", newPaneId: "p4", direction: "horizontal" });
    const widths: number[] = [];
    const walk = (node: typeof dock.root, share: number) => {
      if (node.kind === "pane") { widths.push(share); return; }
      walk(node.first, share * node.ratio);
      walk(node.second, share * (1 - node.ratio));
    };
    walk(dock.root, 1);
    expect(widths.map((w) => Math.round(w * 100))).toEqual([25, 25, 25, 25]);
    // A top/bottom split inside one column leaves the columns as they are.
    dock = dockReducer(dock, { type: "split", paneId: "p4", splitId: "s4", newPaneId: "p5", direction: "vertical" });
    widths.length = 0;
    walk(dock.root, 1);
    expect(widths.slice(0, 3).map((w) => Math.round(w * 100))).toEqual([25, 25, 25]);
  });

  it("moves and orders tabs across a split, collapsing empty panes on close", () => {
    let dock = createDock(boardTab());
    dock = dockReducer(dock, { type: "open", tab: task("a") });
    dock = dockReducer(dock, { type: "split", paneId: "main", splitId: "s", newPaneId: "right", direction: "vertical" });
    dock = dockReducer(dock, { type: "open", tab: task("b") });
    dock = dockReducer(dock, { type: "move", fromPaneId: "main", toPaneId: "right", tabId: "task:a:", beforeId: "task:b:" });
    expect(findPane(dock.root, "right")?.tabs.map((tab) => tab.id)).toEqual(["task:a:", "task:b:"]);
    dock = dockReducer(dock, { type: "close", paneId: "main", tabId: boardTab().id });
    expect(dock.root).toMatchObject({ kind: "pane", id: "right" });
    expect(dock.activePaneId).toBe("right");
  });

  it("restores valid sessions and recovers from malformed persisted data", () => {
    const initial = createDock(boardTab());
    const next = dockReducer(initial, { type: "open", tab: task("old", "session-1") });
    expect(readDock(JSON.parse(JSON.stringify(next)), boardTab())).toEqual(next);
    expect(readDock({ ...next, activePaneId: "missing" }, boardTab()).activePaneId).toBe("main");
    expect(readDock({ root: { kind: "pane", id: "main", tabs: [{ id: "evil", target: { kind: "page", view: {} } }] } }, boardTab())).toEqual(initial);
  });

  it("clamps resized panels so both stay reachable", () => {
    const dock = dockReducer(createDock(boardTab()), { type: "split", paneId: "main", splitId: "s", newPaneId: "right", direction: "horizontal" });
    expect(dockReducer(dock, { type: "resize", splitId: "s", ratio: 2 }).root).toMatchObject({ ratio: 0.8 });
    expect(dockReducer(dock, { type: "resize", splitId: "s", ratio: -2 }).root).toMatchObject({ ratio: 0.2 });
  });
});
