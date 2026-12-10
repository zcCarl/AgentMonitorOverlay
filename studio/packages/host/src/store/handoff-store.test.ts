import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "./store.js";
import { MIGRATIONS } from "./migrations.js";

const stores: Store[] = [];
const dirs: string[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function setup() {
  const store = new Store(":memory:"); stores.push(store);
  const ws = store.addWorkspace({ name: "test", path: "/handoff" });
  const session = store.createSession({ taskId: null, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p1", workspaceId: ws.id, title: "test", status: "idle", writer: "workbench", runtimeRef: null });
  return { store, session };
}
function binding(store: Store, sessionId: string, runtimeRef: string | null = "thread") {
  return store.createSessionBinding({ sessionId, profileId: "p1", runtime: "codex", runtimeRef, generation: 1, namespaceFingerprint: "ns", status: "detached" });
}
describe("model handoff store", () => {
  it("purges bindings and pending handoffs with their session, retaining other sessions", () => {
    const { store, session } = setup();
    const kept = store.createSession({ ...session, id: undefined, title: "kept" });
    for (const id of [session.id, kept.id]) {
      binding(store, id);
      store.createSessionHandoff({ requestId: id, sessionId: id, generation: 1, strategy: "full", deliveryMode: "inline", phase: "prepared" });
    }
    store.setKv(`sessions.fork-context:${session.id}`, "history");
    store.purge({ sessionIds: [session.id], taskIds: [], topicIds: [], workspaceIds: [] });
    expect(store.getSession(session.id)).toBeUndefined();
    expect(store.listSessionBindings(session.id)).toEqual([]);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM session_handoffs WHERE session_id = ?").get(session.id)).toEqual({ n: 0 });
    expect(store.listPendingSessionHandoffs().map((h) => h.sessionId)).toEqual([kept.id]);
    expect(store.listSessionBindings(kept.id)).toHaveLength(1);
    expect(store.getKv(`sessions.fork-context:${session.id}`)).toBeUndefined();
  });

  it("backfills legacy sessions and turns without inventing model or effort", () => {
    const dir = mkdtempSync(join(tmpdir(), "amo-handoff-")); dirs.push(dir);
    const path = join(dir, "old.db"); const db = new DatabaseSync(path);
    db.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    for (const [i, migration] of MIGRATIONS.slice(0, 30).entries()) {
      db.exec(typeof migration === "string" ? migration : migration.sql);
      db.prepare("INSERT INTO schema_migrations VALUES (?, 'old')").run(i + 1);
    }
    db.exec(`INSERT INTO workspaces(id,name,path,created_at) VALUES ('w','test','/legacy','old');
      INSERT INTO sessions(id,kind,runtime,profile_id,workspace_id,title,status,writer,runtime_ref,created_at,updated_at,options) VALUES ('s','main','codex','p','w','old','idle','workbench','old-thread','old','old','{"model":"current-model"}');
      INSERT INTO items(session_id,seq,id,type,created_at,body) VALUES ('s',1,'i','turn','old','{"id":"i","sessionId":"s","type":"turn","turnId":"t","state":"completed","startedAt":"old","createdAt":"old"}');`);
    db.close(); const store = new Store(path); stores.push(store);
    const s = store.getSession("s")!;
    expect(s.generation).toBe(1); expect(s.activeBindingId).toBeTruthy();
    expect(store.getSessionBinding(s.activeBindingId!)).toMatchObject({ sessionId: "s", status: "active", runtimeRef: "old-thread" });
    expect(store.getItem("i")).toMatchObject({ bindingId: s.activeBindingId, profileId: "p", runtime: "codex" });
    expect(store.getItem("i")).not.toHaveProperty("model"); expect(store.getItem("i")).not.toHaveProperty("effort");
  });
  it("keeps multiple bindings of one profile and projects activation atomically", () => {
    const { store, session } = setup(); const first = binding(store, session.id); const second = binding(store, session.id, "next");
    store.activateSessionBinding(session.id, first.bindingId);
    const updated = store.updateSessionBinding(second.bindingId, { runtime: "claude", generation: 2 });
    expect(updated.runtime).toBe("claude");
    const active = store.activateSessionBinding(session.id, second.bindingId, { options: { model: "test" }, pendingHandoff: null });
    expect(active).toMatchObject({ activeBindingId: second.bindingId, generation: 2, runtime: "claude", profileId: "p1", runtimeRef: "next", options: { model: "test" }, pendingHandoff: null });
    expect(store.getSessionBinding(first.bindingId)?.status).toBe("detached");
    expect(store.listSessionBindings(session.id)).toHaveLength(2);
    expect(store.findReusableBinding(session.id, "p1", "ns")?.bindingId).toBe(second.bindingId);
    expect(store.findReusableBinding(session.id, "p1", "wrong")).toBeUndefined();
    store.db.exec("CREATE TRIGGER fail_projection BEFORE UPDATE ON sessions BEGIN SELECT RAISE(ABORT, 'blocked'); END");
    expect(() => store.activateSessionBinding(session.id, first.bindingId)).toThrow("blocked");
    expect(store.getSessionBinding(second.bindingId)?.status).toBe("active");
    expect(store.getSessionBinding(first.bindingId)?.status).toBe("detached");
  });
  it("persists handoff phases and returns only recoverable handoffs", () => {
    const { store, session } = setup();
    const h = store.createSessionHandoff({ requestId: "r", sessionId: session.id, generation: 1, strategy: "full", deliveryMode: "inline", phase: "prepared" });
    expect(store.listPendingSessionHandoffs()).toHaveLength(1);
    store.updateSessionHandoff(h.handoffId, { phase: "uncertain", includedItemIds: ["a"], error: "lost receipt" });
    expect(store.getSessionHandoff(h.handoffId)).toMatchObject({ phase: "uncertain", includedItemIds: ["a"], error: "lost receipt" });
    expect(store.listPendingSessionHandoffs(session.id)).toHaveLength(1);
    for (const phase of ["accepted", "failed", "superseded"] as const) { store.updateSessionHandoff(h.handoffId, { phase }); expect(store.listPendingSessionHandoffs()).toEqual([]); }
  });
  it("bounds pages and supports text continuation without modifying stored content", () => {
    const { store, session } = setup();
    for (let i = 1; i <= 55; i++) store.appendItem({ id: `i${i}`, sessionId: session.id, type: "user", text: i === 1 ? "abcdefghij" : "ok", createdAt: "now" });
    expect(store.listItemsBounded(session.id).items).toHaveLength(20);
    expect(store.listItemsBounded(session.id, { limit: 100 }).items).toHaveLength(50);
    const page = store.listItemsBounded(session.id, { limit: 2 }); expect(page.nextAfterSeq).toBe(2);
    expect(store.listItemsBounded(session.id, { afterSeq: page.nextAfterSeq!, limit: 2 }).items[0]?.id).toBe("i3");
    const part = store.listItemsBounded(session.id, { itemId: "i1", maxCharsPerItem: 4 });
    expect(part.items[0]).toHaveProperty("text", "abcd"); expect(part.nextTextOffset).toBe(4);
    expect(store.listItemsBounded(session.id, { itemId: "i1", maxCharsPerItem: 4, textOffset: 8 }).items[0]).toHaveProperty("text", "ij");
    expect(store.getItem("i1")).toHaveProperty("text", "abcdefghij");
    expect(store.listItemsBounded("other", { itemId: "i1" }).items).toEqual([]);
  });
  it("preserves tool identity while bounding all text fields to a shared character budget", () => {
    const { store, session } = setup();
    store.appendItem({ id: "tool", sessionId: session.id, type: "tool", name: "long-tool-name", summary: "abc", detail: "defghij", status: "completed", createdAt: "now" });
    const first = store.listItemsBounded(session.id, { itemId: "tool", maxCharsPerItem: 4 });
    expect(first.items[0]).toMatchObject({ name: "long-tool-name", summary: "abc", detail: "d" });
    const next = store.listItemsBounded(session.id, { itemId: "tool", maxCharsPerItem: 4, textOffset: 4 });
    expect(next.items[0]).toMatchObject({ name: "long-tool-name", summary: "", detail: "efgh" });
    expect(next.nextTextOffset).toBe(8);
  });
  it("roundtrips new session fields and remote runtime switches", () => {
    const { store, session } = setup();
    const pendingHandoff = { profileId: "p2", runtime: "claude" as const, options: { model: "m" }, requestedAt: "now" };
    const updated = store.updateSession(session.id, { runtime: "claude", activeBindingId: "b", generation: 3, pendingHandoff });
    expect(store.getSession(session.id)).toEqual(updated);
    const remote = store.putRemoteSession({ ...updated, runtime: "codex", generation: 4, pendingHandoff: null });
    expect(remote).toMatchObject({ runtime: "codex", activeBindingId: "b", generation: 4, pendingHandoff: null });
    const { activeBindingId: _b, generation: _g, pendingHandoff: _h, ...legacy } = remote;
    expect(store.putRemoteSession(legacy)).toMatchObject({ generation: 1, pendingHandoff: null });
  });
  it("allows detached duplicate references and enforces active uniqueness within a namespace", () => {
    const { store, session } = setup(); const a = binding(store, session.id); const b = binding(store, session.id);
    store.activateSessionBinding(session.id, a.bindingId);
    expect(() => store.updateSessionBinding(b.bindingId, { status: "active" })).toThrow();
    store.activateSessionBinding(session.id, b.bindingId);
    expect(store.getSessionBinding(a.bindingId)?.runtimeRef).toBe("thread");
    expect(store.getSessionBinding(a.bindingId)?.status).toBe("detached");
    expect(store.getSessionBinding(b.bindingId)?.status).toBe("active");
  });

});
