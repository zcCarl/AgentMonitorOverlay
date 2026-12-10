import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliRecord } from "../../core/purging.js";
import type { ModelProfile, Session, SessionRuntime } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { RETENTION_KEY } from "../../core/retention.js";
import { amoToolsFor } from "../../mcp/tools.js";
import { textOf } from "../../mcp/tool-kit.js";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { UNFROZEN_PROFILE } from "../stats/service.js";

// M1-3 (模型交接): stats follow each turn's frozen profile/model, 彻底删除 reaches every native record a session's
// bindings left behind, and an agent can page its own history back through session_history_read.

const PROFILES: ModelProfile[] = [
  { id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" },
  { id: "p-claude", label: "Claude", runtime: "claude", provider: "anthropic", model: null },
];

let root: string;
let servers: FakeServers;
let store: Store;
let host: HostService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-m13-"));
  mkdirSync(join(root, "alpha"));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  host = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
});

afterEach(async () => {
  store?.close();
  await servers?.close();
  removeTempDir(root);
});

function session(profileId: string, runtime: SessionRuntime, workspaceId: string, taskId: string | null = null, runtimeRef: string | null = null): Session {
  return store.createSession({ taskId, topicId: null, parentId: null, kind: "main", runtime, profileId, workspaceId, title: "统计", status: "idle", writer: "workbench", runtimeRef });
}

let n = 0;
function turn(sessionId: string, startedAt: string, usage: { input: number; cachedInput: number; output: number }, frozen?: { profileId: string; runtime: SessionRuntime; model?: string }): void {
  n += 1;
  store.appendItem({ id: `t${n}`, sessionId, type: "turn", turnId: `turn-${n}`, state: "completed", startedAt, createdAt: startedAt, ...(frozen ?? {}), usage: { ...usage, reasoning: 0 } } as never);
}

describe("stats attribute turns by their frozen snapshot (M1-3)", () => {
  it("keeps old turns under the profile and model they ran on after the session switches, and names unfrozen turns 未知", async () => {
    const ws = host.projects.addWorkspace({ path: join(root, "alpha") });
    const task = (await host.tasks.createTask({ title: "统计", workspaceId: ws.id })).task;
    const s = session("p-ds", "codex", ws.id, task.id);
    const day1 = new Date(2026, 9, 26, 10).toISOString();
    const day2 = new Date(2026, 9, 27, 10).toISOString();

    turn(s.id, day1, { input: 1000, cachedInput: 600, output: 50 }, { profileId: "p-ds", runtime: "codex", model: "ds-model" });
    // The session moves to Claude; the turn above must stay under DS.
    store.updateSession(s.id, { profileId: "p-claude", runtime: "claude", options: { model: "claude-x" } });
    turn(s.id, day2, { input: 200, cachedInput: 100, output: 20 }, { profileId: "p-claude", runtime: "claude", model: "claude-x" });
    // A turn from before the snapshot: not guessed as p-claude, which the session is on now.
    turn(s.id, day2, { input: 50, cachedInput: 0, output: 5 });

    const stats = host.stats.tokens();
    expect(stats.turns).toBe(3);
    expect(stats.days).toEqual([
      { date: "2026-10-26", profileId: "p-ds", input: 400, cached: 600, output: 50, turns: 1 },
      { date: "2026-10-27", profileId: "p-claude", input: 100, cached: 100, output: 20, turns: 1 },
      { date: "2026-10-27", profileId: UNFROZEN_PROFILE, input: 50, cached: 0, output: 5, turns: 1 },
    ]);
    const models = (id: string) => stats.models.find((m) => m.profileId === id)!;
    expect(models("p-ds")).toMatchObject({ label: "DS", runtime: "codex", model: "ds-model", removed: false });
    expect(models("p-claude")).toMatchObject({ label: "Claude", runtime: "claude", model: "claude-x", removed: false });
    expect(models(UNFROZEN_PROFILE).label).toContain("未知");
    expect(models(UNFROZEN_PROFILE).removed).toBe(false);

    // 按时间段查 reads the same frozen fields.
    const range = host.stats.tokensBetween(new Date(2026, 9, 26).toISOString(), new Date(2026, 9, 28).toISOString());
    expect(range.turns).toBe(3);
    expect(range.rows.map((r) => r.profileId).sort()).toEqual(["p-claude", "p-ds", UNFROZEN_PROFILE]);
  });
});

