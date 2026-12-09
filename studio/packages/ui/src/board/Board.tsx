import { useState } from "react";
import { TASK_COLUMNS, taskProject, type RemoteState, type Session, type Task, type TaskColumn, type Topic, type Workspace } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { copyStatus, grantsOf, useRemote, type CopyStatus } from "../remote/remote.js";
import { takenText, teamTaken, teamWaits, useSeenTaken, useTeamThreads } from "../teamrelay/TeamRelay.js";
import { COLUMN_NAMES, relativeTime, SESSION_LOOK, taskSessions, taskStatus } from "../lib/status.js";
import { ArchiveIcon } from "../task/Archived.js";
import { ArchivedTasks } from "./ArchivedTasks.js";
import { KindIcon } from "./KindIcon.js";
import { setGroupByTopic, useGroupByTopic } from "./prefs.js";
import { dutyOfTask, useDuty } from "../duty/duty.js";

/** What the board shows: everything, one topic's tasks, or one project's. Archived tasks are never on the board. */
export type Scope = { kind: "all" } | { kind: "topic"; id: string } | { kind: "workspace"; id: string };

export function inScope(task: Task, scope: Scope): boolean {
  if (task.archivedAt) return false;
  if (scope.kind === "all") return true;
  if (scope.kind === "topic") return task.topicId === scope.id;
  return task.workspaceId === scope.id;
}

/** A column's cards under their topics (2026-10-19, 按专题分组): topics in the order their newest card comes, none last. */
export function topicGroups(cards: readonly Task[], topics: readonly Topic[]): Array<{ topic: Topic | null; tasks: Task[] }> {
  const groups = new Map<string, { topic: Topic | null; tasks: Task[] }>();
  const none: Task[] = [];
  for (const task of cards) {
    const topic = task.topicId ? topics.find((t) => t.id === task.topicId) : undefined;
    if (!topic) {
      none.push(task);
      continue;
    }
    const g = groups.get(topic.id);
    if (g) g.tasks.push(task);
    else groups.set(topic.id, { topic, tasks: [task] });
  }
  return [...groups.values(), ...(none.length ? [{ topic: null, tasks: none }] : [])];
}

interface BoardProps {
  tasks: readonly Task[];
  sessions: readonly Session[];
  workspaces: readonly Workspace[];
  topics: readonly Topic[];
  scope: Scope;
  onOpen(task: Task): void;
  /** A card dropped on another column (the person moves cards; agents never do). */
  onMove?(task: Task, column: TaskColumn): void;
  /** Unread mail and open decisions per task id. */
  mail?: ReadonlyMap<string, number>;
  decisions?: ReadonlyMap<string, number>;
  /** Checklist progress per task id (tasks made from a pack template). */
  checklist?: ReadonlyMap<string, { done: number; total: number }>;
  /** 归档已完成: 归档 at the right of the 完成 column's head archives its cards, the one on a topic group's head that group's (2026-10-28; a right-click menu before). */
  onArchive?(tasks: readonly Task[]): void;
  /** 远程 (step 2): where copies of remote tasks run and whether they can be reached; what this computer granted. */
  link?: HostLink;
}

