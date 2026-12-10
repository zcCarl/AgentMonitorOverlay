import { SquadSessionHead, type SquadHeadAction } from "../squads/SquadSessionHead.js";
import { terminalBlockedReason } from "./terminalAvailability.js";
import { useState, type ReactNode } from "react";
import type { Session } from "@amo-studio/protocol";
import { HostApiError, type HostLink } from "../host/client.js";
import { openMarks } from "../marks/open.js";
import { CopyId } from "../lib/CopyId.js";
import { openInEditor, revealInExplorer } from "../lib/openin.js";
import { useVsCode } from "../files/FileLinks.js";
import { ArchiveIcon, formatDay } from "./Archived.js";
import { EditableName } from "./EditableName.js";
import { PopMenu, below, folderIcon, type Anchor } from "./TaskHead.js";

// The bar over a session's conversation and the banners under it (stage 16 split out of TaskPage.tsx).

const WRITER = {
  workbench: { label: "仅工作台", color: "var(--text-dim)" },
  "terminal-shared": { label: "终端已接入 · 共享", color: "var(--running-text)" },
  "terminal-handoff": { label: "已交给终端 · 只读", color: "var(--attention)" },
  archived: { label: "已归档 · 只读", color: "var(--text-dim)" },
} as const;

/**
 * The session's name and model, who writes to it, and its actions: 追踪, 分支, 归档, and ⋯ (VS Code, 资源管理器, 在终端打开,
 * 书签, 绑定到待办).
 */
