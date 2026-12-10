import { afterAll, describe, expect, it } from "vitest";
import type { Id, Session } from "@amo-studio/protocol";
import { SessionLock } from "../features/sessions/session-lock.js";
import { RuntimeBase, type WriteGuard } from "../runtime/runtime.js";
import { Store } from "../store/store.js";
import { MCP_SESSION_PREFIX, MCP_TOKEN_PREFIX } from "../store/kv-keys.js";
import { McpIdentities } from "./identity.js";

// 模型交接 M1-2: the isolation the handoff builds on — one operation at a time per session, and MCP credentials that
// belong to a generation, so the runtime of a replaced binding cannot write (or be identified) under the new one. The
// generation is optional throughout: sessions and runtimes that pass none behave exactly as before.

describe("SessionLock", () => {
  it("runs one session's calls one after another, and different sessions side by side", async () => {
    const lock = new SessionLock();
    const events: string[] = [];
    let running = 0;
    let most = 0;
    const work = (sessionId: string, name: string, ms: number) =>
      lock.withLock(sessionId, async () => {
        running++;
        most = Math.max(most, running);
        events.push(`${name}:start`);
        await new Promise((resolve) => setTimeout(resolve, ms));
        events.push(`${name}:end`);
        running--;
      });

    await Promise.all([work("s-1", "a", 30), work("s-1", "b", 5), work("s-2", "c", 30), work("s-2", "d", 5)]);

    // The second call of a session starts only once the first has finished.
    expect(events.indexOf("a:end")).toBeLessThan(events.indexOf("b:start"));
    expect(events.indexOf("c:end")).toBeLessThan(events.indexOf("d:start"));
    // But the two sessions did work at the same time: nothing crosses sessions.
    expect(most).toBe(2);
  });

  it("frees the session when a call throws, so the next one still runs", async () => {
    const lock = new SessionLock();
    await expect(
      lock.withLock("s-1", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(lock.isLocked("s-1")).toBe(false);
    expect(await lock.withLock("s-1", async () => "next")).toBe("next");
    expect(lock.isLocked("s-1")).toBe(false);
  });

  it("counts a queued call as locked, and never locks another session", async () => {
    const lock = new SessionLock();
    let release = () => {};
    let began = () => {};
    const started = new Promise<void>((resolve) => (began = resolve));
    const held = lock.withLock(
      "s-1",
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
          began();
        }),
    );
    const queued = lock.withLock("s-1", async () => "queued");
    expect(lock.isLocked("s-1")).toBe(true);
    expect(lock.isLocked("s-2")).toBe(false);
    await started;
    release();
    expect(await held).toBeUndefined();
    expect(await queued).toBe("queued");
    expect(lock.isLocked("s-1")).toBe(false);
  });
});

/** The write helpers are protected; this exposes the guard and one write, as a runtime would use them. */
class GuardedRuntime extends RuntimeBase {
  constructor(store: Store) {
    super(store, "codex");
  }
  current(id: Id, generation?: number, bindingId?: Id): boolean {
    return this.isCurrentGeneration(id, generation, bindingId);
  }
  retitle(id: Id, title: string, guard?: WriteGuard): Session {
    return this.updateSession(id, { title }, guard);
  }
}

describe("RuntimeBase 代次守卫", () => {
  const session = { id: "s-guard", title: "before", status: "idle", generation: 2, activeBindingId: "b-2" } as unknown as Session;
  // The store would throw on a write: a stale guard must decide before it ever gets there.
  const store = {
    getSession: (id: Id) => (id === session.id ? session : undefined),
    updateSession: () => {
      throw new Error("a stale write reached the store");
    },
  } as unknown as Store;

  it("accepts the current generation and binding, and drops writes from an old one", () => {
    const runtime = new GuardedRuntime(store);
    const lines: string[] = [];
    runtime.on("log", (line) => lines.push(line));

    expect(runtime.current(session.id, 2, "b-2")).toBe(true);
    // No guard: exactly what every runtime does today.
    expect(runtime.current(session.id)).toBe(true);
    expect(runtime.current(session.id, 1)).toBe(false);
    expect(runtime.current(session.id, undefined, "b-1")).toBe(false);
    // A dropped write returns the session as it is, without touching the store.
    expect(runtime.retitle(session.id, "after", { generation: 1 }).title).toBe("before");
    // One line per dropped write (three guards were stale), none for the two that were current.
    expect(lines).toHaveLength(3);
  });

  it("accepts a guard for a session that has never had a generation", () => {
    const plain = { id: "s-plain", title: "before", status: "idle" } as unknown as Session;
    const plainStore = { getSession: () => plain, updateSession: () => plain } as unknown as Store;
    const runtime = new GuardedRuntime(plainStore);
    expect(runtime.current(plain.id, 7, "b-any")).toBe(true);
  });
});

