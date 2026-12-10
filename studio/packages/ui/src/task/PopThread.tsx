import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Session, StateSnapshot, Task } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink, type Passage } from "../host/client.js";
import { useSettings } from "../settings/useSettings.js";
import { useOpenDecisions } from "../collab/DecisionPanel.js";
import { MailPanel } from "../collab/MailPanel.js";
import { useUnreadMail } from "../collab/useInbox.js";
import { TeamRelayBanner, useTeamSends, useTeamThreads } from "../teamrelay/TeamRelay.js";
import { copyStatus, useRemote } from "../remote/remote.js";
import { showToast } from "../lib/toast.js";
import { openViewer } from "../viewer/open.js";
import { mainSessionId } from "../viewer/owner.js";
import type { PreviewTarget } from "../files/FileLinks.js";
import { SessionSide, TaskSide } from "./SessionSide.js";
import { SessionThread, sessionRuntime, useSessionData } from "./SessionThread.js";
import { ForkDialog } from "./ForkDialog.js";
import { usePassage } from "./locate.js";
import type { ReadPlace } from "./readPlace.js";
import { SessionBar, type SessionBarPage } from "./SessionBar.js";
import { SessionBanners } from "./SessionHead.js";
import { SessionInspector, type InspectorBounds } from "./SessionInspector.js";

/** 在侧栏预览 has no side in a pop-up: the viewer shows the file (its changes, when the link was to a diff). */
export function previewInViewer(t: PreviewTarget, workspaceId: string, sessionId: string): void {
  const ws = t.file.workspaceId ?? workspaceId;
  openViewer({ path: t.file.path, workspaceId: ws, sessionId, ...(t.line ? { line: t.line, ...(t.endLine ? { endLine: t.endLine } : {}) } : {}), ...(t.diff ? { mode: "changes" as const } : {}) });
}

/**
 * A session's conversation outside its task page — the task page's own SessionThread with what it needs around it
 * (settings, the remote copy, open decisions, the rows, run/busy, previews in the viewer, 分支 from a turn). One wiring
 * for every pop-up that shows a conversation (12-03, plans/done/desk-windows.md; the user 12-02: 核心逻辑和显示都用通用的，
 * 不然要改多份): the 主控弹窗 now, the 工作台窗口 next. Where a jump or a new branch goes is the caller's.
 */
