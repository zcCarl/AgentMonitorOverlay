import { useMemo, useState, type ReactNode } from "react";
import { projectWorkspaces, type Session, type Task, type Workspace } from "@amo-studio/protocol";
import type { Scope } from "../board/Board.js";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";
import { taskStatus } from "../lib/status.js";
import { Mark } from "../chat/pickers.js";
import { SearchBox } from "../shell/SearchBox.js";
import type { SearchHit } from "../shell/search.js";
import type { ViewContext } from "../shell/views.js";
import { boardTab, pageTab, type WorkbenchTab } from "./dock.js";
import { WorkbenchIcon, type WorkbenchIconName } from "./WorkbenchIcon.js";
import { WorkbenchStatus } from "./WorkbenchStatus.js";

interface NodeGroup {
  id: string;
  label: string;
  workspace?: Workspace;
  tasks: Task[];
}

const KEY = "amo.workbench.navigation.closed";

function readFolded(): Set<string> {
  const value = readStoredJson(KEY);
  return new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
}

interface NavProps {
  context: ViewContext;
  activeId?: string;
  /** What the active tab shows: a task tab keeps its id while its session changes (dock.ts, "open"). */
  activeTarget?: WorkbenchTab["target"];
  onOpen(tab: WorkbenchTab): void;
  onSearch(hit: SearchHit): void;
  onManageProjects(): void;
  onDuty(): void;
  needs: number;
}

