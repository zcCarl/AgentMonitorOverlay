import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isCommon, TASK_COLUMNS, type Task, type TaskColumn, type Topic, type Workspace } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { COLUMN_NAMES } from "../lib/status.js";
import { CopyId } from "../lib/CopyId.js";
import { ContextMenu } from "../lib/ContextMenu.js";
import { dutyOfTask, openDuty, useDuty } from "../duty/duty.js";

// The task page's head (2026-10-14, 方案 A): the title, and under it one quiet line of what the task is — status,
// project, branch, topic — each a word that opens its own small picker. No boxes until hovered.

/** The status colours of the line under the title (the board's columns). */
export const STATUS_DOT: Record<TaskColumn, string> = { todo: "var(--muted-dot)", doing: "var(--running)", review: "var(--attention)", done: "var(--text-dim)" };

/** The current branch of a git project, asked again when the window comes back (it changes outside Studio). */
export function useGitBranch(link: HostLink, workspaceId: string | null | undefined): { repo: boolean; branch: string | null } {
  const [state, setState] = useState<{ repo: boolean; branch: string | null }>({ repo: false, branch: null });
  useEffect(() => {
    setState({ repo: false, branch: null });
    if (!workspaceId || !link.url) return;
    let live = true;
    const load = () =>
      void call(link, "GET /api/workspaces/:id/git/status", { id: workspaceId })
        .then((s) => live && setState({ repo: s.repo, branch: s.repo ? (s.branch ?? (s.head ? `${s.head.slice(0, 7)}（分离）` : null)) : null }))
        .catch(() => undefined);
    load();
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.removeEventListener("focus", load);
    };
  }, [link, workspaceId]);
  return state;
}

/** Where a popover opens: under the element that opened it. */
export type Anchor = { x: number; y: number };
export const below = (el: HTMLElement): Anchor => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.bottom + 4 };
};

/** A small menu under its button (⋯ menus of the task and the session); closed as every menu is (lib/ContextMenu.tsx). */
export function PopMenu({ at, label, onClose, children, testId }: { at: Anchor; label: string; onClose(): void; children: ReactNode; testId?: string }) {
  return (
    <ContextMenu at={at} label={label} onClose={onClose} {...(testId ? { testId } : {})}>
      {children}
    </ContextMenu>
  );
}

/** 改状态: the four columns, also by 1–4 while open. */
export function StatusMenu({ at, value, onPick, onClose }: { at: Anchor; value: TaskColumn; onPick(c: TaskColumn): void; onClose(): void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const i = Number(e.key) - 1;
      if (i >= 0 && i < TASK_COLUMNS.length) {
        e.preventDefault();
        onPick(TASK_COLUMNS[i]!);
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onPick, onClose]);
  return (
    <ContextMenu at={at} label="任务状态" onClose={onClose} className="status-menu" testId="status-menu">
      {TASK_COLUMNS.map((c, i) => (
        <button
          key={c}
          type="button"
          role="menuitemradio"
          aria-checked={c === value}
          autoFocus={c === value}
          onClick={() => {
            onPick(c);
            onClose();
          }}
          data-testid={`status-${c}`}
        >
          <span className="meta-dot [.thread-task-state_&]:w-1.75 [.thread-task-state_&]:h-1.75 [.thread-task-state_&]:[border-radius:50%] w-1.75 h-1.75 [border-radius:50%] flex-none" style={{ background: STATUS_DOT[c] }} />
          {COLUMN_NAMES[c]}
          <kbd>{i + 1}</kbd>
        </button>
      ))}
    </ContextMenu>
  );
}