export function PopThread({
  link,
  state,
  task,
  session,
  onJump,
  onForked,
  passage,
  restoreScroll,
  decisionsInSquadList = false,
  head,
  side,
}: {
  link: HostLink;
  state: StateSnapshot;
  /** null: the session has no task (R3-25). */
  task: Task | null;
  session: Session;
  onJump(sessionId: string): void;
  onForked(session: Session): void;
  /** Opened at a bookmarked passage of it (书签). */
  passage?: Passage | undefined;
  /** 后退 back to it: where it had been read. */
  restoreScroll?: ReadPlace | undefined;
  /** This squad member’s decisions are answered in the squad list. */
  decisionsInSquadList?: boolean;
  /** The task page's bar over it (the 小队页, R4-32); `under`: right below the bar. Without it, the window has a title bar of its own. */
  head?: Omit<SessionBarPage, "onArchive"> & { under?: ReactNode };
  /** The right column (R4-28): whether it shows; `onCount` is told how many annotations are not sent yet. The same shape while mounted. */
  side?: { open: boolean; onCount(unsent: number): void; onClose(): void };
}) {
  const settings = useSettings(link);
  const remote = useRemote(link);
  const copy = task ? copyStatus(task, remote) : null;
  const decisions = useOpenDecisions(link);
  const data = useSessionData(link, session.id);
  const sends = useTeamSends(link);
  const threads = useTeamThreads(link);
  // For this session, with a task or without; what is for its task is in the right column (TaskSide).
  const held = useUnreadMail(link).filter((m) => m.to.kind === "session" && m.to.sessionId === session.id);
  const [busy, setBusy] = useState(false);
  const showError = (text: string) => showToast({ text, error: true });
  async function run<T>(fn: () => Promise<T>): Promise<void> {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      showError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  usePassage(passage, data.items);
  const [forking, setForking] = useState<{ turnId?: string } | null>(null);
  const forkRuntime = sessionRuntime(task, session);
  const { under, ...bar } = head ?? {};
  const unsent = data.annotations.filter((a) => !a.sentAt).length;
  const onCount = side?.onCount;
  useEffect(() => onCount?.(unsent), [onCount, unsent]);
  const body = useRef<HTMLDivElement>(null);
  const [inspectorBounds, setInspectorBounds] = useState<InspectorBounds | null>(null);
  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      setInspectorBounds(rect.width && rect.height ? { width: rect.width, height: rect.height, top: rect.top, right: window.innerWidth - rect.right, bottom: window.innerHeight - rect.bottom } : null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [!!side]);
  const thread = (
    <SessionThread
      link={link}
      task={task}
      session={session}
      sessions={state.sessions}
      tasks={state.tasks}
      workspaces={state.workspaces}
      topics={state.topics}
      profiles={state.profiles}
      settings={settings}
      copy={copy}
      data={data}
      decisions={decisionsInSquadList ? [] : decisions}
      squads={state.squads}
      busy={busy}
      run={run}
      onError={showError}
      onJump={onJump}
      onForkTurn={(_sessionId, turnId) => setForking({ turnId })}
      onPreview={(t) => previewInViewer(t, session.workspaceId, mainSessionId(state.sessions, session.id))}
      shortView
      {...(restoreScroll !== undefined ? { initialScroll: restoreScroll } : {})}
      atPassage={!!passage}
    />
  );
  return (
    <>
      {head ? (
        <>
          <SessionBar
            {...bar}
            link={link}
            task={task}
            session={session}
            sessions={state.sessions}
            workspaces={state.workspaces}
            profiles={state.profiles}
            copy={copy}
            busy={busy}
            run={run}
            onError={showError}
            onFork={() => setForking({})}
            {...(head.archiveOff ? {} : { onArchive: () => void run(() => call(link, "POST /api/sessions/:id/archive", { id: session.id }).then(() => showToast(`「${session.title || "会话"}」归档了`))) })}
          />
          {under}
        </>
      ) : (
        <SessionBanners session={session} taskArchived={!!task?.archivedAt} busy={busy} onRestore={() => void run(() => call(link, "POST /api/sessions/:id/unarchive", { id: session.id }))} onReclaim={() => void run(() => call(link, "POST /api/sessions/:id/reclaim", { id: session.id }))} />
      )}
      {/* What the person is to send or let in (R4-32), as on the task page, where a 留言 is in the side column. */}
      <TeamRelayBanner link={link} sends={sends} threads={threads} sessions={[session]} />
      {held.length > 0 && (
        <section className="pop-held" aria-label="等你放行" data-testid="pop-held">
          <MailPanel mail={held} sessions={state.sessions} tasks={state.tasks} current={session} busy={busy}
            onForward={(m, id) => void run(() => call(link, "POST /api/mail/:id/forward", { id: m.id }, { sessionId: id }))}
            onDismiss={(m) => void run(() => call(link, "PATCH /api/mail/:id", { id: m.id }, { state: "dismissed" }))} />
        </section>
      )}
      {side ? (
        <div className="pop-body" ref={body}>
          <div className="pop-main [&_.composer-dock]:box-border [&_.composer-dock]:w-full [&_.composer-dock]:min-w-0 [&_.chat-bar]:flex-wrap! [&_.chat-bar_.session-options]:min-w-0 [&_.chat-bar_.session-options]:flex-wrap">
            <div className="thread-col">{thread}</div>
            <SessionInspector bounds={inspectorBounds} open={side.open} onClose={side.onClose}><SessionSide link={link} session={session} data={data} busy={busy} run={run} onLocate={inspectorBounds && inspectorBounds.width <= 600 ? side.onClose : undefined} header={task && <TaskSide key={task.id} link={link} state={state} task={task} session={session} />} /></SessionInspector>
          </div>
        </div>
      ) : (
        thread
      )}
      {forking && (
        <ForkDialog
          link={link}
          session={session}
          profile={state.profiles.find((p) => p.id === session.profileId)}
          {...(forking.turnId ? { turnId: forking.turnId } : {})}
          {...(copy ? { remote: { name: copy.name, ...(forkRuntime ? { runtime: forkRuntime } : {}), mcp: !!task?.remote?.mcp } } : {})}
          onClose={() => setForking(null)}
          onForked={(s) => {
            setForking(null);
            onForked(s);
          }}
        />
      )}
    </>
  );
}