describe("datamgmt walks every session binding when deleting native records (M1-3)", () => {
  it("deletes the records of detached and superseded bindings once, and leaves one another live session still references", async () => {
    const ws = host.projects.addWorkspace({ path: join(root, "alpha") });
    const s = session("p-ds", "codex", ws.id);
    // A session that ran on another profile and came back: three bindings, one native ref shared twice.
    store.createSessionBinding({ sessionId: s.id, profileId: "p-ds", runtime: "codex", runtimeRef: "thread-a", generation: 1, namespaceFingerprint: "ns", status: "superseded" });
    store.createSessionBinding({ sessionId: s.id, profileId: "p-claude", runtime: "codex", runtimeRef: "thread-b", generation: 2, namespaceFingerprint: "ns", status: "detached" });
    store.createSessionBinding({ sessionId: s.id, profileId: "p-ds", runtime: "codex", runtimeRef: "thread-b", generation: 3, namespaceFingerprint: "ns", status: "active" });
    store.createSessionBinding({ sessionId: s.id, profileId: "p-ds", runtime: "codex", runtimeRef: "thread-c", generation: 4, namespaceFingerprint: "ns", status: "detached" });
    // Another live session still points at thread-b: its record must stay.
    session("p-ds", "codex", ws.id, null, "thread-b");
    store.setKv(RETENTION_KEY, JSON.stringify({ records: true }));
    const forget = vi.fn(async (_r: CliRecord) => undefined);
    host.runtime.forget = forget;

    await host.sessions.archive(s.id);
    expect(await host.data.preview("session", s.id)).toMatchObject({ sessions: 1, records: 3 });
    await host.data.purge("session", s.id);
    await host.data.settled();

    expect(forget.mock.calls.map(([r]) => `${r.runtime}:${r.ref}:${r.profileId}`).sort()).toEqual(["codex:thread-a:p-ds", "codex:thread-c:p-ds"]);
  });
});

describe("session_history_read (M1-3)", () => {
  function historyTool(sessionId: string | null) {
    return amoToolsFor(host, sessionId ? { sessionId } : null).find((t) => t.name === "session_history_read")!;
  }
  async function read(sessionId: string | null, args: Record<string, unknown>) {
    const r = await historyTool(sessionId).run(args);
    return { isError: r.isError === true, text: textOf(r.content[0]!), data: r.isError ? null : JSON.parse(textOf(r.content[0]!)) };
  }

  it("pages the caller's own history, slices long text, and never reads another session", async () => {
    const ws = host.projects.addWorkspace({ path: join(root, "alpha") });
    const s = session("p-ds", "codex", ws.id);
    for (let i = 1; i <= 55; i++) store.appendItem({ id: `i${i}`, sessionId: s.id, type: "user", text: i === 1 ? "abcdefghij" : `第${i}条`, createdAt: new Date().toISOString() });
    const other = session("p-ds", "codex", ws.id);
    store.appendItem({ id: "secret", sessionId: other.id, type: "user", text: "别人的历史", createdAt: new Date().toISOString() });

    const first = await read(s.id, {});
    expect(first.isError).toBe(false);
    expect(first.data).toMatchObject({ sessionId: s.id, nextAfterSeq: 20, nextTextOffset: null });
    expect(first.data.items).toHaveLength(20);
    expect(first.data.items[0].id).toBe("i1");

    // The cap is 50 whatever the caller asks for, and afterSeq continues from there.
    const capped = await read(s.id, { limit: 100 });
    expect(capped.data.items).toHaveLength(50);
    expect(capped.data.nextAfterSeq).toBe(50);
    const rest = await read(s.id, { afterSeq: capped.data.nextAfterSeq });
    expect(rest.data.items.map((i: { id: string }) => i.id)).toEqual(["i51", "i52", "i53", "i54", "i55"]);
    expect(rest.data.nextAfterSeq).toBeNull();

    // An item longer than the budget comes in slices; the text cannot be had from another session by id.
    const part = await read(s.id, { itemId: "i1", maxCharsPerItem: 4 });
    expect(part.data.items[0]).toMatchObject({ id: "i1", text: "abcd" });
    expect(part.data.nextTextOffset).toBe(4);
    const next = await read(s.id, { itemId: "i1", maxCharsPerItem: 4, textOffset: 4 });
    expect(next.data.items[0]).toMatchObject({ text: "efgh" });
    expect(next.data.nextTextOffset).toBe(8);
    const cross = await read(s.id, { itemId: "secret" });
    expect(cross.data.items).toEqual([]);
    expect(cross.data.nextTextOffset).toBeNull();
  });

  it("refuses a caller without a live session identity", async () => {
    const anonymous = await read(null, {});
    expect(anonymous.isError).toBe(true);
    expect(anonymous.text).toContain("没有 AMO 会话身份");
    const gone = await read("s-gone", {});
    expect(gone.isError).toBe(true);
    expect(gone.text).toContain("不存在");
  });
});
