import { useEffect, useState, useRef } from "react";
import { useDesk } from "./desk/useDesk.js";
import { useDeskLead } from "./desk/LeadPop.js";
import { useDeskWindows } from "./desk/windows/useDeskWindows.js";
import { useStuckAcks } from "./squads/ack.js";
import { squadOfSession, squadsNow } from "./squads/model.js";
import { OPEN_SETTINGS_EVENT } from "./mcp/shared.js";
import type { Scope } from "./board/Board.js";
import { useHostState } from "./host/useHostState.js";
import { QuickStart } from "./newtask/QuickStart.js";
import { CoworkHandoffs } from "./teamrelay/Cowork.js";
import { needsPerson, taskSessions, taskStatus } from "./lib/status.js";
import { useUnreadMail } from "./collab/useInbox.js";
import { useOpenDecisions } from "./collab/DecisionPanel.js";
import { useChecklist } from "./collab/ChecklistPanel.js";
import { usePendingProposals } from "./planning/ProposalsPanel.js";
import { useTodos } from "./planning/TodoTab.js";
import { SettingsDialog, type SettingsPage } from "./settings/SettingsDialog.js";
import { useSettings } from "./settings/useSettings.js";
import { DevUiBar } from "./settings/DevUi.js";
import { setQuickModels } from "./lib/recents.js";
import { useFocusToggle } from "./shell/StudioChrome.js";
import { OrcaWindowControls, SidebarToolbar, TitlebarLeft } from "./shell/StudioChrome.js";
import { LoadingSpinner } from "./orca/components/ui/LoadingSpinner.js";
import { withOrigin, type View, type ViewContext } from "./shell/views.js";
import { AutoArchiveNotice } from "./shell/AutoArchiveNotice.js";
import { useDraftReport } from "./shell/draftReport.js";
import { readPlace, savePlace } from "./shell/lastPlace.js";
import type { SearchHit } from "./shell/search.js";
import { VIEWS } from "./features.js";
import { experimentalOn, featureOn, FeaturesProvider } from "./lib/features.js";
import { openMarks, useMarksShortcut } from "./marks/open.js";
import { navHistory, useNavHistory } from "./shell/navHistory.js";
import type { MarksTarget } from "./marks/logic.js";
import { openReview } from "./gitreview/open.js";
import { openViewer } from "./viewer/open.js";
import { mainSessionId } from "./viewer/owner.js";
import { readIds } from "./lib/storedIds.js";
import { remoteProjectPath } from "./remote/reviewer.js";
import { ALSO_MINE_KEY } from "./focus/pins.js";
import { onHostEvent } from "./host/events.js";
import { setDutyOpener, useDuty, useDutyWatch } from "./duty/duty.js";
import { DutyDialog } from "./duty/DutyDialog.js";
import { HostErrorToast } from "./lib/ErrorBoundary.js";
import { useMascotIcon } from "./focus/mascot.js";
import { useSessionSeen, withGrants } from "./lib/sessionSeen.js";
import { remoteButton, useRemote } from "./remote/remote.js";
import { RemoteDialog } from "./remote/RemoteDialog.js";
import { cameFromFocus } from "./lib/focusJump.js";
import { WorkbenchShell } from "./workbench/WorkbenchShell.js";
import { ownTitleBar } from "./shell/WindowControls.js";
import { WINDOW_CONTROLS_WIDTH } from "./shell/StudioChrome.js";

// The shell: the Host connection, the scope and the view in front, Orca's workbench around them. Pages come from the
// features (features.ts); the data several of them share is loaded here once.

/** Placeholder until the Host is connected (hooks run before the early return). */
const NO_LINK = { url: "", token: "" };

// The workbench's palette (workbench/orca/theme.css) is keyed on the root, so dialogs portaled out of .app take it too;
// set before the first render, since the panes' effects read it (the terminal takes its colours from its panel). The
// classic layout is gone (2026-12-08, plans/orca-ui.md), so it is always on; stage 6 drops the switch itself.
document.documentElement.dataset.layout = "workbench";
// Orca's fixed window buttons: the top right pane's strip and the floating toggles keep clear of them.
document.documentElement.style.setProperty("--window-controls-width", ownTitleBar() ? `${WINDOW_CONTROLS_WIDTH}px` : "0px");

