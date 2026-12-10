import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { taskWhere, type CanvasNode, type Session, type SquadView, type Task, type Topic, type Workspace } from "@amo-studio/protocol";
import { relativeTime, SESSION_LOOK, taskSessions, taskStatus } from "../lib/status.js";

// The canvas's cards (stage 16 split out of CanvasPage.tsx): a task of the topic, a reference to another topic's task,
// and a note. A task's description shows on its card (two lines); a colour mark is its outline (data-color).

export const CARD_W = 220;
export const CARD_H = 66;
/** A card with a description: two more lines. */
export const CARD_H_DESC = 102;
export const NOTE_W = 180;
export const NOTE_H = 90;

/** How tall a task's card is (edges and placement go by it). */
export const cardHeight = (task: Task | undefined) => (task?.description ? CARD_H_DESC : CARD_H);

/**
 * The smallest a card may be dragged to (2026-10-29): a task or reference card keeps its title and status line (the
 * description gives way first), a note at least two lines.
 */
export const CARD_MIN = { w: 140, h: CARD_H };
export const NOTE_MIN = { w: 120, h: 56 };
/** A description line on a task or reference card; the card's first CARD_H are its title and status line. */
const DESC_LINE = 17;
/** A note's line when it has a size (its text is cut to the lines that fit, with an ellipsis). */
const NOTE_LINE = 18;

/** How many description lines fit a card dragged to `h` (2 at the card's own size); 0 hides the description. */
export const descLines = (h: number) => Math.max(0, Math.floor((h - CARD_H) / DESC_LINE));

interface CardEvents {
  selected: boolean;
  /** 画布审阅: the card has an open question or remark on it (highlighted). */
  flag?: "question" | "note";
  /** 连线's four side handles (2026-10-19). */
  handles?: ReactNode;
  onMouseDown(e: ReactMouseEvent): void;
  onContextMenu(e: ReactMouseEvent): void;
}