/** Four columns; the person moves cards (drag a card onto another column), agents never do. Cards carry no buttons. */
export function Board({ tasks, sessions, workspaces, topics, scope, onOpen, onMove, mail, decisions, checklist, onArchive, link }: BoardProps) {
  const remote = useRemote(link ?? null);
  const teamThreads = useTeamThreads(link ?? null);
  const { seen: seenTaken } = useSeenTaken(teamThreads);
  const visible = tasks.filter((t) => inScope(t, scope)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const [dragging, setDragging] = useState<Task | null>(null);
  const [over, setOver] = useState<TaskColumn | null>(null);
  const archive = (list: readonly Task[]) => {
    if (list.length) onArchive?.(list);
  };
  // 按专题分组: wherever the board holds more than one topic's tasks (not in a topic's own board).
  const groupOn = useGroupByTopic();
  const canGroup = scope.kind !== "topic";
  const grouped = canGroup && groupOn;

  const card = (task: Task) => (
    <TaskCard
      key={task.id}
      task={task}
      sessions={taskSessions(task, sessions)}
      teamWaiting={[...teamWaits(teamThreads, taskSessions(task, sessions)), ...teamTaken(teamThreads, taskSessions(task, sessions), Date.now(), seenTaken).map(takenText)]}
      scope={scope}
      grouped={grouped}
      workspaces={workspaces}
      topics={topics}
      onOpen={onOpen}
      remote={remote}
      // A copy of a remote task has the column its own computer gives it.
      draggable={!!onMove && !task.remote}
      onDragStart={() => setDragging(task)}
      onDragEnd={() => {
        setDragging(null);
        setOver(null);
      }}
      mail={mail?.get(task.id) ?? 0}
      decisions={decisions?.get(task.id) ?? 0}
      {...(checklist?.get(task.id) ? { checklist: checklist.get(task.id)! } : {})}
    />
  );

  return (
    <section className={canGroup ? "board with-tools" : "board"} aria-label="看板">
      {canGroup && (
        <div className="board-tools [grid-column:1_/_-1] flex justify-end">
          <label className="board-toggle inline-flex items-center gap-1.5 [font-size:var(--fs-cap)] [color:var(--text-dim)] cursor-pointer select-none [&_input]:m-0 [&_input]:[accent-color:var(--primary)]" title="每一列里，任务按专题分组排列；没归专题的排在最后">
            <input type="checkbox" checked={groupOn} onChange={(e) => setGroupByTopic(e.target.checked)} data-testid="board-group-topics" />
            按专题分组
          </label>
        </div>
      )}
      {TASK_COLUMNS.map((col) => {
        const cards = visible.filter((t) => t.column === col);
        const archivable = col === "done" && !!onArchive;
        return (
          <div
            className={over === col && dragging && dragging.column !== col ? "column flex flex-col gap-2.5 [&.drop]:[border-radius:var(--r-l)] [&.drop]:[background:var(--selected)] [&.drop]:[box-shadow:0_0_0_6px_var(--selected)] drop" : "column flex flex-col gap-2.5 [&.drop]:[border-radius:var(--r-l)] [&.drop]:[background:var(--selected)] [&.drop]:[box-shadow:0_0_0_6px_var(--selected)]"}
            key={col}
            data-testid={`column-${col}`}
            onDragOver={(e) => {
              if (!dragging || !onMove) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (over !== col) setOver(col);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === col ? null : o));
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragging && onMove && dragging.column !== col) onMove(dragging, col);
              setDragging(null);
              setOver(null);
            }}
          >
            <div className="column-head flex items-baseline gap-2 [padding:0_2px_6px] [border-bottom:2px_solid_var(--border-strong)] [font-family:var(--font-display)] [font-size:var(--fs-title)] [html_&]:[border-bottom:1px_solid_var(--border)] [html_&]:text-[13px] [html_&]:font-semibold [html_&]:pb-2">
              <span className="column-name font-bold">{COLUMN_NAMES[col]}</span>
              <span className="column-count [color:var(--text-faint)] [font-family:var(--font-code)] [font-size:var(--fs-cap)] [html_&]:[font-family:var(--font-ui)] [html_&]:tabular-nums">{cards.length}</span>
              {archivable && cards.length > 0 && (
                <button type="button" className="bar-btn [.wb-tab-panel_.thread-head.docked_&]:h-7 [.wb-tab-panel_.thread-head.docked_&]:min-w-7 [.wb-tab-panel_.thread-head.docked_&]:[padding:0_5px] [.wb-tab-panel_.thread-head.docked_&_svg]:w-4 [.wb-tab-panel_.thread-head.docked_&_svg]:h-4 flex-none h-7.5 min-w-7.5 [padding:0_7px] box-border inline-flex items-center justify-center gap-1.5 [border:1px_solid_transparent] [border-radius:var(--r-btn)] bg-transparent [color:var(--text-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [&:not(amo-x)]:[font-family:inherit] [font-size:var(--fs-sm)] cursor-pointer [&_svg]:w-4.25 [&_svg]:h-4.25 [&_svg]:flex-none [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round] [&_svg.filled]:[fill:currentColor] [&_svg.filled]:[stroke:none] enabled:hover:[color:var(--text)] enabled:hover:[border-color:var(--border)] enabled:hover:[background:var(--panel-raised)] focus-visible:[outline:2px_solid_var(--primary)] focus-visible:[outline-offset:1px] disabled:[opacity:0.45] disabled:cursor-default [&.labeled]:[padding:0_10px_0_8px] [&.soft-danger:hover:not(:disabled)]:[background:var(--danger-soft-bg)] [&.soft-danger:hover:not(:disabled)]:[border-color:var(--danger-soft-border)] [&.soft-danger:hover:not(:disabled)]:[color:var(--danger-soft-text)] [&.track.on]:[color:var(--primary)] [&.track.on]:[background:color-mix(in_srgb,var(--primary)_12%,transparent)] [&.track.on:hover:not(:disabled)]:[color:var(--primary)] [&.track.on:hover:not(:disabled)]:[border-color:color-mix(in_srgb,var(--primary)_40%,transparent)] [&.track.on:hover:not(:disabled)]:[background:color-mix(in_srgb,var(--primary)_16%,transparent)] [@media(max-width:_1000px)]:[&_.bar-label]:hidden [@media(max-width:_1000px)]:[&.labeled]:[padding:0_7px] labeled soft-danger column-archive ml-auto self-center [height:var(--ctl-s)] [font-family:var(--font-ui)]" title={`归档全部已完成（${cards.length}）：任务和它们的会话一起归档；在「已归档」里能打开、恢复`} onClick={() => archive(cards)} data-testid="archive-done-all">
                  <ArchiveIcon size={14} />
                  全部归档
                </button>
              )}
            </div>
            {grouped
              ? topicGroups(cards, topics).map((g, i) => (
                  <div className="topic-group flex flex-col gap-2 [.topic-group_+_&]:mt-1" key={g.topic?.id ?? ""} data-testid="topic-group" data-topic={g.topic?.title ?? ""} data-group-index={i}>
                    <div className={g.topic ? "topic-group-head flex items-center gap-1.5 min-w-0 [padding:2px_2px_0] text-[12.5px] leading-[18px] [color:var(--primary)] [&_svg]:flex-none [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.3] [&_svg]:[stroke-linejoin:round] [&.none]:[color:var(--text-faint)]" : "topic-group-head flex items-center gap-1.5 min-w-0 [padding:2px_2px_0] text-[12.5px] leading-[18px] [color:var(--primary)] [&_svg]:flex-none [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.3] [&_svg]:[stroke-linejoin:round] [&.none]:[color:var(--text-faint)] none"}>
                      <KindIcon kind="topic" />
                      <span className="topic-group-name font-semibold whitespace-nowrap overflow-hidden text-ellipsis [.topic-group-head.none_&]:font-normal">{g.topic?.title ?? "未归专题"}</span>
                      <span className="topic-group-count flex-none [color:var(--text-faint)] [font-family:var(--font-code)] text-[11.5px] [html_&]:[font-family:var(--font-ui)] [html_&]:tabular-nums">{g.tasks.length}</span>
                      <span className="topic-group-rule [flex:1_1_12px] h-0.25 [background:var(--border)]" />
                      {archivable && (
                        <button type="button" className="bar-btn [.wb-tab-panel_.thread-head.docked_&]:h-7 [.wb-tab-panel_.thread-head.docked_&]:min-w-7 [.wb-tab-panel_.thread-head.docked_&]:[padding:0_5px] [.wb-tab-panel_.thread-head.docked_&_svg]:w-4 [.wb-tab-panel_.thread-head.docked_&_svg]:h-4 flex-none h-7.5 min-w-7.5 [padding:0_7px] box-border inline-flex items-center justify-center gap-1.5 [border:1px_solid_transparent] [border-radius:var(--r-btn)] bg-transparent [color:var(--text-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] cursor-pointer [&_svg]:w-4.25 [&_svg]:h-4.25 [&_svg]:flex-none [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round] [&_svg.filled]:[fill:currentColor] [&_svg.filled]:[stroke:none] enabled:hover:[color:var(--text)] enabled:hover:[border-color:var(--border)] enabled:hover:[background:var(--panel-raised)] focus-visible:[outline:2px_solid_var(--primary)] focus-visible:[outline-offset:1px] disabled:[opacity:0.45] disabled:cursor-default [&:not(amo-x)]:[&.labeled]:[padding:0_10px_0_8px] [&.soft-danger:hover:not(:disabled)]:[background:var(--danger-soft-bg)] [&.soft-danger:hover:not(:disabled)]:[border-color:var(--danger-soft-border)] [&.soft-danger:hover:not(:disabled)]:[color:var(--danger-soft-text)] [&.track.on]:[color:var(--primary)] [&.track.on]:[background:color-mix(in_srgb,var(--primary)_12%,transparent)] [&.track.on:hover:not(:disabled)]:[color:var(--primary)] [&.track.on:hover:not(:disabled)]:[border-color:color-mix(in_srgb,var(--primary)_40%,transparent)] [&.track.on:hover:not(:disabled)]:[background:color-mix(in_srgb,var(--primary)_16%,transparent)] [@media(max-width:_1000px)]:[&_.bar-label]:hidden [@media(max-width:_1000px)]:[&.labeled]:[padding:0_7px] soft-danger group-archive [.topic-group-head_&]:h-5.5 [.topic-group-head_&]:min-w-5.5 [.topic-group-head_&]:[padding:0_4px] [.topic-group-head_&]:invisible [.topic-group-head_&_svg]:w-3.25 [.topic-group-head_&_svg]:h-3.25 [.topic-group:hover_&]:visible [&:not(amo-x)]:focus-visible:visible" aria-label={`归档「${g.topic?.title ?? "未归专题"}」这一组`} title={`归档「${g.topic?.title ?? "未归专题"}」这一组（${g.tasks.length}）：任务和它们的会话一起归档`} onClick={() => archive(g.tasks)} data-testid="archive-done-group">
                          <ArchiveIcon size={13} />
                        </button>
                      )}
                    </div>
                    {g.tasks.map(card)}
                  </div>
                ))
              : cards.map(card)}
            {cards.length === 0 && <div className="empty-col p-3.5 [border:1px_dashed_var(--border)] [border-radius:var(--r-l)] [color:var(--text-faint)] [font-size:var(--fs-cap)] text-center">空</div>}
            {/* Archived tasks leave the board; the last column offers them. */}
            {col === TASK_COLUMNS[TASK_COLUMNS.length - 1] && <ArchivedTasks tasks={tasks} workspaces={workspaces} topics={topics} scope={scope} onOpen={onOpen} />}
          </div>
        );
      })}
    </section>
  );
}

