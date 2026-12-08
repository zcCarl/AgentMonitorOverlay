import { useMemo, useState, type ReactNode } from "react";
import { projectWorkspaces, type Session, type Task, type Workspace } from "@amo-studio/protocol";
import type { Scope } from "../board/Board.js";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";
import { relativeTime, taskStatus } from "../lib/status.js";
import { SearchBox } from "../shell/SearchBox.js";
import type { SearchHit } from "../shell/search.js";
import type { ViewContext } from "../shell/views.js";
import { boardTab, pageTab, type WorkbenchTab } from "./dock.js";
import { WorkbenchIcon } from "./WorkbenchIcon.js";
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
  const expandIcon = (closed: boolean) => <WorkbenchIcon name={closed ? "right" : "down"} />;
  const isCurrent = (tab: WorkbenchTab) => {
    if (tab.id === activeId) return true;
    const { target } = tab;
    return target.kind === "page" && target.view.kind === "task" && !!target.view.sessionId && activeTarget?.kind === "page"
      && activeTarget.view.kind === "task" && activeTarget.view.taskId === target.view.taskId && activeTarget.view.sessionId === target.view.sessionId;
  };
  const targetRow = (tab: WorkbenchTab, className: string, children: ReactNode, title?: string) => (
    <button type="button" className={className} onClick={() => onOpen(tab)} aria-current={isCurrent(tab) ? "page" : undefined} title={title}>{children}</button>
  );
  const renderGroup = (group: NodeGroup) => {
    const groupScope: Scope = group.workspace ? { kind: "workspace", id: group.id } : { kind: "all" };
    return (
      <section key={group.id} className="wb-project">
        <div className="wb-tree-heading">
          <button type="button" className="wb-icon-button wb-tree-expander" aria-label={`${isClosed(group.id) ? "展开" : "收起"}${group.label}`} aria-expanded={!isClosed(group.id)} onClick={() => toggle(group.id)}>
            {expandIcon(isClosed(group.id))}
          </button>
          {group.workspace
            ? targetRow(boardTab(groupScope), "wb-tree-title", <><WorkbenchIcon name="folder" /><span>{group.label}</span></>, group.workspace.path)
            : <span className="wb-tree-title"><WorkbenchIcon name={group.id.startsWith("remote:") ? "computer" : "folder"} /><span>{group.label}</span></span>}
          <span className="wb-tree-count">{group.tasks.length}</span>
        </div>
        {!isClosed(group.id) && group.tasks.map((task) => {
          const sessions = sessionsByTask.get(task.id) ?? [];
          // A task with one session is one row (2026-12-08): its session under it said the same name a second time.
          // That row opens the session and carries its time; a second session brings the list back.
          const only = sessions.length === 1 ? sessions[0]! : null;
          const taskTab = pageTab({ kind: "task", taskId: task.id, ...(only ? { sessionId: only.id } : {}) }, groupScope);
          const closed = isClosed(`task:${task.id}`);
          const latest = sessions.reduce<string | null>((at, session) => (!at || session.updatedAt > at ? session.updatedAt : at), null);
          return (
            <div key={task.id} className="wb-task">
              <div className="wb-tree-heading wb-task-heading">
                {sessions.length > 1 && <button type="button" className="wb-icon-button wb-tree-expander" aria-expanded={!closed} aria-label={`${closed ? "展开" : "收起"}${task.title}的会话`} onClick={() => toggle(`task:${task.id}`)}>{expandIcon(closed)}</button>}
                {targetRow(taskTab, "wb-tree-title",
                  <><WorkbenchStatus status={taskStatus(sessions)} /><span>{task.title || "未命名任务"}</span>
                    {sessions.length > 1 && closed && <span className="wb-tree-count">{sessions.length}</span>}
                    {latest && (sessions.length < 2 || closed) && <time dateTime={latest}>{relativeTime(latest)}</time>}</>,
                  only ? `${task.title}${only.title && only.title !== task.title ? ` · ${only.title}` : ""}` : task.title)}
              </div>
              {!closed && !only && sessions.map((session) => targetRow(
                pageTab({ kind: "task", taskId: task.id, sessionId: session.id }, groupScope), "wb-tree-session",
                <><WorkbenchStatus status={session.status} /><span>{session.title || "未命名会话"}</span><time dateTime={session.updatedAt}>{relativeTime(session.updatedAt)}</time></>,
                `${session.title || "未命名会话"} · ${state.profiles.find((profile) => profile.id === session.profileId)?.label ?? session.runtime}`,
              )).map((element, index) => <div key={sessions[index]!.id}>{element}</div>)}
            </div>
          );
        })}
        {!isClosed(group.id) && group.tasks.length === 0 && <p className="wb-nav-empty">暂无任务</p>}
      </section>
    );
  };

  return (
    <aside className="wb-side" aria-label="工作台导航">
      <div className="wb-search"><SearchBox state={state} onOpen={onSearch} /></div>
      <nav className="wb-primary" aria-label="工作台入口">
        {targetRow({ id: "overview", target: { kind: "overview" } }, "wb-primary-row", <><WorkbenchIcon name="overview" />总览{needs > 0 && <span className="wb-attention-count">{needs}</span>}</>)}
        {targetRow(boardTab(), "wb-primary-row", <><WorkbenchIcon name="board" />全部任务</>)}
        {targetRow({ id: "bots", target: { kind: "bots" } }, "wb-primary-row", <><WorkbenchIcon name="bots" />智能体</>)}
        {targetRow({ id: "sources", target: { kind: "sources" } }, "wb-primary-row", <><WorkbenchIcon name="sources" />外部任务</>)}
        {targetRow(pageTab({ kind: "canvas" }, scope), "wb-primary-row", <><WorkbenchIcon name="canvas" />画布</>)}
        <button type="button" className="wb-primary-row" onClick={onDuty}><WorkbenchIcon name="clock" />值守</button>
      </nav>
      <div className="wb-project-heading"><span>项目</span><button type="button" className="wb-icon-button" title="管理项目与专题" aria-label="管理项目与专题" onClick={onManageProjects}><WorkbenchIcon name="settings" /></button></div>
      <div className="wb-tree">
        {projects.length > 0 && <div className="wb-device"><WorkbenchIcon name="computer" /><span>本机</span><span className="wb-tree-count">{projects.length}</span></div>}
        {projects.map(renderGroup)}
        {remote.map(renderGroup)}
        {projects.length === 0 && remote.length === 0 && <button type="button" className="wb-primary-row" onClick={onManageProjects}><WorkbenchIcon name="plus" />登记工作区</button>}
      </div>
      <footer className="wb-side-footer">
        <button type="button" className="wb-primary-row" onClick={onManageProjects}><WorkbenchIcon name="folder" />项目与专题</button>
        <button type="button" className="wb-icon-button" aria-label="新建任务" title="新建任务" onClick={() => onOpen(pageTab({ kind: "new" }, scope))}><WorkbenchIcon name="plus" /></button>
      </footer>
    </aside>
  );
}
