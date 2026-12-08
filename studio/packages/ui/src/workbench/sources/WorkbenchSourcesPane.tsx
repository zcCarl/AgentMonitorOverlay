import { useEffect, useRef, useState } from "react";
import type { Task, Workspace } from "@amo-studio/protocol";
import { formatWhen } from "../../attach/refs.js";
import { readStored, writeStored } from "../../lib/stored.js";
import { LinearConnection } from "./SourceConnection.js";
import { getWorkbenchSources, errorMessage, unwrap, type IssueFilter, type IssueProvider, type IssueQuery, type SourceIssue, type SourcesPage, type WorkbenchSourcesBridge } from "./bridge.js";
import "./workbench-sources.css";

interface Props {
  workspaces: readonly Workspace[];
  workspaceId?: string;
  onOpenTask?(task: Pick<Task, "id" | "workspaceId">): void;
}

const PROVIDERS = [{ id: "github", name: "GitHub" }, { id: "linear", name: "Linear" }] as const;
const REPO_PREF = "amo.workbench.sources.github";
const INITIAL: SourcesPage<SourceIssue> = { items: [], nextCursor: null };

export function WorkbenchSourcesPane(props: Props) {
  const bridge = getWorkbenchSources();
  const [provider, setProvider] = useState<IssueProvider>("github");
  return <section className="wbs-pane" aria-label="外部事项">
    <header className="wbs-head">
      <strong>外部事项</strong>
      <nav className="wbs-tabs" aria-label="事项来源">
        {PROVIDERS.map((entry) => <button type="button" key={entry.id} aria-current={provider === entry.id ? "page" : undefined} onClick={() => setProvider(entry.id)}>{entry.name}</button>)}
      </nav>
    </header>
    {bridge ? <SourcesBrowser key={provider} provider={provider} bridge={bridge} {...props} />
      : <p className="wbs-muted">请在支持外部事项的桌面版 AMO Studio 中打开。</p>}
  </section>;
}

