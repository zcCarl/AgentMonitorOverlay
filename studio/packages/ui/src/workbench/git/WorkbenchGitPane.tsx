import { useEffect, useState } from "react";
import type { GitStatus, Workspace } from "@amo-studio/protocol";
import { call, type HostLink } from "../../host/client.js";
import { openReview } from "../../gitreview/open.js";
import { WorkbenchGitChanges } from "./WorkbenchGitChanges.js";
import { WorkbenchGitHistory } from "./WorkbenchGitHistory.js";
import { RepositoryCommands, WorktreeCommands } from "./WorkbenchGitActions.js";
import { getWorkbenchGit, gitResult, type GitWorktree, type WorkbenchGitAction, type WorkbenchGitRepository } from "./bridge.js";

interface Props {
  link: HostLink;
  workspaces: readonly Workspace[];
  workspaceId?: string;
  sessionId?: string;
  onOpenWorkspace?: (workspace: Workspace) => void;
}

const TABS = [
  { id: "changes", label: "改动" },
  { id: "branches", label: "分支与历史" },
  { id: "worktrees", label: "工作树" },
] as const;

function pathKey(path: string): string {
  // Preserve case sensitivity on non-Windows hosts.
  return /^[a-z]:[\\/]|^\\\\/i.test(path) ? path.replace(/\\/g, "/").toLowerCase() : path;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function WorkbenchGitPane({ link, workspaces, workspaceId, sessionId, onOpenWorkspace }: Props) {
  const projects = workspaces.filter((workspace) => !workspace.archivedAt && !workspace.builtin);
  const [selected, setSelected] = useState(workspaceId ?? "");
  useEffect(() => { if (workspaceId) setSelected(workspaceId); }, [workspaceId]);
  const project = projects.find((entry) => entry.id === selected) ?? projects[0];

  if (!project) return <div className="wbg-pane [&_select]:h-7 [&_select]:[padding:0_26px_0_9px] [&_select]:[border:1px_solid_var(--wb-line)] [&_select]:[border-radius:6px] [&_select]:[background:var(--wb-raised)] [&_select]:[color:var(--wb-ink)] [&_select]:[font:inherit] [&_select:hover]:[border-color:var(--wb-edge)] [--wbg-surface:var(--panel)] [--wbg-subtle:var(--bg)] [--wbg-border:var(--border)] [--wbg-dim:var(--text-dim)] [container:workbench-git_/_inline-size] flex flex-1 flex-col min-w-0 min-h-0 h-full overflow-hidden [background:var(--wbg-surface)] [color:var(--text)] [font-size:var(--fs-sm)] [&_.field]:h-auto [&_.field]:min-h-7 [&_.field]:[border-radius:5px] [&_.field]:[padding:4px_8px] [&_button:disabled]:[opacity:.54] [&_button:disabled]:cursor-default [&_button:focus-visible]:[outline:2px_solid_var(--primary)] [&_button:focus-visible]:[outline-offset:1px] [&_input:focus-visible]:[outline:2px_solid_var(--primary)] [&_input:focus-visible]:[outline-offset:1px] [&_select:focus-visible]:[outline:2px_solid_var(--primary)] [&_select:focus-visible]:[outline-offset:1px] [&_textarea:focus-visible]:[outline:2px_solid_var(--primary)] [&_textarea:focus-visible]:[outline-offset:1px]"><p className="wbg-muted [padding:7px_12px] m-0 [color:var(--wbg-dim)] wrap-anywhere [.wbg-command-group_&]:p-0">先在项目列表登记一个 Git 仓库。</p></div>;
  return (
    <div className="wbg-pane [&_select]:h-7 [&_select]:[padding:0_26px_0_9px] [&_select]:[border:1px_solid_var(--wb-line)] [&_select]:[border-radius:6px] [&_select]:[background:var(--wb-raised)] [&_select]:[color:var(--wb-ink)] [&_select]:[font:inherit] [&_select:hover]:[border-color:var(--wb-edge)] [--wbg-surface:var(--panel)] [--wbg-subtle:var(--bg)] [--wbg-border:var(--border)] [--wbg-dim:var(--text-dim)] [container:workbench-git_/_inline-size] flex flex-1 flex-col min-w-0 min-h-0 h-full overflow-hidden [background:var(--wbg-surface)] [color:var(--text)] [font-size:var(--fs-sm)] [&_.field]:h-auto [&_.field]:min-h-7 [&_.field]:[border-radius:5px] [&_.field]:[padding:4px_8px] [&_button:disabled]:[opacity:.54] [&_button:disabled]:cursor-default [&_button:focus-visible]:[outline:2px_solid_var(--primary)] [&_button:focus-visible]:[outline-offset:1px] [&_input:focus-visible]:[outline:2px_solid_var(--primary)] [&_input:focus-visible]:[outline-offset:1px] [&_select:focus-visible]:[outline:2px_solid_var(--primary)] [&_select:focus-visible]:[outline-offset:1px] [&_textarea:focus-visible]:[outline:2px_solid_var(--primary)] [&_textarea:focus-visible]:[outline-offset:1px]">
      <RepositoryPane key={project.id} link={link} project={project} projects={projects} sessionId={sessionId}
        onSelect={setSelected} onOpenWorkspace={(workspace) => {
          setSelected(workspace.id);
          onOpenWorkspace?.(workspace);
        }} />
    </div>
  );
}

function RepositoryPane({ link, project, projects, sessionId, onSelect, onOpenWorkspace }: {
  link: HostLink; project: Workspace; projects: readonly Workspace[]; sessionId?: string; onSelect(id: string): void; onOpenWorkspace(workspace: Workspace): void;
}) {
  const bridge = getWorkbenchGit();
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("changes");
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [repo, setRepo] = useState<WorkbenchGitRepository | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [commit, setCommit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [statusError, setStatusError] = useState("");
  const [repoError, setRepoError] = useState("");
  const [actionError, setActionError] = useState("");
  const reload = () => setRefresh((current) => current + 1);

  useEffect(() => {
    let live = true;
    setStatusError("");
    setRepoError("");
    void call(link, "GET /api/workspaces/:id/git/status", { id: project.id }).then(
      (value) => {
        if (!live) return;
        setStatus(value);
        if (!value.repo || !bridge) return;
        void bridge.read(project.id).then(gitResult).then(
          (info) => { if (live) setRepo(info); },
          (error: unknown) => { if (live) { setRepo(null); setRepoError(message(error)); } },
        );
      },
      (error: unknown) => { if (live) setStatusError(message(error)); },
    );
    return () => { live = false; };
  }, [link, project.id, refresh, bridge]);

  async function run(action: WorkbenchGitAction): Promise<boolean> {
    if (!bridge || busy) return false;
    setBusy(true);
    setNotice("");
    setActionError("");
    try {
      const result = gitResult(await bridge.execute(project.id, action));
      if (!result.performed) {
        setNotice("已取消");
        return false;
      }
      setNotice(result.worktreePath ? "工作树已创建，可在下方登记为项目。" : "Git 操作已完成。");
      return true;
    } catch (error) {
      setActionError(message(error));
      return false;
    } finally {
      reload();
      setBusy(false);
    }
  }

  const projectFor = (tree: GitWorktree) => projects.find((entry) => pathKey(entry.path) === pathKey(tree.path));
  async function open(tree: GitWorktree) {
    setActionError("");
    setNotice("");
    setBusy(true);
    try {
      const existing = projectFor(tree);
      onOpenWorkspace(existing ?? await call(link, "POST /api/workspaces", {}, { path: tree.path }));
    } catch (error) {
      setActionError(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="wbg-head flex items-center gap-2.5 flex-wrap [padding:8px_12px] [border-bottom:1px_solid_var(--wbg-border)] justify-between">
        <div className="wbg-title flex items-center gap-2 min-w-0 flex-1 [&_.field]:min-w-16.25 [&_.field]:max-w-55 [&_code]:max-w-40 [&_code]:overflow-hidden [&_code]:text-ellipsis [&_code]:whitespace-nowrap [&_code]:[color:var(--running-text)] [&_code]:text-[12px]">
          <strong>Git</strong>
          <select className="field" aria-label="选择 Git 项目" value={project.id} onChange={(event) => onSelect(event.currentTarget.value)}>
            {projects.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
          </select>
          {status?.repo && <code title={status.root}>{status.branch ?? "分离的 HEAD"}</code>}
        </div>
        <div className="wbg-head-actions flex items-center gap-2 min-w-0 [margin-inline-start:auto]">
          {status?.repo && <button className="wbg-button [border-radius:5px] [color:var(--text)] [font:inherit] cursor-pointer min-h-7 [padding:3px_9px] [border-width:1px] [border-style:solid] [border-color:var(--wbg-border)] [background:var(--wbg-subtle)] whitespace-nowrap enabled:hover:[background:var(--chip)] enabled:hover:[color:var(--text)] [.wbg-commit-form_&]:[justify-self:end]" type="button" onClick={() => openReview({ workspaceId: project.id, ...(sessionId ? { sessionId } : {}) })}>打开 Reviewer</button>}
          <button type="button" className="wbg-button [border-radius:5px] [color:var(--text)] [font:inherit] cursor-pointer min-h-7 [padding:3px_9px] [border-width:1px] [border-style:solid] [border-color:var(--wbg-border)] [background:var(--wbg-subtle)] whitespace-nowrap enabled:hover:[background:var(--chip)] enabled:hover:[color:var(--text)] [.wbg-commit-form_&]:[justify-self:end]" disabled={busy} onClick={reload}>刷新</button>
        </div>
      </header>
      {statusError && <div className="wbg-error [padding:7px_12px] m-0 wrap-anywhere [color:var(--error-text)] [background:var(--error-bg)] whitespace-pre-wrap" role="alert">{statusError}</div>}
      {!status && !statusError && <div className="wbg-muted [padding:7px_12px] m-0 [color:var(--wbg-dim)] wrap-anywhere [.wbg-command-group_&]:p-0" role="status">正在读取 Git 状态…</div>}
      {status && !status.repo && <div className="wbg-muted [padding:7px_12px] m-0 [color:var(--wbg-dim)] wrap-anywhere [.wbg-command-group_&]:p-0">{status.reason ?? "这个项目没有 Git 仓库。"}</div>}
      {status?.repo && (
        <>
          <nav className="wbg-tabs [&_button]:bg-transparent [&_button]:[font:inherit] [&_button]:cursor-pointer [&_button:hover]:[background:var(--chip)] [&_button:hover]:[color:var(--text)] flex flex-none items-center gap-0.5 [padding:2px_10px_0] [border-bottom:1px_solid_var(--wbg-border)] [&_button]:[padding:7px_9px] [&_button]:[color:var(--wbg-dim)] [&_button]:[border-width:1px] [&_button]:[border-style:solid] [&_button]:[border-color:transparent] [&_button]:[border-bottom-width:2px] [&_button]:[border-bottom-style:solid] [&_button]:[border-bottom-color:transparent] [&_button]:[border-radius:5px_5px_0_0] [&_[aria-current='page']]:[color:var(--text)] [&_[aria-current='page']]:[border-bottom-color:var(--primary)]" aria-label="Git 视图">
            {TABS.map((option) => <button key={option.id} type="button" aria-current={tab === option.id ? "page" : undefined}
              onClick={() => { if (option.id === "changes") setCommit(null); setTab(option.id); }}>{option.label}</button>)}
          </nav>
          {actionError && <div className="wbg-error [padding:7px_12px] m-0 wrap-anywhere [color:var(--error-text)] [background:var(--error-bg)] whitespace-pre-wrap" role="alert">{actionError}</div>}
          {repoError && <div className="wbg-error [padding:7px_12px] m-0 wrap-anywhere [color:var(--error-text)] [background:var(--error-bg)] whitespace-pre-wrap" role="alert">{repoError}</div>}
          {(busy || notice) && <div className="wbg-notice [padding:7px_12px] m-0 [color:var(--wbg-dim)] wrap-anywhere [background:var(--wbg-subtle)] [border-bottom:1px_solid_var(--wbg-border)]" role="status">{busy ? "正在处理…" : notice}</div>}
          {tab === "changes" && (
            <WorkbenchGitChanges link={link} workspaceId={project.id} sessionId={sessionId} refresh={refresh} commit={commit}
              canWrite={!!repo && !!bridge} busy={busy} onAction={run} />
          )}
          {tab === "branches" && (
            <div className="wbg-content-scroll min-h-0 overflow-auto flex-1">
              {repo && <RepositoryCommands key={repo.branch ?? "detached"} repo={repo} status={status} busy={busy} onAction={run} />}
              <WorkbenchGitHistory link={link} workspaceId={project.id} refresh={refresh} onOpen={(sha) => { setCommit(sha); setTab("changes"); }} />
            </div>
          )}
          {tab === "worktrees" && (
            <div className="wbg-content-scroll min-h-0 overflow-auto flex-1">
              {repo ? <WorktreeCommands repo={repo} busy={busy} onAction={run} onOpen={(tree) => void open(tree)} projectFor={(tree) => projectFor(tree)?.name} />
                : <p className="wbg-muted [padding:7px_12px] m-0 [color:var(--wbg-dim)] wrap-anywhere [.wbg-command-group_&]:p-0">{bridge ? "正在读取工作树…" : "请在桌面版 AMO Studio 中查看与操作工作树。"}</p>}
            </div>
          )}
        </>
      )}
    </>
  );
}
