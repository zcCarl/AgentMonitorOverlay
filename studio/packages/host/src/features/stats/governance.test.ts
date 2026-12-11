import { expect, it } from "vitest";
import type { SessionItem } from "@amo-studio/protocol";
import { selectionFixture } from "../model-selection/selection.test-support.js";
import { GovernanceReader } from "./governance-reader.js";

it("reads off-thread, shares the first scan, and tracks replacements, rollback and deletion without UI events", async () => {
  const f = await selectionFixture();
  const turn = (id: string, input: number, at: string, extra = {}): SessionItem => f.store.appendItem({ id, sessionId: f.caller.id, type: "turn", turnId: id, state: "completed", startedAt: at, createdAt: at, profileId: "frozen", model: "m1", usage: { input, cachedInput: 30, cacheWrite: 20, output: 7, reasoning: 0, context: input, ...extra } });
  try {
    const first = turn("t1", 100, "2026-01-01", { status: "partial" });
    turn("t2", 200, "2026-01-02", { source: "log" });
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    const a = f.service.stats.governance(), b = f.service.stats.governance();
    // Changes during the snapshot are reconciled by id. The snapshot may already contain this value: no double count.
    f.store.replaceItem({ ...first, usage: { input: 300, cachedInput: 30, cacheWrite: 20, output: 7, reasoning: 0, context: 300, status: "partial" } } as SessionItem);
    const [rows, concurrent] = await Promise.all([a, b]);
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
    expect(concurrent).toEqual(rows);
    expect(rows).toMatchObject([{ profileId: "frozen", model: "m1", input: 400, cacheWrite: 40, cacheRead: 60, output: 14, context: 200, partialTurns: 1, recoveredTurns: 1 }]);
    expect(() => f.store.transaction(() => { turn("rollback", 9999, "2026-02-01"); throw new Error("rollback"); })).toThrow("rollback");
    expect(await f.service.stats.governance()).toEqual(rows);
    f.store.replaceItem({ ...f.store.getItem("t2"), usage: undefined } as SessionItem);
    expect(await f.service.stats.governance()).toMatchObject([{ input: 250, context: 300, recoveredTurns: 0 }]);
    f.store.deleteItemsThrough(f.caller.id, first.seq);
    expect(await f.service.stats.governance()).toEqual([]);
    // Temporary bookkeeping must not add a persistent schema object or an index migration.
    expect(f.store.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'governance_%'").all()).toEqual([]);
  } finally { await f.service.stats.close(); await f.close(); }
});

it("keeps frozen model groups, latest valid context, zero usage and equal-time sequence order", async () => {
  const f = await selectionFixture();
  try {
    for (const [i, meta] of [
      { profileId: "p1", model: "a", effort: "high", usage: { input: 20, cachedInput: 30, cacheWrite: 10, output: 1, context: 10 } },
      { profileId: "p1", model: "a", usage: { input: 0, cachedInput: 0, output: 0, context: 0 } },
      { profileId: "p2", model: "b", usage: { input: 4, cachedInput: 0, output: 0, status: "recovered" } },
      { usage: { input: 0, cachedInput: 0, output: 0 } },
      {},
    ].entries()) f.store.appendItem({ id: `t${i}`, sessionId: f.caller.id, type: "turn", turnId: `t${i}`, state: "completed", startedAt: "2026-01-01", createdAt: "2026-01-01", ...meta } as never);
    expect(await f.service.stats.governance()).toMatchObject([
      { profileId: "p1", model: "a", effort: "high", input: 0, cacheRead: 30, cacheWrite: 10, context: 0 },
      { profileId: "p2", model: "b", recoveredTurns: 1 },
      { profileId: "__unfrozen__", model: null, input: 0 },
    ]);
  } finally { await f.service.stats.close(); await f.close(); }
});

it("surfaces a read failure, retries after repair, and releases the reader on close", async () => {
  const f = await selectionFixture();
  const reader = new GovernanceReader(f.store);
  try {
    f.store.db.exec("ALTER TABLE items RENAME TO unavailable_items");
    await expect(reader.rows()).rejects.toThrow(/no such table/);
    f.store.db.exec("ALTER TABLE unavailable_items RENAME TO items");
    expect(await reader.rows()).toEqual([]);
    await reader.close();
    await expect(reader.rows()).rejects.toThrow("已关闭");
    expect(f.store.db.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'governance_%'").all()).toEqual([]);
  } finally { await reader.close(); await f.close(); }
});

it("cancels an initial background read before the database is closed", async () => {
  const f = await selectionFixture();
  const reader = new GovernanceReader(f.store);
  try {
    const pending = expect(reader.rows()).rejects.toThrow("关闭");
    await reader.close();
    await pending;
  } finally { await reader.close(); await f.close(); }
});
