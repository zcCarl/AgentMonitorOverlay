import { useEffect, useMemo, useState, type ReactNode } from "react";
import { projectWorkspaces, type Session, type Task, type Topic, type Workspace } from "@amo-studio/protocol";
import { Bot, CalendarClock, ChevronRight, Folder, FolderPlus, Hash, Inbox, LayoutGrid, ListTodo, Map as MapIcon, Monitor, PenTool, Plus, Server, SlidersHorizontal } from "lucide-react";
import type { Scope } from "../board/Board.js";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";
import { taskStatus } from "../lib/status.js";
import { Mark } from "../chat/pickers.js";
import { SearchBox } from "../shell/SearchBox.js";
import type { SearchHit } from "../shell/search.js";
import type { ViewContext } from "../shell/views.js";
import { cn } from "../orca/lib/class-names.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../orca/components/ui/tooltip.js";
import { boardTab, pageTab, type WorkbenchTab } from "./dock.js";
import { WorkbenchStatus } from "./WorkbenchStatus.js";
import { NavSquads } from "../squads/NavSquads.js";
import { renameSquad } from "../squads/parts.js";
import { useWorkbenchRowActions } from "./useWorkbenchRowActions.js";
import { RowSelectionBox, WorkbenchArchiveSelection, WorkbenchSessionMenu, WorkbenchTaskMenu } from "./WorkbenchNavMenus.js";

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
  leadButton?: ReactNode;
  activeId?: string;
  /** What the active tab shows: a task tab keeps its id while its session changes (dock.ts, "open"). */
  activeTarget?: WorkbenchTab["target"];
  onOpen(tab: WorkbenchTab): void;
  onOpenRight(tab: WorkbenchTab): void;
  canOpenRight(tab: WorkbenchTab): boolean;
  onOverlayChange(open: boolean): void;
  onSearch(hit: SearchHit): void;
  onManageProjects(): void;
  /** The project dialog opened on its add-a-project form. */
  onAddProject(): void;
  onDuty(): void;
  needs: number;
  /** 全景 (a test feature), when it is on. */
  panorama?: boolean;
  /** The sidebar's foot (Orca's SidebarToolbar). */
  footer?: ReactNode;
}

// Orca's sidebar row classes (chrome/SidebarNav.tsx): 13px, tight tracking, the icon dimmed until the row is current.
const NAV_ROW = "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight transition-colors";
const NAV_ROW_IDLE = "text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8";
const NAV_ROW_CURRENT = "bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground";
const DIMMED_ICON = "opacity-70";
const HEADER_ACTION = "inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-worktree-sidebar-foreground/8 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function Hint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Orca's SidebarSectionHeader: a 32px row, the title small and muted, the actions at the end. */
function SectionHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <div className="group/sidebar-header mt-2 flex h-8 min-w-0 shrink-0 items-center justify-between gap-1.5 px-2">
      <span className="min-w-0 truncate select-none pr-0.5 pl-2 text-xs font-semibold text-muted-foreground/80">{title}</span>
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  );
}