/** 换专题: a search box over the topics (as 找文件); 「—」 takes the task out; a name that matches none makes a topic. */
export function TopicPicker({ topics, tasks, current, onPick, onCreate, onClose }: { topics: readonly Topic[]; tasks: readonly Task[]; current: string | null; onPick(id: string | null): void; onCreate(title: string): void; onClose(): void }) {
  const [query, setQuery] = useState("");
  const [hl, setHl] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();
  type Row = { kind: "none" } | { kind: "topic"; topic: Topic } | { kind: "new"; title: string };
  const rows = useMemo<Row[]>(() => {
    const live = topics.filter((t) => !t.archivedAt && (!q || t.title.toLowerCase().includes(q)));
    const out: Row[] = [];
    if (!q) out.push({ kind: "none" });
    out.push(...live.map((topic) => ({ kind: "topic" as const, topic })));
    if (q && !topics.some((t) => !t.archivedAt && t.title.toLowerCase() === q)) out.push({ kind: "new", title: query.trim() });
    return out;
  }, [topics, q, query]);
  useEffect(() => setHl(0), [q]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${hl}"]`)?.scrollIntoView({ block: "nearest" });
  }, [hl]);
  const choose = (r: Row | undefined) => {
    if (!r) return;
    if (r.kind === "none") onPick(null);
    else if (r.kind === "topic") onPick(r.topic.id);
    else onCreate(r.title);
    onClose();
  };
  const count = (id: string) => tasks.filter((t) => t.topicId === id && !t.archivedAt).length;
  return (
    <div className="file-picker-scrim fixed inset-0 z-60 flex items-start justify-center pt-22 [background:rgba(239,237,232,0.66)] [:root[data-theme='dark']_&]:[background:rgba(0,0,0,0.45)]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="file-picker [&.topic-picker]:[width:min(480px,calc(100vw_-_32px))] [width:min(760px,calc(100vw_-_40px))] flex flex-col overflow-hidden [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel)] [box-shadow:0_14px_36px_var(--shadow)] topic-picker" role="dialog" aria-label="选择专题" data-testid="topic-picker">
        <input
          className="file-picker-input [height:var(--ctl-l)] m-2.5 [padding:0_var(--ctl-px)] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--bg-header)] [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-body)] outline-none focus:[border-color:var(--border-strong)]"
          autoFocus
          value={query}
          placeholder="搜索专题，或输入新专题的名字"
          aria-label="搜索专题"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (rows.length) setHl((h) => (h + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
            } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              choose(rows[hl]);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
        />
        <div className="file-picker-list [.choice-picker_&_button]:[padding:6px_8px] [.choice-picker_&_button]:[font-size:var(--fs-sm)] [.commit-picker_&_button]:gap-2.5 [.commit-picker_&_button.current]:[background:color-mix(in_srgb,var(--attention)_12%,transparent)] [.commit-picker_&_button.current]:[box-shadow:inset_3px_0_0_var(--attention)] [.commit-picker_&_button.current.hl]:[background:color-mix(in_srgb,var(--attention)_20%,transparent)] [max-height:min(56vh,480px)] overflow-y-auto [padding:0_6px_6px] [&_button]:w-full [&_button]:flex [&_button]:items-center [&_button]:gap-3 [&_button]:[padding:5px_8px] [&_button]:border-0 [&_button]:[border-radius:var(--r-s)] [&_button]:bg-transparent [&_button]:[color:var(--text)] [&_button]:text-left [&_button]:cursor-pointer [&_button.hl]:[background:var(--selected)]" role="listbox" aria-label="专题" ref={list}>
          {rows.map((r, i) => (
            <button
              key={r.kind === "topic" ? r.topic.id : r.kind}
              type="button"
              role="option"
              data-index={i}
              aria-selected={i === hl}
              className={i === hl ? "hl" : undefined}
              onMouseMove={() => setHl(i)}
              onClick={() => choose(r)}
              data-testid="topic-option"
            >
              {r.kind === "none" && (
                <>
                  <span className="topic-mark [.topic-picker_&]:w-4 [.topic-picker_&]:flex-none [.topic-picker_&]:text-center [.topic-picker_&]:[color:var(--primary)] [.topic-picker_&.dim]:[color:var(--text-dim)] dim">—</span>
                  <span className="topic-name [.topic-picker_&]:flex-1 [.topic-picker_&]:min-w-0 [.topic-picker_&]:overflow-hidden [.topic-picker_&]:text-ellipsis [.topic-picker_&]:whitespace-nowrap [.topic-picker_&]:text-left">不放进专题</span>
                  {current === null && <span className="file-row-meta flex-none w-16 text-right [color:var(--text-faint)] text-[11.5px] tabular-nums [&.when]:w-18">当前</span>}
                </>
              )}
              {r.kind === "topic" && (
                <>
                  <span className="topic-mark [.topic-picker_&]:w-4 [.topic-picker_&]:flex-none [.topic-picker_&]:text-center [.topic-picker_&]:[color:var(--primary)] [.topic-picker_&.dim]:[color:var(--text-dim)]">#</span>
                  <span className="topic-name [.topic-picker_&]:flex-1 [.topic-picker_&]:min-w-0 [.topic-picker_&]:overflow-hidden [.topic-picker_&]:text-ellipsis [.topic-picker_&]:whitespace-nowrap [.topic-picker_&]:text-left">{r.topic.title}</span>
                  <span className="file-row-meta flex-none w-16 text-right [color:var(--text-faint)] text-[11.5px] tabular-nums [&.when]:w-18">{r.topic.id === current ? "当前" : `${count(r.topic.id)} 个任务`}</span>
                </>
              )}
              {r.kind === "new" && (
                <>
                  <span className="topic-mark [.topic-picker_&]:w-4 [.topic-picker_&]:flex-none [.topic-picker_&]:text-center [.topic-picker_&]:[color:var(--primary)] [.topic-picker_&.dim]:[color:var(--text-dim)]">+</span>
                  <span className="topic-name [.topic-picker_&]:flex-1 [.topic-picker_&]:min-w-0 [.topic-picker_&]:overflow-hidden [.topic-picker_&]:text-ellipsis [.topic-picker_&]:whitespace-nowrap [.topic-picker_&]:text-left">新建专题「{r.title}」并放进去</span>
                </>
              )}
            </button>
          ))}
        </div>
        <div className="file-picker-foot flex gap-3.5 [padding:7px_14px] [border-top:1px_solid_var(--divider)] [color:var(--text-faint)] text-[11.5px] items-center">
          <span>↑↓ 选择 · 回车确定 · Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}

