import { useEffect, useRef, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import type { Session, Task } from "@amo-studio/protocol";
import type { Scope } from "../board/Board.js";
import { copySessionRef, copyTaskRef } from "../lib/copyRef.js";
import { COLUMN_NAMES } from "../lib/status.js";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuRadioGroup, ContextMenuRadioItem, ContextMenuSeparator,
  ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger } from "../orca/components/ui/context-menu.js";
import { canFork, forkOffOf, sessionRuntime } from "../task/SessionThread.js";
import { isGenerating, type WorkbenchRowActions } from "./useWorkbenchRowActions.js";

const ROW_MENU_SURFACE = "min-w-[11.25rem] rounded-2xl px-2 py-1.5 shadow-[0_1px_3px_rgba(0,0,0,0.08),0_7px_18px_rgba(0,0,0,0.12)] [&_[role^=menuitem]]:h-7 [&_[role^=menuitem]]:text-sm";
const ROW_MENU_DIVIDER = "mx-2 my-1";

interface RowProps {
  task: Task;
  scope: Scope;
  actions: WorkbenchRowActions;
  children: ReactElement;
}

function keyboardContextMenu(event: KeyboardEvent<HTMLElement>, remember: (target: HTMLElement) => void) {
  if (event.key !== "ContextMenu" && (event.key !== "F10" || !event.shiftKey)) return;
  event.preventDefault();
  const target = event.currentTarget;
  remember(target);
  const rect = target.getBoundingClientRect();
  target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true,
    clientX: rect.left + 12, clientY: rect.bottom, button: 2 }));
}

function RowMenu({ row, setMenuOpen, label, children, items }: {
  row: string; setMenuOpen: WorkbenchRowActions["setMenuOpen"]; label: string; children: ReactElement; items: ReactNode;
}) {
  const keyboardTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => () => setMenuOpen(row, false), [row, setMenuOpen]);
  return <ContextMenu onOpenChange={(open) => setMenuOpen(row, open)}>
    <ContextMenuTrigger asChild aria-haspopup="menu" onKeyDown={(event) => keyboardContextMenu(event, (target) => { keyboardTrigger.current = target; })}>
      {children}
    </ContextMenuTrigger>
    <ContextMenuContent aria-label={label} density="comfortable" className={ROW_MENU_SURFACE} collisionPadding={8} onCloseAutoFocus={(event) => {
      const trigger = keyboardTrigger.current;
      keyboardTrigger.current = null;
      const active = document.activeElement;
      if (trigger?.isConnected && (active === document.body || (event.target instanceof Element && event.target.contains(active)))) trigger.focus();
    }}>{items}</ContextMenuContent>
  </ContextMenu>;
}

const columns = Object.entries(COLUMN_NAMES) as [Task["column"], string][];

export function WorkbenchTaskMenu({ task, scope, actions, children }: RowProps) {
  const copy = actions.copyOf(task);
  const busy = actions.busy(task.id) || actions.batchBusy;
  const unavailable = busy || !!copy?.blocked;
  const pinned = actions.pins.has(task.id);
  const open = (kind: "new" | "topic" | "rename") => actions.setDialog({ kind, taskId: task.id, scope });
  return <RowMenu row={task.id} setMenuOpen={actions.setMenuOpen} label="任务操作" items={<>
    <ContextMenuItem disabled={unavailable} title={copy?.blocked ?? undefined} onSelect={() => open("new")}>新会话…</ContextMenuItem>
    <ContextMenuSeparator className={ROW_MENU_DIVIDER} />
    {!copy && <>
      <ContextMenuSub>
        <ContextMenuSubTrigger disabled={busy} className="data-[disabled]:opacity-40 [&>svg]:ml-0">
          改状态<span className="ml-auto text-xs text-muted-foreground">{COLUMN_NAMES[task.column]}</span>
        </ContextMenuSubTrigger>
        <ContextMenuSubContent aria-label="改状态" className={ROW_MENU_SURFACE} collisionPadding={8}>
          <ContextMenuRadioGroup value={task.column}>
            {columns.map(([column, label]) =>
              <ContextMenuRadioItem key={column} value={column} onSelect={() => { if (column !== task.column) actions.setColumn(task, column); }}>{label}</ContextMenuRadioItem>)}
          </ContextMenuRadioGroup>
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuItem disabled={busy} onSelect={() => open("topic")}>移到专题…</ContextMenuItem>
    </>}
    <ContextMenuItem onSelect={() => actions.pins.toggle(task.id)}>{pinned ? "取消 Focus 置顶" : "在 Focus 中置顶"}</ContextMenuItem>
    <ContextMenuSeparator className={ROW_MENU_DIVIDER} />
    <ContextMenuItem disabled={unavailable} title={copy?.blocked ?? undefined} onSelect={() => open("rename")}>重命名任务…</ContextMenuItem>
    <ContextMenuItem onSelect={() => void copyTaskRef(task.title, task.id)}>复制任务编号</ContextMenuItem>
    {!copy && <ContextMenuItem disabled={busy} onSelect={() => actions.pick("task", task.id)}>多选任务</ContextMenuItem>}
    <ContextMenuSeparator className={ROW_MENU_DIVIDER} />
    <ContextMenuItem variant="destructive" disabled={busy} onSelect={() => void actions.archiveOne({ task })}>
      {copy ? "移除本机副本" : "归档任务"}
    </ContextMenuItem>
    {copy?.blocked && <p className="px-2 py-1 text-xs text-muted-foreground">{copy.blocked}</p>}
  </>}>{children}</RowMenu>;
}