function TaskCard({
  task,
  sessions,
  scope,
  grouped = false,
  workspaces,
  topics,
  onOpen,
  draggable = false,
  onDragStart,
  onDragEnd,
  mail = 0,
  decisions = 0,
  checklist,
  remote = null,
  teamWaiting = [],
}: {
  remote?: RemoteState | null;
  task: Task;
  sessions: Session[];
  scope: Scope;
  /** Under its topic's group head: the card does not name the topic again. */
  grouped?: boolean;
  workspaces: readonly Workspace[];
  topics: readonly Topic[];
  onOpen(t: Task): void;
  draggable?: boolean;
  onDragStart?(): void;
  onDragEnd?(): void;
  mail?: number;
  decisions?: number;
  checklist?: { done: number; total: number };
  /** 会话里用中转 (2026-10-30): 「等 X 回复（中转）· 已等 …」, one per person its sessions wait on. */
  teamWaiting?: string[];
}) {
  const status = taskStatus(sessions);
  const look = status ? SESSION_LOOK[status] : null;
  // 值守 (2026-10-31): items on that open sessions in this task.
  const duty = dutyOfTask(useDuty(), task.id);
  // 远程 (step 2): a copy says where it runs and whether that computer can be reached; a task of this computer says
  // which devices it is granted to.
  const copy: CopyStatus | null = copyStatus(task, remote);
  const off = !!copy && (copy.state === "offline" || copy.state === "revoked");
  const granted = grantsOf(remote, task.id);
  const live = sessions.filter((s) => !s.archivedAt);
  const mains = live.filter((s) => s.kind === "main");
  const branches = live.length - mains.length;

  // 归属行 (2026-10-19): 「专题 › 项目」 above the title, naming only what the scope (or the topic group) does not
  // already say. In 全部任务 a task in no topic says so; a task in the common space names no project.
  const project = scope.kind === "workspace" || copy ? null : (taskProject(task, workspaces)?.name ?? null);
  const showTopic = scope.kind !== "topic" && !grouped;
  const topic = showTopic && task.topicId ? (topics.find((t) => t.id === task.topicId)?.title ?? null) : null;
  const noTopic = showTopic && !topic && scope.kind === "all";
  const meta = [mains.length ? `${mains.length} 个会话` : task.firstMessage ? "还没有会话 · 第一句话已写好" : "还没有会话", branches ? `${branches} 个分支` : "", checklist ? `清单 ${checklist.done}/${checklist.total}` : ""].filter(Boolean).join(" · ");
  // Collaboration hints are counts in the meta line, not a second status: the dot keeps one status per card.
  const asks = [decisions ? `${decisions} 个待决策` : "", mail ? `${mail} 条留言` : ""].filter(Boolean).join(" · ");

  return (
    <button
      type="button"
      className={off ? "card text-left [padding:12px_14px] [border-radius:var(--r-l)] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] cursor-pointer flex flex-col gap-2 [font:inherit] hover:[border-color:var(--border-strong)] [&.remote-off]:[opacity:0.62] [&.remote-off]:[border-style:dashed] [&[draggable='true']]:cursor-grab [&[draggable='true']:active]:[cursor:grabbing] remote-off" : "card text-left [padding:12px_14px] [border-radius:var(--r-l)] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] cursor-pointer flex flex-col gap-2 [font:inherit] hover:[border-color:var(--border-strong)] [&.remote-off]:[opacity:0.62] [&.remote-off]:[border-style:dashed] [&[draggable='true']]:cursor-grab [&[draggable='true']:active]:[cursor:grabbing]"}
      onClick={() => onOpen(task)}
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", task.id);
        onDragStart?.();
      }}
      onDragEnd={onDragEnd}
      data-testid="task-card"
      data-task-id={task.id}
      {...(copy ? { "data-remote": copy.state } : {})}
    >
      {copy && (
        <span className="card-where flex items-center gap-1.25 min-w-0 -mb-0.5 [font-size:var(--fs-cap)] leading-[18px] [&_svg]:flex-none [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.3] [&_svg]:[stroke-linejoin:round] card-remote" data-testid="card-remote" title={`在 ${copy.name}（${task.remote!.account}）上运行：模型调用和命令都在那台电脑上`}>
          <span className="remote-badge flex-none [padding:0_5px] [border-radius:var(--r-btn)] [border:1px_solid_var(--primary)] [color:var(--primary)] font-semibold text-[11px] leading-[16px] [letter-spacing:0.05em] [.card.remote-off_&]:[border-color:var(--text-faint)] [.card.remote-off_&]:[color:var(--text-faint)] [.remote-banner.offline_&]:[border-color:var(--text-faint)] [.remote-banner.offline_&]:[color:var(--text-faint)] [.remote-banner.revoked_&]:[border-color:var(--text-faint)] [.remote-banner.revoked_&]:[color:var(--text-faint)] [.meta-item_&]:mr-1.25 [.remote-banner-head_&]:w-9 [.remote-banner-head_&]:box-border [.remote-banner-head_&]:text-center [.vw-dir_&]:inline-block [.vw-dir_&]:mr-0.5 [.vw-dir_&]:[font-family:var(--font-ui,inherit)]">远程</span>
          <span className="card-remote-where min-w-0 [color:var(--text-dim)] whitespace-nowrap overflow-hidden text-ellipsis">{off ? copy.label : `在 ${copy.name} 上`}</span>
          {/* Its project on that computer (2026-11-09), when that computer says it. */}
          {task.remote?.project !== undefined && (
            <span className="card-remote-project min-w-0 [flex:0_1_auto] [color:var(--text-dim)] whitespace-nowrap overflow-hidden text-ellipsis" title={task.remote.project ? `${copy.name} 上的项目：${task.remote.project}` : `在 ${copy.name} 的公共目录里运行`} data-testid="card-remote-project">
              · {task.remote.project ?? "未指定项目"}
            </span>
          )}
        </span>
      )}
      {(topic || noTopic || project) && !copy && (
        <span className="card-where flex items-center gap-1.25 min-w-0 -mb-0.5 [font-size:var(--fs-cap)] leading-[18px] [&_svg]:flex-none [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.3] [&_svg]:[stroke-linejoin:round]" data-testid="card-where">
          {topic && (
            <span className="card-topic inline-flex items-center gap-1 min-w-0 [flex:0_1_auto] [color:var(--primary)] font-semibold whitespace-nowrap overflow-hidden text-ellipsis [&.none]:[color:var(--text-faint)] [&.none]:font-normal" title={`专题：${topic}`}>
              <KindIcon kind="topic" />
              {topic}
            </span>
          )}
          {noTopic && <span className="card-topic inline-flex items-center gap-1 min-w-0 [flex:0_1_auto] [color:var(--primary)] font-semibold whitespace-nowrap overflow-hidden text-ellipsis [&.none]:[color:var(--text-faint)] [&.none]:font-normal none">未归专题</span>}
          {(topic || noTopic) && project && (
            <span className="card-where-sep flex-none [color:var(--text-faint)] [padding:0_1px]" aria-hidden="true">
              ›
            </span>
          )}
          {project && (
            <span className="card-project inline-flex items-center gap-1 min-w-0 [flex:0_1_auto] [color:var(--text-dim)]" title={`项目：${project}`}>
              <KindIcon kind="workspace" />
              <span className="card-project-name [font-family:var(--font-code)] text-[11.5px] whitespace-nowrap overflow-hidden text-ellipsis [html_&]:[font-family:var(--font-ui)] [html_&]:text-[12px] [html_&]:[color:var(--muted-foreground)]">{project}</span>
            </span>
          )}
        </span>
      )}
      <span className="card-title [font-family:var(--font-display)] font-semibold [font-size:var(--fs-title)] [line-height:1.35] wrap-anywhere">
        {task.lead && (
          <span className="lead-badge" title="主控：协调这个专题（或项目）的任务" data-testid="lead-badge">
            主控
          </span>
        )}
        {duty.length > 0 && (
          <span className="duty-chip flex-none inline-block text-[11px] leading-[16px] [padding:0_5px] [border:1px_solid_currentColor] [border-radius:4px] [color:var(--primary)] whitespace-nowrap font-medium [.card-title_&]:mr-1.5 [.card-title_&]:[vertical-align:1px] [.meta-item_&]:mr-1" title={`值守开着：${duty.map((i) => i.title).join("、")}。到点（检查到有事）会在这个任务里开会话`} data-testid="card-duty">
            值守
          </span>
        )}
        {task.title || "未命名任务"}
      </span>
      <span className="card-status flex items-center gap-2 [font-size:var(--fs-sm)] [color:var(--text-dim)]">
        {look ? (
          <>
            <span className="dot [.wb-statusbar_.usage-toggle_&]:w-1.5 [.wb-statusbar_.usage-toggle_&]:h-1.5 w-1.75 h-1.75 [border-radius:50%] flex-none [.usage-toggle_&]:w-1.75 [.usage-toggle_&]:h-1.75 [.usage-toggle_&]:[background:var(--muted-dot)] [.usage-toggle_&.live]:[background:var(--running)] [.bar-btn.track_&]:[fill:none] [.bar-btn.track.on_&]:[fill:currentColor] [&:not(amo-x)]:[.remote-presence_&]:[background:var(--text-faint)] [&:not(amo-x)]:[.remote-presence-online_&]:[background:var(--running)] [&:not(amo-x):not(amo-x)]:[.remote-presence-lost_&]:[background:var(--attention)]" style={{ background: look.dot }} />
            <span style={{ color: look.text }}>{look.label}</span>
          </>
        ) : (
          <>
            <span className="dot [.wb-statusbar_.usage-toggle_&]:w-1.5 [.wb-statusbar_.usage-toggle_&]:h-1.5 w-1.75 h-1.75 [border-radius:50%] flex-none [.usage-toggle_&]:w-1.75 [.usage-toggle_&]:h-1.75 [.usage-toggle_&]:[background:var(--muted-dot)] [.usage-toggle_&.live]:[background:var(--running)] [.bar-btn.track_&]:[fill:none] [.bar-btn.track.on_&]:[fill:currentColor] [&:not(amo-x)]:[.remote-presence_&]:[background:var(--text-faint)] [&:not(amo-x)]:[.remote-presence-online_&]:[background:var(--running)] [&:not(amo-x):not(amo-x)]:[.remote-presence-lost_&]:[background:var(--attention)]" style={{ background: "var(--muted-dot)" }} />
            <span>未开始</span>
          </>
        )}
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <span>{relativeTime(task.updatedAt)}</span>
      </span>
      <span className="card-meta [font-size:var(--fs-cap)] [color:var(--text-faint)]">{meta}</span>
      {asks && (
        <span className="card-asks text-[12px] [color:var(--attention)]" data-testid="card-asks">
          {asks}
        </span>
      )}
      {teamWaiting.map((w) => (
        <span key={w} className="card-asks text-[12px] [color:var(--attention)] card-team [color:var(--text-dim)]" data-testid="card-team-wait">
          {w}
        </span>
      ))}
      {granted.length > 0 && (
        <span className="card-granted [font-size:var(--fs-cap)] [color:var(--primary)]" data-testid="card-granted" title="这个任务授权给了你的其他设备远程使用（任务页的 ⋯ 或顶栏的「远程」里可以收回）">
          已授权给 {granted.map((g) => g.name).join("、")}
        </span>
      )}
    </button>
  );
}