export function WorkbenchNav({ context, activeId, activeTarget, onOpen, onOpenRight, canOpenRight, onOverlayChange, onSearch, onManageProjects, onAddProject, onDuty, needs, panorama = false, footer, leadButton }: NavProps) {
  const { state, scope } = context;
  const desk = context.experimental.includes("desk");
  const currentSquad = activeTarget?.kind === "page" && activeTarget.view.kind === "squad" ? activeTarget.view.squadId : null;
  const actions = useWorkbenchRowActions(context, onOpen);
  useEffect(() => {
    onOverlayChange(actions.overlayOpen);
    return () => onOverlayChange(false);
  }, [actions.overlayOpen, onOverlayChange]);
  // 新建任务 with a canvas in front starts in that canvas's topic, as the classic page did (its topic is the one in
  // scope, else the first live one: canvas/view.tsx).
  const newTaskTab = () => {
    if (activeTarget?.kind !== "page" || activeTarget.view.kind !== "canvas") return pageTab({ kind: "new" }, scope);
    const live = state.topics.filter((topic) => !topic.archivedAt);
    const at = activeTarget.scope;
    const topic = (at.kind === "topic" ? live.find((item) => item.id === at.id) : undefined) ?? live[0];
    return pageTab(topic ? { kind: "new", topicId: topic.id, back: { kind: "canvas" } } : { kind: "new" }, at);
  };
  const [folded, setFolded] = useState(readFolded);
  const { projects, remote, sessionsByTask, topics } = useMemo(() => {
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
    const topics = state.topics.filter((topic) => !topic.archivedAt);
    return { projects, remote: [...remote.values()], sessionsByTask, topics };
  }, [state.workspaces, state.tasks, state.sessions, state.topics]);

  const toggle = (id: string) => {
    setFolded((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      writeStoredJson(KEY, [...next]);
      return next;
    });
  };

  const isCurrent = (tab: WorkbenchTab) => {
    if (tab.id === activeId) return true;
    const { target } = tab;
    return target.kind === "page" && target.view.kind === "task" && !!target.view.sessionId && activeTarget?.kind === "page"
      && activeTarget.view.kind === "task" && activeTarget.view.taskId === target.view.taskId && activeTarget.view.sessionId === target.view.sessionId;
  };
  // The board scoped to a project or topic is current while that board is in front.
  const boardCurrent = (target: Scope) => activeTarget?.kind === "page" && activeTarget.view.kind === "board"
    && activeTarget.scope.kind === target.kind && (target.kind === "all" || ("id" in activeTarget.scope && "id" in target && activeTarget.scope.id === target.id));
  const activeTask = activeTarget?.kind === "page" && activeTarget.view.kind === "task" ? activeTarget.view.taskId : null;
  const profile = (id: string) => state.profiles.find((item) => item.id === id);
  const topicName = (id: string | null | undefined) => (id ? state.topics.find((topic) => topic.id === id)?.title : undefined);

  const navRow = ({ current, icon: Icon, label, onClick, extra, testId }: { current: boolean; icon: typeof Bot; label: string; onClick(): void; extra?: ReactNode; testId?: string }) => (
    <button type="button" className={cn(NAV_ROW, current ? NAV_ROW_CURRENT : NAV_ROW_IDLE)} onClick={onClick} aria-current={current ? "page" : undefined} data-testid={testId}>
      <Icon className={cn("size-4 shrink-0", !current && DIMMED_ICON)} strokeWidth={current ? 2.25 : 1.75} aria-hidden="true" />
      <span className="flex-1 truncate">{label}</span>
      {extra}
    </button>
  );
  const tabRow = (tab: WorkbenchTab, icon: typeof Bot, label: string, extra?: ReactNode, testId?: string) =>
    navRow({ current: isCurrent(tab), icon, label, onClick: () => onOpen(tab), ...(extra ? { extra } : {}), ...(testId ? { testId } : {}) });

  // One project, as Orca lists a repo: its header row, then a card per task (Orca's workspace card) with its sessions as
  // the card's compact agent rows (status, model mark, title, model, time). The card opens the task where it was left.
  const renderGroup = (group: NodeGroup) => {
    const groupScope: Scope = group.workspace ? { kind: "workspace", id: group.id } : { kind: "all" };
    const closed = folded.has(group.id);
    const isRemote = group.id.startsWith("remote:");
    const current = group.workspace ? boardCurrent(groupScope) : false;
    return (
      <section key={group.id} className="orca-project" data-testid={group.workspace ? `project-${group.label}` : undefined}>
        <div className={cn("group relative flex h-7 w-full items-center gap-1.5 pr-1 pl-1 text-left transition-all", current && "rounded-md bg-worktree-sidebar-accent ring-1 ring-worktree-sidebar-ring/40")}>
          <button type="button" className="flex size-4 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground hover:text-foreground" aria-label={`${closed ? "展开" : "收起"}${group.label}`} aria-expanded={!closed} onClick={() => toggle(group.id)}>
            <ChevronRight className={cn("size-3 transition-transform duration-200", !closed && "rotate-90")} />
          </button>
          {isRemote ? <Monitor className="size-3.5 shrink-0 text-muted-foreground" /> : <Folder className="size-3.5 shrink-0 text-muted-foreground" />}
          {group.workspace
            ? <button type="button" className="min-w-0 flex-1 truncate text-left text-[13px] leading-4 font-medium text-worktree-sidebar-foreground/85 hover:text-worktree-sidebar-foreground" title={group.workspace.path}
                onClick={() => onOpen(boardTab(groupScope))} data-testid={`scope-ws-${group.label}`}>{group.label}</button>
            : <span className="min-w-0 flex-1 truncate text-[13px] leading-4 font-medium text-worktree-sidebar-foreground/85">{group.label}</span>}
          {group.tasks.length > 0 && <span className="text-3xs tabular-nums text-muted-foreground group-hover:hidden">{group.tasks.length}</span>}
          <Hint label="新建任务">
            <button type="button" className={cn(HEADER_ACTION, "size-5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100")} aria-label={`在${group.label}里新建任务`}
              onClick={() => onOpen(pageTab({ kind: "new" }, groupScope))}><Plus className="size-3.5" /></button>
          </Hint>
        </div>
        <div className="grid transition-[grid-template-rows] duration-200 ease-out" style={{ gridTemplateRows: closed ? "0fr" : "1fr" }} aria-hidden={closed || undefined}>
          <div className="min-h-0 overflow-hidden">
            <div className="flex flex-col gap-0.5 pt-0.5 pb-1.5">
              {group.tasks.map((task) => {
                const sessions = sessionsByTask.get(task.id) ?? [];
                const taskTab = pageTab({ kind: "task", taskId: task.id, ...(sessions.length === 1 ? { sessionId: sessions[0]!.id } : {}) }, groupScope);
                const topic = topicName(task.topicId);
                const active = activeTask === task.id;
                return (
                  <div key={task.id} className={cn("relative ml-1 cursor-pointer overflow-hidden rounded-lg border border-transparent pr-2 outline-none select-none transition-opacity duration-200 flex flex-col py-1.5", !active && "worktree-sidebar-card-hover")}
                    data-workbench-task={task.id} data-worktree-card-surface="true" data-worktree-card-v2="" data-worktree-card-active={active ? "primary" : undefined} data-active={active || undefined}
                    onClick={(event) => { if (event.target === event.currentTarget) onOpen(taskTab); }}>
                    <div className="flex min-w-0 items-center">
                      {actions.selection === "task" && !task.remote && <RowSelectionBox label={`选择任务 ${task.title || "未命名任务"}`}
                        checked={actions.selectionIds.has(task.id)} disabled={actions.batchBusy || actions.busy(task.id)} onChange={() => actions.pick("task", task.id)} />}
                      <WorkbenchTaskMenu task={task} scope={groupScope} actions={actions}>
                        <button type="button" data-workbench-task-row={task.id} className="wb-tree-title flex min-w-0 flex-1 items-center gap-1.5 pl-2 text-left" onClick={() => onOpen(taskTab)} title={task.title}>
                          <WorkbenchStatus status={taskStatus(sessions)} />
                          <span className="min-w-0 flex-1 truncate text-[13px] leading-5 font-medium text-worktree-sidebar-foreground">{task.title || "未命名任务"}</span>
                          {task.lead && <span className="shrink-0 rounded-sm border border-worktree-sidebar-border px-1 text-3xs leading-4 text-muted-foreground">主控</span>}
                        </button>
                      </WorkbenchTaskMenu>
                    </div>
                    {topic && <div className="truncate pl-[26px] text-[11px] leading-4 text-muted-foreground">{topic}</div>}
                    {sessions.length > 0 && <div className="mt-0.5 flex flex-col pl-[18px]">
                      {sessions.map((session) => {
                        const tab = pageTab({ kind: "task", taskId: task.id, sessionId: session.id }, groupScope);
                        const owner = profile(session.profileId);
                        const model = session.options.model ?? owner?.label ?? session.runtime;
                        // Most tasks' first session has the task's name: the row then says which model it is instead.
                        const title = session.title && session.title !== task.title ? session.title : (owner?.label ?? "会话");
                        const focused = isCurrent(tab);
                        return (
                          <div key={session.id} className="flex min-w-0 items-center">
                            {actions.selection === "session" && <RowSelectionBox label={`选择会话 ${session.title || "未命名会话"}`}
                              checked={actions.selectionIds.has(session.id)} disabled={actions.batchBusy || actions.busy(task.id) || (!!actions.copyOf(task)?.blocked && !actions.selectionIds.has(session.id))}
                              onChange={() => actions.pick("session", session.id)} />}
                            <WorkbenchSessionMenu task={task} session={session} scope={groupScope} actions={actions}
                              split={() => onOpenRight(tab)} splitDisabled={!canOpenRight(tab)}>
                              <button type="button" aria-current={focused ? "true" : undefined} data-focused-agent-pane={focused ? "true" : undefined}
                                data-workbench-session={session.id}
                                className={cn("wb-tree-session compact-agent-row group/compact-agent-row flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-sm px-1 text-left text-[11px] leading-none worktree-agent-row-hover",
                                  focused ? "text-foreground/90" : "text-muted-foreground")}
                                onClick={() => onOpen(tab)} title={`${session.title || "未命名会话"} · ${model}`}>
                                <WorkbenchStatus status={session.status} size="sm" />
                                <Mark profile={owner} model={session.options.model} small />
                                <span className="min-w-0 flex-1 truncate">{title}</span>
                                {model !== title && <span className="min-w-0 max-w-24 truncate font-mono text-3xs opacity-80">{model}</span>}
                                <time className="min-w-6 shrink-0 text-right text-3xs tabular-nums" dateTime={session.updatedAt}>{shortAgo(session.updatedAt)}</time>
                              </button>
                            </WorkbenchSessionMenu>
                          </div>
                        );
                      })}
                    </div>}
                  </div>
                );
              })}
              {group.tasks.length === 0 && <p className="py-1 pl-7 text-xs text-muted-foreground/70">暂无任务</p>}
            </div>
          </div>
        </div>
      </section>
    );
  };

  const hostRow = (icon: typeof Server, label: string, count: number) => {
    const Icon = icon;
    return (
      <div className="flex h-6 items-center gap-1.5 px-2 pt-1 text-3xs font-semibold tracking-wide text-muted-foreground/70 uppercase">
        <Icon className="size-3" /><span>{label}</span><span className="tabular-nums">{count}</span>
      </div>
    );
  };

  return (
    <aside className="wb-side relative flex min-h-0 flex-1 flex-col overflow-hidden bg-worktree-sidebar text-worktree-sidebar-foreground" aria-label="工作台导航">
      {/* Orca's SidebarNav: the search field, then the pages that are not a project's. */}
      <div className="flex flex-col gap-0.5 px-2 pt-2 pb-1">
        <div className={cn("wb-search group relative flex w-full items-center rounded-md bg-worktree-sidebar-foreground/5 transition-colors hover:bg-worktree-sidebar-foreground/8 focus-within:bg-worktree-sidebar-foreground/8",
          "[&_.search-box]:flex [&_.search-box]:w-full [&_.search-box]:items-center [&_.search-box]:gap-2 [&_.search-box]:px-2",
          "[&_.search-icon]:size-4 [&_.search-icon]:shrink-0 [&_.search-icon]:opacity-60",
          "[&_.search-input]:h-[30px] [&_.search-input]:min-w-0 [&_.search-input]:flex-1 [&_.search-input]:border-0 [&_.search-input]:bg-transparent [&_.search-input]:p-0 [&_.search-input]:text-[13px] [&_.search-input]:font-medium [&_.search-input]:tracking-tight [&_.search-input]:text-worktree-sidebar-foreground [&_.search-input]:outline-none [&_.search-input]:shadow-none [&_.search-input]:placeholder:text-worktree-sidebar-foreground/60",
          "[&_.search-kbd]:hidden group-hover:[&_.search-kbd]:inline-flex")}>
          <SearchBox state={state} onOpen={onSearch} />
        </div>
        {tabRow({ id: "overview", target: { kind: "overview" } }, LayoutGrid, "总览", needs > 0 ? <span className="shrink-0 rounded-full bg-amber-500/15 px-1.5 text-3xs leading-4 font-semibold text-amber-700 tabular-nums dark:text-amber-300">{needs}</span> : undefined)}
        {navRow({ current: boardCurrent({ kind: "all" }), icon: ListTodo, label: "全部任务", onClick: () => onOpen(boardTab()), testId: "scope-all" })}
        {tabRow({ id: "bots", target: { kind: "bots" } }, Bot, "智能体")}
        {navRow({ current: false, icon: CalendarClock, label: "值守", onClick: onDuty })}
        {tabRow({ id: "sources", target: { kind: "sources" } }, Inbox, "外部任务")}
        {tabRow(pageTab({ kind: "canvas" }, scope), PenTool, "画布", undefined, "nav-canvas")}
        {desk && <div className="flex items-center gap-1 [&>button:first-child]:min-w-0 [&>button:first-child]:flex-1">
          {tabRow(pageTab({ kind: "desk" }, { kind: "all" }), LayoutGrid, "工作台", undefined, "nav-desk")}
          {leadButton}
        </div>}
        {panorama && tabRow(pageTab({ kind: "panorama" }, scope), MapIcon, "全景", undefined, "nav-panorama")}
      </div>
      <SectionHeader title="项目" actions={<>
        <Hint label="管理项目与专题"><button type="button" className={HEADER_ACTION} aria-label="管理项目与专题" onClick={onManageProjects}><SlidersHorizontal className="size-3.5" /></button></Hint>
        <Hint label="添加项目"><button type="button" className={HEADER_ACTION} aria-label="添加项目" onClick={onAddProject}><FolderPlus className="size-3.5" /></button></Hint>
        <Hint label="新建任务"><button type="button" className={HEADER_ACTION} aria-label="新建任务" onClick={() => onOpen(newTaskTab())} data-testid="new-task"><Plus className="size-3.5" /></button></Hint>
      </>} />
      <WorkbenchArchiveSelection actions={actions} />
      <div className="wb-tree min-h-0 flex-1 overflow-y-auto scrollbar-sleek px-1.5 pb-2">
        {projects.length > 0 && remote.length > 0 && hostRow(Server, "本机", projects.length)}
        {projects.map(renderGroup)}
        {remote.length > 0 && hostRow(Monitor, "远程", remote.length)}
        {remote.map(renderGroup)}
        {projects.length === 0 && remote.length === 0 && (
          <button type="button" className={cn(NAV_ROW, NAV_ROW_IDLE, "mt-1")} onClick={onAddProject}><FolderPlus className="size-4 shrink-0 opacity-70" strokeWidth={1.75} /><span>添加项目</span></button>
        )}
        {desk && <NavSquads squads={state.squads ?? []} sessions={state.sessions} current={currentSquad}
          onOpen={(squadId) => onOpen(pageTab({ kind: "squad", squadId }, { kind: "all" }))}
          onNew={() => onOpen(pageTab({ kind: "new", squad: true }, { kind: "all" }))}
          onRename={(id, name) => void renameSquad(context.link, id, name)} />}
        {topics.length > 0 && <TopicList topics={topics} current={(id) => boardCurrent({ kind: "topic", id })} onOpen={(id) => onOpen(boardTab({ kind: "topic", id }))} />}
      </div>
      {footer}
      {actions.overlays}
    </aside>
  );
}

/** 专题: the boards scoped to one, as Orca lists a second section under the projects. */
function TopicList({ topics, current, onOpen }: { topics: Topic[]; current(id: string): boolean; onOpen(id: string): void }) {
  return (
    <div className="mt-2">
      <div className="flex h-7 items-center px-2 text-xs font-semibold text-muted-foreground/80 select-none">专题</div>
      {topics.map((topic) => (
        <button key={topic.id} type="button" className={cn(NAV_ROW, "py-1 text-[12.5px]", current(topic.id) ? NAV_ROW_CURRENT : NAV_ROW_IDLE)} aria-current={current(topic.id) ? "page" : undefined}
          onClick={() => onOpen(topic.id)} data-testid={`scope-topic-${topic.title}`}>
          <Hash className="size-3.5 shrink-0 opacity-60" /><span className="min-w-0 flex-1 truncate">{topic.title}</span>
        </button>
      ))}
    </div>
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