export function WorkbenchSessionMenu({ task, session, scope, actions, split, splitDisabled, children }: RowProps & {
  session: Session; split(): void; splitDisabled: boolean;
}) {
  const copy = actions.copyOf(task);
  const busy = actions.busy(task.id) || actions.batchBusy;
  const unavailable = busy || !!copy?.blocked;
  const forkOff = forkOffOf(task, copy) ?? copy?.blocked ?? undefined;
  const runtime = sessionRuntime(task, session);
  const subAgent = session.kind === "sub" && (!!copy || runtime === "claude");
  const readOnly = subAgent || session.writer === "terminal-handoff" || session.writer === "archived";
  const running = isGenerating(session);
  const stopping = actions.stopping(session.id);
  const open = (kind: "fork" | "rename") => actions.setDialog({ kind, taskId: task.id, sessionId: session.id, scope });
  return <RowMenu row={session.id} setMenuOpen={actions.setMenuOpen} label="会话操作" items={<>
    <ContextMenuItem disabled={splitDisabled} onSelect={split}>在右侧分屏打开</ContextMenuItem>
    <ContextMenuItem disabled={busy || !!forkOff || !canFork(task, copy, session)} title={forkOff} onSelect={() => open("fork")}>从最新一轮分支…</ContextMenuItem>
    {running && !readOnly && <ContextMenuItem disabled={unavailable || stopping} onSelect={() => actions.stop(task, session)}>
      {stopping ? "正在停止…" : "停止生成"}
    </ContextMenuItem>}
    <ContextMenuSeparator className={ROW_MENU_DIVIDER} />
    <ContextMenuItem disabled={unavailable} title={copy?.blocked ?? undefined} onSelect={() => open("rename")}>重命名会话…</ContextMenuItem>
    {!copy && <ContextMenuItem onSelect={() => void copySessionRef(actions.link, session.id)}>复制会话引用</ContextMenuItem>}
    <ContextMenuItem disabled={unavailable} onSelect={() => actions.pick("session", session.id)}>多选会话</ContextMenuItem>
    <ContextMenuSeparator className={ROW_MENU_DIVIDER} />
    <ContextMenuItem variant="destructive" disabled={unavailable} onSelect={() => void actions.archiveOne({ task, session })}>归档会话</ContextMenuItem>
    {forkOff && <p className="px-2 py-1 text-xs text-muted-foreground">{forkOff}</p>}
  </>}>{children}</RowMenu>;
}

export function RowSelectionBox({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled: boolean; onChange(): void }) {
  return <input type="checkbox" aria-label={label} className="ml-2 size-3.5 shrink-0 accent-primary"
    checked={checked} disabled={disabled} onChange={onChange} />;
}

export function WorkbenchArchiveSelection({ actions }: { actions: WorkbenchRowActions }) {
  if (!actions.selection) return null;
  const kind = actions.selection === "task" ? "任务" : "会话";
  const count = actions.selectionIds.size;
  return <div className="mx-2 mb-1 flex flex-wrap items-center gap-1 rounded-md bg-worktree-sidebar-accent/65 px-2 py-1.5 text-xs">
    <span role="status" className="mr-auto">已选 {count} 个{kind}</span>
    <button type="button" className="btn-ghost small soft-danger" disabled={!count || actions.batchBusy}
      onClick={() => void actions.archiveSelected()}>{actions.batchBusy ? "正在归档…" : `归档所选${kind}（${count}）`}</button>
    <button type="button" className="btn-ghost small" disabled={actions.batchBusy} onClick={actions.clearSelection}>取消多选</button>
  </div>;
}