export function TaskCard({ node, task, sessions, workspaces, selected, flag, linking, handles, onOpen, onMouseDown, onContextMenu }: CardEvents & { node: CanvasNode; task: Task; sessions: readonly Session[]; workspaces: readonly Workspace[]; linking: boolean; onOpen(): void }) {
  const own = taskSessions(task, sessions);
  const status = taskStatus(own);
  const look = status ? SESSION_LOOK[status] : null;
  const live = own.filter((s) => !s.archivedAt).length;
  const where = taskWhere(task, workspaces);
  // An archived task keeps its card (2026-10-22): greyed, marked 已归档, so its links and dependencies still make sense.
  const archived = !!task.archivedAt;
  const size = node.size ?? { w: CARD_W, h: cardHeight(task) };
  const lines = node.size ? descLines(size.h) : 2;
  return (
    <div
      className={`canvas-card absolute box-border [padding:10px_12px] [border-radius:var(--r-l)] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] flex flex-col gap-1.5 cursor-pointer select-none [box-shadow:0_1px_0_var(--shadow-soft)] hover:[border-color:var(--border-strong)] [&.selected]:[border-color:var(--primary)] [&.selected]:[box-shadow:0_0_0_1px_var(--primary),0_4px_14px_var(--shadow-soft)] [&.is-archived]:[background:var(--chip)] [&.is-archived]:[border-style:dashed] [&:not(amo-x)]:[&.is-archived]:[border-color:var(--border-strong)] [&:not(amo-x)]:[&.is-archived]:[box-shadow:none] data-[color=red]:[--mark:var(--mark-red)] data-[color=yellow]:[--mark:var(--mark-yellow)] data-[color=green]:[--mark:var(--mark-green)] data-[color=blue]:[--mark:var(--mark-blue)] [&:not(amo-x):not(amo-x)]:data-[color]:[border-color:var(--mark)] [&:not(amo-x):not(amo-x)]:data-[color]:[box-shadow:0_0_0_2px_var(--mark),0_4px_14px_var(--shadow-soft)] [&[data-color].selected]:[box-shadow:0_0_0_2px_var(--mark),0_0_0_4px_var(--primary)] [.canvas-viewport[data-linking]_&]:[cursor:crosshair] [&.link-target:hover]:[border-color:var(--primary)] [&:not(amo-x)]:[&.link-target:hover]:[box-shadow:0_0_0_2px_var(--primary)] [.canvas-viewport[data-connecting]_&]:[cursor:crosshair] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=question]:[border-color:var(--attention)] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=question]:[box-shadow:0_0_0_2px_var(--attention),0_4px_14px_var(--shadow-soft)] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=note]:[border-color:var(--primary)] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=note]:[box-shadow:0_0_0_1px_var(--primary),0_4px_14px_var(--shadow-soft)]${archived ? " is-archived" : ""}${selected ? " selected" : ""}${linking ? " link-target" : ""}`}
      style={{ left: node.pos.x, top: node.pos.y, width: size.w, height: size.h }}
      role="button"
      tabIndex={0}
      aria-label={task.title || "未命名任务"}
      data-testid="canvas-card"
      data-node-id={node.id}
      data-group-id={node.groupId ?? ""}
      data-color={node.color}
      data-callout={flag}
      onMouseDown={onMouseDown}
      onContextMenu={onContextMenu}
      onDoubleClick={onOpen}
      onKeyDown={(e) => e.key === "Enter" && onOpen()}
    >
      <span className="canvas-card-title [font-family:var(--font-display)] font-semibold whitespace-nowrap overflow-hidden text-ellipsis [.canvas-card.is-archived_&]:[color:var(--text-dim)] [.canvas-ref.gone_&]:[color:var(--text-dim)] flex-none min-w-0">
        {archived && (
          <span className="archived-mark inline-block mr-1.5 [padding:0_5px] [border-radius:var(--r-btn)] [background:var(--text-faint)] [color:var(--panel)] [font-family:var(--font-ui)] font-semibold text-[11px] leading-[17px] [vertical-align:2px]" title="任务已归档：打开只能查看，在任务页「恢复任务」可放回看板" data-testid="canvas-card-archived">
            已归档
          </span>
        )}
        {task.lead && !archived && (
          <span className="lead-badge" title="主控：协调这个专题的任务" data-testid="lead-badge">
            主控
          </span>
        )}
        {task.title || "未命名任务"}
      </span>
      <span className="canvas-card-meta flex items-center gap-1.5 text-[12px] [color:var(--text-dim)] whitespace-nowrap overflow-hidden flex-none min-w-0 [&_>_span]:flex-none [&_>_span:last-child]:[flex:0_1_auto] [&_>_span:last-child]:min-w-0 [&_>_span:last-child]:overflow-hidden [&_>_span:last-child]:text-ellipsis">
        {archived ? (
          <span>{[where, task.archivedAt ? `${relativeTime(task.archivedAt)}归档` : ""].filter(Boolean).join(" · ")}</span>
        ) : (
          <>
            <span className="dot [.wb-statusbar_.usage-toggle_&]:w-1.5 [.wb-statusbar_.usage-toggle_&]:h-1.5 w-1.75 h-1.75 [border-radius:50%] flex-none [.usage-toggle_&]:w-1.75 [.usage-toggle_&]:h-1.75 [.usage-toggle_&]:[background:var(--muted-dot)] [.usage-toggle_&.live]:[background:var(--running)] [.bar-btn.track_&]:[fill:none] [.bar-btn.track.on_&]:[fill:currentColor] [&:not(amo-x)]:[.remote-presence_&]:[background:var(--text-faint)] [&:not(amo-x)]:[.remote-presence-online_&]:[background:var(--running)] [&:not(amo-x):not(amo-x)]:[.remote-presence-lost_&]:[background:var(--attention)]" style={{ background: look?.dot ?? "var(--muted-dot)" }} />
            <span style={{ color: look?.text ?? "var(--text-dim)" }}>{look?.label ?? "未开始"}</span>
            <span>· {[where, live ? `${live} 个会话` : ""].filter(Boolean).join(" · ")}</span>
          </>
        )}
      </span>
      {task.description && lines > 0 && (
        <span className="canvas-card-desc [.canvas-card.is-archived_&]:[opacity:0.8] text-[12px] leading-[17px] [color:var(--text-dim)] [white-space:pre-line] overflow-hidden [display:-webkit-box] [-webkit-line-clamp:2] [-webkit-box-orient:vertical] flex-none min-w-0 wrap-anywhere" title={task.description} style={lines !== 2 ? { WebkitLineClamp: lines } : undefined} data-testid="canvas-card-desc">
          {task.description}
        </span>
      )}
      {handles}
    </div>
  );
}

