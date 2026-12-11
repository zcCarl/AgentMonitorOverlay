import { expect, it } from "vitest";
import { join } from "node:path";
import { selectionFixture } from "../model-selection/selection.test-support.js";
import { deskSnapshot } from "./snapshot.js";

it("distinguishes task ownership from the session's configured directory and rejects ambiguous project names", async () => {
  const f = await selectionFixture();
  try {
    // A plain registered name keeps its meaning even if another project happens to occupy cwd/name.
    f.store.addWorkspace({ path: join(process.cwd(), f.workspace.name), name: "path-only" });
    expect(f.service.sessions.workspaceByRef(f.workspace.name).id).toBe(f.workspace.id);
    const b = f.store.addWorkspace({ path: join(f.root, "other"), name: f.workspace.name });
    const s = f.store.createSession({ ...f.caller, id: undefined, workspaceId: b.id, runtimeRef: null, status: "running" });
    expect(() => f.service.sessions.workspaceByRef(f.workspace.name)).toThrow(/不唯一/);
    expect(f.service.sessions.workspaceByRef(b.path).id).toBe(b.id);
    expect(f.service.sessions.workspaceByRef(b.id).id).toBe(b.id);
    expect(() => f.service.sessions.workspaceByRef("not-registered")).toThrow(/未登记项目.*project_add/);
    const files = deskSnapshot({ workspaces: f.store.listWorkspaces(), tasks: f.store.listTasks(), sessions: f.store.listSessions(), topics: [], profiles: f.profiles });
    const index = files["sessions.json"] as { sessions: Array<Record<string, unknown>>; directoryMeaning: string };
    expect(index.sessions.find(row => row.id === s.id)).toMatchObject({ workspaceId: b.id, configuredCwd: b.path, taskWorkspaceId: f.workspace.id, running: true });
    expect(index.directoryMeaning).toContain("未探测");
    expect((files["projects.json"] as { runningMeaning: string }).runningMeaning).toContain("不是目录写锁");
  } finally { await f.close(); }
});
