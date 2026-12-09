import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { newTodoId, sortTodo, TODO_SHARED_LIST, TODO_TEXT_LIMIT, todoDeviceList, todoOrderBetween, todoOrderOnTop, type TodoEntry, type TodoLink, type TodoOp, type TodoView } from "@amo-studio/protocol";
import { HostApiError, type HostLink } from "../host/client.js";
import { useLiveResource } from "../host/live.js";
import { useHostState } from "../host/useHostState.js";
import { pageFromKey } from "../scratchpad/logic.js";
import { openPlatform, todoChange, todoOpenBound, todoSyncNow, todoUnbind, todoView } from "./api.js";

// The 待办 window (#todo, 2026-11-01, plans/done/todo.md): a window of the 便签 program beside the 便签 one, in its look. The
// lists are on the team server; the program keeps the copy and sends the changes (packages/notes/src/todo.ts), this
// shows them: 本机 / 共通 / 其他 ▾ in the title bar (Alt+1…), a line to type a new one, the open ones, 已完成 folded.
// Deleting waits a few seconds before it is sent, so 撤销 can take it back (the server keeps deleted ones deleted).

const message = (err: unknown) => (err instanceof HostApiError ? err.message : String(err));
/** How long a ticked item stays where it was before it goes to 已完成. */
const LINGER_MS = 1000;
/** How long 撤销 is offered. */
const UNDO_MS = 5000;

export function TodoIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="pad-mark flex-none [fill:none] [stroke:var(--primary)] [stroke-width:1.3] [stroke-linejoin:round] [stroke-linecap:round]" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
      <path d="M5.2 8.2l2 2 3.8-4.2" />
    </svg>
  );
}

function TodoName() {
  return (
    <span className="pad-name inline-flex items-center gap-1.5 [font-family:var(--font-display)] font-bold [font-size:var(--fs-sm)] [letter-spacing:var(--ls-label)]">
      <TodoIcon />
      待办
    </span>
  );
}

const hide = () => window.amo?.notes?.hideTodo?.();

export function TodoApp() {
  const host = useHostState();
  if (host.kind !== "ready") {
    return (
      <div className="pad-root h-full flex flex-col [background:var(--panel)] [border:1px_solid_var(--border-strong)] [color:var(--text)]">
        <header className="pad-head flex items-center gap-2.5 h-9 [padding:0_8px_0_16px] [-webkit-app-region:drag] select-none [&_button]:[-webkit-app-region:no-drag] [.ns-root_>_&]:pl-5.5 [&:not(amo-x)]:[.ns-dialog_>_&]:pl-4.5">
          <TodoName />
        </header>
        <div className="pad-empty flex-1 flex items-center justify-center [font-size:var(--fs-sm)] [color:var(--text-dim)]">{host.kind === "connecting" ? "正在连接…" : host.reason}</div>
      </div>
    );
  }
  return <TodoWindow link={host.link} />;
}

