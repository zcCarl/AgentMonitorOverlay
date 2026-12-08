import { useEffect, useMemo, useState } from "react";
import type { GitLog } from "@amo-studio/protocol";
import { call, type HostLink } from "../../host/client.js";
import { filterCommits, shortSha } from "../../gitreview/history.js";
import { formatWhen } from "../../attach/refs.js";
import { commitGraph, type CommitGraphRow } from "./graph.js";

const LANE_COLORS = ["#7398e4", "#57b88c", "#bd81d8", "#d99764", "#6eb6c7"];
const laneX = (index: number) => 8 + index * 10;

function GraphRow({ row, width }: { row: CommitGraphRow; width: number }) {
  return (
    <svg aria-hidden="true" className="wbg-graph" width={laneX(width)} height="32" viewBox={"0 0 " + laneX(width) + " 32"}>
      {row.incoming.map((lane) => <path key={lane} d={"M " + laneX(lane) + " 0 V 16"} stroke={LANE_COLORS[lane % LANE_COLORS.length]} strokeWidth="1.5" fill="none" />)}
      {row.outgoing.map(({ from, to }) => <path key={from + ":" + to} d={"M " + laneX(from) + " 16 C " + laneX(from) + " 23 " + laneX(to) + " 23 " + laneX(to) + " 32"} stroke={LANE_COLORS[to % LANE_COLORS.length]} strokeWidth="1.5" fill="none" />)}
      <circle cx={laneX(row.lane)} cy="16" r="3" fill="var(--wbg-surface)" stroke={LANE_COLORS[row.lane % LANE_COLORS.length]} strokeWidth="1.5" />
    </svg>
  );
}

export function WorkbenchGitHistory({ link, workspaceId, refresh, onOpen }: { link: HostLink; workspaceId: string; refresh: number; onOpen(sha: string): void }) {
  const [log, setLog] = useState<GitLog | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(80);
  useEffect(() => {
    let active = true;
    setError("");
    void call(link, "GET /api/workspaces/:id/git/log", { id: workspaceId }, undefined, { limit: String(limit) }).then(
      (next) => { if (active) setLog(next); },
      (failure: unknown) => { if (active) setError(failure instanceof Error ? failure.message : String(failure)); },
    );
    return () => { active = false; };
  }, [link, workspaceId, refresh, limit]);

  const commits = useMemo(() => filterCommits(log?.commits ?? [], query), [log, query]);
  const graph = useMemo(() => commitGraph(commits), [commits]);
  return (
    <section className="wbg-history" aria-label="提交历史">
      <div className="wbg-section-head">
        <strong>提交历史</strong>
        <input className="field wbg-filter" type="search" placeholder="搜索说明、作者或哈希" aria-label="搜索提交" value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
      </div>
      {error && <div className="wbg-error" role="alert">{error}</div>}
      {!log && !error && <p className="wbg-muted">正在读取提交…</p>}
      {log && commits.length === 0 && <p className="wbg-muted">{query ? "没有匹配的提交。" : "还没有提交。"}</p>}
      <ol className="wbg-commits">
        {commits.map((commit, index) => (
          <li key={commit.sha}>
            <button type="button" className="wbg-commit" onClick={() => onOpen(commit.sha)} title={commit.sha + "\n" + commit.author + " · " + commit.date}>
              {!query.trim() && <GraphRow row={graph.rows[index]!} width={graph.width} />}
              <span className="wbg-commit-title">{commit.subject}</span>
              <span className="wbg-commit-author">{commit.author}</span>
              <time dateTime={commit.date}>{formatWhen(commit.date)}</time>
              <code>{shortSha(commit.sha)}</code>
            </button>
          </li>
        ))}
      </ol>
      {log?.truncated && (limit < 500 ? <button className="wbg-button" type="button" onClick={() => setLimit((count) => Math.min(500, count + 80))}>加载更早的提交</button> : <p className="wbg-muted">这里显示最近 500 个提交。</p>)}
    </section>
  );
}