function SourcesBrowser({ provider, bridge, workspaces, workspaceId, onOpenTask }: Props & { provider: IssueProvider; bridge: WorkbenchSourcesBridge }) {
  const [repo, setRepo] = useState(() => readStored(REPO_PREF) || "");
  const [team, setTeam] = useState("");
  const [search, setSearch] = useState("");
  const [state, setState] = useState<IssueFilter>("open");
  const [submitted, setSubmitted] = useState<IssueQuery | null>(null);
  const [result, setResult] = useState(INITIAL);
  const [selected, setSelected] = useState<string | null>(null);
  const [destination, setDestination] = useState(workspaceId ?? "");
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const request = useRef(0);
  const scope = provider === "github" ? repo.trim() : team;
  const project = workspaces.find((item) => item.id === destination && !item.archivedAt && !item.builtin);
  const projects = workspaces.filter((item) => !item.archivedAt && !item.builtin);
  const issue = result.items.find((item) => item.id === selected) ?? result.items[0];
  const loadedScope = submitted?.scope;
  const comparable = provider === "github" ? scope.toLowerCase() : scope;
  const current = loadedScope !== undefined && (provider === "github" ? loadedScope.toLowerCase() : loadedScope) === comparable;

  useEffect(() => {
    if (workspaceId) setDestination(workspaceId);
  }, [workspaceId]);

  useEffect(() => () => { request.current++; }, []);

  async function read(query: IssueQuery, append = false) {
    const version = ++request.current;
    setBusy(true);
    setError("");
    setNotice("");
    if (!append) {
      setSubmitted(query);
      setResult(INITIAL);
      setSelected(null);
    }
    try {
      const next = unwrap(await bridge.list(query));
      if (version !== request.current) return;
      setResult((previous) => append ? {
        items: [...new Map([...previous.items, ...next.items].map((item) => [item.id, item])).values()],
        nextCursor: next.nextCursor,
        partial: previous.partial || next.partial,
      } : next);
      if (provider === "github") writeStored(REPO_PREF, query.scope);
    } catch (failure) {
      if (version === request.current) setError(errorMessage(failure));
    } finally {
      if (version === request.current) setBusy(false);
    }
  }

  async function importTask(source: SourceIssue) {
    if (!project || !submitted || !current || importing || busy) return;
    setImporting(true);
    setError("");
    setNotice("");
    try {
      const result = unwrap(await bridge.importIssue({ provider, scope: submitted.scope, id: source.sourceId, workspaceId: project.id }));
      setResult((page) => ({ ...page, items: page.items.map((item) => item.id === source.id ? {
        ...item, imported: { taskId: result.task.id, workspaceId: result.task.workspaceId, archived: !!result.task.archivedAt },
      } : item) }));
      setNotice(result.created ? "已导入到 AMO 待办。" : "这个事项已经有对应的 AMO 任务。");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setImporting(false);
    }
  }

  return <>
    {provider === "linear" && <LinearConnection bridge={bridge} team={team} onTeam={(id) => {
      setTeam(id);
      request.current++;
      setResult(INITIAL);
      setSubmitted(null);
      setSelected(null);
      setBusy(false);
      setError("");
      setNotice("");
    }} />}
    <form className="wbs-search-form" onSubmit={(event) => {
      event.preventDefault();
      if (!scope || importing || busy) return;
      void read({ provider, scope, query: search.trim(), state });
    }}>
      {provider === "github" && <label className="wbs-field"><span>GitHub 仓库</span><input className="field" placeholder="所有者/仓库名" maxLength={140} value={repo} onChange={(event) => setRepo(event.currentTarget.value)} required /></label>}
      <label className="wbs-field"><span>搜索</span><input className="field" type="search" placeholder="标题或正文" value={search} maxLength={120} onChange={(event) => setSearch(event.currentTarget.value)} /></label>
      <label className="wbs-field"><span>状态</span><select className="field" value={state} onChange={(event) => setState(event.currentTarget.value as IssueFilter)}>
        <option value="open">打开</option><option value="closed">已关闭</option><option value="all">全部</option>
      </select></label>
      <button className="wbs-button" type="submit" disabled={!scope || busy || importing}>读取事项</button>
    </form>
    {error && <p className="wbs-error" role="alert">{error}</p>}
    {notice && <p className="wbs-notice" role="status">{notice}</p>}
    {!current && !busy && <p className="wbs-muted">{provider === "github" ? "选择仓库后，使用本机 GitHub CLI 登录读取事项。" : "连接 Linear 并选择团队后读取事项。"}</p>}
    {busy && <p className="wbs-muted" role="status">正在读取事项…</p>}
    {current && !busy && !error && !issue && !result.nextCursor && <p className="wbs-muted">没有匹配的事项。</p>}
    {current && (issue || result.nextCursor) && <div className="wbs-split">
      <div className="wbs-list" aria-label="事项列表">
        {result.items.map((item) => <button key={item.id} type="button" className="wbs-row" aria-pressed={item.id === issue?.id} onClick={() => setSelected(item.id)}>
          <span className="wbs-row-title"><code>{item.reference}</code><strong>{item.title}</strong></span>
          <span className="wbs-row-meta"><span>{item.state}</span>{item.imported && <span className="wbs-imported">已导入</span>}
            {item.updatedAt && <time dateTime={item.updatedAt}>{formatWhen(item.updatedAt)}</time>}</span>
        </button>)}
        {result.nextCursor && submitted && <button type="button" className="wbs-button more" disabled={busy || importing} onClick={() => void read({ ...submitted, cursor: result.nextCursor! }, true)}>加载更多</button>}
        {result.partial && <p className="wbs-muted">结果较多或暂不完整，可以缩小搜索范围。</p>}
      </div>
      {issue && <article className="wbs-issue" aria-label="事项详情">
        <header className="wbs-issue-head">
          <div><code>{issue.reference}</code><h2>{issue.title}</h2></div>
          <button type="button" className="wbs-button" onClick={() => void window.amo?.openExternal?.(issue.url)}>打开原事项</button>
        </header>
        <div className="wbs-issue-body">{issue.body || "没有事项描述。"}</div>
        <footer className="wbs-issue-actions">
          {issue.imported
            ? <><span className="wbs-imported">已导入 {workspaces.find((item) => item.id === issue.imported?.workspaceId)?.name ?? "AMO"}</span>
              {issue.imported.archived ? <span className="wbs-muted">任务已归档</span> : onOpenTask && <button type="button" className="wbs-button" onClick={() => {
                if (issue.imported) onOpenTask({ id: issue.imported.taskId, workspaceId: issue.imported.workspaceId });
              }}>打开 AMO 任务</button>}</>
            : <><label className="wbs-field"><span>导入到项目</span><select className="field" value={project?.id ?? ""} onChange={(event) => setDestination(event.currentTarget.value)}>
              <option value="">选择项目</option>{projects.map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}
            </select></label>
              <button type="button" className="wbs-button primary" disabled={!project || importing || busy} onClick={() => void importTask(issue)}>{importing ? "正在导入…" : "导入到 AMO 待办"}</button></>}
        </footer>
      </article>}
    </div>}
  </>;
}