export function RefCard({ node, target, topics, sessions, workspaces, selected, flag, handles, onOpen, onMouseDown, onContextMenu }: CardEvents & { node: CanvasNode; target: Task | undefined; topics: readonly Topic[]; sessions: readonly Session[]; workspaces: readonly Workspace[]; onOpen(): void }) {
  const gone = !target ? "任务不存在" : target.archivedAt ? "任务已归档" : "";
  const refStatus = target && !gone ? taskStatus(taskSessions(target, sessions)) : null;
  const refLook = refStatus ? SESSION_LOOK[refStatus] : null;
  const home = target ? `${topics.find((t) => t.id === target.topicId)?.title ?? "不在专题里"} / ${taskWhere(target, workspaces)}` : "";
  const described = !gone && target?.description;
  const size = node.size ?? { w: CARD_W, h: described ? CARD_H_DESC : CARD_H };
  const lines = node.size ? descLines(size.h) : 2;
  return (
    <div
      className={`canvas-card absolute box-border [padding:10px_12px] [border-radius:var(--r-l)] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] flex flex-col gap-1.5 cursor-pointer select-none [box-shadow:0_1px_0_var(--shadow-soft)] hover:[border-color:var(--border-strong)] [&.selected]:[border-color:var(--primary)] [&.selected]:[box-shadow:0_0_0_1px_var(--primary),0_4px_14px_var(--shadow-soft)] [&.is-archived]:[background:var(--chip)] [&.is-archived]:[border-style:dashed] [&:not(amo-x)]:[&.is-archived]:[border-color:var(--border-strong)] [&:not(amo-x)]:[&.is-archived]:[box-shadow:none] data-[color=red]:[--mark:var(--mark-red)] data-[color=yellow]:[--mark:var(--mark-yellow)] data-[color=green]:[--mark:var(--mark-green)] data-[color=blue]:[--mark:var(--mark-blue)] [&:not(amo-x):not(amo-x)]:data-[color]:[border-color:var(--mark)] [&:not(amo-x):not(amo-x)]:data-[color]:[box-shadow:0_0_0_2px_var(--mark),0_4px_14px_var(--shadow-soft)] [&[data-color].selected]:[box-shadow:0_0_0_2px_var(--mark),0_0_0_4px_var(--primary)] [.canvas-viewport[data-linking]_&]:[cursor:crosshair] [&.link-target:hover]:[border-color:var(--primary)] [&:not(amo-x)]:[&.link-target:hover]:[box-shadow:0_0_0_2px_var(--primary)] [.canvas-viewport[data-connecting]_&]:[cursor:crosshair] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=question]:[border-color:var(--attention)] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=question]:[box-shadow:0_0_0_2px_var(--attention),0_4px_14px_var(--shadow-soft)] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=note]:[border-color:var(--primary)] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=note]:[box-shadow:0_0_0_1px_var(--primary),0_4px_14px_var(--shadow-soft)] canvas-ref [&:not(amo-x)]:[border-style:dashed] [&:not(amo-x)]:[border-color:var(--border-strong)] [box-shadow:none] [&.gone]:[opacity:0.6]${gone ? " gone" : ""}${selected ? " selected" : ""}`}
      style={{ left: node.pos.x, top: node.pos.y, width: size.w, height: size.h }}
      role="button"
      tabIndex={0}
      aria-label={`引用 ${target?.title || "未命名任务"}`}
      title={gone ? "引用的任务已不在了；删掉这张卡片即可" : "引用卡片：任务属于别的专题，删掉卡片不影响任务"}
      data-testid="canvas-ref"
      data-node-id={node.id}
      data-group-id={node.groupId ?? ""}
      data-color={node.color}
      data-callout={flag}
      onMouseDown={onMouseDown}
      onContextMenu={onContextMenu}
      onDoubleClick={onOpen}
      onKeyDown={(e) => e.key === "Enter" && onOpen()}
    >
      <span className="canvas-card-title [font-family:var(--font-display)] font-semibold whitespace-nowrap overflow-hidden text-ellipsis [.canvas-card.is-archived_&]:[color:var(--text-dim)] [.canvas-ref.gone_&]:[color:var(--text-dim)] flex-none min-w-0">
        <span className="ref-mark inline-block mr-1.5 [padding:0_5px] [border-radius:var(--r-btn)] [border:1px_solid_var(--border-strong)] [font-family:var(--font-ui)] font-medium text-[11px] leading-[16px] [color:var(--text-dim)] [vertical-align:1px]">引用</span>
        {gone && target ? `${gone} · ${target.title || "未命名任务"}` : gone || target?.title || "未命名任务"}
      </span>
      <span className="canvas-card-meta flex items-center gap-1.5 text-[12px] [color:var(--text-dim)] whitespace-nowrap overflow-hidden flex-none min-w-0 [&_>_span]:flex-none [&_>_span:last-child]:[flex:0_1_auto] [&_>_span:last-child]:min-w-0 [&_>_span:last-child]:overflow-hidden [&_>_span:last-child]:text-ellipsis">
        {!gone && <span className="dot [.wb-statusbar_.usage-toggle_&]:w-1.5 [.wb-statusbar_.usage-toggle_&]:h-1.5 w-1.75 h-1.75 [border-radius:50%] flex-none [.usage-toggle_&]:w-1.75 [.usage-toggle_&]:h-1.75 [.usage-toggle_&]:[background:var(--muted-dot)] [.usage-toggle_&.live]:[background:var(--running)] [.bar-btn.track_&]:[fill:none] [.bar-btn.track.on_&]:[fill:currentColor] [&:not(amo-x)]:[.remote-presence_&]:[background:var(--text-faint)] [&:not(amo-x)]:[.remote-presence-online_&]:[background:var(--running)] [&:not(amo-x):not(amo-x)]:[.remote-presence-lost_&]:[background:var(--attention)]" style={{ background: refLook?.dot ?? "var(--muted-dot)" }} />}
        {!gone && <span style={{ color: refLook?.text ?? "var(--text-dim)" }}>{refLook?.label ?? "未开始"}</span>}
        <span className="ref-home overflow-hidden text-ellipsis">{gone ? "可以删掉这张卡片" : `· ${home}`}</span>
      </span>
      {described && lines > 0 && (
        <span className="canvas-card-desc [.canvas-card.is-archived_&]:[opacity:0.8] text-[12px] leading-[17px] [color:var(--text-dim)] [white-space:pre-line] overflow-hidden [display:-webkit-box] [-webkit-line-clamp:2] [-webkit-box-orient:vertical] flex-none min-w-0 wrap-anywhere" title={target.description} style={lines !== 2 ? { WebkitLineClamp: lines } : undefined}>
          {target.description}
        </span>
      )}
      {handles}
    </div>
  );
}