const Icon = {
  folder: (
    <svg className="meta-icon w-3.5 h-3.5 flex-none [fill:none] [stroke:currentColor] [stroke-width:1.4] [stroke-linecap:round] [stroke-linejoin:round]" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2 4.5h4l1.5 1.5H14v6.5H2z" />
    </svg>
  ),
  branch: (
    <svg className="meta-icon w-3.5 h-3.5 flex-none [fill:none] [stroke:currentColor] [stroke-width:1.4] [stroke-linecap:round] [stroke-linejoin:round]" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="5" cy="4" r="1.6" />
      <circle cx="5" cy="12" r="1.6" />
      <circle cx="11" cy="6" r="1.6" />
      <path d="M5 5.6v4.8M11 7.6c0 2-3 2-5.4 3" />
    </svg>
  ),
  topic: (
    <svg className="meta-icon w-3.5 h-3.5 flex-none [fill:none] [stroke:currentColor] [stroke-width:1.4] [stroke-linecap:round] [stroke-linejoin:round]" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 5h10M3 8h10M3 11h6" />
    </svg>
  ),
};

/** The project's folder icon, for the session's bar too. */
export const folderIcon = Icon.folder;

/**
 * The line under the title (方案 A1): `● 进行中 · 📁 项目 · ⎇ 分支 · ☰ 专题 · #id`, separated by dots. Each part is a button
 * that looks like text until hovered.
 */