export function SessionHead({
  link,
  session,
  topicId,
  model,
  project,
  workdir,
  busy,
  tracked,
  onTrack,
  onRename,
  onTerminal,
  onFork,
  forkRuntime = session.runtime,
  forkOff,
  onArchive,
  onArchiveUnder,
  onError,
  onBindTodo,
  onCowork,
  onCopyRef,
  lead,
  extra,
  compact, before, after, actions, menu, archiveOff, trackWhat, onReview,
}: {
  link: HostLink;
  session: Session;
  /** The task's topic: where 书签 opens. */
  topicId?: string | null;
  /** The model as shown ("Opus 5.5 · 高"). */
  model: string;
  /**
   * The project the session works in, by name (2026-11-09, the user: session 也要显示属于哪个 project; a session can be
   * in another one than its task's): null for the common folder; absent where it is not known (an older remote computer).
   */
  project?: string | null;
  /** The folder the session works in. */
  workdir: string | undefined;
  busy: boolean;
  /** 追踪 (2026-11-03, 问题 #15): the task is pinned in Focus (focus/pins.ts), the same list Focus's own 置顶 keeps. */
  tracked?: boolean;
  /** Absent where Focus would not show the task (an archived one). */
  onTrack?(): void;
  onRename(title: string): void;
  onTerminal(): void;
  onFork(): void;
  /** 远程分支 (2026-11-12): a copy's runtime on the computer it runs on, and why 分支 is greyed (that Studio is too old). */
  forkRuntime?: Session["runtime"];
  forkOff?: string;
  onArchive?(): void;
  archiveOff?: string;
  compact?: boolean;
  before?: ReactNode;
  after?: ReactNode;
  actions?: ReactNode;
  menu?: readonly { label: string; title?: string; testId: string; run(): void }[];
  trackWhat?: string;
  onReview?(): void;
  onArchiveUnder?(): void;
  onError(text: string): void;
  /** 绑定到待办 (问题 #10): absent where it cannot be done (a plain browser, a remote task's copy). */
  onBindTodo?(): void;
  /** 拉进协作 (2026-11-23, teamrelay/Cowork.tsx): absent where it cannot be (a remote task's copy, an archived session). */
  onCowork?(): void;
  /** 复制会话引用 (2026-11-23, lib/copyRef.ts): absent for a remote task's copy (the line names this computer's device). */
  onCopyRef?(): void;
  /**
   * The workbench's one-line head (2026-12-08): the task's state and name before the session's, and the task's own
   * actions after its ⋯. With them, the ids stay in ⋯ (复制会话引用) instead of on the bar.
   */
  lead?: ReactNode;
  extra?: ReactNode;
}) {
  const [sessionMenu, setSessionMenu] = useState<Anchor | null>(null);
  const writer = WRITER[session.writer];
  // 远程 (step 2): a copy of another computer's session — its folder, terminal and branches are there
  // (its name and 归档 too, but they are done from here: sent there, 2026-10-30).
  const remote = session.runtime === "remote";
  const vscode = useVsCode(link);
  const fail = (err: unknown) => onError(err instanceof HostApiError ? err.message : String(err));
  const dir = remote ? undefined : workdir;
  // DSH shows it greyed (2026-11-10, the user: 灰掉就行); a Claude subagent has no conversation of its own.
  // A copy's (2026-11-12) is made on the computer it runs on; its subagents and delegated sessions follow their parent there.
  const canFork = !session.archivedAt && !(remote && session.kind === "sub") && !(forkRuntime === "claude" && session.kind === "sub");
  // DSH sessions (stage 17) have no terminal of their own to hand to, and no fork.
  const terminal = !session.archivedAt && !remote && session.writer !== "terminal-handoff" && session.runtime !== "dsh" && session.runtime !== "antigravity" && !(session.runtime === "claude" && session.kind === "sub");
  const terminalOff = terminalBlockedReason(session, busy);
  const terminalTitle = terminalOff ?? (session.runtime === "claude" ? "交给终端里的 Claude 继续，工作台暂时只读" : "终端接入同一会话，两边都能输入");
  const pick = (f: () => void) => () => {
    setSessionMenu(null);
    f();
  };
  if (compact) {
    const entries: SquadHeadAction[] = [
      ...(onTrack ? [{ label: tracked ? "取消追踪" : "追踪", testId: "session-track", pressed: tracked, run: onTrack }] : []),
      ...(menu ?? []),
      ...(onReview ? [{ label: "Git Review", testId: "session-review", run: onReview }] : []),
      ...(canFork ? [{ label: "从最新一轮分支…", testId: "session-fork", run: onFork, disabled: busy || !session.runtimeRef || forkRuntime === "dsh" || !!forkOff, title: forkOff }] : []),
      ...(terminal ? [{ label: "在终端打开", testId: "session-terminal", run: onTerminal, disabled: !!terminalOff, title: terminalTitle }] : []),
      ...(dir && vscode ? [{ label: "VS Code 打开文件夹", testId: "session-vscode", run: () => void openInEditor(link, { path: dir }).catch(fail) }] : []),
      ...(dir ? [{ label: "在资源管理器打开", testId: "session-explorer", run: () => void revealInExplorer(link, { path: dir }).catch(fail) }] : []),
      { label: "书签", testId: "session-marks", run: () => openMarks({ topicId: topicId ?? "none", workspaceId: session.workspaceId, ...(session.taskId ? { taskId: session.taskId } : {}) }) },
      ...(onCopyRef ? [{ label: "复制会话引用", testId: "session-copy-ref", run: onCopyRef }] : []),
      ...(onBindTodo ? [{ label: "绑定到待办", testId: "session-bind-todo", run: onBindTodo }] : []),
      ...(onCowork ? [{ label: "拉进协作", testId: "session-cowork", run: onCowork }] : []),
      ...(onArchive ? [{ label: "归档会话", testId: "session-archive", run: onArchive, disabled: busy || !!archiveOff, title: archiveOff }] : []),
      ...(onArchiveUnder ? [{ label: "归档下级会话", testId: "session-archive-under", run: onArchiveUnder }] : []),
    ];
    return <SquadSessionHead title={session.title} archived={!!session.archivedAt} rename={onRename} before={before} after={after} actions={actions} model={model} project={project} menu={entries} archiveOff={archiveOff} />;
  }
  return (
    <div data-compact={compact || undefined} className={lead || extra ? "thread-head [.wb-tab-panel_&]:min-h-9 [.wb-tab-panel_&]:[padding:3px_12px] [.wb-tab-panel_&]:flex-wrap [.wb-tab-panel_&]:[gap:3px_7px] [.wb-tab-panel_&.docked_.bar-label]:hidden [.wb-tab-panel_&.docked]:absolute [.wb-tab-panel_&.docked]:top-2 [.wb-tab-panel_&.docked]:right-3 [.wb-tab-panel_&.docked]:z-6 [.wb-tab-panel_&.docked]:w-auto [.wb-tab-panel_&.docked]:min-h-0 [.wb-tab-panel_&.docked]:p-0.5 [.wb-tab-panel_&.docked]:gap-0.25 [.wb-tab-panel_&.docked]:[border:1px_solid_var(--border)] [.wb-tab-panel_&.docked]:[border-radius:10px] [.wb-tab-panel_&.docked]:[background:var(--popover)] [.wb-tab-panel_&.docked]:[box-shadow:0_4px_14px_var(--wb-shadow)] [.wb-tab-panel_&.docked]:[opacity:0.45] [.wb-tab-panel_&.docked]:[transition:opacity_120ms_ease] [.wb-tab-panel_.thread-col:hover_>_&.docked]:opacity-100 [.wb-tab-panel_&.docked:focus-within]:opacity-100 [.wb-tab-panel_&.docked_:is(.thread-task-state,.thread-task-name,.thread-crumb,.thread-title,.thread-model,.thread-project,.spacer)]:hidden [.wb-tab-panel_&.docked_+_:is(.archived-banner,.handoff-banner,.cowork-bar,.tower-switch)]:mt-12 [.wb-tab-panel_&.docked]:[max-width:calc(100%_-_24px)] [.wb-tab-panel_&.docked]:flex-wrap [.wb-tab-panel_&.docked]:justify-end flex items-center [border-bottom:1px_solid_var(--border)] [background:var(--panel)] flex-nowrap gap-2.5 [padding:6px_16px_6px_24px] min-h-11 box-border [@media(max-width:_1000px)]:gap-1.5 [@media(max-width:_1000px)]:pl-4 [&_.btn-ghost]:[border-color:transparent] [&_.btn-ghost]:bg-transparent [&_.btn-ghost:hover:not(:disabled)]:[border-color:var(--border)] [&_.btn-ghost:hover:not(:disabled)]:[background:var(--panel-raised)] docked" : "thread-head [.wb-tab-panel_&]:min-h-9 [.wb-tab-panel_&]:[padding:3px_12px] [.wb-tab-panel_&]:flex-wrap [.wb-tab-panel_&]:[gap:3px_7px] [.wb-tab-panel_&.docked_.bar-label]:hidden [.wb-tab-panel_&.docked]:absolute [.wb-tab-panel_&.docked]:top-2 [.wb-tab-panel_&.docked]:right-3 [.wb-tab-panel_&.docked]:z-6 [.wb-tab-panel_&.docked]:w-auto [.wb-tab-panel_&.docked]:min-h-0 [.wb-tab-panel_&.docked]:p-0.5 [.wb-tab-panel_&.docked]:gap-0.25 [.wb-tab-panel_&.docked]:[border:1px_solid_var(--border)] [.wb-tab-panel_&.docked]:[border-radius:10px] [.wb-tab-panel_&.docked]:[background:var(--popover)] [.wb-tab-panel_&.docked]:[box-shadow:0_4px_14px_var(--wb-shadow)] [.wb-tab-panel_&.docked]:[opacity:0.45] [.wb-tab-panel_&.docked]:[transition:opacity_120ms_ease] [.wb-tab-panel_.thread-col:hover_>_&.docked]:opacity-100 [.wb-tab-panel_&.docked:focus-within]:opacity-100 [.wb-tab-panel_&.docked_:is(.thread-task-state,.thread-task-name,.thread-crumb,.thread-title,.thread-model,.thread-project,.spacer)]:hidden [.wb-tab-panel_&.docked_+_:is(.archived-banner,.handoff-banner,.cowork-bar,.tower-switch)]:mt-12 [.wb-tab-panel_&.docked]:[max-width:calc(100%_-_24px)] [.wb-tab-panel_&.docked]:flex-wrap [.wb-tab-panel_&.docked]:justify-end flex items-center [border-bottom:1px_solid_var(--border)] [background:var(--panel)] flex-nowrap gap-2.5 [padding:6px_16px_6px_24px] min-h-11 box-border [@media(max-width:_1000px)]:gap-1.5 [@media(max-width:_1000px)]:pl-4 [&_.btn-ghost]:[border-color:transparent] [&_.btn-ghost]:bg-transparent [&_.btn-ghost:hover:not(:disabled)]:[border-color:var(--border)] [&_.btn-ghost:hover:not(:disabled)]:[background:var(--panel-raised)]"} data-testid="thread-head">
      {before}
      {lead}
      <span className="thread-title [.wb-tab-panel_.task-session-meta_&]:[flex:1_1_100%] [.wb-tab-panel_.task-session-meta_&]:min-w-0 [.wb-tab-panel_.task-session-meta_&]:overflow-hidden [.wb-tab-panel_&]:flex-auto [.wb-tab-panel_&]:min-w-27.5 [.wb-tab-panel_&]:overflow-hidden [.wb-tab-panel_&]:text-ellipsis [.wb-tab-panel_.thread-head.docked_&]:flex-none [.wb-tab-panel_.thread-head.docked_&]:min-w-0 [.wb-tab-panel_.thread-head.docked_&]:[max-width:45%] [.wb-tab-panel_.thread-head.docked_&]:text-[14px] [.wb-tab-panel_.thread-head.docked_&]:font-semibold [.wb-tab-panel_.thread-head.docked_&]:text-ellipsis [.wb-tab-panel_.thread-head.docked_&]:whitespace-nowrap font-semibold [&:not(amo-x)]:[.thread-head_&]:min-w-0 [.thread-head_&]:overflow-hidden [.thread-head_&]:text-[15px]">
        <EditableName
          value={session.title}
          placeholder="新会话"
          label="会话名"
          disabled={!!session.archivedAt}
          onSave={onRename}
        />
      </span>
      <span className="thread-model [.wb-tab-panel_.thread-head.docked_&]:[flex:0_1_auto] [.wb-tab-panel_.thread-head.docked_&]:min-w-0 [.wb-tab-panel_.thread-head.docked_&]:[max-width:none] [.wb-tab-panel_.thread-head.docked_&]:[padding:1px_8px] @max-[520px]:[.wb-tab-panel_.thread-head.docked_&]:hidden flex-none [max-width:40%] overflow-hidden text-ellipsis [padding:2px_9px] [border-radius:10px] [background:var(--chip)] text-[12px] leading-[16px] [color:var(--text-dim)] whitespace-nowrap" data-testid="thread-model">
        {model}
      </span>
      {project !== undefined && (
        <span className="thread-project [.wb-tab-panel_.thread-head.docked_&]:hidden [flex:0_6_auto] min-w-3.5 [max-width:30%] inline-flex items-center gap-1 text-[12px] leading-[16px] [color:var(--text-dim)] whitespace-nowrap" title={project ? `项目：${project}${remote ? "（在那台电脑上）" : ""}${dir ? `
${dir}` : ""}` : `在公共目录里运行${dir ? `：${dir}` : ""}`} data-testid="session-project">
          {folderIcon}
          <span className="thread-project-name min-w-0 overflow-hidden text-ellipsis">{project ?? "未指定项目"}</span>
        </span>
      )}
      {!lead && <CopyId id={session.id} label="会话" className="thread-id flex-none h-5.5 [padding:0_5px] border-0 [border-radius:var(--r-btn)] bg-transparent [font-family:var(--font-code)] text-[11.5px] cursor-pointer whitespace-nowrap hover:[background:var(--tint)] hover:[color:var(--text)]" testId="session-id" />}
      {/* 仅工作台 is the usual case and says nothing; the other writers matter. */}
      {writer && !session.archivedAt && session.writer !== "workbench" && (
        <span className="writer [.wb-tab-panel_.thread-head.docked_&]:[padding:0_6px] [.wb-tab-panel_.thread-head.docked_&]:text-[11px] text-[12px]" style={{ color: writer.color }} data-testid="writer">
          {writer.label}
        </span>
      )}
      <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
      {/* 追踪 (2026-11-03, 问题 #15): the same as 置顶 in Focus — the task stays on top there; the button shows whether it
          is. VS Code, 资源管理器 and 在终端打开 went into ⋯ to make room (the user's call, same issue). */}
      {after}
      {actions}
      {onReview && <button type="button" className="btn-ghost small" onClick={onReview} title="打开 Git Review" data-testid="session-review">Git Review</button>}
      {onTrack && (
        <button
          type="button"
          className={tracked ? "bar-btn [.wb-tab-panel_.thread-head.docked_&]:h-7 [.wb-tab-panel_.thread-head.docked_&]:min-w-7 [.wb-tab-panel_.thread-head.docked_&]:[padding:0_5px] [.wb-tab-panel_.thread-head.docked_&_svg]:w-4 [.wb-tab-panel_.thread-head.docked_&_svg]:h-4 flex-none h-7.5 min-w-7.5 [padding:0_7px] box-border inline-flex items-center justify-center gap-1.5 [border:1px_solid_transparent] [border-radius:var(--r-btn)] bg-transparent [color:var(--text-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] cursor-pointer [&_svg]:w-4.25 [&_svg]:h-4.25 [&_svg]:flex-none [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round] [&_svg.filled]:[fill:currentColor] [&_svg.filled]:[stroke:none] enabled:hover:[color:var(--text)] enabled:hover:[border-color:var(--border)] enabled:hover:[background:var(--panel-raised)] focus-visible:[outline:2px_solid_var(--primary)] focus-visible:[outline-offset:1px] disabled:[opacity:0.45] disabled:cursor-default [&.labeled]:[padding:0_10px_0_8px] [&.soft-danger:hover:not(:disabled)]:[background:var(--danger-soft-bg)] [&.soft-danger:hover:not(:disabled)]:[border-color:var(--danger-soft-border)] [&.soft-danger:hover:not(:disabled)]:[color:var(--danger-soft-text)] [&.track.on]:[color:var(--primary)] [&.track.on]:[background:color-mix(in_srgb,var(--primary)_12%,transparent)] [&.track.on:hover:not(:disabled)]:[color:var(--primary)] [&.track.on:hover:not(:disabled)]:[border-color:color-mix(in_srgb,var(--primary)_40%,transparent)] [&.track.on:hover:not(:disabled)]:[background:color-mix(in_srgb,var(--primary)_16%,transparent)] [@media(max-width:_1000px)]:[&_.bar-label]:hidden [@media(max-width:_1000px)]:[&.labeled]:[padding:0_7px] labeled track on" : "bar-btn [.wb-tab-panel_.thread-head.docked_&]:h-7 [.wb-tab-panel_.thread-head.docked_&]:min-w-7 [.wb-tab-panel_.thread-head.docked_&]:[padding:0_5px] [.wb-tab-panel_.thread-head.docked_&_svg]:w-4 [.wb-tab-panel_.thread-head.docked_&_svg]:h-4 flex-none h-7.5 min-w-7.5 [padding:0_7px] box-border inline-flex items-center justify-center gap-1.5 [border:1px_solid_transparent] [border-radius:var(--r-btn)] bg-transparent [color:var(--text-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] cursor-pointer [&_svg]:w-4.25 [&_svg]:h-4.25 [&_svg]:flex-none [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round] [&_svg.filled]:[fill:currentColor] [&_svg.filled]:[stroke:none] enabled:hover:[color:var(--text)] enabled:hover:[border-color:var(--border)] enabled:hover:[background:var(--panel-raised)] focus-visible:[outline:2px_solid_var(--primary)] focus-visible:[outline-offset:1px] disabled:[opacity:0.45] disabled:cursor-default [&.labeled]:[padding:0_10px_0_8px] [&.soft-danger:hover:not(:disabled)]:[background:var(--danger-soft-bg)] [&.soft-danger:hover:not(:disabled)]:[border-color:var(--danger-soft-border)] [&.soft-danger:hover:not(:disabled)]:[color:var(--danger-soft-text)] [&.track.on]:[color:var(--primary)] [&.track.on]:[background:color-mix(in_srgb,var(--primary)_12%,transparent)] [&.track.on:hover:not(:disabled)]:[color:var(--primary)] [&.track.on:hover:not(:disabled)]:[border-color:color-mix(in_srgb,var(--primary)_40%,transparent)] [&.track.on:hover:not(:disabled)]:[background:color-mix(in_srgb,var(--primary)_16%,transparent)] [@media(max-width:_1000px)]:[&_.bar-label]:hidden [@media(max-width:_1000px)]:[&.labeled]:[padding:0_7px] labeled track"}
          aria-pressed={!!tracked}
          aria-label="在 Focus 里追踪"
          aria-description={trackWhat} title={tracked ? "追踪中：这个任务置顶在 Focus 最上面。点一下取消" : "追踪：把这个任务置顶在 Focus 最上面（和在 Focus 里点置顶一样）"}
          onClick={onTrack}
          data-testid="session-track"
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="5.6" />
            <circle cx="8" cy="8" r="2.1" className={tracked ? "dot [.wb-statusbar_.usage-toggle_&]:w-1.5 [.wb-statusbar_.usage-toggle_&]:h-1.5 w-1.75 h-1.75 [border-radius:50%] flex-none [.usage-toggle_&]:w-1.75 [.usage-toggle_&]:h-1.75 [.usage-toggle_&]:[background:var(--muted-dot)] [.usage-toggle_&.live]:[background:var(--running)] [.bar-btn.track_&]:[fill:none] [.bar-btn.track.on_&]:[fill:currentColor] [&:not(amo-x)]:[.remote-presence_&]:[background:var(--text-faint)] [&:not(amo-x)]:[.remote-presence-online_&]:[background:var(--running)] [&:not(amo-x):not(amo-x)]:[.remote-presence-lost_&]:[background:var(--attention)] on" : "dot [.wb-statusbar_.usage-toggle_&]:w-1.5 [.wb-statusbar_.usage-toggle_&]:h-1.5 w-1.75 h-1.75 [border-radius:50%] flex-none [.usage-toggle_&]:w-1.75 [.usage-toggle_&]:h-1.75 [.usage-toggle_&]:[background:var(--muted-dot)] [.usage-toggle_&.live]:[background:var(--running)] [.bar-btn.track_&]:[fill:none] [.bar-btn.track.on_&]:[fill:currentColor] [&:not(amo-x)]:[.remote-presence_&]:[background:var(--text-faint)] [&:not(amo-x)]:[.remote-presence-online_&]:[background:var(--running)] [&:not(amo-x):not(amo-x)]:[.remote-presence-lost_&]:[background:var(--attention)]"} />
            <path d="M8 .9v2.2M8 12.9v2.2M.9 8h2.2M12.9 8h2.2" />
          </svg>
          <span className="bar-label">{tracked ? "追踪中" : "追踪"}</span>
        </button>
      )}
      {/* 归档 out of ⋯ (2026-10-28; 分支 went into ⋯ 2026-11-10); an archived session is restored from its banner below. */}
      {/* A remote task's session is archived on its own computer too (2026-10-30). */}
      {!session.archivedAt && onArchive && !archiveOff && (
        <button type="button" className="bar-btn [.wb-tab-panel_.thread-head.docked_&]:h-7 [.wb-tab-panel_.thread-head.docked_&]:min-w-7 [.wb-tab-panel_.thread-head.docked_&]:[padding:0_5px] [.wb-tab-panel_.thread-head.docked_&_svg]:w-4 [.wb-tab-panel_.thread-head.docked_&_svg]:h-4 flex-none h-7.5 min-w-7.5 [padding:0_7px] box-border inline-flex items-center justify-center gap-1.5 [border:1px_solid_transparent] [border-radius:var(--r-btn)] bg-transparent [color:var(--text-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] cursor-pointer [&_svg]:w-4.25 [&_svg]:h-4.25 [&_svg]:flex-none [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round] [&_svg.filled]:[fill:currentColor] [&_svg.filled]:[stroke:none] enabled:hover:[color:var(--text)] enabled:hover:[border-color:var(--border)] enabled:hover:[background:var(--panel-raised)] focus-visible:[outline:2px_solid_var(--primary)] focus-visible:[outline-offset:1px] disabled:[opacity:0.45] disabled:cursor-default [&.labeled]:[padding:0_10px_0_8px] [&.soft-danger:hover:not(:disabled)]:[background:var(--danger-soft-bg)] [&.soft-danger:hover:not(:disabled)]:[border-color:var(--danger-soft-border)] [&.soft-danger:hover:not(:disabled)]:[color:var(--danger-soft-text)] [&.track.on]:[color:var(--primary)] [&.track.on]:[background:color-mix(in_srgb,var(--primary)_12%,transparent)] [&.track.on:hover:not(:disabled)]:[color:var(--primary)] [&.track.on:hover:not(:disabled)]:[border-color:color-mix(in_srgb,var(--primary)_40%,transparent)] [&.track.on:hover:not(:disabled)]:[background:color-mix(in_srgb,var(--primary)_16%,transparent)] [@media(max-width:_1000px)]:[&_.bar-label]:hidden [@media(max-width:_1000px)]:[&.labeled]:[padding:0_7px] labeled soft-danger" aria-label="归档会话" title={archiveOff ?? "归档会话：变成只读，从它开出的分支一起归档；之后可以恢复"} disabled={busy || !!archiveOff} onClick={onArchive} data-testid="session-archive">
          <ArchiveIcon />
          <span className="bar-label">归档</span>
        </button>
      )}
      <button
        type="button"
        className="bar-btn [.wb-tab-panel_.thread-head.docked_&]:h-7 [.wb-tab-panel_.thread-head.docked_&]:min-w-7 [.wb-tab-panel_.thread-head.docked_&]:[padding:0_5px] [.wb-tab-panel_.thread-head.docked_&_svg]:w-4 [.wb-tab-panel_.thread-head.docked_&_svg]:h-4 flex-none h-7.5 min-w-7.5 [padding:0_7px] box-border inline-flex items-center justify-center gap-1.5 [border:1px_solid_transparent] [border-radius:var(--r-btn)] bg-transparent [color:var(--text-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] cursor-pointer [&_svg]:w-4.25 [&_svg]:h-4.25 [&_svg]:flex-none [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round] [&_svg.filled]:[fill:currentColor] [&_svg.filled]:[stroke:none] enabled:hover:[color:var(--text)] enabled:hover:[border-color:var(--border)] enabled:hover:[background:var(--panel-raised)] focus-visible:[outline:2px_solid_var(--primary)] focus-visible:[outline-offset:1px] disabled:[opacity:0.45] disabled:cursor-default [&.labeled]:[padding:0_10px_0_8px] [&.soft-danger:hover:not(:disabled)]:[background:var(--danger-soft-bg)] [&.soft-danger:hover:not(:disabled)]:[border-color:var(--danger-soft-border)] [&.soft-danger:hover:not(:disabled)]:[color:var(--danger-soft-text)] [&.track.on]:[color:var(--primary)] [&.track.on]:[background:color-mix(in_srgb,var(--primary)_12%,transparent)] [&.track.on:hover:not(:disabled)]:[color:var(--primary)] [&.track.on:hover:not(:disabled)]:[border-color:color-mix(in_srgb,var(--primary)_40%,transparent)] [&.track.on:hover:not(:disabled)]:[background:color-mix(in_srgb,var(--primary)_16%,transparent)] [@media(max-width:_1000px)]:[&_.bar-label]:hidden [@media(max-width:_1000px)]:[&.labeled]:[padding:0_7px]"
        aria-label="会话的更多操作"
        title={["更多", [canFork && "分支", dir && vscode && "VS Code", dir && "资源管理器", terminal && "在终端打开", "书签", onBindTodo && "绑定到待办", onCowork && "拉进协作"].filter(Boolean).join("、")].join("：")}
        onClick={(e) => setSessionMenu(below(e.currentTarget))}
        data-testid="session-more"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" className="filled">
          <circle cx="3.5" cy="8" r="1.3" />
          <circle cx="8" cy="8" r="1.3" />
          <circle cx="12.5" cy="8" r="1.3" />
        </svg>
      </button>
      {extra}
      {sessionMenu && (
        <PopMenu at={sessionMenu} label="会话" onClose={() => setSessionMenu(null)} testId="session-menu">
          {/* 分支 (on the bar until 2026-11-10): from the latest turn; each turn has its own under its reply. */}
          {canFork && (
            <>
              <button
                type="button"
                role="menuitem"
                title={forkOff ?? (forkRuntime === "dsh" ? "DeepSeek 会话不能分支：DSH 不支持" : "从最新一轮分出一个新会话，原会话不受影响；也可以点每轮回复下面的分支图标")}
                disabled={busy || !session.runtimeRef || forkRuntime === "dsh" || !!forkOff}
                onClick={pick(onFork)}
                data-testid="session-fork"
              >
                从最新一轮分支…
              </button>
              {/* Said in the menu, not only on hover (2026-11-12): why a remote task's 分支 is greyed. */}
              {forkOff && (
                <span className="menu-note max-w-[260px] pt-0 leading-[1.45]" data-testid="session-fork-off">
                  {forkOff}
                </span>
              )}
              <div className="menu-sep" role="separator" />
            </>
          )}
          {/* Where the session works, opened outside Studio (on the bar until 2026-11-03, 问题 #15). */}
          {dir && vscode && (
            <button type="button" role="menuitem" title={`VS Code 打开文件夹：${dir}`} onClick={pick(() => void openInEditor(link, { path: dir }).catch(fail))} data-testid="session-vscode">
              VS Code 打开文件夹
            </button>
          )}
          {dir && (
            <button type="button" role="menuitem" title={`在资源管理器中显示：${dir}`} onClick={pick(() => void revealInExplorer(link, { path: dir }).catch(fail))} data-testid="session-explorer">
              在资源管理器中显示
            </button>
          )}
          {terminal && (
            <button
              type="button"
              role="menuitem"
              title={terminalTitle}
              disabled={!!terminalOff}
              onClick={pick(onTerminal)}
              data-testid="session-terminal"
            >
              在终端打开
            </button>
          )}
          {(!!dir || terminal) && <div className="menu-sep" role="separator" />}
          <button
            type="button"
            role="menuitem"
            title="书签：这个专题记下的文件和对话片段，可以拖进输入框"
            onClick={pick(() => openMarks({ topicId: topicId ?? "none", workspaceId: session.workspaceId, ...(session.taskId ? { taskId: session.taskId } : {}) }))}
            data-testid="session-marks"
          >
            书签
          </button>
          {archiveOff && <span className="menu-note max-w-64" data-testid="session-archive-off">{archiveOff}</span>}
          {menu?.map((item) => <button key={item.testId} type="button" role="menuitem" title={item.title} onClick={pick(item.run)} data-testid={item.testId}>{item.label}</button>)}
          {onBindTodo && (
            <button type="button" role="menuitem" title="选一条便签里的待办绑定到这个会话：在待办里点它就回到这里" onClick={pick(onBindTodo)} data-testid="session-bind-todo">
              绑定到待办…
            </button>
          )}
          {onCowork && (
            <button type="button" role="menuitem" title="把这个会话拉进 AMO 中转上的一个协作：它以你的 AI 的身份在里面回复、提问、写白板" onClick={pick(onCowork)} data-testid="session-cowork">
              拉进协作…
            </button>
          )}
          {onArchiveUnder && (
            <button type="button" role="menuitem" title="选择已完成的子会话并一次归档" onClick={pick(onArchiveUnder)} data-testid="session-archive-under">归档做完的子会话…</button>
          )}
          {onCopyRef && (
            <button type="button" role="menuitem" title="复制一行「Studio 会话「名」 studio:设备号:会话id（任务 …）」，贴给 AI 或别人，让对方知道说的是哪个会话" onClick={pick(onCopyRef)} data-testid="session-copy-ref">
              复制会话引用
            </button>
          )}
        </PopMenu>
      )}
    </div>
  );
}

