import { Worker } from "node:worker_threads";
import type { SessionItem, GovernanceUsageRow } from "@amo-studio/protocol";
import type { Store } from "../../store/store.js";
import { aggregateGovernance, type UsageTurn } from "./governance.js";

// A cold database can take seconds to scan. Do that on a read-only connection off the Host thread, with no startup
// migration or write lock. Connection-local TEMP triggers track changed turn ids, including recovery/import writes
// that do not emit UI events. They roll back with the write and never alter the persistent schema. Studio has one writer.
const READ = `
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(workerData, {readOnly:true});
try {
  const rows = [];
  for (const r of db.prepare("SELECT id,session_id AS sessionId,seq,created_at AS createdAt,body FROM items WHERE type='turn'").iterate()) {
    const t = JSON.parse(r.body);
    if(t.usage) rows.push({id:r.id,sessionId:r.sessionId,seq:r.seq,createdAt:r.createdAt,profileId:t.profileId,model:t.model,effort:t.effort,usage:t.usage});
  }
  parentPort.postMessage(rows);
} finally { db.close(); }
`;

export class GovernanceReader {
  private turns = new Map<string, UsageTurn>();
  private pending?: Promise<void>;
  private loaded = false;
  private closed = false;
  private worker?: Worker;
  private reject?: (error: Error) => void;
  constructor(private readonly store: Store) {
    store.db.exec(`
      CREATE TEMP TABLE governance_dirty(id TEXT PRIMARY KEY);
      CREATE TEMP TRIGGER governance_insert AFTER INSERT ON main.items WHEN NEW.type='turn'
        BEGIN INSERT OR REPLACE INTO governance_dirty VALUES(NEW.id); END;
      CREATE TEMP TRIGGER governance_update AFTER UPDATE ON main.items WHEN NEW.type='turn' OR OLD.type='turn'
        BEGIN INSERT OR REPLACE INTO governance_dirty VALUES(OLD.id); INSERT OR REPLACE INTO governance_dirty VALUES(NEW.id); END;
      CREATE TEMP TRIGGER governance_delete AFTER DELETE ON main.items WHEN OLD.type='turn'
        BEGIN INSERT OR REPLACE INTO governance_dirty VALUES(OLD.id); END;
    `);
  }

  private refresh(): void {
    const dirty = this.store.db.prepare("SELECT id FROM temp.governance_dirty").all() as { id: string }[];
    for (const { id } of dirty) {
      const turn = this.store.getItem(id);
      if (turn?.type === "turn" && turn.usage) this.turns.set(id, usageTurn(turn));
      else this.turns.delete(id);
    }
    this.store.db.exec("DELETE FROM temp.governance_dirty");
  }

  async rows(): Promise<GovernanceUsageRow[]> {
    if (this.closed) throw new Error("统计读取已关闭");
    if (!this.loaded) await (this.pending ??= this.load().finally(() => { this.pending = undefined; }));
    if (this.closed) throw new Error("统计读取已关闭");
    // Titles and existence come from current session metadata; changing a title does not rescan transcript bodies.
    this.refresh();
    const titles = new Map(this.store.listSessions().map(s => [s.id, s.title]));
    return aggregateGovernance([...this.turns.values()].filter(t => titles.has(t.sessionId)), titles);
  }

  private async load(): Promise<void> {
    if (this.store.path === ":memory:") throw new Error("治理统计需要独立文件数据库以隔离读取");
    const worker = this.worker = new Worker(READ, { eval: true, execArgv: [], workerData: this.store.path });
    try {
      const rows = await new Promise<UsageTurn[]>((resolve, reject) => {
        this.reject = reject;
        worker.once("message", resolve);
        worker.once("error", reject);
        worker.once("exit", code => { if (code !== 0) reject(new Error(`统计读取进程退出 (${code})`)); });
      });
      this.turns = new Map(rows.map(t => [t.id, t]));
      this.loaded = true;
    } finally {
      this.reject = undefined;
      await worker.terminate();
      if (this.worker === worker) this.worker = undefined;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.reject?.(new Error("统计读取已关闭"));
    await this.worker?.terminate();
    this.turns.clear();
    if (this.store.db.isOpen) this.store.db.exec("DROP TRIGGER IF EXISTS temp.governance_insert; DROP TRIGGER IF EXISTS temp.governance_update; DROP TRIGGER IF EXISTS temp.governance_delete; DROP TABLE IF EXISTS temp.governance_dirty;");
  }
}

function usageTurn(t: Extract<SessionItem, { type: "turn" }>): UsageTurn {
  return { id: t.id, sessionId: t.sessionId, seq: t.seq, createdAt: t.createdAt, profileId: t.profileId, model: t.model, effort: t.effort, usage: t.usage! };
}