export function TaskMeta({
  task,
  workspace,
  topic,
  branch,
  disabled,
  onStatus,
  onTopic,
}: {
  task: Task;
  workspace: Workspace | undefined;
  topic: Topic | undefined;
  branch: string | null;
  disabled: boolean;
  onStatus(at: Anchor): void;
  onTopic(): void;
}) {
  const duty = dutyOfTask(useDuty(), task.id);
  const parts: ReactNode[] = [
    <button key="status" type="button" className="meta-item h-5.5 [padding:0_4px] [margin:0_-4px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:inherit] [font:inherit] inline-flex items-center gap-1.25 cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] enabled:hover:[color:var(--text)] disabled:cursor-default [&.is-static]:cursor-default [&.status]:[color:var(--text)] [&.status]:font-semibold [&.mono]:[font-family:var(--font-code)] [&.mono]:text-[12px] status" disabled={disabled} title="改状态" aria-label={`状态：${COLUMN_NAMES[task.column]}`} onClick={(e) => onStatus(below(e.currentTarget))} data-testid="task-status">
      <span className="meta-dot [.thread-task-state_&]:w-1.75 [.thread-task-state_&]:h-1.75 [.thread-task-state_&]:[border-radius:50%] w-1.75 h-1.75 [border-radius:50%] flex-none" style={{ background: STATUS_DOT[task.column] }} />
      {COLUMN_NAMES[task.column]}
    </button>,
  ];
  // 远程 (step 2): a copy runs in a project of another computer's; its name shows since 2026-11-09 (the user: 远程操控时要求
  // 能看到 task 属于哪个 project), when that computer says it (an older one does not).
  if (task.remote) {
    parts.push(
      <span key="where" className="meta-item h-5.5 [padding:0_4px] [margin:0_-4px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:inherit] [font:inherit] inline-flex items-center gap-1.25 cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] enabled:hover:[color:var(--text)] disabled:cursor-default [&.is-static]:cursor-default [&.status]:[color:var(--text)] [&.status]:font-semibold [&.mono]:[font-family:var(--font-code)] [&.mono]:text-[12px] is-static" title="模型调用和命令都在那台电脑上，用的是那边的项目文件夹" data-testid="task-remote-where">
        <span className="remote-badge flex-none [padding:0_5px] [border-radius:var(--r-btn)] [border:1px_solid_var(--primary)] [color:var(--primary)] font-semibold text-[11px] leading-[16px] [letter-spacing:0.05em] [.card.remote-off_&]:[border-color:var(--text-faint)] [.card.remote-off_&]:[color:var(--text-faint)] [.remote-banner.offline_&]:[border-color:var(--text-faint)] [.remote-banner.offline_&]:[color:var(--text-faint)] [.remote-banner.revoked_&]:[border-color:var(--text-faint)] [.remote-banner.revoked_&]:[color:var(--text-faint)] [.meta-item_&]:mr-1.25 [.remote-banner-head_&]:w-9 [.remote-banner-head_&]:box-border [.remote-banner-head_&]:text-center [.vw-dir_&]:inline-block [.vw-dir_&]:mr-0.5 [.vw-dir_&]:[font-family:var(--font-ui,inherit)]">远程</span>在 {task.remote.name} 上（{task.remote.account}）
      </span>,
    );
    if (task.remote.project !== undefined)
      parts.push(
        <span key="project" className="meta-item h-5.5 [padding:0_4px] [margin:0_-4px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:inherit] [font:inherit] inline-flex items-center gap-1.25 cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] enabled:hover:[color:var(--text)] disabled:cursor-default [&.is-static]:cursor-default [&.status]:[color:var(--text)] [&.status]:font-semibold [&.mono]:[font-family:var(--font-code)] [&.mono]:text-[12px] is-static" title={task.remote.project ? `${task.remote.name} 上的项目` : `在 ${task.remote.name} 的公共目录里运行`} data-testid="task-project">
          {Icon.folder}
          {task.remote.project ?? "未指定项目"}
        </span>,
      );
  } else if (workspace && !isCommon(workspace))
    parts.push(
      <span key="project" className="meta-item h-5.5 [padding:0_4px] [margin:0_-4px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:inherit] [font:inherit] inline-flex items-center gap-1.25 cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] enabled:hover:[color:var(--text)] disabled:cursor-default [&.is-static]:cursor-default [&.status]:[color:var(--text)] [&.status]:font-semibold [&.mono]:[font-family:var(--font-code)] [&.mono]:text-[12px] is-static" title={[workspace.path, workspace.description, "左栏右键项目可以改名字和说明"].filter(Boolean).join("\n")} data-testid="task-project">
        {Icon.folder}
        {workspace.name}
      </span>,
    );
  else
    parts.push(
      <span key="project" className="meta-item h-5.5 [padding:0_4px] [margin:0_-4px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:inherit] [font:inherit] inline-flex items-center gap-1.25 cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] enabled:hover:[color:var(--text)] disabled:cursor-default [&.is-static]:cursor-default [&.status]:[color:var(--text)] [&.status]:font-semibold [&.mono]:[font-family:var(--font-code)] [&.mono]:text-[12px] is-static" title={workspace ? `在公共目录里运行：${workspace.path}` : undefined}>
        {Icon.folder}未指定项目
      </span>,
    );
  if (branch)
    parts.push(
      <span key="branch" className="meta-item h-5.5 [padding:0_4px] [margin:0_-4px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:inherit] [font:inherit] inline-flex items-center gap-1.25 cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] enabled:hover:[color:var(--text)] disabled:cursor-default [&.is-static]:cursor-default [&.status]:[color:var(--text)] [&.status]:font-semibold [&.mono]:[font-family:var(--font-code)] [&.mono]:text-[12px] is-static mono" title="当前分支" data-testid="task-branch">
        {Icon.branch}
        {branch}
      </span>,
    );
  if (!task.remote) parts.push(
    <button key="topic" type="button" className="meta-item h-5.5 [padding:0_4px] [margin:0_-4px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:inherit] [font:inherit] inline-flex items-center gap-1.25 cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] enabled:hover:[color:var(--text)] disabled:cursor-default [&.is-static]:cursor-default [&.status]:[color:var(--text)] [&.status]:font-semibold [&.mono]:[font-family:var(--font-code)] [&.mono]:text-[12px]" disabled={disabled} aria-label={topic ? `专题：${topic.title}` : "专题：无"} title={topic ? [`专题：${topic.title}`, topic.description, "点击换专题；左栏右键专题可以改名字和说明"].filter(Boolean).join("\n") : "不在专题里；点击放进专题"} onClick={onTopic} data-testid="task-topic">
      {Icon.topic}
      {topic ? topic.title : "—"}
    </button>,
  );
  if (duty.length)
    parts.push(
      <button key="duty" type="button" className="meta-item h-5.5 [padding:0_4px] [margin:0_-4px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:inherit] [font:inherit] inline-flex items-center gap-1.25 cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] enabled:hover:[color:var(--text)] disabled:cursor-default [&.is-static]:cursor-default [&.status]:[color:var(--text)] [&.status]:font-semibold [&.mono]:[font-family:var(--font-code)] [&.mono]:text-[12px]" title={`值守开着：${duty.map((i) => i.title).join("、")}。到点（检查到有事）会在这个任务里开会话。点击看值守`} onClick={openDuty} data-testid="task-duty">
        <span className="duty-chip flex-none inline-block text-[11px] leading-[16px] [padding:0_5px] [border:1px_solid_currentColor] [border-radius:4px] [color:var(--primary)] whitespace-nowrap font-medium [.card-title_&]:mr-1.5 [.card-title_&]:[vertical-align:1px] [.meta-item_&]:mr-1">值守</span>
        {duty.length > 1 ? `${duty.length} 项` : duty[0]!.title}
      </button>,
    );
  parts.push(<CopyId key="id" id={task.id} label="任务" className="meta-item h-5.5 [padding:0_4px] [margin:0_-4px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:inherit] [font:inherit] inline-flex items-center gap-1.25 cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] enabled:hover:[color:var(--text)] disabled:cursor-default [&.is-static]:cursor-default [&.status]:[color:var(--text)] [&.status]:font-semibold [&.mono]:[font-family:var(--font-code)] [&.mono]:text-[12px] mono" testId="task-id" />);
  return (
    <div className="task-meta [.wb-tab-panel_.task-head-inspector_&]:pl-0 [.wb-tab-panel_.task-head-inspector_&]:mt-1 [.wb-tab-panel_.task-head-inspector_&]:gap-y-1 flex items-center gap-1.5 flex-wrap pl-1.75 text-[12.5px] [color:var(--text-dim)]" data-testid="task-meta">
      {parts.flatMap((p, i) => (i ? [<span key={`sep${i}`} className="meta-sep [color:var(--text-faint)]" aria-hidden="true">·</span>, p] : [p]))}
    </div>
  );
}
