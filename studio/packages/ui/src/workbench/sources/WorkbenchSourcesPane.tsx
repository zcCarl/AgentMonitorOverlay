import { useEffect, useRef, useState } from "react";
import type { Task, Workspace } from "@amo-studio/protocol";
import { formatWhen } from "../../attach/refs.js";
import { readStored, writeStored } from "../../lib/stored.js";
import { LinearConnection } from "./SourceConnection.js";
import { getWorkbenchSources, errorMessage, unwrap, type IssueFilter, type IssueProvider, type IssueQuery, type SourceIssue, type SourcesPage, type WorkbenchSourcesBridge } from "./bridge.js";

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
  return <section className="wbs-pane flex flex-1 flex-col h-full min-h-0 min-w-0 overflow-auto [background:var(--panel)] [color:var(--text)] [font-size:var(--fs-sm)] [container:workbench-sources_/_inline-size] [&_button:disabled]:cursor-default [&_button:disabled]:[opacity:.58] [&_:is(button,input,select):focus-visible]:[outline:2px_solid_var(--primary)] [&_:is(button,input,select):focus-visible]:[outline-offset:1px]" aria-label="外部事项">
    <header className="wbs-head flex items-center flex-wrap [padding:10px_12px] [border-bottom:1px_solid_var(--border)] gap-4">
      <strong>外部事项</strong>
      <nav className="wbs-tabs flex items-center flex-wrap gap-1 [&_button]:[font:inherit] [&_button]:cursor-pointer [&_button]:[border-radius:5px] [&_button]:min-h-7 [&_button]:[padding:4px_9px] [&_button]:whitespace-nowrap [&_button]:bg-transparent [&_button]:[border-width:1px] [&_button]:[border-style:solid] [&_button]:[border-color:transparent] [&_button]:[color:var(--text-dim)] [&_button[aria-current='page']]:[color:var(--text)] [&_button[aria-current='page']]:[background:var(--selected)] [&_button:hover]:[color:var(--text)] [&_button:hover]:[background:var(--selected)]" aria-label="事项来源">
        {PROVIDERS.map((entry) => <button type="button" key={entry.id} aria-current={provider === entry.id ? "page" : undefined} onClick={() => setProvider(entry.id)}>{entry.name}</button>)}
      </nav>
    </header>
    {bridge ? <SourcesBrowser key={provider} provider={provider} bridge={bridge} {...props} />
      : <p className="wbs-muted [.wbs-linear_&]:self-center m-0 [padding:8px_12px] wrap-anywhere [color:var(--text-dim)] [.wbs-issue-actions_&]:p-0">请在支持外部事项的桌面版 AMO Studio 中打开。</p>}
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
    <form className="wbs-search-form flex flex-wrap gap-2.5 [padding:10px_12px] [border-bottom:1px_solid_var(--border)] items-end [background:var(--bg)]" onSubmit={(event) => {
      event.preventDefault();
      if (!scope || importing || busy) return;
      void read({ provider, scope, query: search.trim(), state });
    }}>
      {provider === "github" && <label className="wbs-field grid gap-0.75 min-w-0 [&_>_span]:[color:var(--text-dim)] [&_>_span]:text-[11px] [&_.field]:min-w-21 [&_.field]:min-h-7 [&_.field]:[border-radius:5px] [.wbs-search-form_&:first-child]:[flex:1_1_145px] [.wbs-search-form_&:has(input[type='search'])]:[flex:2_1_185px]"><span>GitHub 仓库</span><input className="field" placeholder="所有者/仓库名" maxLength={140} value={repo} onChange={(event) => setRepo(event.currentTarget.value)} required /></label>}
      <label className="wbs-field grid gap-0.75 min-w-0 [&_>_span]:[color:var(--text-dim)] [&_>_span]:text-[11px] [&_.field]:min-w-21 [&_.field]:min-h-7 [&_.field]:[border-radius:5px] [.wbs-search-form_&:first-child]:[flex:1_1_145px] [.wbs-search-form_&:has(input[type='search'])]:[flex:2_1_185px]"><span>搜索</span><input className="field" type="search" placeholder="标题或正文" value={search} maxLength={120} onChange={(event) => setSearch(event.currentTarget.value)} /></label>
      <label className="wbs-field grid gap-0.75 min-w-0 [&_>_span]:[color:var(--text-dim)] [&_>_span]:text-[11px] [&_.field]:min-w-21 [&_.field]:min-h-7 [&_.field]:[border-radius:5px] [.wbs-search-form_&:first-child]:[flex:1_1_145px] [.wbs-search-form_&:has(input[type='search'])]:[flex:2_1_185px]"><span>状态</span><select className="field" value={state} onChange={(event) => setState(event.currentTarget.value as IssueFilter)}>
        <option value="open">打开</option><option value="closed">已关闭</option><option value="all">全部</option>
      </select></label>
      <button className="wbs-button [color:var(--text)] [font:inherit] cursor-pointer [border:1px_solid_var(--border)] [border-radius:5px] min-h-7 [background:var(--bg)] [padding:4px_9px] whitespace-nowrap [&.subtle]:bg-transparent [&.subtle]:[border-color:transparent] [&.subtle]:[color:var(--text-dim)] [&:not(:disabled):hover]:[color:var(--text)] [&:not(:disabled):hover]:[background:var(--selected)] [&:not(amo-x)]:[&.primary]:[color:var(--on-primary)] [&:not(amo-x)]:[&.primary]:[background:var(--primary)] [&.primary]:[border-color:transparent] [&.primary:not(:disabled):hover]:[color:var(--on-primary)] [&.primary:not(:disabled):hover]:[background:var(--primary-hover)] [&.more]:[margin:8px_10px]" type="submit" disabled={!scope || busy || importing}>读取事项</button>
    </form>
    {error && <p className="wbs-error m-0 [padding:8px_12px] wrap-anywhere [color:var(--error-text)] [background:var(--error-bg)]" role="alert">{error}</p>}
    {notice && <p className="wbs-notice m-0 [padding:8px_12px] wrap-anywhere [color:var(--running-text)] [background:var(--bg)]" role="status">{notice}</p>}
    {!current && !busy && <p className="wbs-muted [.wbs-linear_&]:self-center m-0 [padding:8px_12px] wrap-anywhere [color:var(--text-dim)] [.wbs-issue-actions_&]:p-0">{provider === "github" ? "选择仓库后，使用本机 GitHub CLI 登录读取事项。" : "连接 Linear 并选择团队后读取事项。"}</p>}
    {busy && <p className="wbs-muted [.wbs-linear_&]:self-center m-0 [padding:8px_12px] wrap-anywhere [color:var(--text-dim)] [.wbs-issue-actions_&]:p-0" role="status">正在读取事项…</p>}
    {current && !busy && !error && !issue && !result.nextCursor && <p className="wbs-muted [.wbs-linear_&]:self-center m-0 [padding:8px_12px] wrap-anywhere [color:var(--text-dim)] [.wbs-issue-actions_&]:p-0">没有匹配的事项。</p>}
    {current && (issue || result.nextCursor) && <div className="wbs-split grid [grid-template-columns:minmax(165px,37%)_minmax(0,1fr)] flex-auto min-h-45 @max-[530px]/workbench-sources:[grid-template-columns:minmax(0,1fr)] @max-[530px]/workbench-sources:[grid-template-rows:minmax(85px,32%)_minmax(0,1fr)] @max-[530px]/workbench-sources:min-h-66.25">
      <div className="wbs-list overflow-auto min-h-0 min-w-0 [border-inline-end:1px_solid_var(--border)] [background:var(--bg)] @max-[530px]/workbench-sources:[border-inline-end:0] @max-[530px]/workbench-sources:[border-bottom-width:1px] @max-[530px]/workbench-sources:[border-bottom-style:solid] @max-[530px]/workbench-sources:[border-bottom-color:var(--border)]" aria-label="事项列表">
        {result.items.map((item) => <button key={item.id} type="button" className="wbs-row w-full grid gap-1 [color:var(--text)] bg-transparent [border-width:0] [border-style:none] [border-color:currentcolor] [border-bottom-width:1px] [border-bottom-style:solid] [border-bottom-color:var(--border)] [padding:8px_10px] [text-align:start] cursor-pointer aria-pressed:[background:var(--selected)] hover:[background:var(--selected)] [&_code]:text-[11px] [&_code]:[color:var(--text-dim)] [&_time]:[margin-inline-start:auto] [&_time]:whitespace-nowrap" aria-pressed={item.id === issue?.id} onClick={() => setSelected(item.id)}>
          <span className="wbs-row-title flex items-center min-w-0 [gap:5px_8px] [&_strong]:min-w-0 [&_strong]:overflow-hidden [&_strong]:text-ellipsis [&_strong]:whitespace-nowrap [&_strong]:text-[12px]"><code>{item.reference}</code><strong>{item.title}</strong></span>
          <span className="wbs-row-meta flex items-center min-w-0 [gap:5px_8px] text-[11px] [color:var(--text-dim)]"><span>{item.state}</span>{item.imported && <span className="wbs-imported text-[11px] [color:var(--running-text)]">已导入</span>}
            {item.updatedAt && <time dateTime={item.updatedAt}>{formatWhen(item.updatedAt)}</time>}</span>
        </button>)}
        {result.nextCursor && submitted && <button type="button" className="wbs-button [color:var(--text)] [font:inherit] cursor-pointer [border:1px_solid_var(--border)] [border-radius:5px] min-h-7 [background:var(--bg)] [padding:4px_9px] whitespace-nowrap [&.subtle]:bg-transparent [&.subtle]:[border-color:transparent] [&.subtle]:[color:var(--text-dim)] [&:not(:disabled):hover]:[color:var(--text)] [&:not(:disabled):hover]:[background:var(--selected)] [&:not(amo-x)]:[&.primary]:[color:var(--on-primary)] [&:not(amo-x)]:[&.primary]:[background:var(--primary)] [&.primary]:[border-color:transparent] [&.primary:not(:disabled):hover]:[color:var(--on-primary)] [&.primary:not(:disabled):hover]:[background:var(--primary-hover)] [&.more]:[margin:8px_10px] more [&:not(amo-x)]:[.chip&]:bg-transparent [&:not(amo-x)]:[.chip&]:[color:var(--text-dim)]" disabled={busy || importing} onClick={() => void read({ ...submitted, cursor: result.nextCursor! }, true)}>加载更多</button>}
        {result.partial && <p className="wbs-muted [.wbs-linear_&]:self-center m-0 [padding:8px_12px] wrap-anywhere [color:var(--text-dim)] [.wbs-issue-actions_&]:p-0">结果较多或暂不完整，可以缩小搜索范围。</p>}
      </div>
      {issue && <article className="wbs-issue flex flex-col overflow-auto min-w-0 min-h-0" aria-label="事项详情">
        <header className="wbs-issue-head flex flex-wrap gap-2.5 [padding:10px_12px] [border-bottom:1px_solid_var(--border)] justify-between items-start [&_h2]:[margin:2px_0_0] [&_h2]:[color:var(--text)] [&_h2]:text-[17px] [&_h2]:wrap-anywhere [&:not(amo-x)]:[&_code]:[color:var(--text-dim)]">
          <div><code>{issue.reference}</code><h2>{issue.title}</h2></div>
          <button type="button" className="wbs-button [color:var(--text)] [font:inherit] cursor-pointer [border:1px_solid_var(--border)] [border-radius:5px] min-h-7 [background:var(--bg)] [padding:4px_9px] whitespace-nowrap [&.subtle]:bg-transparent [&.subtle]:[border-color:transparent] [&.subtle]:[color:var(--text-dim)] [&:not(:disabled):hover]:[color:var(--text)] [&:not(:disabled):hover]:[background:var(--selected)] [&:not(amo-x)]:[&.primary]:[color:var(--on-primary)] [&:not(amo-x)]:[&.primary]:[background:var(--primary)] [&.primary]:[border-color:transparent] [&.primary:not(:disabled):hover]:[color:var(--on-primary)] [&.primary:not(:disabled):hover]:[background:var(--primary-hover)] [&.more]:[margin:8px_10px]" onClick={() => void window.amo?.openExternal?.(issue.url)}>打开原事项</button>
        </header>
        <div className="wbs-issue-body flex-1 whitespace-pre-wrap wrap-anywhere p-3 [line-height:1.55]">{issue.body || "没有事项描述。"}</div>
        <footer className="wbs-issue-actions flex flex-wrap gap-2.5 [padding:10px_12px] [border-top-width:1px] [border-top-style:solid] [border-top-color:var(--border)] [border-bottom-width:0] [border-bottom-style:none] [border-bottom-color:currentcolor] items-end [background:var(--bg)]">
          {issue.imported
            ? <><span className="wbs-imported text-[11px] [color:var(--running-text)]">已导入 {workspaces.find((item) => item.id === issue.imported?.workspaceId)?.name ?? "AMO"}</span>
              {issue.imported.archived ? <span className="wbs-muted [.wbs-linear_&]:self-center m-0 [padding:8px_12px] wrap-anywhere [color:var(--text-dim)] [.wbs-issue-actions_&]:p-0">任务已归档</span> : onOpenTask && <button type="button" className="wbs-button [color:var(--text)] [font:inherit] cursor-pointer [border:1px_solid_var(--border)] [border-radius:5px] min-h-7 [background:var(--bg)] [padding:4px_9px] whitespace-nowrap [&.subtle]:bg-transparent [&.subtle]:[border-color:transparent] [&.subtle]:[color:var(--text-dim)] [&:not(:disabled):hover]:[color:var(--text)] [&:not(:disabled):hover]:[background:var(--selected)] [&:not(amo-x)]:[&.primary]:[color:var(--on-primary)] [&:not(amo-x)]:[&.primary]:[background:var(--primary)] [&.primary]:[border-color:transparent] [&.primary:not(:disabled):hover]:[color:var(--on-primary)] [&.primary:not(:disabled):hover]:[background:var(--primary-hover)] [&.more]:[margin:8px_10px]" onClick={() => {
                if (issue.imported) onOpenTask({ id: issue.imported.taskId, workspaceId: issue.imported.workspaceId });
              }}>打开 AMO 任务</button>}</>
            : <><label className="wbs-field grid gap-0.75 min-w-0 [&_>_span]:[color:var(--text-dim)] [&_>_span]:text-[11px] [&_.field]:min-w-21 [&_.field]:min-h-7 [&_.field]:[border-radius:5px] [.wbs-search-form_&:first-child]:[flex:1_1_145px] [.wbs-search-form_&:has(input[type='search'])]:[flex:2_1_185px]"><span>导入到项目</span><select className="field" value={project?.id ?? ""} onChange={(event) => setDestination(event.currentTarget.value)}>
              <option value="">选择项目</option>{projects.map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}
            </select></label>
              <button type="button" className="wbs-button [color:var(--text)] [font:inherit] cursor-pointer [border:1px_solid_var(--border)] [border-radius:5px] min-h-7 [background:var(--bg)] [padding:4px_9px] whitespace-nowrap [&.subtle]:bg-transparent [&.subtle]:[border-color:transparent] [&.subtle]:[color:var(--text-dim)] [&:not(:disabled):hover]:[color:var(--text)] [&:not(:disabled):hover]:[background:var(--selected)] [&:not(amo-x)]:[&.primary]:[color:var(--on-primary)] [&:not(amo-x)]:[&.primary]:[background:var(--primary)] [&.primary]:[border-color:transparent] [&.primary:not(:disabled):hover]:[color:var(--on-primary)] [&.primary:not(:disabled):hover]:[background:var(--primary-hover)] [&.more]:[margin:8px_10px] primary" disabled={!project || importing || busy} onClick={() => void importTask(issue)}>{importing ? "正在导入…" : "导入到 AMO 待办"}</button></>}
        </footer>
      </article>}
    </div>}
  </>;
}