describe("MCP 凭据代次", () => {
  const store = new Store(":memory:");
  const workspace = store.addWorkspace({ path: "C:\\amo-test\\handoff", name: "handoff" });
  const identities = new McpIdentities(store);
  const newSession = (title: string): Id =>
    store.createSession({ taskId: null, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p-ds", workspaceId: workspace.id, title, status: "idle", writer: "workbench", runtimeRef: null }).id;

  it("rotates a token by generation and refuses the one before it", () => {
    const sessionId = newSession("轮换");
    const first = identities.tokenFor(sessionId);
    expect(identities.sessionFor(first)).toBe(sessionId);
    expect(identities.generationFor(sessionId)).toBe(1);

    const second = identities.rotateForSession(sessionId, 2);
    expect(second).not.toBe(first);
    expect(identities.generationFor(sessionId)).toBe(2);
    expect(identities.sessionFor(second)).toBe(sessionId);
    expect(identities.tokenFor(sessionId)).toBe(second);
    // 旧代次撤销拒绝: the token the replaced binding still carries names nobody.
    expect(identities.sessionFor(first)).toBeNull();

    // A token of an older generation that is still in the table (bound by an older code path) is refused as well.
    const old = identities.issue();
    identities.bind(old, sessionId, 1);
    expect(identities.sessionFor(old)).toBeNull();
    expect(identities.retired(old)).toBe(true);
  });

  it("revokes everything before a generation, and issues the next one after that", () => {
    const sessionId = newSession("撤销");
    identities.tokenFor(sessionId);
    const current = identities.rotateForSession(sessionId, 2);
    expect(identities.revokeBeforeGeneration(sessionId, 3)).toBe(1);
    expect(identities.generationFor(sessionId)).toBe(3);
    expect(identities.sessionFor(current)).toBeNull();

    const next = identities.tokenFor(sessionId);
    expect(next).not.toBe(current);
    expect(identities.sessionFor(next)).toBe(sessionId);
  });

  it("keeps the behaviour of tokens and calls without a generation", () => {
    const sessionId = newSession("兼容");
    const token = identities.tokenFor(sessionId);
    expect(identities.generationFor(sessionId)).toBe(1);
    expect(identities.sessionFor(token)).toBe(sessionId);
    // The same session gets the token it already has, as before.
    expect(identities.tokenFor(sessionId)).toBe(token);

    // issue + bind, the way the runtimes have always done it, still identifies the session.
    const bound = identities.issue();
    identities.bind(bound, sessionId);
    expect(identities.sessionFor(bound)).toBe(sessionId);
    expect(identities.sessionFor("not-a-token")).toBeNull();
    expect(identities.sessionFor(null)).toBeNull();
    expect(identities.retired(bound)).toBe(false);
  });

  afterAll(() => store.close());

  it("does not revive a replaced token after rotate 2, bind, rotate 3 and Host restart", () => {
    const sessionId = newSession("restart");
    store.updateSession(sessionId, { generation: 2 });
    const first = identities.rotateForSession(sessionId, 2);
    const bound = identities.issue();
    identities.bind(bound, sessionId);
    expect(store.getKv(MCP_TOKEN_PREFIX + first)).toBeUndefined();
    expect(JSON.parse(store.getKv(MCP_TOKEN_PREFIX + bound)!.value)).toEqual({ sessionId, generation: 2 });
    store.updateSession(sessionId, { generation: 3 });
    const current = identities.rotateForSession(sessionId, 3);
    const restarted = new McpIdentities(store);
    expect(restarted.sessionFor(first)).toBeNull();
    expect(restarted.sessionFor(bound)).toBeNull();
    expect(restarted.sessionFor(current)).toBe(sessionId);
    expect(restarted.generationFor(sessionId)).toBe(3);
    expect(restarted.tokenFor(sessionId)).toBe(current);
    expect(store.getKv(MCP_TOKEN_PREFIX + first)).toBeUndefined();
    expect(store.getKv(MCP_TOKEN_PREFIX + bound)).toBeUndefined();
  });

  it("compares persisted credentials with the session generation even without an in-memory rotation", () => {
    const sessionId = newSession("persisted");
    const token = identities.tokenFor(sessionId);
    store.updateSession(sessionId, { generation: 3 });
    const restarted = new McpIdentities(store);
    expect(restarted.sessionFor(token)).toBeNull();
    expect(restarted.retired(token)).toBe(true);
    expect(restarted.sessionFor(restarted.tokenFor(sessionId))).toBe(sessionId);
  });

  it("reads legacy string tokens at the migration baseline and removes every stale forward mapping", () => {
    const sessionId = newSession("legacy");
    const otherId = newSession("other");
    store.setKv(MCP_TOKEN_PREFIX + "legacy-a", sessionId);
    store.setKv(MCP_TOKEN_PREFIX + "legacy-b", sessionId);
    store.setKv(MCP_TOKEN_PREFIX + "other", otherId);
    store.setKv(MCP_SESSION_PREFIX + sessionId, "legacy-b");
    const restarted = new McpIdentities(store);
    expect(restarted.sessionFor("legacy-a")).toBe(sessionId);
    store.updateSession(sessionId, { generation: 2 });
    expect(restarted.sessionFor("legacy-a")).toBeNull();
    expect(restarted.revokeBeforeGeneration(sessionId, 2)).toBe(2);
    expect(store.getKv(MCP_TOKEN_PREFIX + "legacy-a")).toBeUndefined();
    expect(store.getKv(MCP_TOKEN_PREFIX + "legacy-b")).toBeUndefined();
    expect(restarted.sessionFor("other")).toBe(otherId);
  });
});