/** The view as the program has it, live; changes go through it. */
function useTodoView(link: HostLink) {
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useLiveResource<TodoView | null>(
    {
      load: () => todoView(link),
      initial: null,
      onEvent: (cur, e) => {
        const ev = e as unknown as { type: string; todo?: TodoView };
        return ev.type === "todo.updated" && ev.todo ? ev.todo : cur;
      },
      onError: (err) => setError(message(err)),
    },
    [link],
  );
  useEffect(() => {
    // Shown again: fetch what the other devices did meanwhile.
    const onFocus = () => void todoSyncNow(link).catch(() => undefined);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [link]);
  const change = useCallback(
    (ops: TodoOp[]) => {
      if (!ops.length) return;
      todoChange(link, ops)
        .then((v) => {
          setView(v);
          setError(null);
        })
        .catch((err: unknown) => setError(message(err)));
    },
    [link],
  );
  return { view, error, change };
}

interface Toast {
  text: string;
  undo?: () => void;
}

function TodoWindow({ link }: { link: HostLink }) {
  const { view, error, change } = useTodoView(link);
  /** "here", "shared", or another device's id. */
  const [which, setWhich] = useState("here");
  const [openDone, setOpenDone] = useState(false);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [menu, setMenu] = useState<{ id: string; top: number } | null>(null);
  const [picker, setPicker] = useState<{ left: number } | null>(null);
  const [lingering, setLingering] = useState<ReadonlySet<string>>(new Set());
  /** Deleted here, not sent yet (撤销 still possible). */
  const [deleting, setDeleting] = useState<{ ids: string[]; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [platformMissing, setPlatformMissing] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragId = useRef<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; after: boolean } | null>(null);
  /** The item whose tag was just clicked: Studio may answer that its task is gone (问题 #10). */
  const opening = useRef<string | null>(null);

  const me = view?.device.id ?? "";
  const others = useMemo(() => (view?.devices ?? []).filter((d) => d.device !== me), [view, me]);
  // A device that is not in the list any more (another account now): back to 本机.
  const current = which === "here" || which === "shared" || others.some((d) => d.device === which) ? which : "here";
  const listId = current === "here" ? todoDeviceList(me) : current === "shared" ? TODO_SHARED_LIST : todoDeviceList(current);
  const otherName = others.find((d) => d.device === current)?.name ?? null;
  const tabs = useMemo(() => ["here", "shared", ...others.map((d) => d.device)], [others]);

  const hidden = new Set(deleting?.ids ?? []);
  const inList = (view?.items ?? []).filter((i) => i.list === listId && !hidden.has(i.id));
  const sorted = sortTodo(inList);
  // Just ticked: stays in place a moment (a slip can be taken back where it was).
  const open = inList.filter((i) => !i.done || lingering.has(i.id)).sort((a, b) => a.order - b.order || b.createdAt - a.createdAt);
  const done = sorted.done.filter((i) => !lingering.has(i.id));
  const countOpen = (list: string) => (view?.items ?? []).filter((i) => i.list === list && !i.done && !hidden.has(i.id)).length;

  const say = useCallback((t: Toast | null, ms = UNDO_MS) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(t);
    if (t) toastTimer.current = setTimeout(() => setToast(null), ms);
  }, []);

  // Studio found the clicked tag's task gone (it greys the tag): say so once.
  useEffect(() => {
    const id = opening.current;
    if (id && view?.links[id]?.gone) {
      opening.current = null;
      say({ text: "这个任务在 Studio 里已经不在了，可以在 ⋯ 里解除绑定" }, 4000);
    }
  }, [view, say]);

  /** 问题 #10: a click on an item's tag opens its task (or session) in Studio. */
  function openBound(item: TodoEntry, bound: TodoLink) {
    if (bound.gone) return say({ text: "这个任务在 Studio 里已经不在了，可以在 ⋯ 里解除绑定" }, 4000);
    if (!view?.studio) return say({ text: "打开 Studio 才能跳过去" }, 3000);
    opening.current = item.id;
    todoOpenBound(link, item.id).catch((err: unknown) => say({ text: message(err) }, 3000));
  }

  // A delete waiting for its 撤销 goes now (another delete, the window hidden or closed).
  const deletingRef = useRef(deleting);
  deletingRef.current = deleting;
  const flushDelete = useCallback(() => {
    const d = deletingRef.current;
    if (!d) return;
    clearTimeout(d.timer);
    deletingRef.current = null;
    setDeleting(null);
    change(d.ids.map((id): TodoOp => ({ op: "delete", id })));
  }, [change]);
  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && flushDelete();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", flushDelete);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", flushDelete);
    };
  }, [flushDelete]);

  function remove(items: TodoEntry[], label: string) {
    if (!items.length) return;
    flushDelete();
    const ids = items.map((i) => i.id);
    const timer = setTimeout(flushDelete, UNDO_MS);
    const next = { ids, timer };
    deletingRef.current = next;
    setDeleting(next);
    setMenu(null);
    say({
      text: label,
      undo: () => {
        clearTimeout(timer);
        deletingRef.current = null;
        setDeleting(null);
        say(null);
      },
    });
  }

  function add() {
    const text = draft.trim();
    if (!text) return;
    change([{ op: "put", id: newTodoId(), list: listId, text: text.slice(0, TODO_TEXT_LIMIT), order: todoOrderOnTop(sorted.open) }]);
    setDraft("");
  }

  function toggle(item: TodoEntry) {
    const next = !item.done;
    change([{ op: "put", id: item.id, done: next }]);
    if (next) {
      setLingering((s) => new Set(s).add(item.id));
      setTimeout(
        () =>
          setLingering((s) => {
            const n = new Set(s);
            n.delete(item.id);
            return n;
          }),
        LINGER_MS,
      );
    }
  }

  function saveEdit() {
    if (!editing) return;
    const text = editing.text.trim();
    const item = view?.items.find((i) => i.id === editing.id);
    setEditing(null);
    if (item && text && text !== item.text) change([{ op: "put", id: item.id, text: text.slice(0, TODO_TEXT_LIMIT) }]);
  }

  function moveTo(item: TodoEntry, target: string, name: string) {
    const top = todoOrderOnTop(sortTodo((view?.items ?? []).filter((i) => i.list === target)).open);
    const back = { list: item.list, order: item.order };
    change([{ op: "put", id: item.id, list: target, order: top }]);
    setMenu(null);
    say({ text: `已移到「${name}」`, undo: () => (change([{ op: "put", id: item.id, ...back }]), say(null)) });
  }

  /** Alt+↑ / Alt+↓, or a drop: between its new neighbours. */
  function reorder(item: TodoEntry, toIndex: number) {
    const rest = open.filter((i) => i.id !== item.id);
    const at = Math.max(0, Math.min(rest.length, toIndex));
    change([{ op: "put", id: item.id, order: todoOrderBetween(rest[at - 1], rest[at]) }]);
  }

  // Esc closes what is open first, then hides the window; Alt+1… picks a list.
  const state = useRef({ menu, picker, editing, tabs });
  state.current = { menu, picker, editing, tabs };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        const s = state.current;
        if (s.menu || s.picker) {
          setMenu(null);
          setPicker(null);
          return;
        }
        if (s.editing) return setEditing(null);
        hide();
        return;
      }
      const index = pageFromKey(e, state.current.tabs.length);
      if (index !== null) {
        e.preventDefault();
        setWhich(state.current.tabs[index]!);
        setMenu(null);
        setPicker(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Moves the keyboard focus between the line to type and the rows. */
  function focusRow(index: number) {
    const rows = rootRef.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [];
    if (index < 0) return addRef.current?.focus();
    rows[Math.min(index, rows.length - 1)]?.focus();
  }

  function rowKey(e: ReactKeyboardEvent<HTMLDivElement>, item: TodoEntry, index: number) {
    if (e.target !== e.currentTarget) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      if (e.altKey && !item.done) {
        const at = open.findIndex((i) => i.id === item.id);
        reorder(item, at + step);
        return;
      }
      focusRow(index + step);
    } else if (e.key === " ") {
      e.preventDefault();
      toggle(item);
    } else if (e.key === "F2" || e.key === "Enter") {
      e.preventDefault();
      setEditing({ id: item.id, text: item.text });
    } else if (e.key === "Delete") {
      e.preventDefault();
      remove([item], `已删除「${clip(item.text)}」`);
      focusRow(index);
    }
  }

  function onDragOver(e: DragEvent<HTMLDivElement>, item: TodoEntry) {
    if (!dragId.current || item.done) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    setDropAt({ id: item.id, after: e.clientY > r.top + r.height / 2 });
  }
  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    const id = dragId.current;
    dragId.current = null;
    const at = dropAt;
    setDropAt(null);
    const item = open.find((i) => i.id === id);
    if (!item || !at || at.id === id) return;
    const rest = open.filter((i) => i.id !== id);
    const target = rest.findIndex((i) => i.id === at.id);
    reorder(item, target + (at.after ? 1 : 0));
  }

  if (!view) {
    return (
      <div className="pad-root h-full flex flex-col [background:var(--panel)] [border:1px_solid_var(--border-strong)] [color:var(--text)] todo-root relative">
        <header className="pad-head flex items-center gap-2.5 h-9 [padding:0_8px_0_16px] [-webkit-app-region:drag] select-none [&_button]:[-webkit-app-region:no-drag] [.ns-root_>_&]:pl-5.5 [&:not(amo-x)]:[.ns-dialog_>_&]:pl-4.5">
          <TodoName />
        </header>
        <div className="pad-rule flex-none h-0.25 [margin:0_16px] [background:var(--border)] [.ns-root_>_&]:[margin:0_22px] [&:not(amo-x)]:[.ns-dialog_>_&]:[margin:0_18px]" aria-hidden="true" />
        <div className="pad-empty flex-1 flex items-center justify-center [font-size:var(--fs-sm)] [color:var(--text-dim)]">{error ?? "正在读取…"}</div>
      </div>
    );
  }

  const signedOut = view.status === "signed-out" && !view.account;
  const off = view.status === "off";
  const menuItem = menu ? view.items.find((i) => i.id === menu.id) : undefined;
  const targets = [
    { list: todoDeviceList(me), name: "本机" },
    { list: TODO_SHARED_LIST, name: "共通" },
    ...others.map((d) => ({ list: todoDeviceList(d.device), name: d.name })),
  ].filter((t) => t.list !== menuItem?.list);

  const row = (item: TodoEntry, index: number) => (
    <div
      key={item.id}
      className="todo-item relative flex items-start gap-2 [padding:3px_10px_3px_16px] outline-none hover:[background:var(--chip)] focus-visible:[background:var(--chip)] data-[menu]:[background:var(--chip)] focus-visible:[box-shadow:inset_2px_0_0_var(--primary)] data-[drop=before]:[box-shadow:inset_0_2px_0_var(--primary)] data-[drop=after]:[box-shadow:inset_0_-2px_0_var(--primary)]"
      data-row=""
      data-done={item.done ? "" : undefined}
      data-menu={menu?.id === item.id ? "" : undefined}
      data-drop={dropAt?.id === item.id ? (dropAt.after ? "after" : "before") : undefined}
      tabIndex={0}
      role="listitem"
      aria-label={item.text}
      data-testid="todo-item"
      draggable={!item.done && !editing}
      onDragStart={(e) => {
        dragId.current = item.id;
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragEnd={() => {
        dragId.current = null;
        setDropAt(null);
      }}
      onDragOver={(e) => onDragOver(e, item)}
      onDrop={onDrop}
      onKeyDown={(e) => rowKey(e, item, index)}
      onDoubleClick={() => setEditing({ id: item.id, text: item.text })}
    >
      {!item.done && (
        <span className="todo-grip absolute left-1 top-1.5 text-[10px] [letter-spacing:-2px] [color:var(--text-faint)] opacity-0 cursor-grab [.todo-item:hover_&]:opacity-100" aria-hidden="true">
          ⋮⋮
        </span>
      )}
      <button type="button" className="todo-box flex-none w-3.5 h-3.5 mt-1 p-0 grid [place-items:center] [border:1.3px_solid_var(--text-dim)] [border-radius:2px] bg-transparent [color:var(--panel)] text-[10px] [line-height:1] cursor-pointer [.todo-item[data-done]_&]:[background:var(--text-faint)] [.todo-item[data-done]_&]:[border-color:var(--text-faint)]" role="checkbox" aria-checked={item.done} aria-label={item.done ? "标成没做完" : "标成做完了"} tabIndex={-1} onClick={() => toggle(item)}>
        {item.done ? "✓" : ""}
      </button>
      {editing?.id === item.id ? (
        <input
          className="todo-edit flex-1 min-w-0 [padding:0_4px] [margin:0_-4px] [border:1px_solid_var(--border-strong)] [border-radius:var(--r-m)] [background:var(--panel)] [color:var(--text)] [font:inherit] outline-none"
          autoFocus
          aria-label="改这条待办"
          maxLength={TODO_TEXT_LIMIT}
          value={editing.text}
          onChange={(e) => setEditing({ id: item.id, text: e.target.value })}
          onBlur={saveEdit}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              saveEdit();
            }
            e.stopPropagation();
            if (e.key === "Escape") setEditing(null);
          }}
        />
      ) : (
        <span className="todo-text flex-1 min-w-0 wrap-anywhere [user-select:text] [.todo-item[data-done]_&]:[color:var(--text-faint)] [.todo-item[data-done]_&]:[text-decoration:line-through]">{item.text}</span>
      )}
      {view.links[item.id] && editing?.id !== item.id && <BoundTag bound={view.links[item.id]!} studio={view.studio} onOpen={() => openBound(item, view.links[item.id]!)} />}
      {current === "shared" && item.byName && <span className="todo-from flex-none mt-0.5 text-[11px] [color:var(--text-faint)] opacity-0 [.todo-item:hover_&]:opacity-100">{item.byDevice === me ? "本机" : item.byName}</span>}
      <button
        type="button"
        className="todo-more flex-none w-5.5 h-5.5 p-0 border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] text-[14px] [line-height:1] cursor-pointer opacity-0 [.todo-item:hover_&]:opacity-100 [.todo-item:focus-visible_&]:opacity-100 [.todo-item[data-menu]_&]:opacity-100 hover:[background:var(--selected)]"
        aria-label="更多"
        title="移到、复制、删除"
        tabIndex={-1}
        onClick={(e) => {
          e.stopPropagation();
          setPicker(null);
          const root = rootRef.current!.getBoundingClientRect();
          const r = e.currentTarget.getBoundingClientRect();
          setMenu(menu?.id === item.id ? null : { id: item.id, top: Math.min(r.bottom - root.top + 2, root.height - 230) });
        }}
      >
        ⋯
      </button>
    </div>
  );

  const status = statusLine(view);
  const openTotal = countOpen(listId);

  return (
    <div
      className="pad-root h-full flex flex-col [background:var(--panel)] [border:1px_solid_var(--border-strong)] [color:var(--text)] todo-root relative"
      ref={rootRef}
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest(".todo-menu, .todo-more, .todo-pick")) {
          setMenu(null);
          setPicker(null);
        }
      }}
    >
      <header className="pad-head flex items-center gap-2.5 h-9 [padding:0_8px_0_16px] [-webkit-app-region:drag] select-none [&_button]:[-webkit-app-region:no-drag] [.ns-root_>_&]:pl-5.5 [&:not(amo-x)]:[.ns-dialog_>_&]:pl-4.5">
        <TodoName />
        {!signedOut && !off && (
          <>
            <nav className="todo-tabs flex gap-0.5 items-center min-w-0" aria-label="表">
              <button type="button" className="todo-tab inline-flex items-center gap-0.75 h-5.5 max-w-35 [padding:0_7px] [border:1px_solid_transparent] [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-cap)] whitespace-nowrap overflow-hidden text-ellipsis cursor-pointer [-webkit-app-region:no-drag] hover:[background:var(--chip)] aria-pressed:[background:var(--selected)] aria-pressed:[border-color:var(--border-strong)] aria-pressed:[color:var(--text)] aria-pressed:font-semibold" aria-pressed={current === "here"} title={`${view.device.name} 的待办（Alt+1）`} onClick={() => setWhich("here")}>
                本机
              </button>
              <button type="button" className="todo-tab inline-flex items-center gap-0.75 h-5.5 max-w-35 [padding:0_7px] [border:1px_solid_transparent] [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-cap)] whitespace-nowrap overflow-hidden text-ellipsis cursor-pointer [-webkit-app-region:no-drag] hover:[background:var(--chip)] aria-pressed:[background:var(--selected)] aria-pressed:[border-color:var(--border-strong)] aria-pressed:[color:var(--text)] aria-pressed:font-semibold" aria-pressed={current === "shared"} title="同账号的设备共用（Alt+2）" onClick={() => setWhich("shared")}>
                共通
                {countOpen(TODO_SHARED_LIST) > 0 && <span className="todo-n [font-family:var(--font-code)] text-[10.5px] [color:var(--text-faint)] font-normal">{countOpen(TODO_SHARED_LIST)}</span>}
              </button>
              <button
                type="button"
                className="todo-tab inline-flex items-center gap-0.75 h-5.5 max-w-35 [padding:0_7px] [border:1px_solid_transparent] [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-cap)] whitespace-nowrap overflow-hidden text-ellipsis cursor-pointer [-webkit-app-region:no-drag] hover:[background:var(--chip)] aria-pressed:[background:var(--selected)] aria-pressed:[border-color:var(--border-strong)] aria-pressed:[color:var(--text)] aria-pressed:font-semibold todo-pick"
                aria-pressed={!!otherName}
                aria-haspopup="menu"
                aria-expanded={!!picker}
                title="同账号的其他设备"
                onClick={(e) => {
                  setMenu(null);
                  const root = rootRef.current!.getBoundingClientRect();
                  setPicker(picker ? null : { left: e.currentTarget.getBoundingClientRect().left - root.left });
                }}
              >
                {otherName ?? "其他"} ▾
              </button>
            </nav>
            <span className="pad-hint [font-family:var(--font-code)] text-[10.5px] [color:var(--text-faint)]">Alt 1–{tabs.length}</span>
          </>
        )}
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <button type="button" className="pad-icon inline-flex items-center justify-center gap-1 min-w-6.5 h-6.5 [padding:0_4px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] text-[17px] [line-height:1] cursor-pointer hover:[background:var(--chip)] hover:[color:var(--text)] [.pad-notice_&]:text-[14px] pad-hide" aria-label="隐藏待办" title="隐藏（Esc）" onClick={hide}>
          <kbd className="pad-key [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [color:var(--text-faint)] font-normal [.pad-copy_&]:[border-color:color-mix(in_srgb,var(--text)_30%,transparent)] [.pad-copy_&]:[color:var(--text-dim)] [.pad-keys_&]:min-w-13.5 [.pad-keys_&]:text-center [.pad-keys_&]:leading-[16px]">Esc</kbd>×
        </button>
      </header>
      <div className="pad-rule flex-none h-0.25 [margin:0_16px] [background:var(--border)] [.ns-root_>_&]:[margin:0_22px] [&:not(amo-x)]:[.ns-dialog_>_&]:[margin:0_18px]" aria-hidden="true" />

      {signedOut || off ? (
        <div className="todo-body relative flex-1 min-h-0 overflow-y-auto [padding:8px_0_6px] [font-size:var(--fs-body)] [line-height:1.6]">
          <div className="todo-empty absolute inset-0 flex flex-col items-center justify-center gap-2.5 [padding:0_32px] text-center [font-size:var(--fs-sm)] [color:var(--text-dim)] [&_p]:m-0 [&_small]:[font-size:var(--fs-cap)] [&_small]:[color:var(--text-faint)]" data-testid="todo-signed-out">
            {off ? (
              <>
                <p>待办已关闭。</p>
                <button type="button" className="btn-ghost enabled:hover:[background:var(--panel-raised)] [&.primary]:[color:var(--primary)] [&.dim]:[color:var(--text-dim)] [&.soft-danger:hover:not(:disabled)]:[background:var(--danger-soft-bg)] [&.soft-danger:hover:not(:disabled)]:[border-color:var(--danger-soft-text)] [&.soft-danger:hover:not(:disabled)]:[color:var(--danger-soft-text)] [&.danger]:[color:var(--error)] [&.danger:hover:not(:disabled)]:[border-color:var(--error)] [html_&]:font-medium [html_&]:[border-color:var(--border)] [html_&]:[background:var(--background)] [html_&:hover:not(:disabled)]:[background:var(--accent)] [html_&:hover:not(:disabled)]:[border-color:color-mix(in_srgb,var(--muted-foreground)_35%,transparent)] [html.dark_&]:[border-color:var(--input)] [html.dark_&]:[background:color-mix(in_srgb,var(--input)_30%,transparent)] [html.dark_&:hover:not(:disabled)]:[background:color-mix(in_srgb,var(--input)_50%,transparent)] [html_&:focus-visible]:[border-color:var(--ring)] small pad-copy inline-flex items-center gap-1.5 [border-color:var(--border-strong)] [background:var(--selected)] [color:var(--text)] font-semibold [&:not(amo-x)]:enabled:hover:[background:color-mix(in_srgb,var(--selected)_80%,var(--text)_8%)]" onClick={() => void window.amo?.notes?.openSettings()}>
                  打开便签设置
                </button>
              </>
            ) : (
              <>
                <p>
                  待办用团队账号，数据存在服务器上，
                  <br />
                  本机、共通和其他设备的表都能看到。
                </p>
                <button type="button" className="btn-ghost enabled:hover:[background:var(--panel-raised)] [&.primary]:[color:var(--primary)] [&.dim]:[color:var(--text-dim)] [&.soft-danger:hover:not(:disabled)]:[background:var(--danger-soft-bg)] [&.soft-danger:hover:not(:disabled)]:[border-color:var(--danger-soft-text)] [&.soft-danger:hover:not(:disabled)]:[color:var(--danger-soft-text)] [&.danger]:[color:var(--error)] [&.danger:hover:not(:disabled)]:[border-color:var(--error)] [html_&]:font-medium [html_&]:[border-color:var(--border)] [html_&]:[background:var(--background)] [html_&:hover:not(:disabled)]:[background:var(--accent)] [html_&:hover:not(:disabled)]:[border-color:color-mix(in_srgb,var(--muted-foreground)_35%,transparent)] [html.dark_&]:[border-color:var(--input)] [html.dark_&]:[background:color-mix(in_srgb,var(--input)_30%,transparent)] [html.dark_&:hover:not(:disabled)]:[background:color-mix(in_srgb,var(--input)_50%,transparent)] [html_&:focus-visible]:[border-color:var(--ring)] small pad-copy inline-flex items-center gap-1.5 [border-color:var(--border-strong)] [background:var(--selected)] [color:var(--text)] font-semibold [&:not(amo-x)]:enabled:hover:[background:color-mix(in_srgb,var(--selected)_80%,var(--text)_8%)]" onClick={() => void openPlatform(link).then((ok) => setPlatformMissing(!ok))}>
                  在 AMO 平台里登录
                </button>
                <small>{platformMissing ? "这台电脑上没找到 AMO 平台：先从团队服务器下载安装平台。" : (view.message ?? "便签不受影响，照常能用。")}</small>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="todo-body relative flex-1 min-h-0 overflow-y-auto [padding:8px_0_6px] [font-size:var(--fs-body)] [line-height:1.6]" role="list" aria-label="待办">
          {otherName && (
            <div className="pad-notice flex-none flex items-center gap-2 [margin:10px_16px_0] [padding:4px_4px_4px_10px] [border-radius:var(--r-m)] [background:var(--tint)] [font-size:var(--fs-cap)] [color:var(--text)] [&_span]:flex-1 todo-notice [&:not(amo-x)]:[margin:0_16px_6px] [&_.btn-ghost]:flex-none" role="status">
              <span>这是「{otherName}」的待办，加的会出现在那台设备上。</span>
              <button type="button" className="btn-ghost small" onClick={() => setWhich("here")}>
                回到本机
              </button>
            </div>
          )}
          <div className="todo-add flex items-center gap-2 [padding:2px_16px_4px] [&_>_span]:w-4 [&_>_span]:text-center [&_>_span]:[color:var(--text-faint)] [&_>_span]:text-[16px] [&_input]:flex-1 [&_input]:min-w-0 [&_input]:[padding:3px_0] [&_input]:border-0 [&_input]:outline-none [&_input]:bg-transparent [&_input]:[color:var(--text)] [&_input]:[font:inherit] [&_input::placeholder]:[color:var(--text-faint)]">
            <span aria-hidden="true">＋</span>
            <input
              ref={addRef}
              aria-label="添加待办"
              placeholder="添加待办，回车"
              maxLength={TODO_TEXT_LIMIT}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  add();
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  focusRow(0);
                }
              }}
            />
          </div>
          {open.map((item, i) => row(item, i))}
          {!open.length && !done.length && <div className="todo-none [padding:14px_16px] [font-size:var(--fs-cap)] [color:var(--text-faint)]">{view.loaded ? "这张表还是空的。在上面写一条，回车。" : "正在读取…"}</div>}
          {done.length > 0 && (
            <button type="button" className="todo-sec flex items-center gap-1.5 [margin:8px_16px_2px] p-0 border-0 bg-transparent [color:var(--text-faint)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-cap)] cursor-pointer hover:[color:var(--text-dim)]" aria-expanded={openDone} onClick={() => setOpenDone(!openDone)} data-testid="todo-done-toggle">
              <span className="todo-chev inline-block [transition:transform_0.12s] [.todo-sec[aria-expanded='true']_&]:[transform:rotate(90deg)]">▸</span>已完成 {done.length}
            </button>
          )}
          {openDone && done.map((item, i) => row(item, open.length + i))}
        </div>
      )}

      {picker && (
        <div className="todo-menu absolute z-20 min-w-39 max-w-65 [padding:4px_0] [border:1px_solid_var(--border-strong)] [background:var(--panel)] [box-shadow:0_8px_22px_var(--shadow)] [font-size:var(--fs-cap)] [&_button]:flex [&_button]:justify-between [&_button]:gap-4 [&_button]:w-full [&_button]:[padding:4px_12px] [&_button]:border-0 [&_button]:bg-transparent [&_button]:[color:var(--text)] [&_button]:[font:inherit] [&_button]:text-left [&_button]:cursor-pointer [&_button:hover]:[background:var(--chip)] [&_button:hover]:outline-none [&_button:focus-visible]:[background:var(--chip)] [&_button:focus-visible]:outline-none [&_button_span:first-child]:overflow-hidden [&_button_span:first-child]:text-ellipsis [&_button_span:first-child]:whitespace-nowrap [&_.danger]:[color:var(--danger)]" role="menu" style={{ left: picker.left, top: 34 }} data-testid="todo-devices">
          <div className="todo-menu-label [padding:3px_12px_1px] text-[11px] [color:var(--text-faint)]">同账号的其他设备</div>
          {others.length ? (
            others.map((d) => (
              <button key={d.device} type="button" role="menuitem" onClick={() => (setWhich(d.device), setPicker(null))}>
                <span>{d.name}</span>
                <span className="pad-hint [font-family:var(--font-code)] text-[10.5px] [color:var(--text-faint)]">{countOpen(todoDeviceList(d.device))} 项</span>
              </button>
            ))
          ) : (
            <div className="todo-menu-note [padding:4px_12px_6px] [color:var(--text-dim)] [line-height:1.5]">还没有别的设备用过待办。在另一台电脑上用同一个账号打开待办，它就会出现在这里。</div>
          )}
        </div>
      )}
      {menu && menuItem && (
        <div className="todo-menu absolute z-20 min-w-39 max-w-65 [padding:4px_0] [border:1px_solid_var(--border-strong)] [background:var(--panel)] [box-shadow:0_8px_22px_var(--shadow)] [font-size:var(--fs-cap)] [&_button]:flex [&_button]:justify-between [&_button]:gap-4 [&_button]:w-full [&_button]:[padding:4px_12px] [&_button]:border-0 [&_button]:bg-transparent [&_button]:[color:var(--text)] [&_button]:[font:inherit] [&_button]:text-left [&_button]:cursor-pointer [&_button:hover]:[background:var(--chip)] [&_button:hover]:outline-none [&_button:focus-visible]:[background:var(--chip)] [&_button:focus-visible]:outline-none [&_button_span:first-child]:overflow-hidden [&_button_span:first-child]:text-ellipsis [&_button_span:first-child]:whitespace-nowrap [&_.danger]:[color:var(--danger)]" role="menu" style={{ right: 12, top: Math.max(40, menu.top) }} data-testid="todo-menu">
          <div className="todo-menu-label [padding:3px_12px_1px] text-[11px] [color:var(--text-faint)]">移到</div>
          {targets.map((t) => (
            <button key={t.list} type="button" role="menuitem" onClick={() => moveTo(menuItem, t.list, t.name)}>
              {t.name}
            </button>
          ))}
          <div className="todo-menu-rule h-0.25 [margin:4px_0] [background:var(--border)]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void window.amo?.copyText?.(menuItem.text);
              setMenu(null);
              say({ text: "已复制这条" }, 2000);
            }}
          >
            复制这条
          </button>
          <button type="button" role="menuitem" onClick={() => (setEditing({ id: menuItem.id, text: menuItem.text }), setMenu(null))}>
            <span>改字</span>
            <span className="pad-hint [font-family:var(--font-code)] text-[10.5px] [color:var(--text-faint)]">F2</span>
          </button>
          {view.links[menuItem.id] && (
            <button
              type="button"
              role="menuitem"
              title="绑定在 Studio 的任务或会话的 ⋯ 里做；这里只能解除"
              onClick={() => {
                setMenu(null);
                todoUnbind(link, menuItem.id).then(() => say({ text: "已解除绑定" }, 2000), (err: unknown) => say({ text: message(err) }, 3000));
              }}
              data-testid="todo-unbind"
            >
              解除绑定
            </button>
          )}
          <div className="todo-menu-rule h-0.25 [margin:4px_0] [background:var(--border)]" />
          <button type="button" role="menuitem" className="danger" onClick={() => remove([menuItem], `已删除「${clip(menuItem.text)}」`)}>
            <span>删除</span>
            <span className="pad-hint [font-family:var(--font-code)] text-[10.5px] [color:var(--text-faint)]">Del</span>
          </button>
        </div>
      )}
      {toast && (
        <div className="todo-toast absolute [left:50%] bottom-12 z-30 [transform:translateX(-50%)] flex items-center gap-2.5 [max-width:calc(100%_-_32px)] [padding:4px_6px_4px_12px] [border-radius:var(--r-m)] [background:var(--text)] [color:var(--panel)] [font-size:var(--fs-cap)] whitespace-nowrap [&_button]:[padding:0_4px] [&_button]:border-0 [&_button]:bg-transparent [&_button]:[color:var(--panel)] [&_button]:[font:inherit] [&_button]:underline [&_button]:cursor-pointer" role="status" data-testid="todo-toast">
          {toast.text}
          {toast.undo && (
            <button type="button" onClick={toast.undo}>
              撤销
            </button>
          )}
        </div>
      )}

      <div className="pad-rule flex-none h-0.25 [margin:0_16px] [background:var(--border)] [.ns-root_>_&]:[margin:0_22px] [&:not(amo-x)]:[.ns-dialog_>_&]:[margin:0_18px]" aria-hidden="true" />
      <footer className="pad-foot flex items-center gap-1.5 h-10 [padding:0_10px_0_16px]">
        <span className={`pad-status min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [font-size:var(--fs-cap)] [color:var(--text-dim)] todo-status${status.bad ? " bad" : ""}`} data-testid="todo-status" title={status.text}>
          {signedOut || off ? status.text : `${openTotal} 项未完成 · ${status.text}`}
        </span>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        {!signedOut && !off && (
          <button type="button" className="btn-ghost small" disabled={!done.length} onClick={() => remove(done, `已清除 ${done.length} 条已完成`)}>
            清除已完成
          </button>
        )}
      </footer>
      {error && <div className="todo-error absolute left-4 right-4 bottom-11 [padding:4px_10px] [border-radius:var(--r-m)] [background:var(--tint)] [color:var(--danger)] [font-size:var(--fs-cap)]" role="alert">{error}</div>}
    </div>
  );
}

