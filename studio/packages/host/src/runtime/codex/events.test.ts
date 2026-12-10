import { describe, expect, it, vi } from "vitest";
import { CodexEvents } from "./events.js";
import { CodexAsks } from "./asks.js";
import { newSessionState } from "./state.js";
import { Store, newId, type SessionItemInput } from "../../store/store.js";
import type { CodexCore } from "./state.js";
import type { CodexServerHandle } from "./server-manager.js";

describe("CodexEvents.handlerFailed", () => {
  // 2026-11-04: a message arriving while the Host shut down threw again from here (store closed), an uncaught exception
  // in the RPC client's handler that made the full unit run exit 1 and stopped 自动打包.
  it("does not throw when the session cannot be looked up (the store already closed)", () => {
    const logged: string[] = [];
    const core = {
      log: (line: string) => logged.push(line),
      findByThread: () => {
        throw Object.assign(new Error("database is not open"), { code: "ERR_INVALID_STATE" });
      },
    } as unknown as CodexCore;
    const events = new CodexEvents(core, {} as CodexAsks, () => undefined);
    expect(() => events.handlerFailed("item/completed", "thr-1", new Error("boom"))).not.toThrow();
    expect(logged[0]).toMatch(/failed to handle item\/completed/);
    expect(logged[1]).toMatch(/could not note the failure of item\/completed.*database is not open/);
  });
});


