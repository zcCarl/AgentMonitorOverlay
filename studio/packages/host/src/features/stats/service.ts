import type { Id, SessionRuntime, TokenStats, TokenStatsDay, TokenStatsModel, TokenStatsRange } from "@amo-studio/protocol";
import { Feature } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import { GovernanceReader } from "./governance-reader.js";

/** YYYY-MM-DD of a time in the Host's time zone (the person's: Studio runs on their machine). */
export function localDate(at: string): string | null {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Turns from before 模型交接 (M1-3) have no frozen profile: they are counted as 未知, never under the session's current one. */
export const UNFROZEN_PROFILE: Id = "unknown";
const UNFROZEN_LABEL = "未知（没有冻结记录）";

type Usage = Omit<TokenStatsDay, "date">;

/** What a turn was frozen under (protocol/entities.ts): enough to attribute it after the session switched profile or model. */
interface TurnMeta {
  runtime: SessionRuntime | null;
  model: string | null;
}

/** One turn's usage and its frozen attribution, read in a single pass. */
interface FrozenTurn extends TurnMeta {
  sessionId: Id;
  startedAt: string;
  input: number;
  cached: number;
  output: number;
  profileId: string | null;
}

/**
 * 设置 → 统计 (2026-10-27): tokens per day and model, counted from scratch each time the page opens (or 重新统计). Every
 * turn of every session counts once — subagents and delegated sessions have their own turns, under their own model —
 * and nothing is stored: the turns are the record.
 *
 * M1-3 (模型交接): each turn now carries the binding/profile/runtime/model it ran under, and those frozen fields decide
 * where its usage goes. A session switching profile later does not move its earlier turns. Turns from before the
 * snapshot existed are grouped as 未知 instead of being guessed from whatever profile the session is on today.
 */
export class StatsFeature extends Feature {
  private usageReader?: GovernanceReader;
  governance() { return (this.usageReader ??= new GovernanceReader(this.store)).rows(); }
  async close(): Promise<void> { await this.usageReader?.close(); }
  tokens(): TokenStats {
    const started = performance.now();
    const days = new Map<string, TokenStatsDay>();
    const meta = new Map<Id, TurnMeta>();
    let turns = 0;
    this.eachTurn((t, date) => {
      const key = `${date}|${t.profileId}`;
      let day = days.get(key);
      if (!day) days.set(key, (day = { date, ...empty(t.profileId) }));
      remember(meta, t.profileId, t);
      add(day, t);
      turns += 1;
    });
    return {
      generatedAt: new Date().toISOString(),
      ms: Math.round(performance.now() - started),
      turns,
      days: [...days.values()].sort((a, b) => (a.date === b.date ? a.profileId.localeCompare(b.profileId) : a.date < b.date ? -1 : 1)),
      models: this.modelsOf(days.values(), meta),
    };
  }

  /**
   * 按时间段查 (2026-11-10, the user: 统计里面加日期时间选择，可以列出指定日期时间的数据统计): the turns that started in
   * [from, to), per model — to the minute, where the charts go by day.
   */
  tokensBetween(from: unknown, to: unknown): TokenStatsRange {
    const started = performance.now();
    const a = typeof from === "string" ? new Date(from) : null;
    const b = typeof to === "string" ? new Date(to) : null;
    if (!a || !b || Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) throw new HostError("bad_request", "from 和 to 要写成时间，例如 2026-11-10T08:00:00+08:00");
    if (a.getTime() >= b.getTime()) throw new HostError("bad_request", "开始时间要早于结束时间");
    const rows = new Map<Id, Usage>();
    const meta = new Map<Id, TurnMeta>();
    let turns = 0;
    this.eachTurn((t) => {
      const at = new Date(t.startedAt).getTime();
      if (at < a.getTime() || at >= b.getTime()) return;
      let row = rows.get(t.profileId);
      if (!row) rows.set(t.profileId, (row = empty(t.profileId)));
      remember(meta, t.profileId, t);
      add(row, t);
      turns += 1;
    });
    const list = [...rows.values()].sort((x, y) => y.input + y.cached + y.output - (x.input + x.cached + x.output));
    return { from: a.toISOString(), to: b.toISOString(), generatedAt: new Date().toISOString(), ms: Math.round(performance.now() - started), turns, rows: list, models: this.modelsOf(list, meta) };
  }

  /** Every turn with usage, with its frozen profile and the local day it started. */
  private eachTurn(fn: (t: { profileId: Id; startedAt: string; input: number; cached: number; output: number } & TurnMeta, date: string) => void): void {
    for (const t of this.frozenTurns()) {
      const date = localDate(t.startedAt);
      const input = Number(t.input) || 0, cached = Number(t.cached) || 0, output = Number(t.output) || 0;
      if (!date || input + output <= 0) continue;
      const profileId = typeof t.profileId === "string" && t.profileId ? t.profileId : UNFROZEN_PROFILE;
      fn({ profileId, startedAt: t.startedAt, runtime: t.runtime ?? null, model: t.model ?? null, input, cached, output }, date);
    }
  }

  /**
   * The turn rows 设置 → 统计 needs, in one pass. The SQL lives here rather than in Store.listTurnUsage because the
   * frozen snapshot columns are this feature's concern (M1-3) and store/ belongs to the parallel handoff change.
   * `profileId` is null on turns from before the snapshot; `runtime`/`model` are null when nobody froze them.
   */
  private frozenTurns(): FrozenTurn[] {
    return this.store.db
      .prepare(
        `SELECT session_id AS sessionId, COALESCE(json_extract(body, '$.startedAt'), created_at) AS startedAt,
                COALESCE(json_extract(body, '$.usage.input'), 0) AS input, COALESCE(json_extract(body, '$.usage.cachedInput'), 0) AS cached,
                COALESCE(json_extract(body, '$.usage.output'), 0) AS output,
                json_extract(body, '$.profileId') AS profileId, json_extract(body, '$.runtime') AS runtime, json_extract(body, '$.model') AS model
           FROM items WHERE type = 'turn' AND json_extract(body, '$.usage') IS NOT NULL`,
      )
      .all() as unknown as FrozenTurn[];
  }

  /** The models used, with the frozen runtime/model of a channel that no longer exists (a deleted profile). */
  private modelsOf(rows: Iterable<{ profileId: Id }>, meta: Map<Id, TurnMeta>): TokenStatsModel[] {
    const used = new Set([...rows].map((d) => d.profileId));
    return [...used].map((id) => {
      if (id === UNFROZEN_PROFILE) return { profileId: id, label: UNFROZEN_LABEL, runtime: null, model: null, removed: false };
      const p = this.profiles.find((x) => x.id === id);
      // The turn's frozen model wins over the channel's default: `model` on a profile is only what it starts with.
      if (p) return { profileId: id, label: p.label, runtime: p.runtime, model: meta.get(id)?.model ?? p.model ?? null, removed: false };
      const frozen = meta.get(id);
      return { profileId: id, label: id, runtime: frozen?.runtime ?? null, model: frozen?.model ?? null, removed: true };
    });
  }
}

const empty = (profileId: Id): Usage => ({ profileId, input: 0, cached: 0, output: 0, turns: 0 });

/** The first frozen runtime/model seen for a profile, filling the model in when an earlier turn had none. */
function remember(meta: Map<Id, TurnMeta>, profileId: Id, t: TurnMeta): void {
  const seen = meta.get(profileId);
  if (!seen) meta.set(profileId, { runtime: t.runtime, model: t.model });
  else if (seen.model === null && t.model !== null) seen.model = t.model;
}

function add(u: Usage, t: { input: number; cached: number; output: number }): void {
  // The runtimes' input includes what came from the cache.
  u.input += Math.max(0, t.input - t.cached);
  u.cached += Math.min(t.cached, t.input);
  u.output += t.output;
  u.turns += 1;
}
