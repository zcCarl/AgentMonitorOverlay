import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { projectWorkspaces, taskWhere, wouldCycle, type CanvasDoc, type CanvasEdge, type CanvasItem, type CanvasNode, type Id, type Rect, type Session, type Task, type Topic, type Workspace } from "@amo-studio/protocol";
import { COLUMN_NAMES, SESSION_LOOK, taskSessions, taskStatus } from "../lib/status.js";
import { placeBeside, updateGroup } from "./geometry.js";
import { DeleteButton } from "./DeleteButton.js";

export type CanvasSelection = { kind: "node"; id: Id } | { kind: "group"; id: Id } | null;

export interface DetailProps {
  doc: CanvasDoc;
  selection: NonNullable<CanvasSelection>;
  tasks: readonly Task[];
  /** Every task and topic, for reference cards. */
  allTasks?: readonly Task[];
  topics?: readonly Topic[];
  sessions: readonly Session[];
  workspaces: readonly Workspace[];
  onChange(next: CanvasDoc): void;
  /** A change made on the canvas as it is when it lands (typed text saved late must not undo a move made meanwhile). */
  onEdit(apply: (doc: CanvasDoc) => CanvasDoc): void;
  onClearSelection(): void;
  /** 删除分组…: asks first whether its cards go too (an empty group goes at once). */
  onDeleteGroup(groupId: Id): void;
  onOpenTask(taskId: Id): void;
  /** Write a task's description (the dialog). */
  onDescribe?(taskId: Id): void;
  newId(prefix: string): string;
  /** 详情 of a review item. */
  renderSquad?(node: Extract<CanvasNode, { kind: "squad" }>): ReactNode;
  renderItem?(item: CanvasItem): ReactNode;
}

/** The box's width; less on a narrow canvas. */
const BOX_W = 300;
/** Kept clear of the tool row at the top and the zoom bar at the bottom of the canvas. */
const MARGIN = { side: 10, top: 52, bottom: 56 };

/**
 * 详情框 (2026-10-29, the user: the details in the sidebar were uncomfortable; a box beside the selected card, like a
 * design tool's properties): floats beside the selected card, group or review item and follows it as the canvas pans and
 * zooms. Not modal — no backdrop, the canvas stays live around it. `anchor` is the selection's box in the viewport's
 * pixels, `avoid` the other cards' (of the sides with room, it takes the one covering least of them); `hidden` while a card is being dragged (it comes back when let go). Closed by its ×, Esc or a click on the
 * canvas's empty space (CanvasPage).
 */
export function CanvasDetail({ anchor, avoid, area, hidden, onClose, ...props }: DetailProps & { anchor: Rect | null; avoid: readonly Rect[]; area: { w: number; h: number }; hidden: boolean; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(160);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && el.offsetHeight && el.offsetHeight !== h) setH(el.offsetHeight);
  });
  const w = Math.min(BOX_W, Math.max(200, area.w - 2 * MARGIN.side));
  const place = anchor ? placeBeside(anchor, { w, h }, area, 12, MARGIN, avoid) : null;
  const off = hidden || !place;
  return (
    <div
      ref={box}
      className="canvas-detail [&_.canvas-delete]:justify-center absolute z-6 box-border flex flex-col [padding:12px_14px_14px] overflow-y-auto overflow-x-hidden [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel-float)] [color:var(--text)] [box-shadow:0_10px_28px_var(--shadow)] cursor-default"
      role="region"
      aria-label="详情框"
      data-side={place?.side}
      data-testid="canvas-detail"
      // Kept while out of sight (a field being typed in keeps its text), but takes no clicks.
      style={{ left: place?.x ?? 0, top: place?.y ?? 0, width: w, maxHeight: Math.max(160, area.h - MARGIN.top - MARGIN.bottom), visibility: off ? "hidden" : undefined }}
      aria-hidden={off || undefined}
      // The canvas below must not pan, open its menu or zoom from here.
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <button type="button" className="canvas-detail-x sticky top-0 z-1 self-end flex-none w-6 h-6 [margin:-4px_-6px_-20px_0] p-0 border-0 [border-radius:var(--r-btn)] bg-transparent [color:var(--text-dim)] text-[17px] [line-height:1] cursor-pointer hover:[background:var(--chip)] hover:[color:var(--text)]" aria-label="关闭详情" title="关闭（Esc）" onClick={onClose} data-testid="canvas-detail-close">
        ×
      </button>
      <DetailContent {...props} />
    </div>
  );
}