describe("CodexEvents profile-scoped runtime references", () => {
  function fixture() {
    const store = new Store(":memory:");
    const workspace = store.addWorkspace({ name: "test", path: process.cwd() });
    const create = (profileId: string, runtimeRef: string) => store.createSession({ profileId, runtimeRef, runtime: "codex", workspaceId: workspace.id, kind: "main", parentId: null, taskId: null, topicId: null, writer: "workbench", title: "test", status: "idle" });
    const a = create("profile-a", "shared-ref"), b = create("profile-b", "shared-ref");
    const states = new Map<string, ReturnType<typeof newSessionState>>();
    const state = (id: string) => { if (!states.has(id)) states.set(id, newSessionState()); return states.get(id)!; };
    const findByThread = vi.fn((ref: string, profileId?: string) => store.findSessionByRuntimeRef("codex", ref, profileId));
    const core = {
      store, findByThread, isCurrent: () => true, now: () => new Date(), log: () => undefined, emitTransient: () => undefined,
      sessionState: state, knownState: state, profile: () => ({}),
      handleFor: async () => ({ client: { request: async () => ({}) } }),
      createSession: (input: Parameters<Store["createSession"]>[0]) => store.createSession({ ...input, runtime: "codex", status: "idle", writer: "workbench" }),
      appendItem: (sessionId: string, body: SessionItemInput) => store.appendItem({ ...body, id: newId("i"), sessionId, createdAt: new Date().toISOString() }),
      updateItem: (id: string, update: (item: NonNullable<ReturnType<Store["getItem"]>>) => NonNullable<ReturnType<Store["getItem"]>>) => store.replaceItem(update(store.getItem(id)!)),
      setStatus: (id: string, status: "idle") => store.updateSession(id, { status }),
    } as unknown as CodexCore;
    const asks = new CodexAsks(core);
    const events = new CodexEvents(core, asks, () => undefined);
    const handle = { profileId: "profile-b", client: { respond: vi.fn() } } as unknown as CodexServerHandle;
    return { store, create, a, b, state, findByThread, asks, events, handle };
  }

  it.each(["item/started", "item/completed", "item/agentMessage/delta", "item/reasoning/textDelta"])("keeps %s and output timing on the notifying profile", method => {
    const f = fixture();
    try {
      f.events.onNotification(f.handle, { method, params: { threadId: "shared-ref", turnId: "turn", itemId: "agent", delta: "hello", item: { id: "agent", type: "agentMessage", text: "hello" } } } as never);
      expect(f.store.listItems(f.a.id)).toHaveLength(0);
      expect(f.store.listItems(f.b.id)).toHaveLength(1);
      expect(f.state(f.a.id).callFirstAt).toBeNull();
      if (method !== "item/completed") expect(f.state(f.b.id).callFirstAt).not.toBeNull();
      expect(f.findByThread.mock.calls.every(([, profile]) => profile === "profile-b")).toBe(true);
    } finally { f.store.close(); }
  });

  it.each(["parentThreadId", "forkedFromId"])("adopts threads under the correct %s when another profile shares both references", parentKey => {
    const f = fixture();
    try {
      f.create("profile-a", "shared-child");
      f.events.onNotification(f.handle, { method: "thread/started", params: { thread: { id: "shared-child", [parentKey]: "shared-ref" } } } as never);
      expect(f.store.findSessionByRuntimeRef("codex", "shared-child", "profile-b")).toMatchObject({ parentId: f.b.id, profileId: "profile-b" });
      expect(f.findByThread.mock.calls.every(([, profile]) => profile === "profile-b")).toBe(true);
    } finally { f.store.close(); }
  });

  it("adopts subagent activity without reusing another profile's child", () => {
    const f = fixture();
    try {
      const wrongChild = f.create("profile-a", "shared-child");
      f.events.onNotification(f.handle, { method: "item/started", params: { threadId: "shared-ref", turnId: "turn", item: { id: "activity", type: "subAgentActivity", agentThreadId: "shared-child", agentPath: "/root/helper", kind: "started" } } } as never);
      const child = f.store.findSessionByRuntimeRef("codex", "shared-child", "profile-b")!;
      expect(child).toMatchObject({ parentId: f.b.id, profileId: "profile-b" });
      expect(child.id).not.toBe(wrongChild.id);
      expect(f.store.listItems(f.b.id)).toEqual([expect.objectContaining({ type: "subagent", childSessionId: child.id })]);
      expect(f.store.listItems(f.a.id)).toHaveLength(0);
    } finally { f.store.close(); }
  });

  it.each(["item/commandExecution/requestApproval", "item/tool/requestUserInput"])("routes %s to the notifying profile instead of dropping it", method => {
    const f = fixture();
    try {
      f.asks.onServerRequest(f.handle, { id: 1, method, params: { threadId: "shared-ref", command: "pwd", questions: [{ id: "q", header: "Choice", question: "Continue?", options: [] }] } } as never);
      expect(f.store.listItems(f.a.id)).toHaveLength(0);
      expect(f.store.listItems(f.b.id)).toEqual([expect.objectContaining({ type: method.includes("Approval") ? "approval" : "question", state: "pending" })]);
      expect(f.findByThread.mock.calls).toEqual([["shared-ref", "profile-b"]]);
    } finally { f.store.close(); }
  });

  it("routes a shared runtime reference using the notifying server's profile", () => {
    const lookups: Array<[string, string | undefined]> = [];
    let updated: unknown;
    const first = { id: "session-a", profileId: "profile-a", runtime: "codex", status: "idle" };
    const second = { id: "session-b", profileId: "profile-b", runtime: "codex", status: "idle" };
    const core = {
      findByThread: (ref: string, profileId?: string) => { lookups.push([ref, profileId]); return profileId === "profile-b" ? second : first; },
      isCurrent: () => true, log: () => undefined, knownState: () => ({ activeTurnId: null }), sessionState: () => ({ activeTurnId: null }),
      store: { findSessionByRuntimeRef: (_runtime: string, _ref: string, profileId?: string) => profileId === "profile-b" ? second : first },
      updateSession: (id: string, patch: unknown) => { updated = [id, patch]; },
    } as unknown as CodexCore;
    const events = new CodexEvents(core, {} as CodexAsks, () => undefined);
    events.onNotification({ profileId: "profile-b", client: {} } as CodexServerHandle, { method: "thread/name/updated", params: { threadId: "shared-ref", threadName: "from-profile-b" } } as never);
    expect(lookups).toContainEqual(["shared-ref", "profile-b"]);
    expect(updated).toEqual(["session-b", { title: "from-profile-b" }]);
  });
});