/**
 * An item bound to a Studio task (问题 #10, bound from the task's or session's ⋯ in Studio): its name, a click opens it
 * there. Grey when Studio said the task is gone; dim while Studio is not open.
 */
function BoundTag({ bound, studio, onOpen }: { bound: TodoLink; studio: boolean; onOpen(): void }) {
  const name = bound.sessionId ? `${bound.taskTitle || "未命名任务"} · ${bound.sessionTitle || "会话"}` : bound.taskTitle || "未命名任务";
  const title = bound.gone ? `「${name}」在 Studio 里已经不在了` : studio ? `在 Studio 里打开${bound.sessionId ? "这个会话" : "这个任务"}：${name}` : `绑定了 Studio 的「${name}」：打开 Studio 才能跳过去`;
  return (
    <button
      type="button"
      className="todo-link flex-none inline-flex items-center gap-0.75 [max-width:45%] h-4.5 mt-0.75 [padding:0_6px] [border:1px_solid_var(--border-strong)] [border-radius:9px] bg-transparent [color:var(--text-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[11px] cursor-pointer [&_span]:overflow-hidden [&_span]:text-ellipsis [&_span]:whitespace-nowrap [&_svg]:flex-none [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.4] [&_svg]:[stroke-linecap:round] hover:[background:var(--selected)] hover:[color:var(--text)] data-[off]:[border-style:dashed] data-[gone]:[color:var(--text-faint)] data-[gone]:[border-color:var(--border)] data-[gone]:[text-decoration:line-through]"
      data-gone={bound.gone ? "" : undefined}
      data-off={!studio && !bound.gone ? "" : undefined}
      title={title}
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      data-testid="todo-link"
    >
      <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1" />
      </svg>
      <span>{name}</span>
    </button>
  );
}

const clip = (s: string) => (s.length > 12 ? `${s.slice(0, 12)}…` : s);

/** The foot's status: ✓ / ◐ / ! with words (never colour alone). */
function statusLine(v: TodoView): { text: string; bad: boolean } {
  switch (v.status) {
    case "off":
      return { text: "待办已关闭", bad: false };
    case "signed-out":
      return { text: v.account ? `! ${v.message ?? "登录已失效"}` : "未登录", bad: !!v.account };
    case "syncing":
      return { text: "◐ 同步中", bad: false };
    case "offline":
      return { text: `! 连不上服务器${v.pending ? ` · ${v.pending} 条改动待提交` : ""}`, bad: true };
    case "error":
      return { text: `! ${v.message ?? "服务器出错"}${v.pending ? ` · ${v.pending} 条改动待提交` : ""}`, bad: true };
    case "synced":
      return v.message ? { text: `! ${v.message}`, bad: true } : { text: "✓ 已同步", bad: false };
  }
}
