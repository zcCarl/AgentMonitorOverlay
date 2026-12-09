import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { Folder, GitBranch, Globe, LayoutDashboard, Monitor, Plus, SquareCheckBig, SquareTerminal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../orca/components/ui/dropdown-menu.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../orca/components/ui/tooltip.js";
import { StatusBar, TitlebarLeft, WINDOW_CONTROLS_WIDTH } from "../shell/StudioChrome.js";
import { ownTitleBar } from "../shell/WindowControls.js";
import type { Session, SessionStatus, Workspace } from "@amo-studio/protocol";
import { ScopeNav } from "../board/ScopeNav.js";
import { UsageFooter } from "../board/UsageFooter.js";
import { Modal } from "../lib/Modal.js";
import { useDragWidth } from "../lib/dragWidth.js";
import { PaneBoundary } from "../lib/ErrorBoundary.js";
import { readStored, readStoredJson, writeStored, writeStoredJson } from "../lib/stored.js";
import { showToast } from "../lib/toast.js";
import type { SearchHit } from "../shell/search.js";
import { withOrigin, type AnyViewDef, type View, type ViewContext, type ViewDef } from "../shell/views.js";
import type { Scope } from "../board/Board.js";
import { allPanes, boardTab, dockReducer, findConversationTab, findPane, MAX_DOCK_PANES, MIN_DOCK_PANE_WIDTH, pageTab, persistedDock, readDock, topPanes, type DockAction, type WorkbenchTab, type WorkbenchTarget } from "./dock.js";
import { DockTree } from "./DockTree.js";
import { WorkbenchIcon, type WorkbenchIconName } from "./WorkbenchIcon.js";
import { WorkbenchNav } from "./WorkbenchNav.js";
import { WorkbenchOverview } from "./WorkbenchOverview.js";
import { WorkbenchFiles } from "./WorkbenchFiles.js";
import { WorkbenchGitPane } from "./git/WorkbenchGitPane.js";
import { TerminalPane } from "./terminal/TerminalPane.js";
import { closeWorkbenchBrowser, WorkbenchBrowser } from "./browser/WorkbenchBrowser.js";
import { addSessionDraftQuote } from "../task/sessionDraft.js";
import { WorkbenchPanelContext } from "./panelContext.js";
import { ConnectSshDialog } from "./ConnectSshDialog.js";
import { WorkbenchBotsPane } from "./bots/WorkbenchBotsPane.js";
import { WorkbenchSourcesPane } from "./sources/WorkbenchSourcesPane.js";
import "./workbench.css";

const STORAGE = "amo.workbench.layout";
const SIDEBAR = "amo.workbench.sidebar";

interface WorkbenchProps {
  visible: boolean;
  context: ViewContext;
  route: View;
  views: readonly AnyViewDef[];
  live: boolean;
  needs: number;
  needView?: View | undefined;
  onActivateView(view: View, scope: Scope): void;
  onSearch(hit: SearchHit): void;
  onDuty(): void;
  overlayOpen: boolean;
  /** 后退 / 前进 (App's), in the sidebar's head. */
  nav?: { canBack: boolean; canForward: boolean; go(dir: -1 | 1): void };
  /** The app's mark (AMO 娘's while she is the 桌宠). */
  mark?: string | undefined;
  leadButton?: ReactNode;
  /** The sidebar's foot (Orca's SidebarToolbar); `inline`: the same tools in the status bar while the sidebar is hidden. */
  toolbar(inline: boolean): ReactNode;
  /** The status bar's segments (值守, 远程). */
  status: Pick<Parameters<typeof StatusBar>[0], "duty" | "remote">;
}

export function WorkbenchShell({ visible: shown, context, route, views, live, needs, needView, onActivateView, onSearch, onDuty, overlayOpen, nav, mark, toolbar, status, leadButton }: WorkbenchProps) {
  const [layout, dispatch] = useReducer(dockReducer, null, () => readDock(readStoredJson(STORAGE), pageTab(route, context.scope)));
  const [navShown, setNavShown] = useState(() => readStored(SIDEBAR) !== "hidden");
  const navWidth = useDragWidth("amo.workbench.navWidth", 244, 170, 390);
  /** The project dialog: closed, opened to manage, or opened on its add-a-project form (the sidebar's 添加项目). */
  const [projectsOpen, setProjectsOpen] = useState<false | "manage" | "add">(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [sshPane, setSshPane] = useState<string | null>(null);
  const [navOverlay, setNavOverlay] = useState(false);
  const [roomToSplitRight, setRoomToSplitRight] = useState(false);
  const shell = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = shown && shell.current?.querySelector<HTMLElement>(".wb-pane[data-active='true']");
    if (!element) return;
    const measure = () => setRoomToSplitRight(element.clientWidth >= 2 * MIN_DOCK_PANE_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [shown, layout.activePaneId]);
  const activePane = findPane(layout.root, layout.activePaneId);
  const active = activePane?.tabs.find((tab) => tab.id === activePane.activeId);
  const state = context.state;
  const lastConversation = useRef<WorkbenchTab | null>(null);
  if (active?.target.kind === "page" && active.target.view.kind === "task") lastConversation.current = active;
  const workspace = (id: string | undefined): Workspace | undefined => state.workspaces.find((item) => item.id === id && !item.archivedAt);
  const taskWorkspace = (tab: WorkbenchTab | undefined) => {
    const target = tab?.target;
    if (!target) return undefined;
    if (target.kind === "terminal-session") {
      const session = state.sessions.find((item) => item.id === target.sessionId);
      const task = state.tasks.find((item) => item.id === session?.taskId);
      return workspace(session?.workspaceId ?? task?.workspaceId);
    }
    if ((target.kind === "terminal" || target.kind === "git" || target.kind === "files" || target.kind === "ssh") && target.workspaceId) return workspace(target.workspaceId);
    if (target.kind !== "page") return undefined;
    const view = target.view;
    if (view.kind === "task") {
      const task = state.tasks.find((item) => item.id === view.taskId);
      if (task && !task.remote) return workspace(task.workspaceId);
    }
    return target.scope.kind === "workspace" ? workspace(target.scope.id) : undefined;
  };
  const activeTarget = active?.target;
  const activeView = activeTarget?.kind === "page" ? activeTarget.view : undefined;
  const remoteTask = activeView?.kind === "task" && state.tasks.some((item) => item.id === activeView.taskId && item.remote);
  const project = remoteTask ? undefined : (taskWorkspace(active) ?? taskWorkspace(lastConversation.current ?? undefined) ??
    state.workspaces.find((item) => !item.builtin && !item.archivedAt) ?? state.workspaces.find((item) => !item.archivedAt));

  useEffect(() => writeStoredJson(STORAGE, persistedDock(layout)), [layout]);
  useEffect(() => writeStored(SIDEBAR, navShown ? "shown" : "hidden"), [navShown]);

  // Classical deep links, navigator Back/Forward, and relay notifications still enter through App's route.
  // A tab we just selected already holds that place, so that update only synchronizes the global app actions.
  const published = useRef<{ view: View; scope: Scope } | null>(null);
  const previous = useRef({ view: route, scope: context.scope });
  useEffect(() => {
    if (previous.current.view === route && previous.current.scope === context.scope) return;
    previous.current = { view: route, scope: context.scope };
    if (!shown) return;
    if (published.current?.view === route && published.current?.scope === context.scope) {
      published.current = null;
      return;
    }
    dispatch({ type: "open", tab: pageTab(route, context.scope) });
  }, [route, context.scope, shown]);

  const activate = (tab: WorkbenchTab) => {
    if (tab.target.kind !== "page") return;
    const { view, scope } = tab.target;
    published.current = { view, scope };
    onActivateView(view, scope);
  };
  const open = (tab: WorkbenchTab, paneId?: string) => {
    dispatch({ type: "open", tab, ...(paneId ? { paneId } : {}) });
    activate(tab);
    setMenu(null);
  };
  const select = (paneId: string, tabId?: string) => {
    const pane = findPane(layout.root, paneId);
    const target = pane?.tabs.find((tab) => tab.id === (tabId ?? pane.activeId));
    dispatch({ type: "select", paneId, ...(tabId ? { tabId } : {}) });
    if (target) activate(target);
  };
  const conversationTab = (tab: WorkbenchTab) => tab.target.kind === "page" && tab.target.view.kind === "task"
    ? findConversationTab(layout.root, tab.target.view) : undefined;
  const canOpenRight = (tab: WorkbenchTab) => {
    const existing = conversationTab(tab);
    return !!(existing && existing.paneId !== layout.activePaneId) || (roomToSplitRight && allPanes(layout.root).length < MAX_DOCK_PANES);
  };
  const openRight = (tab: WorkbenchTab) => {
    const existing = conversationTab(tab);
    if (existing && existing.paneId !== layout.activePaneId) {
      select(existing.paneId, existing.tab.id);
      return;
    }
    if (!canOpenRight(tab)) return;
    const newPaneId = crypto.randomUUID();
    dispatch({ type: "split", paneId: layout.activePaneId, splitId: crypto.randomUUID(), newPaneId, direction: "horizontal",
      ...(existing ? { moveTabId: existing.tab.id } : {}) });
    if (existing) activate(existing.tab);
    else open(tab, newPaneId);
  };
  const changeLayout = (action: DockAction) => {
    if (action.type === "move") {
      const tab = findPane(layout.root, action.fromPaneId)?.tabs.find((item) => item.id === action.tabId);
      if (tab) activate(tab);
    }
    dispatch(action);
  };
  const close = (paneId: string, id: string) => {
    const pane = findPane(layout.root, paneId);
    const tab = pane?.tabs.find((entry) => entry.id === id);
    if (tab?.target.kind === "browser") void closeWorkbenchBrowser(id);
    if (pane?.activeId === id && pane.id === layout.activePaneId) {
      const at = pane.tabs.findIndex((entry) => entry.id === id);
      const next = pane.tabs[at + 1] ?? pane.tabs[at - 1];
      if (next) activate(next);
    }
    dispatch({ type: "close", paneId, tabId: id });
  };
  const openTool = (kind: "git" | "files" | "terminal" | "browser", paneId: string) => {
    if (kind === "browser") open({ id: `browser-${crypto.randomUUID()}`, target: { kind } }, paneId);
    else if (project) {
      const id = kind === "terminal" ? `terminal:${crypto.randomUUID()}` : `${kind}:${project.id}`;
      open({ id, target: { kind, workspaceId: project.id } }, paneId);
    }
  };

  const findConversation = (projectId?: string): Session | undefined => {
    const panes = allPanes(layout.root);
    const slots = [active, lastConversation.current, ...panes.map((pane) => pane.tabs.find((candidate) => candidate.id === pane.activeId))];
    for (const tab of slots) {
      if (tab?.target.kind !== "page" || tab.target.view.kind !== "task") continue;
      const { taskId, sessionId } = tab.target.view;
      const task = state.tasks.find((item) => item.id === taskId && !item.archivedAt && (!projectId || (!item.remote && item.workspaceId === projectId)));
      if (!task) continue;
      const sessions = state.sessions.filter((item) => item.taskId === taskId && !item.archivedAt && item.kind !== "sub" && item.writer !== "terminal-handoff" && item.writer !== "archived");
      const session = sessions.find((item) => item.id === sessionId) ?? (!sessionId ? sessions[0] : undefined);
      if (session) return session;
    }
    return undefined;
  };
  const quote = (text: string) => {
    const session = findConversation();
    if (!session) {
      showToast({ text: "先打开要引用到的会话。", error: true });
      return;
    }
    addSessionDraftQuote(session.id, text);
    showToast({ text: `已引用到「${session.title || "会话"}」的消息草稿` });
  };
  const attach = activeView?.kind === "task" && !remoteTask ? findConversation() : undefined;
  const canAttach = attach?.runtime === "codex" && attach.writer === "workbench" && attach.kind !== "sub";
  const openSessionTerminal = () => {
    if (!canAttach || !attach) return;
    open({ id: `terminal-session:${attach.id}`, target: { kind: "terminal-session", sessionId: attach.id } });
  };
  const hotkeys = useRef<(event: KeyboardEvent) => void>(() => undefined);
  const focusSearch = useRef(false);
  hotkeys.current = (event) => {
    if (!shown || overlayOpen || navOverlay || projectsOpen || sshPane || event.isComposing || !(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return;
    if (event.target instanceof HTMLElement && event.target.closest(".xterm")) return;
    if (event.key.toLowerCase() === "b" && !event.shiftKey) {
      // Orca's sidebar toggle (sidebar.left.toggle).
      event.preventDefault();
      setNavShown((open) => !open);
    } else if (event.key.toLowerCase() === "k" && !navShown) {
      event.preventDefault();
      focusSearch.current = true;
      setNavShown(true);
    } else if (event.key.toLowerCase() === "w" && active) {
      event.preventDefault();
      close(layout.activePaneId, active.id);
    } else if (event.key.toLowerCase() === "t") {
      event.preventDefault();
      setMenu(layout.activePaneId);
    } else if (event.key === "Tab" && activePane && activePane.tabs.length > 1) {
      event.preventDefault();
      const index = activePane.tabs.findIndex((tab) => tab.id === activePane.activeId);
      const next = (index + (event.shiftKey ? -1 : 1) + activePane.tabs.length) % activePane.tabs.length;
      select(activePane.id, activePane.tabs[next]!.id);
    }
  };
  useEffect(() => {
    const listen = (event: KeyboardEvent) => hotkeys.current(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
  useEffect(() => {
    if (!navShown || !focusSearch.current) return;
    focusSearch.current = false;
    shell.current?.querySelector<HTMLInputElement>(".wb-search input")?.focus();
  }, [navShown]);

  // A conversation's tab shows its session's state, as Orca's agent tabs do (2026-12-08).
  const details = ({ target }: WorkbenchTab): { name: string; icon: WorkbenchIconName; status?: SessionStatus | null } => {
    switch (target.kind) {
      case "overview": return { name: "总览", icon: "overview" };
      case "bots": return { name: "智能体", icon: "bots" };
      case "sources": return { name: "外部任务", icon: "sources" };
      case "git": return { name: "Git", icon: "git" };
      case "files": return { name: "文件", icon: "folder" };
      case "terminal": return { name: workspace(target.workspaceId)?.name ?? "终端", icon: "terminal" };
      case "terminal-session": return { name: `终端 · ${state.sessions.find((item) => item.id === target.sessionId)?.title || "Codex"}`, icon: "terminal" };
      case "ssh": return { name: `SSH · ${target.target.host}`, icon: "terminal" };
      case "browser": {
        let site = "浏览器";
        if (target.url) try { site = new URL(target.url).host || site; } catch { /* The address is still being edited. */ }
        return { name: site, icon: "browser" };
      }
      case "page": {
        const { view, scope } = target;
        if (view.kind === "task") {
          const task = state.tasks.find((item) => item.id === view.taskId);
          const session = state.sessions.find((item) => item.id === view.sessionId);
          const shown = session ?? state.sessions.find((item) => item.taskId === view.taskId && !item.archivedAt);
          return { name: session?.title || task?.title || "会话", icon: session ? "chat" : "task", ...(shown ? { status: shown.status } : {}) };
        }
        if (view.kind === "desk") return { name: "工作台", icon: "overview" };
        if (view.kind === "squad") {
          const squad = state.squads?.find((item) => item.id === view.squadId);
          const session = state.sessions.find((item) => item.id === view.sessionId);
          return { name: squad?.name || "小队", icon: "squad", ...(session ? { status: session.status } : {}) };
        }
        if (view.kind === "new") return { name: "新建任务", icon: "plus" };
        if (view.kind === "canvas") return { name: "画布", icon: "canvas" };
        if (view.kind === "panorama") return { name: "全景", icon: "overview" };
        const scoped = scope.kind === "workspace" ? workspace(scope.id)?.name : scope.kind === "topic" ? state.topics.find((item) => item.id === scope.id)?.title : null;
        return { name: scoped || "任务看板", icon: "board" };
      }
    }
  };

  const render = (tab: WorkbenchTab, visible: boolean, focused: boolean, paneId: string): ReactNode => {
    const target = tab.target;
    switch (target.kind) {
      case "overview": return <WorkbenchOverview context={context} onOpen={(next) => open(next, paneId)} />;
      case "bots": return <WorkbenchBotsPane link={context.link} state={state} onOpenSession={({ taskId, sessionId }) => {
        const task = state.tasks.find((item) => item.id === taskId);
        open(pageTab({ kind: "task", taskId, sessionId }, task ? { kind: "workspace", id: task.workspaceId } : context.scope), paneId);
      }} />;
      case "sources": return <WorkbenchSourcesPane workspaces={state.workspaces} {...(project ? { workspaceId: project.id } : {})}
        onOpenTask={(task) => open(pageTab({ kind: "task", taskId: task.id }, { kind: "workspace", id: task.workspaceId }), paneId)} />;
      case "files": {
        const item = workspace(target.workspaceId);
        return item ? <WorkbenchFiles key={item.id} link={context.link} workspace={item} /> : <p className="placeholder [padding:32px_24px] [color:var(--text-dim)] flex flex-col gap-3 items-start [.remote-modal_>_&]:flex-1 [.remote-modal_>_&]:min-h-0 [.remote-modal_>_&]:overflow-y-auto [.remote-modal_>_&]:pr-1">该工作区已归档或不可用。</p>;
      }
      case "terminal": {
        const item = workspace(target.workspaceId);
        return item ? <TerminalPane cwd={item.path} active={visible && shown} /> : <p className="placeholder [padding:32px_24px] [color:var(--text-dim)] flex flex-col gap-3 items-start [.remote-modal_>_&]:flex-1 [.remote-modal_>_&]:min-h-0 [.remote-modal_>_&]:overflow-y-auto [.remote-modal_>_&]:pr-1">该工作区已归档或不可用。</p>;
      }
      case "terminal-session": {
        const session = state.sessions.find((item) => item.id === target.sessionId);
        if (!session || session.archivedAt) return <p className="placeholder [padding:32px_24px] [color:var(--text-dim)] flex flex-col gap-3 items-start [.remote-modal_>_&]:flex-1 [.remote-modal_>_&]:min-h-0 [.remote-modal_>_&]:overflow-y-auto [.remote-modal_>_&]:pr-1">该会话已归档或不可用。</p>;
        return <TerminalPane cwd={taskWorkspace(tab)?.path ?? ""} active={visible && shown} hostSession={{ link: context.link, sessionId: target.sessionId }} />;
      }
      case "ssh": {
        const item = workspace(target.workspaceId);
        if (!item) return <p className="placeholder [padding:32px_24px] [color:var(--text-dim)] flex flex-col gap-3 items-start [.remote-modal_>_&]:flex-1 [.remote-modal_>_&]:min-h-0 [.remote-modal_>_&]:overflow-y-auto [.remote-modal_>_&]:pr-1">该终端的本机起始目录已不可用。</p>;
        return <TerminalPane cwd={item.path} active={visible && shown} ssh={target.target} />;
      }
      case "git": {
        const sessionId = target.workspaceId ? findConversation(target.workspaceId)?.id : undefined;
        return <WorkbenchGitPane link={context.link} workspaces={state.workspaces} {...(target.workspaceId ? { workspaceId: target.workspaceId } : {})}
          {...(sessionId ? { sessionId } : {})} onOpenWorkspace={(item) => open(boardTab({ kind: "workspace", id: item.id }), paneId)} />;
      }
      case "browser": return <WorkbenchBrowser id={tab.id} visible={visible && shown && !overlayOpen && !navOverlay && !projectsOpen && !menu}
        {...(target.url ? { initialUrl: target.url } : {})} onQuote={quote} onUrlChange={(url) => {
          if (url !== target.url) dispatch({ type: "update", tabId: tab.id, target: { kind: "browser", url } });
        }} />;
      case "page": {
        const view = target.view;
        const def = views.find((item) => item.kind === view.kind) as ViewDef<typeof view.kind> | undefined;
        if (!def) return <p className="placeholder [padding:32px_24px] [color:var(--text-dim)] flex flex-col gap-3 items-start [.remote-modal_>_&]:flex-1 [.remote-modal_>_&]:min-h-0 [.remote-modal_>_&]:overflow-y-auto [.remote-modal_>_&]:pr-1">该页面已在设置中关闭。</p>;
        const pageContext: ViewContext = {
          ...context, scope: target.scope, front: visible && shown,
          setView: (next) => {
            if (view.kind === "new" && (next.kind === "task" || next.kind === "squad" || next.kind === "desk")) close(paneId, tab.id);
            open(pageTab(withOrigin(next, view), target.scope), paneId);
          },
          dock: { focused: focused && shown, onSession: (sessionId, itemId) => {
            if (view.kind !== "task" || !shown || ((sessionId ?? undefined) === view.sessionId && !itemId)) return;
            const { sessionId: _previous, passage: _passage, scroll: _scroll, ...taskView } = view;
            const nextView = { ...taskView, ...(sessionId ? { sessionId } : {}),
              ...(itemId ? { passage: { itemId, start: 0, end: 0, quote: "" }, nav: Date.now() } : {}),
            };
            const existing = sessionId ? findConversationTab(layout.root, nextView, tab.id) : undefined;
            if (existing) {
              if (itemId && existing.tab.target.kind === "page") open(pageTab(nextView, existing.tab.target.scope), existing.paneId);
              else select(existing.paneId, existing.tab.id);
              return;
            }
            const next: WorkbenchTarget = { kind: "page", scope: target.scope, view: nextView };
            dispatch({ type: "update", tabId: tab.id, target: next });
            if (focused) activate({ id: tab.id, target: next });
          } },
        };
        return <WorkbenchPanelContext.Provider value={focused && shown}>
          <PaneBoundary resetKey={JSON.stringify(view)}>{def.render(view as never, pageContext)}</PaneBoundary>
        </WorkbenchPanelContext.Provider>;
      }
    }
  };

  // Orca's window (AppWorkspaceShell, 2026-12-09): no title bar of its own. The left column's head (Orca's
  // TitlebarLeftControls) and the tab strips of the panes along the top are the title row and drag the window; the
  // window buttons sit fixed in the top right corner and the pane there leaves them room.
  const cornerWidth = ownTitleBar() ? WINDOW_CONTROLS_WIDTH : 0;
  const titleRow = topPanes(layout.root);
  const titlebarLeft = (floating: boolean) => <TitlebarLeft mark={mark ?? "./icon.svg"} sidebarOpen={navShown} onToggleSidebar={() => setNavShown(!navShown)} nav={nav} floating={floating} />;
  const menuItem = "gap-2 [&_svg]:size-4 [&_svg]:text-muted-foreground";

  return (
    // data-orca (Orca's scoped preflight) only on the parts drawn with Orca's classes: the pages in the panes keep their
    // own CSS until they are moved over (plans/orca-ui.md stages 3–4), and the preflight would outrank it.
    <div className="wb-shell flex flex-auto min-w-0 min-h-0 flex-col overflow-hidden [&[hidden]]:hidden! [&_button:focus-visible]:[outline:2px_solid_var(--wb-focus)] [&_button:focus-visible]:[outline-offset:-2px] [&_input:focus-visible]:[outline:2px_solid_var(--wb-focus)] [&_input:focus-visible]:[outline-offset:-2px] [&_summary:focus-visible]:[outline:2px_solid_var(--wb-focus)] [&_summary:focus-visible]:[outline-offset:-2px] [&_button:disabled]:[opacity:0.5] [&_button:disabled]:cursor-default flex min-h-0 flex-1 flex-col bg-shell-frame text-foreground" ref={shell} data-testid="orca-workbench" hidden={!shown}>
      {/* The frame draws one card around the panes ([data-shell-card] in orca.css); the sidebar and the status bar sit on it. */}
      <div className="app-shell-frame flex min-h-0 flex-1 flex-row overflow-hidden" data-shell-card="">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-row overflow-hidden">
            {shown && navShown && <>
              <div data-app-left-column="" data-orca="" className="flex min-h-0 shrink-0 flex-col" style={{ width: navWidth.width }}>
                <div className="titlebar-left" style={{ width: "100%" }}>{titlebarLeft(false)}</div>
                <div className="flex min-h-0 flex-1">
                  <WorkbenchNav context={context} {...(active ? { activeId: active.id, activeTarget: active.target } : {})} panorama={views.some((item) => item.kind === "panorama")} leadButton={leadButton}
                    onOpen={open} onOpenRight={openRight} canOpenRight={canOpenRight} onOverlayChange={setNavOverlay}
                    onSearch={onSearch} onManageProjects={() => setProjectsOpen("manage")} onAddProject={() => setProjectsOpen("add")} onDuty={onDuty} needs={needs} footer={toolbar(false)} />
                </div>
              </div>
              {navWidth.handle("调整工作台项目栏宽度")}
            </>}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-workspace-shell-content="" data-shell-card-inset-left={navShown ? undefined : ""}>
              <div className="wb-main min-w-0 flex-col flex-1 min-h-0 flex [&_iframe]:flex-1 [&_iframe]:min-w-0 [&_iframe]:h-full [&_iframe]:border-0 [&_iframe]:block [&_iframe]:[background:var(--bg)] relative flex min-h-0 min-w-0 flex-1 overflow-clip">
                <DockTree layout={layout} titleRow={titleRow} cornerWidth={cornerWidth}
                  leading={navShown ? undefined : <div className="titlebar-left titlebar-left-floating -ml-px bg-transparent">{titlebarLeft(true)}</div>} dispatch={changeLayout} select={select} close={close} details={details} render={render}
                  add={(paneId) => (
                    <DropdownMenu open={menu === paneId} onOpenChange={(next) => setMenu(next ? paneId : null)}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <DropdownMenuTrigger asChild>
                            <button type="button" aria-label="新建标签" className="wb-add my-auto flex h-pill w-pill shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground data-[state=open]:bg-pill-hover-bg data-[state=open]:text-foreground [-webkit-app-region:no-drag]">
                              <Plus className="size-3.5" />
                            </button>
                          </DropdownMenuTrigger>
                        </TooltipTrigger>
                        <TooltipContent side="bottom" sideOffset={6}>新建标签（Ctrl T）</TooltipContent>
                      </Tooltip>
                      <DropdownMenuContent align="start" sideOffset={4} className="min-w-[180px]" aria-label="新标签类型">
                        <DropdownMenuItem className={menuItem} onSelect={() => open(pageTab({ kind: "new" }, context.scope), paneId)}><SquareCheckBig />新建任务</DropdownMenuItem>
                        <DropdownMenuItem className={menuItem} onSelect={() => open(boardTab(context.scope), paneId)}><LayoutDashboard />任务看板</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className={menuItem} disabled={!project} onSelect={() => openTool("terminal", paneId)}><SquareTerminal />终端</DropdownMenuItem>
                        <DropdownMenuItem className={menuItem} onSelect={() => { setMenu(null); setSshPane(paneId); }}><Monitor />SSH 终端</DropdownMenuItem>
                        <DropdownMenuItem className={menuItem} onSelect={() => openTool("browser", paneId)}><Globe />浏览器</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className={menuItem} disabled={!project} onSelect={() => openTool("git", paneId)}><GitBranch />Git</DropdownMenuItem>
                        <DropdownMenuItem className={menuItem} disabled={!project} onSelect={() => openTool("files", paneId)}><Folder />文件</DropdownMenuItem>
                        {canAttach && <DropdownMenuItem className={menuItem} onSelect={openSessionTerminal} title="在工作台的终端中继续当前 Codex 会话"><SquareTerminal />接入会话</DropdownMenuItem>}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )} />
              </div>
            </div>
          </div>
        </div>
      </div>
      {shown && <StatusBar usage={<UsageFooter link={context.link} live={live} sessions={state.sessions} />} {...(navShown ? {} : { leading: toolbar(true) })}
        duty={status.duty} remote={status.remote} needs={needs} onNeeds={() => open(needView ? pageTab(needView, { kind: "all" }) : boardTab())} />}
      {projectsOpen && (
        <Modal label="管理项目与专题" className="wb-project-dialog flex flex-col [width:min(560px,90vw)] [height:min(660px,85vh)]" onClose={() => setProjectsOpen(false)} portal>
          <header className="modal-head"><h2>项目与专题</h2><button type="button" className="wb-icon-button min-w-0 border-0 [background:none] [font:inherit] cursor-pointer inline-grid [place-items:center] w-6.75 h-6.75 flex-none [border-radius:5px] [color:var(--wb-muted)] enabled:hover:[background:var(--wb-hover)] enabled:hover:[color:var(--wb-ink)] [&_svg]:flex-none [transition:color_150ms_cubic-bezier(0.4,0,0.2,1),background-color_150ms_cubic-bezier(0.4,0,0.2,1),border-color_150ms_cubic-bezier(0.4,0,0.2,1),opacity_150ms_cubic-bezier(0.4,0,0.2,1)]" aria-label="关闭项目与专题" onClick={() => setProjectsOpen(false)}><WorkbenchIcon name="close" /></button></header>
          <ScopeNav link={context.link} workspaces={state.workspaces} topics={state.topics} tasks={state.tasks} sessions={state.sessions} scope={context.scope} live={live} startAdding={projectsOpen === "add"}
            onScope={(scope) => { open(boardTab(scope)); setProjectsOpen(false); }}
            {...(views.some((item) => item.kind === "panorama") ? { panorama: { current: active?.target.kind === "page" && active.target.view.kind === "panorama", open: () => {
              open(pageTab({ kind: "panorama" }, context.scope)); setProjectsOpen(false);
            } } } : {})} />
        </Modal>
      )}
      {sshPane && <ConnectSshDialog workspaces={state.workspaces.filter((workspace) => !workspace.archivedAt)}
        {...(project ? { workspaceId: project.id } : {})} onClose={() => setSshPane(null)}
        onConnect={(target, workspaceId) => {
          open({ id: `ssh:${crypto.randomUUID()}`, target: { kind: "ssh", workspaceId, target } }, sshPane);
          setSshPane(null);
        }} />}
    </div>
  );
}
