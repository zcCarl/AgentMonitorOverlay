// Synthetic only: never accepts a database path. Keeps the fixture outside Studio's real data.
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { GovernanceReader } from '../packages/host/dist/features/stats/governance-reader.js';

const folder = mkdtempSync(join(tmpdir(), 'amo-governance-bench-'));
const db = new DatabaseSync(join(folder, 'synthetic.db'));
try {
  db.exec('CREATE TABLE sessions(id TEXT PRIMARY KEY,title TEXT,profile_id TEXT,options TEXT); CREATE TABLE items(session_id TEXT,seq INTEGER,id TEXT UNIQUE,type TEXT,created_at TEXT,body TEXT,PRIMARY KEY(session_id,seq));');
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run('synthetic', '合成会话', 'p', '{}');
  const insert = db.prepare('INSERT INTO items VALUES(?,?,?,?,?,?)');
  const body = JSON.stringify({ text: 'x'.repeat(4096) });
  db.exec('BEGIN');
  for (let i = 0; i < 100000; i++) insert.run('synthetic', i, `i${i}`, i % 250 === 0 ? 'turn' : 'tool', new Date(i * 1000).toISOString(), i % 250 === 0 ? JSON.stringify({ usage: { input: i, output: 10 }, model: 'synthetic' }) : body);
  db.exec('COMMIT');
  const sql = `SELECT i.session_id AS sessionId,s.title,s.profile_id AS fallbackProfile,s.options,i.body FROM items i JOIN sessions s ON s.id=i.session_id WHERE i.type='turn' AND json_extract(i.body,'$.usage') IS NOT NULL ORDER BY i.created_at`;
  const sample = () => { const start = performance.now(); const rows = db.prepare(sql).all(); return { ms: performance.now()-start, count: rows.length, plan: db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() }; };
  let baselineMaxGap = 0, baselineLast = performance.now();
  const baselineTimer = setInterval(() => { const now=performance.now(); baselineMaxGap=Math.max(baselineMaxGap,now-baselineLast); baselineLast=now; }, 2);
  await new Promise(resolve => setTimeout(resolve, 20));
  const before = sample();
  await new Promise(resolve => setTimeout(resolve, 20));
  clearInterval(baselineTimer);
  before.maxTimerGapMs = baselineMaxGap;
  const start = performance.now();
  db.exec("CREATE INDEX items_turn_time ON items(created_at) WHERE type='turn'");
  const indexMs = performance.now()-start;
  const after = sample();
  db.exec('DROP INDEX items_turn_time');
  const reader = new GovernanceReader({ path: join(folder, 'synthetic.db'), db,
    listSessions: () => db.prepare('SELECT id,title FROM sessions').all(),
    getItem: id => { const r = db.prepare('SELECT * FROM items WHERE id=?').get(id); return r ? {...JSON.parse(r.body),id:r.id,seq:r.seq,sessionId:r.session_id,createdAt:r.created_at,type:r.type} : undefined; },
  });
  let ticks = 0, maxGap = 0, last = performance.now();
  const timer = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap,now-last); last = now; ticks++; }, 2);
  try {
    const coldStart = performance.now(); const first = await reader.rows(); const coldMs = performance.now()-coldStart;
    const warmStart = performance.now(); const second = await reader.rows(); const warmMs = performance.now()-warmStart;
    const expectedInput = before.count * 99750 / 2;
    if(first[0]?.input !== expectedInput || JSON.stringify(first)!==JSON.stringify(second))throw new Error('accounting changed');
    const changeStart = performance.now();
    db.prepare('UPDATE items SET body=? WHERE id=?').run(JSON.stringify({usage:{input:123,output:10},model:'synthetic'}),'i0');
    const changed = await reader.rows(); const refreshMs = performance.now()-changeStart;
    if(changed[0]?.input!==expectedInput+123)throw new Error('replacement was not reflected');
    console.log(JSON.stringify({ rows: 100000, nonTurnBodyBytes: body.length, before, indexMs, after, chosen: { coldMs, warmMs, refreshMs, eventLoopTicks: ticks, maxTimerGapMs: maxGap, persistentIndexAdded: false } }, null, 2));
  } finally { clearInterval(timer); await reader.close(); }
} finally {
  db.close();
  if (!folder.startsWith(join(tmpdir(), 'amo-governance-bench-'))) throw new Error('unsafe fixture cleanup path');
  rmSync(folder, { recursive: true, force: true });
}