export function SquadCard({ node, squad, name, sessions, selected, flag, handles, onOpen, onMouseDown, onContextMenu }: CardEvents & { node: Extract<CanvasNode, { kind: "squad" }>; squad: SquadView | undefined; name: string | undefined; sessions: readonly Session[]; onOpen(): void }) {
  const lead = squad ? sessions.find((s) => s.id === squad.lead.sessionId) : undefined;
  const look = lead && !lead.archivedAt ? SESSION_LOOK[lead.status] : null;
  const title = squad?.name ?? name ?? "小队";
  const size = node.size ?? { w: CARD_W, h: CARD_H };
  return (
    <div
      className={`canvas-card canvas-squad absolute flex flex-col gap-2 rounded-lg border border-border bg-card px-3 py-2 text-card-foreground shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring [&.selected]:border-ring [&.gone]:opacity-65${squad ? "" : " gone"}${selected ? " selected" : ""}`}
      style={{ left: node.pos.x, top: node.pos.y, width: size.w, height: size.h }}
      role="button"
      tabIndex={0}
      aria-label={`小队 ${title}`}
      title={squad ? "小队：双击打开小队页。它的领队和队员能读这个专题，但不是专题的主控" : "小队已归档：恢复后照常显示；要拿掉卡片，在小队页移出专题"}
      data-testid="canvas-squad"
      data-node-id={node.id}
      data-squad={node.squadId}
      data-group-id={node.groupId ?? ""}
      data-color={node.color}
      data-callout={flag}
      onMouseDown={onMouseDown}
      onContextMenu={onContextMenu}
      onDoubleClick={onOpen}
      onKeyDown={(e) => e.key === "Enter" && onOpen()}
    >
      <span className="canvas-card-title flex min-w-0 items-center gap-2 overflow-hidden text-ellipsis whitespace-nowrap font-semibold">
        <span className="ref-mark squad-mark shrink-0 rounded-sm bg-muted px-1.5 text-xs text-muted-foreground">小队</span>
        {title}
      </span>
      <span className="canvas-card-meta flex items-center gap-1.5 text-xs text-muted-foreground">
        {squad ? (
          <>
            <span className="dot" style={{ background: look?.dot ?? "var(--muted-dot)" }} />
            <span style={{ color: look?.text ?? "var(--text-dim)" }} data-testid="canvas-squad-lead">
              领队 · {look ? look.label : "会话已归档"}
            </span>
            <span className="ref-home" data-testid="canvas-squad-members">
              · {squad.members ? `${squad.members} 个队员` : "还没有队员"}
            </span>
          </>
        ) : (
          <span className="ref-home">已归档</span>
        )}
      </span>
      {handles}
    </div>
  );
}

