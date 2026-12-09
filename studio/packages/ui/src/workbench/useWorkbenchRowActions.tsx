import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import type { Session, Task } from "@amo-studio/protocol";
import type { Scope } from "../board/Board.js";
import { PINNED_KEY } from "../focus/pins.js";
import { call, HostApiError } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { useStoredIds } from "../lib/storedIds.js";
import { showToast } from "../lib/toast.js";
import { copyStatus, useRemote } from "../remote/remote.js";
import type { ViewContext } from "../shell/views.js";
import { ForkDialog } from "../task/ForkDialog.js";
import { NewSessionDialog } from "../task/NewSessionDialog.js";
import { sessionRuntime } from "../task/SessionThread.js";
import { TopicPicker } from "../task/TaskHead.js";
import { prependSessionDraft } from "../task/sessionDraft.js";
import { startTaskSession } from "../task/startTaskSession.js";
import { unansweredPrompt } from "../task/takeBack.js";
import { pageTab, type WorkbenchTab } from "./dock.js";

type RowDialog = { kind: "new" | "topic" | "rename" | "fork"; taskId: string; scope: Scope; sessionId?: string };
type SelectionKind = "task" | "session";
interface ArchiveTarget { task: Task; session?: Session }

const errorText = (error: unknown) => error instanceof HostApiError ? error.message : String(error);
export const isGenerating = (session: Session) =>
  session.status === "running" || session.status === "awaiting-approval" || session.status === "awaiting-answer";

