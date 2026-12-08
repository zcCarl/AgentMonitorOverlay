import { useEffect, useState } from "react";
import type { GitStatus, Workspace } from "@amo-studio/protocol";
import { call, type HostLink } from "../../host/client.js";
import { openReview } from "../../gitreview/open.js";
import { WorkbenchGitChanges } from "./WorkbenchGitChanges.js";
import { WorkbenchGitHistory } from "./WorkbenchGitHistory.js";
import { RepositoryCommands, WorktreeCommands } from "./WorkbenchGitActions.js";
import { getWorkbenchGit, gitResult, type GitWorktree, type WorkbenchGitAction, type WorkbenchGitRepository } from "./bridge.js";
import "./workbench-git.css";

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

  if (!project) return <div className="wbg-pane"><p className="wbg-muted">先在项目列表登记一个 Git 仓库。</p></div>;
  return (
    <div className="wbg-pane">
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
      <header className="wbg-head">
        <div className="wbg-title">
          <strong>Git</strong>
          <select className="field" aria-label="选择 Git 项目" value={project.id} onChange={(event) => onSelect(event.currentTarget.value)}>
            {projects.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
          </select>
          {status?.repo && <code title={status.root}>{status.branch ?? "分离的 HEAD"}</code>}
        </div>
        <div className="wbg-head-actions">
          {status?.repo && <button className="wbg-button" type="button" onClick={() => openReview({ workspaceId: project.id, ...(sessionId ? { sessionId } : {}) })}>打开 Reviewer</button>}
          <button type="button" className="wbg-button" disabled={busy} onClick={reload}>刷新</button>
        </div>
      </header>
      {statusError && <div className="wbg-error" role="alert">{statusError}</div>}
      {!status && !statusError && <div className="wbg-muted" role="status">正在读取 Git 状态…</div>}
      {status && !status.repo && <div className="wbg-muted">{status.reason ?? "这个项目没有 Git 仓库。"}</div>}
      {status?.repo && (
        <>
          <nav className="wbg-tabs" aria-label="Git 视图">
            {TABS.map((option) => <button key={option.id} type="button" aria-current={tab === option.id ? "page" : undefined}
              onClick={() => { if (option.id === "changes") setCommit(null); setTab(option.id); }}>{option.label}</button>)}
          </nav>
          {actionError && <div className="wbg-error" role="alert">{actionError}</div>}
          {repoError && <div className="wbg-error" role="alert">{repoError}</div>}
          {(busy || notice) && <div className="wbg-notice" role="status">{busy ? "正在处理…" : notice}</div>}
          {tab === "changes" && (
            <WorkbenchGitChanges link={link} workspaceId={project.id} sessionId={sessionId} refresh={refresh} commit={commit}
              canWrite={!!repo && !!bridge} busy={busy} onAction={run} />
          )}
          {tab === "branches" && (
            <div className="wbg-content-scroll">
              {repo && <RepositoryCommands key={repo.branch ?? "detached"} repo={repo} status={status} busy={busy} onAction={run} />}
              <WorkbenchGitHistory link={link} workspaceId={project.id} refresh={refresh} onOpen={(sha) => { setCommit(sha); setTab("changes"); }} />
            </div>
          )}
          {tab === "worktrees" && (
            <div className="wbg-content-scroll">
              {repo ? <WorktreeCommands repo={repo} busy={busy} onAction={run} onOpen={(tree) => void open(tree)} projectFor={(tree) => projectFor(tree)?.name} />
                : <p className="wbg-muted">{bridge ? "正在读取工作树…" : "请在桌面版 AMO Studio 中查看与操作工作树。"}</p>}
            </div>
          )}
        </>
      )}
    </>
  );
}