export function NoteCard({ node, selected, flag, handles, onMouseDown, onContextMenu, onEdit }: CardEvents & { node: Extract<CanvasNode, { kind: "note" }>; onEdit(): void }) {
  // Its own size grows with the text; dragged to a size (2026-10-29), the text is cut to the lines that fit.
  const size = node.size;
  const lines = size ? Math.max(1, Math.floor((size.h - 20) / NOTE_LINE)) : null;
  return (
    <div
      className={`canvas-note absolute box-border [padding:10px_12px] [border-radius:8px] [border:1px_solid_var(--attention-border)] [background:var(--attention-bg)] [color:var(--note-text)] text-[12.5px] whitespace-pre-wrap cursor-pointer select-none [box-shadow:0_4px_14px_var(--shadow-soft)] [&.selected]:[border-color:var(--attention)] data-[color=red]:[--mark:var(--mark-red)] data-[color=yellow]:[--mark:var(--mark-yellow)] data-[color=green]:[--mark:var(--mark-green)] data-[color=blue]:[--mark:var(--mark-blue)] [&:not(amo-x)]:data-[color]:[border-color:var(--mark)] data-[color]:[box-shadow:0_0_0_2px_var(--mark),0_4px_14px_var(--shadow-soft)] [&[data-color].selected]:[box-shadow:0_0_0_2px_var(--mark),0_0_0_4px_var(--primary)] [.canvas-viewport[data-connecting]_&]:[cursor:crosshair] [&:not(amo-x):not(amo-x)]:data-[callout=question]:[border-color:var(--attention)] [&:not(amo-x)]:data-[callout=question]:[box-shadow:0_0_0_2px_var(--attention),0_4px_14px_var(--shadow-soft)] [&:not(amo-x):not(amo-x)]:data-[callout=note]:[border-color:var(--primary)] [&:not(amo-x)]:data-[callout=note]:[box-shadow:0_0_0_1px_var(--primary),0_4px_14px_var(--shadow-soft)] [&.is-sized]:flex [&.is-sized]:flex-col${size ? " is-sized" : ""}${selected ? " selected" : ""}`}
      style={size ? { left: node.pos.x, top: node.pos.y, width: size.w, height: size.h } : { left: node.pos.x, top: node.pos.y, width: NOTE_W, minHeight: NOTE_H }}
      data-testid="canvas-note"
      data-node-id={node.id}
      data-group-id={node.groupId ?? ""}
      data-color={node.color}
      data-callout={flag}
      onMouseDown={onMouseDown}
      onContextMenu={onContextMenu}
      onDoubleClick={onEdit}
    >
      {lines ? (
        <span className="canvas-note-text [display:-webkit-box] [-webkit-box-orient:vertical] overflow-hidden leading-[18px] wrap-anywhere" style={{ WebkitLineClamp: lines }} title={node.text || undefined}>
          {node.text || <span className="dim">空便签，双击或在侧栏编辑</span>}
        </span>
      ) : (
        node.text || <span className="dim">空便签，双击或在侧栏编辑</span>
      )}
      {handles}
    </div>
  );
}