/** Under the bar: an archived session (restore it), or one handed to a terminal (take it back). */
export function SessionBanners({ session, taskArchived, busy, onRestore, onReclaim }: { session: Session; taskArchived: boolean; busy: boolean; onRestore(): void; onReclaim(): void }) {
  return (
    <>
      {session.archivedAt && !taskArchived && (
        <div className="archived-banner flex items-center gap-3 [margin:0_16px_8px] [padding:10px_14px] [border-radius:10px] [border:1px_solid_var(--border-strong)] [background:repeating-linear-gradient(135deg,var(--chip)_0_8px,var(--panel)_8px_16px)] [color:var(--text)] text-[13px] [&.task]:[margin:10px_24px_0]" role="status" data-testid="session-archived-banner">
          <ArchiveIcon />
          <span className="archived-banner-text flex-1 min-w-0 flex flex-wrap items-baseline [gap:4px_10px] [&_b]:font-bold [&_span]:[color:var(--text-dim)]">
            <b>已归档 · 只读</b>
            <span>{formatDay(session.archivedAt)} 归档。这个会话只能查看，恢复后才能继续。</span>
          </span>
          <button type="button" className="btn-primary small" disabled={busy} onClick={onRestore} data-testid="session-unarchive">
            恢复会话
          </button>
        </div>
      )}
      {session.writer === "terminal-handoff" && (
        <div className="handoff-banner flex items-center gap-3 [margin:0_16px] [padding:10px_14px] [border-radius:10px] [border:1px_solid_var(--attention-border)] [background:var(--attention-bg)] [color:var(--attention)] text-[13px] [&_span]:flex-1" role="status" data-testid="handoff-banner">
          <span>
            这个会话正在终端里的 Claude 中继续。为避免两边同时写入丢失内容，工作台暂时只读；关闭终端后会自动收回，并带回终端里的新内容。
          </span>
          <button type="button" className="btn-outline-attention h-8 [padding:0_14px] [border-radius:8px] [border:1px_solid_var(--attention-border)] bg-transparent [color:var(--text)] cursor-pointer" disabled={busy} onClick={onReclaim}>
            立即收回
          </button>
        </div>
      )}
    </>
  );
}
