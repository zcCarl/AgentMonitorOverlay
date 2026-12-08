import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from "react";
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
import { allPanes, boardTab, dockReducer, findConversationTab, findPane, pageTab, persistedDock, readDock, topPanes, type DockAction, type WorkbenchTab, type WorkbenchTarget } from "./dock.js";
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
import { WORKBENCH_SIDE_ACTIONS, WORKBENCH_SIDE_ACTIONS_EVENT } from "./mode.js";
import "./orca/theme.css";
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
  onActivateView(view: View, scope: Scope): void;
  onSearch(hit: SearchHit): void;
  onDuty(): void;
  onSettings(): void;
  overlayOpen: boolean;
  /** 后退 / 前进 (App's), in the sidebar's head. */
  nav?: { canBack: boolean; canForward: boolean; go(dir: -1 | 1): void };
  /** The app's mark (AMO 娘's while she is the 桌宠). */
  mark?: string | undefined;
}

export function WorkbenchShell({ visible: shown, context, route, views, live, needs, onActivateView, onSearch, onDuty, onSettings, overlayOpen, nav, mark }: WorkbenchProps) {
  const [layout, dispatch] = useReducer(dockReducer, null, () => readDock(readStoredJson(STORAGE), pageTab(route, context.scope)));
  const [navShown, setNavShown] = useState(() => readStored(SIDEBAR) !== "hidden");
  const navWidth = useDragWidth("amo.workbench.navWidth", 244, 170, 390);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [sshPane, setSshPane] = useState<string | null>(null);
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
  const shell = useRef<HTMLDivElement>(null);
  hotkeys.current = (event) => {
    if (!shown || overlayOpen || projectsOpen || sshPane || event.isComposing || !(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return;
    if (event.target instanceof HTMLElement && event.target.closest(".xterm")) return;
    if (event.key.toLowerCase() === "k" && !navShown) {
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
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof HTMLElement) || !event.target.closest(".wb-add")) setMenu(null);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setMenu(null); };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", escape);
    };
  }, [menu]);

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
        return item ? <WorkbenchFiles key={item.id} link={context.link} workspace={item} /> : <p className="placeholder">该工作区已归档或不可用。</p>;
      }
      case "terminal": {
        const item = workspace(target.workspaceId);
        return item ? <TerminalPane cwd={item.path} active={visible && shown} /> : <p className="placeholder">该工作区已归档或不可用。</p>;
      }
      case "terminal-session": {
        const session = state.sessions.find((item) => item.id === target.sessionId);
        if (!session || session.archivedAt) return <p className="placeholder">该会话已归档或不可用。</p>;
        return <TerminalPane cwd={taskWorkspace(tab)?.path ?? ""} active={visible && shown} hostSession={{ link: context.link, sessionId: target.sessionId }} />;
      }
      case "ssh": {
        const item = workspace(target.workspaceId);
        if (!item) return <p className="placeholder">该终端的本机起始目录已不可用。</p>;
        return <TerminalPane cwd={item.path} active={visible && shown} ssh={target.target} />;
      }
      case "git": {
        const sessionId = target.workspaceId ? findConversation(target.workspaceId)?.id : undefined;
        return <WorkbenchGitPane link={context.link} workspaces={state.workspaces} {...(target.workspaceId ? { workspaceId: target.workspaceId } : {})}
          {...(sessionId ? { sessionId } : {})} onOpenWorkspace={(item) => open(boardTab({ kind: "workspace", id: item.id }), paneId)} />;
      }
      case "browser": return <WorkbenchBrowser id={tab.id} visible={visible && shown && !overlayOpen && !projectsOpen && !menu}
        {...(target.url ? { initialUrl: target.url } : {})} onQuote={quote} onUrlChange={(url) => {
          if (url !== target.url) dispatch({ type: "update", tabId: tab.id, target: { kind: "browser", url } });
        }} />;
      case "page": {
        const view = target.view;
        const def = views.find((item) => item.kind === view.kind) as ViewDef<typeof view.kind> | undefined;
        if (!def) return <p className="placeholder">该页面已在设置中关闭。</p>;
        const pageContext: ViewContext = {
          ...context, scope: target.scope,
          setView: (next) => {
            if (view.kind === "new" && next.kind === "task") close(paneId, tab.id);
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

  // Orca's window (2026-12-08): no title bar of its own. The sidebar's head (mark, sidebar toggle, 后退/前进) and the
  // tab strips of the panes along the top are the title row: they drag the window. The app's bar keeps only its
  // right-hand buttons in the top right corner; the pane there leaves them room (its width, measured).
  const [cornerWidth, setCornerWidth] = useState(0);
  useLayoutEffect(() => {
    const corner = shown ? document.querySelector<HTMLElement>(".app > .topbar") : null;
    if (!corner) return;
    const measure = () => setCornerWidth(corner.offsetWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(corner);
    return () => observer.disconnect();
  }, [shown]);
  const titleRow = topPanes(layout.root);
  // The app bar's buttons move into the sidebar's foot while it is shown (shell/TopBar.tsx).
  useLayoutEffect(() => { window.dispatchEvent(new Event(WORKBENCH_SIDE_ACTIONS_EVENT)); }, [shown, navShown]);

  return (
    <div className="wb-shell" ref={shell} data-testid="orca-workbench" hidden={!shown}>
      <div className="wb-frame">
        {shown && navShown && <>
          <div className="wb-side-width" style={{ width: navWidth.width }}>
            <div className="orca-side-column">
            <div className="orca-side-head">
              <img className="orca-side-mark" src={mark ?? "./icon.svg"} alt="" aria-hidden="true" />
              <span className="orca-side-name">AMO Studio</span>
              <button type="button" className="wb-icon-button" aria-label="收起工作台导航" title="收起左栏" onClick={() => setNavShown(false)}><WorkbenchIcon name="left" /></button>
              <span className="orca-side-head-gap" />
              {nav && <>
                <button type="button" className="wb-icon-button" disabled={!nav.canBack} onClick={() => nav.go(-1)} title="后退（Alt+←）" aria-label="后退" data-testid="nav-back"><WorkbenchIcon name="back" /></button>
                <button type="button" className="wb-icon-button" disabled={!nav.canForward} onClick={() => nav.go(1)} title="前进（Alt+→）" aria-label="前进" data-testid="nav-forward"><WorkbenchIcon name="forward" /></button>
              </>}
            </div>
            <WorkbenchNav context={context} {...(active ? { activeId: active.id, activeTarget: active.target } : {})}
              onOpen={open} onSearch={onSearch} onManageProjects={() => setProjectsOpen(true)} onDuty={onDuty} needs={needs} />
            <div className="orca-side-foot" id={WORKBENCH_SIDE_ACTIONS} />
            </div>
          </div>
          {navWidth.handle("调整工作台项目栏宽度")}
        </>}
        <div className="wb-main">
          <DockTree layout={layout} titleRow={titleRow} cornerWidth={cornerWidth}
            leading={navShown ? undefined : <button type="button" className="wb-icon-button wb-nav-reopen" aria-label="展开工作台导航" title="展开左栏" onClick={() => setNavShown(true)}><WorkbenchIcon name="left" /></button>} dispatch={changeLayout} select={select} close={close} details={details} render={render}
            add={(paneId) => <div className="wb-add">
              <button type="button" className="wb-icon-button" aria-label="新建标签" title="新建标签" aria-expanded={menu === paneId} onClick={() => setMenu(menu === paneId ? null : paneId)}><WorkbenchIcon name="plus" /></button>
              {menu === paneId && <div className="wb-add-menu" role="group" aria-label="新标签类型" onKeyDown={(event) => { if (event.key === "Escape") setMenu(null); }}>
                <button type="button" onClick={() => open(pageTab({ kind: "new" }, context.scope), paneId)}><WorkbenchIcon name="task" />新建任务</button>
                <button type="button" onClick={() => open(boardTab(context.scope), paneId)}><WorkbenchIcon name="board" />任务看板</button>
                <button type="button" disabled={!project} onClick={() => openTool("terminal", paneId)}><WorkbenchIcon name="terminal" />终端</button>
                <button type="button" onClick={() => { setMenu(null); setSshPane(paneId); }}><WorkbenchIcon name="computer" />SSH 终端</button>
                <button type="button" onClick={() => openTool("browser", paneId)}><WorkbenchIcon name="browser" />浏览器</button>
                <button type="button" disabled={!project} onClick={() => openTool("git", paneId)}><WorkbenchIcon name="git" />Git</button>
                <button type="button" disabled={!project} onClick={() => openTool("files", paneId)}><WorkbenchIcon name="folder" />文件</button>
                {canAttach && <button type="button" onClick={openSessionTerminal} title="在工作台的终端中继续当前 Codex 会话"><WorkbenchIcon name="terminal" />接入会话</button>}
              </div>}
            </div>} />
        </div>
      </div>
      {shown && <div className="wb-statusbar">
        <button type="button" className="wb-icon-button" title="设置" aria-label="设置" onClick={onSettings}><WorkbenchIcon name="settings" /></button>
        <UsageFooter link={context.link} live={live} sessions={state.sessions} />
      </div>}
      {projectsOpen && (
        <Modal label="管理项目与专题" className="wb-project-dialog" onClose={() => setProjectsOpen(false)} portal>
          <header className="modal-head"><h2>项目与专题</h2><button type="button" className="wb-icon-button" aria-label="关闭项目与专题" onClick={() => setProjectsOpen(false)}><WorkbenchIcon name="close" /></button></header>
          <ScopeNav link={context.link} workspaces={state.workspaces} topics={state.topics} tasks={state.tasks} sessions={state.sessions} scope={context.scope} live={live}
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