export function WorkbenchNav({ context, activeId, activeTarget, onOpen, onSearch, onManageProjects, onDuty, needs }: NavProps) {
  const { state, scope } = context;
  const [folded, setFolded] = useState(readFolded);
  const { projects, remote, sessionsByTask } = useMemo(() => {
    const projects = projectWorkspaces(state.workspaces).filter((workspace) => !workspace.archivedAt)
      .map((workspace): NodeGroup => ({ id: workspace.id, label: workspace.name, workspace, tasks: [] }));
    const groups = new Map(projects.map((group) => [group.id, group]));
    const unassigned: NodeGroup = { id: "no-project", label: "跨工作区", tasks: [] };
    const remote = new Map<string, NodeGroup>();
    const sessionsByTask = new Map<string, Session[]>();
    for (const session of state.sessions) {
      if (session.archivedAt || !session.taskId) continue;
      const list = sessionsByTask.get(session.taskId) ?? [];
      list.push(session);
      sessionsByTask.set(session.taskId, list);
    }
    for (const task of state.tasks) {
      if (task.archivedAt) continue;
      if (task.remote) {
        const key = `remote:${task.remote.account}`;
        const group = remote.get(key) ?? { id: key, label: task.remote.account, tasks: [] };
        group.tasks.push(task);
        remote.set(key, group);
      } else (groups.get(task.workspaceId ?? "") ?? unassigned).tasks.push(task);
    }
    if (unassigned.tasks.length) projects.push(unassigned);
    return { projects, remote: [...remote.values()], sessionsByTask };
  }, [state.workspaces, state.tasks, state.sessions]);

  const toggle = (id: string) => {
    setFolded((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      writeStoredJson(KEY, [...next]);
      return next;
    });
  };

  const isClosed = (id: string) => folded.has(id);
  const isCurrent = (tab: WorkbenchTab) => {
    if (tab.id === activeId) return true;
    const { target } = tab;
    return target.kind === "page" && target.view.kind === "task" && !!target.view.sessionId && activeTarget?.kind === "page"
      && activeTarget.view.kind === "task" && activeTarget.view.taskId === target.view.taskId && activeTarget.view.sessionId === target.view.sessionId;
  };
  const activeTask = activeTarget?.kind === "page" && activeTarget.view.kind === "task" ? activeTarget.view.taskId : null;
  const profile = (id: string) => state.profiles.find((item) => item.id === id);
  const topicName = (id: string | null | undefined) => (id ? state.topics.find((topic) => topic.id === id)?.title : undefined);
  // Orca's sidebar nav rows (chrome/SidebarNav.tsx): 13px, the icon dimmed until the row is the page shown.
  const navRow = (tab: WorkbenchTab, icon: WorkbenchIconName, label: string, extra?: ReactNode) => (
    <button type="button" className="orca-nav-row" onClick={() => onOpen(tab)} aria-current={isCurrent(tab) ? "page" : undefined}>
      <WorkbenchIcon name={icon} strokeWidth={isCurrent(tab) ? 2.25 : 1.75} /><span>{label}</span>{extra}
    </button>
  );

  // One project, as Orca lists one: its row, then a card per task (Orca's workspace card), each with its sessions as
  // the card's agent rows (status, model mark, title, model, time). The card opens the task where it was left.
  const renderGroup = (group: NodeGroup) => {
    const groupScope: Scope = group.workspace ? { kind: "workspace", id: group.id } : { kind: "all" };
    const closed = isClosed(group.id);
    return (
      <section key={group.id} className="orca-project">
        <div className="orca-project-row">
          <button type="button" className="orca-project-fold" aria-label={`${closed ? "展开" : "收起"}${group.label}`} aria-expanded={!closed} onClick={() => toggle(group.id)}>
            <WorkbenchIcon name={group.id.startsWith("remote:") ? "computer" : "folder"} />
          </button>
          {group.workspace
            ? <button type="button" className="orca-project-name" title={group.workspace.path} onClick={() => onOpen(boardTab(groupScope))}>{group.label}</button>
            : <span className="orca-project-name">{group.label}</span>}
          <button type="button" className="orca-project-add" aria-label={`在${group.label}里新建任务`} title="新建任务"
            onClick={() => onOpen(pageTab({ kind: "new" }, groupScope))}><WorkbenchIcon name="plus" size={14} /></button>
        </div>
        <div className="orca-project-body" data-folded={closed || undefined} aria-hidden={closed || undefined}><div>
        {group.tasks.map((task) => {
          const sessions = sessionsByTask.get(task.id) ?? [];
          const taskTab = pageTab({ kind: "task", taskId: task.id, ...(sessions.length === 1 ? { sessionId: sessions[0]!.id } : {}) }, groupScope);
          const topic = topicName(task.topicId);
          return (
            <div key={task.id} className="orca-card" data-active={activeTask === task.id || undefined}>
              <button type="button" className="wb-tree-title orca-card-title" onClick={() => onOpen(taskTab)} title={task.title}>
                <WorkbenchStatus status={taskStatus(sessions)} />
                <span className="orca-card-name">{task.title || "未命名任务"}</span>
                {task.lead && <span className="orca-badge">主控</span>}
              </button>
              {topic && <div className="orca-card-sub">{topic}</div>}
              {sessions.length > 0 && <div className="orca-agents">
                {sessions.map((session) => {
                  const tab = pageTab({ kind: "task", taskId: task.id, sessionId: session.id }, groupScope);
                  const owner = profile(session.profileId);
                  const model = session.options.model ?? owner?.label ?? session.runtime;
                  // Most tasks' first session has the task's name: the row then says which model it is instead.
                  const title = session.title && session.title !== task.title ? session.title : (owner?.label ?? "会话");
                  return (
                    <button key={session.id} type="button" className="wb-tree-session orca-agent-row" aria-current={isCurrent(tab) ? "true" : undefined}
                      onClick={() => onOpen(tab)} title={`${session.title || "未命名会话"} · ${model}`}>
                      <WorkbenchStatus status={session.status} size="sm" />
                      <Mark profile={owner} small />
                      <span className="orca-agent-title">{title}</span>
                      {model !== title && <span className="orca-agent-model">{model}</span>}
                      <time dateTime={session.updatedAt}>{shortAgo(session.updatedAt)}</time>
                    </button>
                  );
                })}
              </div>}
            </div>
          );
        })}
        {group.tasks.length === 0 && <p className="wb-nav-empty">暂无任务</p>}
        </div></div>
      </section>
    );
  };

  return (
    <aside className="wb-side orca-side" aria-label="工作台导航">
      <div className="orca-nav">
        <div className="wb-search orca-search"><SearchBox state={state} onOpen={onSearch} /></div>
        {navRow({ id: "overview", target: { kind: "overview" } }, "overview", "总览", needs > 0 ? <span className="orca-count">{needs}</span> : undefined)}
        {navRow(boardTab(), "tasks", "全部任务")}
        {navRow({ id: "bots", target: { kind: "bots" } }, "bots", "智能体")}
        <button type="button" className="orca-nav-row" onClick={onDuty}><WorkbenchIcon name="clock" /><span>值守</span></button>
        {navRow({ id: "sources", target: { kind: "sources" } }, "sources", "外部任务")}
        {navRow(pageTab({ kind: "canvas" }, scope), "canvas", "画布")}
      </div>
      <div className="orca-section-header">
        <span>项目</span>
        <div className="orca-section-actions">
          <button type="button" className="wb-icon-button" title="管理项目与专题" aria-label="管理项目与专题" onClick={onManageProjects}><WorkbenchIcon name="settings" size={14} /></button>
          <button type="button" className="wb-icon-button" title="登记工作区" aria-label="登记工作区" onClick={onManageProjects}><WorkbenchIcon name="folderPlus" size={14} /></button>
          <button type="button" className="wb-icon-button" title="新建任务" aria-label="新建任务" onClick={() => onOpen(pageTab({ kind: "new" }, scope))}><WorkbenchIcon name="plus" size={14} /></button>
        </div>
      </div>
      <div className="wb-tree orca-tree">
        {projects.length > 0 && <div className="orca-host"><WorkbenchIcon name="server" size={14} /><span>本机</span><span className="orca-count">{projects.length}</span></div>}
        {projects.map(renderGroup)}
        {remote.length > 0 && <div className="orca-host"><WorkbenchIcon name="computer" size={14} /><span>远程</span><span className="orca-count">{remote.length}</span></div>}
        {remote.map(renderGroup)}
        {projects.length === 0 && remote.length === 0 && <button type="button" className="orca-nav-row" onClick={onManageProjects}><WorkbenchIcon name="folderPlus" /><span>登记工作区</span></button>}
      </div>
    </aside>
  );
}

/** Orca's agent rows say "2m", "3h", "4d" (compact-agent-row's short time). */
function shortAgo(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