export function useWorkbenchRowActions({ link, state }: ViewContext, onOpen: (tab: WorkbenchTab) => void) {
  const copyState = useRemote(state.tasks.some((task) => task.remote && !task.archivedAt) ? link : null);
  const copyOf = (task: Task) => copyStatus(task, copyState);
  const pins = useStoredIds(PINNED_KEY);
  const pending = useRef(new Set<string>());
  const stopping = useRef(new Set<string>());
  const archiveFocus = useRef<{ row: Element; fallback: HTMLElement | null } | null>(null);
  const [, updatePending] = useState(0);
  const [dialog, setDialog] = useState<RowDialog | null>(null);
  const [menuRow, setMenuRow] = useState<string | null>(null);
  const setMenuOpen = useCallback((row: string, open: boolean) => {
    setMenuRow((current) => open ? row : current === row ? null : current);
  }, []);
  const [selection, setSelection] = useState<{ kind: SelectionKind; ids: ReadonlySet<string> } | null>(null);
  const batching = useRef(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const liveTasks = useMemo(() => new Map(state.tasks.filter((task) => !task.archivedAt).map((task) => [task.id, task])), [state.tasks]);
  const liveSessions = useMemo(() => new Map(state.sessions.filter((session) => !session.archivedAt).map((session) => [session.id, session])), [state.sessions]);
  useEffect(() => {
    if (!stopping.current.size) return;
    const generating = new Set(state.sessions.filter((session) => !session.archivedAt && isGenerating(session)).map((session) => session.id));
    let changed = false;
    for (const id of stopping.current) if (!generating.has(id)) changed = stopping.current.delete(id) || changed;
    if (changed) updatePending((n) => n + 1);
  }, [state.sessions]);
  useEffect(() => {
    const focus = archiveFocus.current;
    if (!focus || focus.row.isConnected) return;
    archiveFocus.current = null;
    if (focus.fallback?.isConnected && document.activeElement === document.body) focus.fallback.focus();
  });

  async function locked<T>(taskId: string, work: () => Promise<T>): Promise<T> {
    if (pending.current.has(taskId)) throw new Error("这个任务的操作还在处理");
    pending.current.add(taskId);
    updatePending((n) => n + 1);
    try {
      return await work();
    } finally {
      pending.current.delete(taskId);
      updatePending((n) => n + 1);
    }
  }

  async function run<T>(taskId: string, work: () => Promise<T>, onDone?: (value: T) => void) {
    try {
      const value = await locked(taskId, work);
      onDone?.(value);
    } catch (error) {
      showToast({ text: errorText(error), error: true });
    }
  }

  const patchTask = (taskId: string, patch: { column?: Task["column"]; topicId?: string | null; title?: string }) =>
    call(link, "PATCH /api/tasks/:id", { id: taskId }, patch);

  async function archive({ task, session }: ArchiveTarget): Promise<string[]> {
    return locked(task.id, async () => session
      ? (await call(link, "POST /api/sessions/:id/archive", { id: session.id })).map((item) => item.id)
      : [(await call(link, "POST /api/tasks/:id/archive", { id: task.id })).id]);
  }

  async function archiveOne(target: ArchiveTarget) {
    const row = target.session
      ? document.querySelector(`[data-workbench-session="${CSS.escape(target.session.id)}"]`)
      : document.querySelector(`[data-workbench-task-row="${CSS.escape(target.task.id)}"]`);
    const fallback = target.session
      ? row?.closest("[data-workbench-task]")?.querySelector<HTMLElement>(".wb-tree-title")
      : row?.closest("section")?.querySelector<HTMLElement>("button");
    // Capture the origin even when Radix has moved keyboard focus into the menu's portal.
    const focus = row ? { row, fallback: fallback ?? null } : null;
    archiveFocus.current = focus;
    try {
      await archive(target);
      showToast({ text: target.session ? "会话已归档" : target.task.remote ? "已移除本机副本" : "任务已归档" });
    } catch (error) {
      if (archiveFocus.current === focus) archiveFocus.current = null;
      showToast({ text: errorText(error), error: true });
    }
  }

  const selectionIds = new Set([...selection?.ids ?? []].filter((id) => selection?.kind === "task"
    ? liveTasks.has(id) : liveSessions.has(id)));
  function pick(kind: SelectionKind, id: string) {
    if (batching.current) return;
    setSelection((prev) => {
      if (prev?.kind !== kind) return { kind, ids: new Set([id]) };
      const ids = new Set(prev.ids);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return { kind, ids };
    });
  }

  async function archiveSelected() {
    if (!selection || batching.current || !selectionIds.size) return;
    batching.current = true;
    setBatchBusy(true);
    const done = new Set<string>();
    const failures = new Map<string, string>();
    try {
      const targets = [...selectionIds].flatMap((id): ArchiveTarget[] => {
        if (selection.kind === "task") {
          const task = liveTasks.get(id);
          return task && !task.remote ? [{ task }] : [];
        }
        const session = liveSessions.get(id);
        const task = session?.taskId ? liveTasks.get(session.taskId) : undefined;
        return task && session ? [{ task, session }] : [];
      });
      // Run parents first. A single session archive may also archive selected descendants.
      const depth = (session: Session | undefined): number => {
        let count = 0;
        const seen = new Set<string>();
        while (session?.parentId && !seen.has(session.id)) {
          seen.add(session.id);
          count++;
          session = liveSessions.get(session.parentId);
        }
        return count;
      };
      targets.sort((a, b) => depth(a.session) - depth(b.session));
      for (const target of targets) {
        const id = target.session?.id ?? target.task.id;
        if (done.has(id)) continue;
        try {
          const blocked = target.session && copyOf(target.task)?.blocked;
          if (blocked) throw new Error(blocked);
          for (const archived of await archive(target)) if (selectionIds.has(archived)) done.add(archived);
        } catch (error) {
          failures.set(id, errorText(error));
        }
      }
      setSelection(failures.size ? { kind: selection.kind, ids: new Set(failures.keys()) } : null);
      const kind = selection.kind === "task" ? "任务" : "会话";
      showToast(failures.size
        ? { text: `已归档 ${done.size} 个${kind}，${failures.size} 个失败：${failures.values().next().value}`, error: true }
        : { text: `已归档 ${done.size} 个${kind}` });
    } finally {
      batching.current = false;
      setBatchBusy(false);
    }
  }

  const closeDialog = () => setDialog(null);
  const dialogTask = dialog ? liveTasks.get(dialog.taskId) : undefined;
  const dialogSession = dialog?.sessionId ? liveSessions.get(dialog.sessionId) : undefined;
  const dialogCopy = dialogTask ? copyOf(dialogTask) : null;
  const forkRuntime = dialogTask && dialogSession ? sessionRuntime(dialogTask, dialogSession) : undefined;
  const dialogBusy = !!dialogTask && pending.current.has(dialogTask.id);
  const dialogVisible = !!dialogTask && (!dialog?.sessionId || !!dialogSession);
  useEffect(() => { if (dialog && !dialogVisible) setDialog(null); }, [dialog, dialogVisible]);
  const openCreated = (session: Session) => {
    if (!dialogTask || !dialog) return;
    closeDialog();
    onOpen(pageTab({ kind: "task", taskId: dialogTask.id, sessionId: session.id }, dialog.scope));
  };
  const overlays = dialog && dialogTask && <>
    {dialog.kind === "new" && <NewSessionDialog link={link} task={dialogTask} profiles={state.profiles} busy={dialogBusy} onClose={closeDialog}
      {...(dialogCopy && dialogTask.remote ? { remote: { name: dialogCopy.name, allowed: dialogTask.remote.allowed, blocked: dialogCopy.blocked, mcp: !!dialogTask.remote.mcp, sessionTitle: !!dialogTask.remote.sessionTitle } } : {})}
      onStart={(input) => void run(dialogTask.id, () => startTaskSession(link, dialogTask, input), openCreated)} />}
    {dialog.kind === "rename" && (!dialog.sessionId || dialogSession) && <RenameRow key={dialog.sessionId ?? dialogTask.id}
      title={dialogSession?.title ?? dialogTask.title} session={!!dialogSession} busy={dialogBusy} onClose={closeDialog} onSave={(title) =>
        void run<Task | Session>(dialogTask.id, () => dialogSession ? call(link, "PATCH /api/sessions/:id", { id: dialogSession.id }, { title })
          : patchTask(dialogTask.id, { title }), closeDialog)} />}
    {dialog.kind === "topic" && <TopicPicker topics={state.topics} tasks={state.tasks} current={dialogTask.topicId} onClose={closeDialog}
      onPick={(topicId) => { if (topicId !== dialogTask.topicId) void run(dialogTask.id, () => patchTask(dialogTask.id, { topicId })); }}
      onCreate={(title) => void run(dialogTask.id, async () => {
        const topic = await call(link, "POST /api/topics", {}, { title });
        return patchTask(dialogTask.id, { topicId: topic.id });
      })} />}
    {dialog.kind === "fork" && dialogSession && <ForkDialog link={link} session={dialogSession} onClose={closeDialog} onForked={openCreated}
      profile={state.profiles.find((profile) => profile.id === dialogSession.profileId)}
      {...(dialogCopy ? { remote: { name: dialogCopy.name, ...(forkRuntime ? { runtime: forkRuntime } : {}), mcp: !!dialogTask.remote?.mcp } } : {})} />}
  </>;

  function stop(task: Task, session: Session) {
    if (stopping.current.has(session.id) || pending.current.has(task.id)) return;
    stopping.current.add(session.id);
    void run(task.id, async () => {
      try {
        // Snapshot the tail at the point of the click. A history error must not prevent interruption.
        const history = call(link, "GET /api/sessions/:id/items", { id: session.id }, undefined, { tail: "128" }).catch(() => []);
        await call(link, "POST /api/sessions/:id/interrupt", { id: session.id });
        void history.then((items) => {
          const back = unansweredPrompt(items);
          if (back) prependSessionDraft(session.id, back);
        });
      } catch (error) {
        stopping.current.delete(session.id);
        throw error;
      }
    });
  }

  return {
    link, copyOf, pins, overlays, setDialog, setMenuOpen, overlayOpen: dialogVisible || menuRow !== null,
    selection: selection?.kind ?? null, selectionIds, pick, batchBusy, archiveSelected,
    clearSelection: () => { if (!batching.current) setSelection(null); },
    busy: (taskId: string) => pending.current.has(taskId),
    archiveOne,
    setColumn: (task: Task, column: Task["column"]) => void run(task.id, () => patchTask(task.id, { column })),
    stop, stopping: (sessionId: string) => stopping.current.has(sessionId),
  };
}

export type WorkbenchRowActions = ReturnType<typeof useWorkbenchRowActions>;

function RenameRow({ title, session, busy, onClose, onSave }: { title: string; session: boolean; busy: boolean; onClose(): void; onSave(title: string): void }) {
  const heading = useId();
  const [name, setName] = useState(title);
  const label = session ? "会话名" : "任务名";
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && name.trim()) onSave(name.trim());
  };
  return <Modal labelledBy={heading} onClose={() => { if (!busy) onClose(); }}>
    <form className="flex min-w-72 flex-col gap-3" onSubmit={save}>
      <h2 id={heading}>{session ? "重命名会话" : "重命名任务"}</h2>
      <input className="field" aria-label={label} value={name} onChange={(event) => setName(event.target.value)} disabled={busy}
        autoFocus onFocus={(event) => event.currentTarget.select()} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>保存</button>
      </div>
    </form>
  </Modal>;
}