export function App() {
  const host = useHostState();
  const sessionsNow = useRef(host.kind === "ready" ? host.state.sessions : []);
  if (host.kind === "ready") sessionsNow.current = host.state.sessions;
  // Where the workbench was left, again after a restart or reload (2026-10-15; shell/lastPlace).
  const [scope, setScope] = useState<Scope>(() => readPlace().scope);
  const [view, setShownView] = useState<View>(() => readPlace().view);
  useEffect(() => savePlace(view, scope), [view, scope]);
  // 后退 / 前进 (2026-10-19): every place shown is a step, except the one a step back or forward just restored.
  const restoring = useRef(false);
  useEffect(() => {
    if (restoring.current) {
      restoring.current = false;
      return;
    }
    navHistory.visit({ view, scope });
  }, [view, scope]);
  const nav = useNavHistory();
  const go = (dir: -1 | 1) => {
    const tasks = host.kind === "ready" ? host.state.tasks : [];
    const place = navHistory.step(dir, (p) => p.view.kind !== "task" || tasks.some((t) => t.id === (p.view as { taskId: string }).taskId));
    if (!place) return;
    restoring.current = true;
    setScope(place.scope);
    // A task page opens again (nav), on that session, read to where it was.
    setShownView(place.view.kind === "task" || place.view.kind === "squad" ? { ...place.view, nav: Date.now(), ...(place.scroll !== undefined ? { scroll: place.scroll } : {}) } : { ...place.view });
  };
  const goRef = useRef(go);
  goRef.current = go;
  // Alt+← / Alt+→, and the mouse's back and forward buttons, as in VS Code and a browser.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      e.preventDefault();
      goRef.current(e.key === "ArrowLeft" ? -1 : 1);
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      goRef.current(e.button === 3 ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
    };
  }, []);
  // A task or new-task page remembers where it was opened from (stage 14), whoever opens it: its "←" goes back there.
  const setView = (next: View) => setShownView((current) => withOrigin(next, current));
  const focus = useFocusToggle();
  const stuckAcks = useStuckAcks();
  const unreadMail = useUnreadMail(host.kind === "ready" ? host.link : NO_LINK);
  const openDecisions = useOpenDecisions(host.kind === "ready" ? host.link : NO_LINK);
  const checklist = useChecklist(host.kind === "ready" ? host.link : NO_LINK);
  const proposals = usePendingProposals(host.kind === "ready" ? host.link : NO_LINK);
  const { todos } = useTodos(host.kind === "ready" ? host.link : NO_LINK);
  const settings = useSettings(host.kind === "ready" ? host.link : NO_LINK);
  const deskEnabled = settings ? experimentalOn(settings.experimentalFeatures, "desk") : null;
  const deskInfo = useDesk(host.kind === "ready" ? host.link : NO_LINK, deskEnabled === true);
  const deskTask = host.kind === "ready" && deskInfo?.taskId ? host.state.tasks.find((t) => t.id === deskInfo.taskId && !t.archivedAt) : undefined;
  useDeskWindows(host.kind === "ready" ? host.link : null, deskEnabled, deskTask?.id);
  const deskLead = useDeskLead(host.kind === "ready" ? host : null, deskTask, setView);
  const squadsSnapshot = useRef(host.kind === "ready" ? host.state.squads : undefined);
  if (host.kind === "ready") squadsSnapshot.current = host.state.squads;
  // 远程 (2026-10-29): the top bar's button — 「远程 · N 在线」, a dot while something waits.
  const remoteState = useRemote(host.kind === "ready" ? host.link : null);
  // 值守 (2026-10-31): kept live for the top bar, its dialog and the marks on tasks and sessions.
  useDraftReport(host.kind === "ready" ? host.link : null);
  useDutyWatch(host.kind === "ready" ? host.link : null);
  const duty = useDuty();
  const [dutyOpen, setDutyOpen] = useState(false);
  useEffect(() => {
    setDutyOpener(() => setDutyOpen(true));
    return () => setDutyOpener(null);
  }, []);
  // Open, and on which page when something asked for one; `at` remounts it there.
  const [settingsOpen, setSettingsOpen] = useState<false | { page?: SettingsPage; at: number }>(false);
  // 设置 on a page asked for from deep inside (the composer's MCP tray: 管理 MCP…).
  useEffect(() => {
    const open = (e: Event) => setSettingsOpen({ page: (e as CustomEvent<SettingsPage>).detail, at: Date.now() });
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, open);
  }, []);
  // 远程 (2026-10-29 evening, the user): a dialog over whatever is in front, opened from the top bar or by Focus.
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);

  // Ctrl N: the quick bar from anywhere; Ctrl Shift N: the draft task page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "n") return;
      e.preventDefault();
      if (e.shiftKey) {
        setQuickOpen(false);
        setView({ kind: "new" });
      } else setQuickOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 书签 (2026-10-19; 文件标记 before): the topic in front — the task's, or the one the board is scoped to — and its project.
  const marksTarget = (): MarksTarget => {
    if (view.kind === "task" && host.kind === "ready") {
      const task = host.state.tasks.find((t) => t.id === view.taskId);
      return task ? { topicId: task.topicId ?? "none", workspaceId: task.workspaceId, taskId: task.id } : {};
    }
    if (scope.kind === "topic") return { topicId: scope.id };
    return scope.kind === "workspace" ? { workspaceId: scope.id } : {};
  };
  useMarksShortcut(marksTarget);
  // 外部打开 Review (2026-10-18): another tool asked the Host (POST /api/review/open); this window opens the review window.
  // An event replayed after a reconnect is not a new request.
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type !== "review.open" || Date.now() - Date.parse(e.at) > 60_000) return;
        // 远程 Reviewer (2026-11-02): a turn the device a task is granted to started shows here only with 「我也关心」 ticked.
        if (e.onlyIfAlsoMine && !readIds(ALSO_MINE_KEY).includes(e.onlyIfAlsoMine)) return;
        const remote = e.target.remote;
        // A session's AI asked (R4-20): its own window, not brought to the front. Another program, or amo-review without
        // a session: as before, one per project, in front.
        const own = e.target.sessionId ? { sessionId: mainSessionId(sessionsNow.current, e.target.sessionId), background: true } : {};
        if (remote && e.target.mode === "file" && e.target.file) {
          openViewer({ path: remoteProjectPath(e.target.file), remote, ...own, ...(e.target.line ? { line: e.target.line, ...(e.target.endLine ? { endLine: e.target.endLine } : {}) } : {}) });
          return;
        }
        if (e.target.mode === "file" && e.target.file) {
          openViewer({ path: e.target.file, workspaceId: e.target.workspaceId, line: e.target.line, endLine: e.target.endLine, ...own });
          return;
        }
        openReview({ ...e.target, ...own, nonce: `ext-${e.seq}` });
      }),
    [],
  );
  // 在 Studio 里打开 (2026-11-05, plans/done/relay-round-2026-11-05.md J1): AMO 中转 asked the Host to show the session that sent
  // one of its threads; the workbench goes there and comes forward, as Focus's 在工作台打开 does.
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type !== "ui.open" || Date.now() - Date.parse(e.at) > 60_000) return;
        void window.amo?.openInWorkbench?.({ taskId: e.taskId, sessionId: e.sessionId });
      }),
    [],
  );
  // 查看包 (2026-10-23): an agent handed the person something to look at (view_open); its session's viewer window shows
  // it, without coming to the front (R4-20).
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type !== "viewpack.open" || Date.now() - Date.parse(e.at) > 60_000) return;
        if (e.onlyIfAlsoMine && !readIds(ALSO_MINE_KEY).includes(e.onlyIfAlsoMine)) return;
        openViewer({ path: "", pack: e.packId, background: true, ...(e.sessionId ? { sessionId: mainSessionId(sessionsNow.current, e.sessionId) } : {}), ...(e.itemId ? { item: e.itemId } : {}), ...(e.remote ? { remote: e.remote } : {}) });
      }),
    [],
  );

  // Where the window was when Focus asked it to go somewhere (2026-10-26: 「在工作台打开」 that seemed to do nothing).
  const viewNow = useRef(view);
  viewNow.current = view;
  useEffect(
    () =>
      // From Focus: a task (and session), or the board when no task is named (scheduler proposals).
      // From the bookmarks window too: a passage to scroll to and flash.
      window.amo?.onNavigate?.(({ taskId, sessionId, passage, topicId, calloutId, settings: settingsPage }) => {
        // 远程 (2026-10-29): Focus's 「去处理」 on a pairing or task request → the 远程 dialog (设置 → 远程 before it was its
        // own; the shell still asks with `settings: "remote"`).
        if (settingsPage === "remote") {
          setSettingsOpen(false);
          setRemoteOpen(true);
          return;
        }
        const was = viewNow.current;
        const modal = document.querySelector<HTMLElement>("[aria-modal='true'], .modal-backdrop");
        window.amo?.trace?.({
          where: "#main navigate",
          to: { taskId, sessionId: sessionId ?? null },
          from: was.kind === "task" ? { task: was.taskId, session: was.sessionId ?? null } : was.kind,
          modal: modal ? (modal.getAttribute("aria-label") ?? modal.querySelector("[aria-label]")?.getAttribute("aria-label") ?? modal.className) : null,
          visible: document.visibilityState,
        });
        // 画布审阅 (2026-10-27): a topic's canvas, a question on it opened.
        const squadId = sessionId ? squadOfSession(squadsSnapshot.current, sessionId, sessionsNow.current) : null;
        if (squadId && sessionId) {
          setView({ kind: "squad", squadId, sessionId, nav: Date.now(), ...(cameFromFocus(sessionId) ? { fromAlert: true } : {}), ...(passage ? { passage } : {}) });
          return;
        }
        if (!taskId && topicId) {
          setScope({ kind: "topic", id: topicId });
          setView({ kind: "canvas", ...(calloutId ? { callout: calloutId } : {}), nav: Date.now() });
          return;
        }
        setView(taskId ? { kind: "task", taskId, ...(sessionId ? { sessionId } : {}), ...(sessionId && passage ? { passage } : {}), nav: Date.now() } : { kind: "board" });
      }),
    [],
  );

  // A place come back to that is gone (a deleted task, an archived topic or project): the board, everything in scope.
  const ready = host.kind === "ready" ? host.state : null;
  // 「AMO 娘」 (2026-10-26): while she is the 桌宠, the top-left icon and the window's are hers (focus/mascot.ts).
  const seenHere = useSessionSeen();
  const seen = ready ? withGrants(seenHere, ready.tasks, ready.sessions) : seenHere;
  const mascot = useMascotIcon(ready?.sessions ?? null, seen);
  useEffect(() => window.amo?.setAppIcon?.(mascot?.file ?? null), [mascot?.file]);
  useEffect(() => {
    if (!ready) return;
    if (view.kind === "task" && !ready.tasks.some((t) => t.id === view.taskId)) setShownView({ kind: "board" });
    const gone =
      (scope.kind === "topic" && !ready.topics.some((t) => t.id === scope.id && !t.archivedAt)) ||
      (scope.kind === "workspace" && !ready.workspaces.some((w) => w.id === scope.id && !w.archivedAt));
    if (gone) setScope({ kind: "all" });
  }, [ready, view, scope]);

  if (host.kind !== "ready") {
    // Orca's frame before the workspace is there: the left header with the mark, an empty card saying why.
    return (
      <div className="app flex h-dvh flex-col bg-shell-frame text-foreground" data-orca="">
        <div className="app-shell-frame flex min-h-0 flex-1 flex-row overflow-hidden" data-shell-card="">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="titlebar [-webkit-app-region:drag] select-none [&_:is(button,input,select,textarea,a,label,[title],[role='button'],[contenteditable])]:[-webkit-app-region:no-drag] [&:has(_>_.win-controls)]:pt-0 [&:has(_>_.win-controls)]:pb-0 [&:has(_>_.win-controls)]:pr-0 [&:has(_>_.win-controls)]:[min-height:var(--titlebar-h,44px)] [.mk-head&:has(_>_.win-controls)]:min-h-0"><div className="titlebar-left w-[244px]"><TitlebarLeft mark={mascot?.src ?? "./icon.svg"} sidebarOpen onToggleSidebar={() => undefined} /></div></div>
            <div className="flex min-h-0 flex-1">
              <div className="flex flex-1 items-center justify-center" data-workspace-shell-content="" data-shell-card-inset-left="">
                <div className="flex items-center gap-2 text-[13px] text-muted-foreground" data-testid="host-status">
                  {host.kind === "connecting" && <LoadingSpinner className="size-3.5" />}
                  {host.kind === "connecting" ? "正在连接 Host…" : `未连接：${host.reason}`}
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="h-6 shrink-0 bg-shell-frame" />
        <OrcaWindowControls closeTitle="关闭窗口（Studio 留在托盘里，会话继续；完全退出在托盘图标的右键菜单里）" />
      </div>
    );
  }

  const { state, link, live } = host;
  const disabled = settings?.disabledFeatures ?? [];
  // 设置 → 模型 → 快速选择, for every model row of this window.
  setQuickModels(settings?.quickModels);
  // 测试功能 (2026-11-01): their tabs and pages are there only while turned on; until the settings arrive, none are.
  const experimental = settings?.experimentalFeatures ?? [];
  const views = VIEWS.filter((d) => featureOn(disabled, d.feature) && experimentalOn(experimental, d.experimental));
  const planning = featureOn(disabled, "planning");
  const decisionsByTask = new Map<string, number>();
  for (const d of openDecisions) if (d.taskId) decisionsByTask.set(d.taskId, (decisionsByTask.get(d.taskId) ?? 0) + 1);
  // A task needs the person when a session waits for approval or review, or an agent asked for a decision.
  // Pending scheduler proposals wait for the person too (one each: they are not tasks yet).
  const squadNeeds = experimental.includes("desk") ? squadsNow(state, stuckAcks).flatMap((now) => now.needs.filter((x) => !x.p.taskId).map((x) => ({ squadId: now.squad.id, sessionId: x.p.sessionId }))) : [];
  const needs =
    state.tasks.filter((t) => !t.archivedAt).filter((t) => needsPerson(taskStatus(taskSessions(t, state.sessions))) || decisionsByTask.has(t.id)).length +
    new Set(squadNeeds.map((x) => x.sessionId)).size + (planning ? proposals.length : 0);
  const ctx: ViewContext = {
    link,
    state,
    scope,
    data: { unreadMail, openDecisions, decisionsByTask, checklist, proposals, todos },
    disabled,
    experimental,
    setView,
  };
  // A page of a feature that was just turned off falls back to the board.
  const shown: View = views.some((d) => d.kind === view.kind) ? view : { kind: "board" };
  // 搜索: a task, a task's session, or a topic's own session (on that topic's canvas).
  const openHit = (hit: SearchHit) => {
    if (hit.kind === "task") return setView({ kind: "task", taskId: hit.id, nav: Date.now() });
    const squadId = squadOfSession(state.squads, hit.id, state.sessions);
    if (squadId) setView({ kind: "squad", squadId, sessionId: hit.id, nav: Date.now() });
    else if (hit.taskId) setView({ kind: "task", taskId: hit.taskId, sessionId: hit.id, nav: Date.now() });
    else if (hit.topicId) {
      setScope({ kind: "topic", id: hit.topicId });
      setView({ kind: "canvas" });
    }
  };

  return (
    <FeaturesProvider disabled={disabled}>
    <div className="app flex h-dvh flex-col bg-shell-frame text-foreground">
      {deskLead.pop}
      <DevUiBar link={link} dir={settings?.devUiDir ?? null} />
      {/* Only Orca's workbench since 2026-12-08 (the user: 去掉经典布局, plans/orca-ui.md). */}
      <WorkbenchShell visible context={ctx} route={shown} views={views} live={live} needs={needs} needView={needs && needs === squadNeeds.length && squadNeeds[0] ? { kind: "squad", ...squadNeeds[0], nav: Date.now(), fromAlert: true } : undefined} overlayOpen={!!settingsOpen || dutyOpen || remoteOpen || quickOpen}
        onActivateView={(next, nextScope) => { setScope(nextScope); setShownView(next); }}
        onSearch={openHit} onDuty={() => setDutyOpen(true)}
        nav={{ ...nav, go }} mark={mascot?.src} leadButton={deskLead.button}
        toolbar={(inline) => <SidebarToolbar inline={inline} onSettings={() => setSettingsOpen({ at: Date.now() })} onMarks={() => openMarks(marksTarget())} focus={focus} />}
        status={{
          remote: { ...remoteButton(remoteState), current: remoteOpen, open: () => setRemoteOpen(true) },
          duty: { on: duty?.items.filter((i) => i.enabled).length ?? 0, total: duty?.items.length ?? 0, running: (duty?.running.length ?? 0) > 0, open: () => setDutyOpen(true) },
        }} />
      {/* 2026-10-29: × only hides the window; Studio and the sessions go on in the tray (完全退出 is in the tray's menu). */}
      <OrcaWindowControls closeTitle="关闭窗口（Studio 留在托盘里，会话继续；完全退出在托盘图标的右键菜单里）" />
      <HostErrorToast />
      {settings?.autoArchived && <AutoArchiveNotice link={link} info={settings.autoArchived} />}
      {settingsOpen && (
        <SettingsDialog
          key={settingsOpen.at}
          link={link}
          state={state}
          settings={settings}
          {...(settingsOpen.page ? { page: settingsOpen.page } : {})}
          onClose={() => setSettingsOpen(false)}
          onOpenRemote={() => {
            setSettingsOpen(false);
            setRemoteOpen(true);
          }}
        />
      )}
      {dutyOpen && (
        <DutyDialog
          link={link}
          state={state}
          onClose={() => setDutyOpen(false)}
          onOpenTask={(taskId, sessionId) => {
            setDutyOpen(false);
            setView({ kind: "task", taskId, ...(sessionId ? { sessionId } : {}), nav: Date.now() });
          }}
          onSettings={() => {
            setDutyOpen(false);
            setSettingsOpen({ page: "duty", at: Date.now() });
          }}
        />
      )}
      {remoteOpen && (
        <RemoteDialog
          link={link}
          tasks={state.tasks}
          profiles={state.profiles}
          workspaces={state.workspaces}
          topics={state.topics}
          onClose={() => setRemoteOpen(false)}
          onOpenTask={(taskId) => {
            setRemoteOpen(false);
            setView({ kind: "task", taskId, nav: Date.now() });
          }}
          // 远程创建 (2026-10-29): the new-task page in 「在别的设备上」.
          onNewTaskOn={(peer) => {
            setRemoteOpen(false);
            setView({ kind: "new", remote: peer });
          }}
        />
      )}
      {/* 转到我的会话 (2026-11-23): a 子会话 the 中转 client handed to Studio here asks which session takes it. */}
      <CoworkHandoffs link={link} tasks={state.tasks} sessions={state.sessions} workspaces={state.workspaces} profiles={state.profiles} />
      {quickOpen && (
        <QuickStart
          link={link}
          workspaces={state.workspaces}
          topics={state.topics}
          tasks={state.tasks}
          sessions={state.sessions}
          profiles={state.profiles}
          onClose={() => setQuickOpen(false)}
          onExpand={() => {
            setQuickOpen(false);
            setView({ kind: "new" });
          }}
          onCreated={(task, session) => {
            setQuickOpen(false);
            // A task only filed leaves the person where they were.
            if (session) setView({ kind: "task", taskId: task.id, sessionId: session.id, created: true });
          }}
        />
      )}
    </div>
    </FeaturesProvider>
  );
}