function DetailContent({ doc, selection, tasks, allTasks = tasks, topics = [], sessions, workspaces, onChange, onEdit, onClearSelection, onDeleteGroup, onOpenTask, onDescribe, newId, renderItem, renderSquad }: DetailProps) {
  if (selection.kind === "group") {
    const group = doc.groups.find((g) => g.id === selection.id);
    if (!group) return null;
    return (
      <div className="side-section flex flex-col gap-2.5 [.canvas-detail_&]:gap-2.25" role="group" aria-label="分组设置">
        <span className="side-heading [font-family:var(--font-display)] font-bold [font-size:var(--fs-title)] wrap-anywhere [.canvas-detail_&]:pr-6.5 [.canvas-detail_&]:text-[15px] [.canvas-detail_&]:[line-height:1.4]">分组</span>
        <label className="stack-field flex flex-col gap-1 text-[11px] [color:var(--text-dim)] [&_select]:[height:var(--ctl-s)] [&_select]:[padding:0_6px] [&_select]:[border-radius:var(--r-btn)] [&_select]:[border:1px_solid_var(--border-strong)] [&_select]:[background:var(--panel)] [&_select]:[color:var(--text)] [&_select]:[font-size:var(--fs-cap)] [.canvas-detail_&_select]:min-w-0 [.duty-form_&_.field]:w-full">
          名称
          <KeptInput
            key={group.id + group.title}
            value={group.title}
            label="分组名称"
            onKeep={(text) => {
              const title = text.trim();
              if (title) onEdit((d) => (d.groups.find((g) => g.id === group.id)?.title === title ? d : updateGroup(d, group.id, { title })));
            }}
          />
        </label>
        <label className="stack-field flex flex-col gap-1 text-[11px] [color:var(--text-dim)] [&_select]:[height:var(--ctl-s)] [&_select]:[padding:0_6px] [&_select]:[border-radius:var(--r-btn)] [&_select]:[border:1px_solid_var(--border-strong)] [&_select]:[background:var(--panel)] [&_select]:[color:var(--text)] [&_select]:[font-size:var(--fs-cap)] [.canvas-detail_&_select]:min-w-0 [.duty-form_&_.field]:w-full">
          绑定项目
          <select value={group.workspaceId ?? ""} onChange={(e) => onChange(updateGroup(doc, group.id, { workspaceId: e.target.value || null }))}>
            <option value="">不绑定</option>
            {projectWorkspaces(workspaces).map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        <span className="side-note text-[12px] [color:var(--text-dim)]">{doc.nodes.filter((n) => n.groupId === group.id).length} 张卡片在组内</span>
        <DeleteButton title="删除分组：可以选卡片留下还是一起删" onClick={() => onDeleteGroup(group.id)} testId="side-delete-group">
          删除分组…
        </DeleteButton>
      </div>
    );
  }

  const node = doc.nodes.find((n) => n.id === selection.id);
  if (!node) return null;

  if (node.kind === "note") {
    return (
      <div className="side-section flex flex-col gap-2.5 [.canvas-detail_&]:gap-2.25" role="group" aria-label="便签">
        <span className="side-heading [font-family:var(--font-display)] font-bold [font-size:var(--fs-title)] wrap-anywhere [.canvas-detail_&]:pr-6.5 [.canvas-detail_&]:text-[15px] [.canvas-detail_&]:[line-height:1.4]">便签</span>
        <KeptInput
          key={node.id}
          multiline
          value={node.text}
          label="便签内容"
          onKeep={(text) =>
            onEdit((d) => (d.nodes.some((n) => n.id === node.id && n.kind === "note" && n.text !== text) ? { ...d, nodes: d.nodes.map((n) => (n.id === node.id ? { ...n, text } : n)) } : d))
          }
        />
        <DeleteButton
          onClick={() => {
            onChange({ ...doc, nodes: doc.nodes.filter((n) => n.id !== node.id) });
            onClearSelection();
          }}
        >
          删除便签
        </DeleteButton>
      </div>
    );
  }

  if (node.kind === "ref") {
    const target = allTasks.find((t) => t.id === node.taskId);
    const refStatus = target && !target.archivedAt ? taskStatus(taskSessions(target, sessions)) : null;
    const refLook = refStatus ? SESSION_LOOK[refStatus] : null;
    return (
      <div className="side-section flex flex-col gap-2.5 [.canvas-detail_&]:gap-2.25" role="group" aria-label="引用卡片">
        <span className="side-heading [font-family:var(--font-display)] font-bold [font-size:var(--fs-title)] wrap-anywhere [.canvas-detail_&]:pr-6.5 [.canvas-detail_&]:text-[15px] [.canvas-detail_&]:[line-height:1.4]">{target ? target.title || "未命名任务" : "任务不存在"}</span>
        {target ? (
          <span className="side-note text-[12px] [color:var(--text-dim)]">
            引用 · {target.archivedAt ? "任务已归档" : <span style={{ color: refLook?.text }}>{refLook?.label ?? "未开始"}</span>} · 专题{" "}
            {topics.find((t) => t.id === target.topicId)?.title ?? "（无）"} · {taskWhere(target, workspaces)}
          </span>
        ) : (
          <span className="side-note text-[12px] [color:var(--text-dim)]">引用的任务已经不在了。</span>
        )}
        <span className="side-note text-[12px] [color:var(--text-dim)]">引用卡片只是指向任务：任务的项目和专题不变，删掉卡片也不影响任务。</span>
        {target && !target.archivedAt && <TaskDescription task={target} onDescribe={onDescribe} />}
        {target && (
          <button type="button" className="btn-ghost small" onClick={() => onOpenTask(target.id)}>
            打开任务
          </button>
        )}
        <DeleteButton
          onClick={() => {
            onChange({ ...doc, nodes: doc.nodes.filter((n) => n.id !== node.id) });
            onClearSelection();
          }}
        >
          删除引用卡片（任务不变）
        </DeleteButton>
      </div>
    );
  }

  if (node.kind === "item") return <>{renderItem?.(node)}</>;

  if (node.kind === "squad") return <>{renderSquad?.(node)}</>;
  const task = tasks.find((t) => t.id === node.taskId);
  const archived = task ? undefined : allTasks.find((t) => t.id === node.taskId && t.archivedAt);
  if (archived) {
    return (
      <div className="side-section flex flex-col gap-2.5 [.canvas-detail_&]:gap-2.25" role="group" aria-label="任务详情">
        <span className="side-heading [font-family:var(--font-display)] font-bold [font-size:var(--fs-title)] wrap-anywhere [.canvas-detail_&]:pr-6.5 [.canvas-detail_&]:text-[15px] [.canvas-detail_&]:[line-height:1.4]">{archived.title || "未命名任务"}</span>
        <span className="side-note text-[12px] [color:var(--text-dim)]">已归档 · 只读 · {taskWhere(archived, workspaces)}</span>
        {archived.description && <p className="side-desc-text m-0 text-[12.5px] [line-height:1.55] whitespace-pre-wrap [color:var(--text)]">{archived.description}</p>}
        <button type="button" className="btn-ghost small" onClick={() => onOpenTask(archived.id)}>
          打开任务（只读）
        </button>
        <DeleteButton
          icon="off"
          title="只拿掉卡片：任务仍是归档状态"
          onClick={() => {
            onChange({ ...doc, nodes: doc.nodes.filter((n) => n.id !== node.id) });
            onClearSelection();
          }}
        >
          从画布上拿掉
        </DeleteButton>
      </div>
    );
  }
  if (!task) return null;
  const status = taskStatus(taskSessions(task, sessions));
  const look = status ? SESSION_LOOK[status] : null;
  const title = (id: Id) => allTasks.find((t) => t.id === id)?.title || "未命名任务";
  const before = doc.edges.filter((e) => e.to === task.id);
  const candidates = tasks.filter((t) => t.id !== task.id && !before.some((e) => e.from === t.id) && !wouldCycle(doc.edges, t.id, task.id));

  return (
    <div className="side-section flex flex-col gap-2.5 [.canvas-detail_&]:gap-2.25" role="group" aria-label="任务详情">
      <span className="side-heading [font-family:var(--font-display)] font-bold [font-size:var(--fs-title)] wrap-anywhere [.canvas-detail_&]:pr-6.5 [.canvas-detail_&]:text-[15px] [.canvas-detail_&]:[line-height:1.4]">{task.title || "未命名任务"}</span>
      <span className="side-note text-[12px] [color:var(--text-dim)]">
        {COLUMN_NAMES[task.column]} · <span style={{ color: look?.text }}>{look?.label ?? "未开始"}</span> ·{" "}
        {taskWhere(task, workspaces)}
      </span>
      <TaskDescription task={task} onDescribe={onDescribe} />
      <button type="button" className="btn-ghost small" onClick={() => onOpenTask(task.id)}>
        打开任务
      </button>
      <DeleteButton
        icon="off"
        title="只拿掉卡片：任务仍在专题里，依赖也保留；在任务页可以再放回来"
        onClick={() => {
          onChange({ ...doc, nodes: doc.nodes.filter((n) => n.id !== node.id) });
          onClearSelection();
        }}
      >
        从画布上拿掉（任务不变）
      </DeleteButton>
      <span className="side-subheading text-[12px] [color:var(--text-dim)] mt-1.5">前置任务</span>
      {before.length === 0 && <span className="side-note text-[12px] [color:var(--text-dim)]">没有前置任务。</span>}
      {before.map((e) => (
        <div key={e.id} className="dep-row flex items-center gap-2 [padding:6px_10px] [border-radius:8px] [background:var(--panel)] [border:1px_solid_var(--border)] text-[13px] [&_.name]:flex-1 [&_.name]:min-w-0 [&_.name]:whitespace-nowrap [&_.name]:overflow-hidden [&_.name]:text-ellipsis" data-testid="dependency">
          <span className="name">{title(e.from)}</span>
          <button type="button" className="link-btn" aria-label={`移除前置任务 ${title(e.from)}`} onClick={() => onChange({ ...doc, edges: doc.edges.filter((x) => x.id !== e.id) })}>
            移除
          </button>
        </div>
      ))}
      <AddDependency
        candidates={candidates}
        onAdd={(from) => {
          const edge: CanvasEdge = { id: newId("e"), kind: "depends", from, to: task.id };
          onChange({ ...doc, edges: [...doc.edges, edge] });
        }}
      />
    </div>
  );
}

/** The task's description, and the way to write it. */
function TaskDescription({ task, onDescribe }: { task: Task; onDescribe?: ((taskId: Id) => void) | undefined }) {
  return (
    <div className="side-desc flex flex-col items-start gap-1" data-testid="side-description">
      {task.description ? <p className="side-desc-text m-0 text-[12.5px] [line-height:1.55] whitespace-pre-wrap [color:var(--text)]">{task.description}</p> : <span className="side-note text-[12px] [color:var(--text-dim)]">还没有说明。</span>}
      {onDescribe && (
        <button type="button" className="link-btn" onClick={() => onDescribe(task.id)}>
          {task.description ? "编辑说明" : "添加说明"}
        </button>
      )}
    </div>
  );
}

function AddDependency({ candidates, onAdd }: { candidates: readonly Task[]; onAdd(taskId: Id): void }) {
  const [value, setValue] = useState("");
  if (!candidates.length) return <span className="side-note text-[12px] [color:var(--text-dim)]">没有可以设为前置的任务（会成环的已排除）。</span>;
  return (
    <div className="dep-add flex gap-1.5 [&_select]:flex-1 [&_select]:min-w-0 [&_select]:h-7 [&_select]:[border-radius:6px] [&_select]:[border:1px_solid_var(--border)] [&_select]:[background:var(--bg)] [&_select]:[color:var(--text)] [&_select]:text-[12.5px]">
      <select value={value} onChange={(e) => setValue(e.target.value)} aria-label="添加前置任务">
        <option value="">选择前置任务…</option>
        {candidates.map((t) => (
          <option key={t.id} value={t.id}>
            {t.title || "未命名任务"}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="btn-ghost small"
        disabled={!value}
        onClick={() => {
          onAdd(value);
          setValue("");
        }}
      >
        添加
      </button>
    </div>
  );
}

/**
 * A field whose text is kept as it is typed (2026-10-15: a note typed in the sidebar was lost when the next click on the
 * canvas swapped the sidebar before the field lost focus): a note while typing pauses, and on blur or when the field
 * goes away; a single line (a group's name) on blur, Enter, or going away. Esc in the 详情框 leaves the field (kept, as a
 * click elsewhere would) before a second Esc closes the box.
 */
function KeptInput({ value, label, multiline, onKeep }: { value: string; label: string; multiline?: boolean; onKeep(text: string): void }) {
  const pending = useRef<string | null>(null);
  const timer = useRef(0);
  const keep = useRef(onKeep);
  keep.current = onKeep;
  const flush = () => {
    window.clearTimeout(timer.current);
    const text = pending.current;
    pending.current = null;
    if (text !== null && text !== value) keep.current(text);
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => flushRef.current(), []);
  const change = (text: string) => {
    pending.current = text;
    window.clearTimeout(timer.current);
    if (multiline) timer.current = window.setTimeout(() => flushRef.current(), 500);
  };
  return multiline ? (
    <textarea className="side-textarea [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] text-[13px] [resize:vertical]" aria-label={label} defaultValue={value} rows={6} onChange={(e) => change(e.target.value)} onBlur={flush} />
  ) : (
    <input className="field" aria-label={label} defaultValue={value} onChange={(e) => change(e.target.value)} onBlur={flush} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
  );
}
