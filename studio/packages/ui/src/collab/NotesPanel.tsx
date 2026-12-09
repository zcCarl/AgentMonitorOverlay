import { useState } from "react";
import type { Session, TaskNote } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { useLiveResource } from "../host/live.js";
import { relativeTime } from "../lib/status.js";

/** Progress notes and handoff summaries of a task, kept live. */
export function useTaskNotes(link: HostLink, taskId: string) {
  const [notes] = useLiveResource<readonly TaskNote[]>(
    {
      load: () => call(link, "GET /api/tasks/:id/notes", { id: taskId }),
      initial: [],
      onEvent: (cur, e) => (e.type === "task.note.added" && e.note.taskId === taskId && !cur.some((n) => n.id === e.note.id) ? [...cur, e.note] : cur),
    },
    [link, taskId],
  );
  return notes;
}

const SHOWN = 5;

/**
 * "进度": what sessions (and the person) recorded on the task. The latest handoff summary stays on top because it is
 * what the next session needs; progress notes follow, newest first.
 */
export function NotesPanel({ link, taskId, notes, sessions }: { link: HostLink; taskId: string; notes: readonly TaskNote[]; sessions: readonly Session[] }) {
  const [text, setText] = useState("");
  const [all, setAll] = useState(false);
  const author = (n: TaskNote) => (n.sessionId ? sessions.find((s) => s.id === n.sessionId)?.title || "会话" : "我");
  const handoff = [...notes].reverse().find((n) => n.kind === "handoff");
  const rest = [...notes].reverse().filter((n) => n !== handoff);
  const shown = all ? rest : rest.slice(0, SHOWN);
  const add = () => {
    const value = text.trim();
    if (!value) return;
    setText("");
    void call(link, "POST /api/tasks/:id/notes", { id: taskId }, { text: value }).catch(() => setText(value));
  };
  return (
    <section className="mail-panel flex flex-col gap-2 mb-3.5" aria-label="进度">
      <div className="anno-head flex items-baseline gap-2">
        <span className="anno-title font-semibold [font-size:var(--fs-sm)]">进度</span>
        <span className="anno-count text-[12px] [color:var(--text-dim)]" data-testid="note-count">
          {notes.length}
        </span>
      </div>
      {handoff && (
        <div className="note-card flex flex-col gap-1 [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] [&.handoff]:[border-color:var(--primary)] [&.handoff.old]:[border-color:var(--border)] handoff" data-testid="handoff-note">
          <span className="mail-route text-[12px] [color:var(--text-dim)] whitespace-nowrap overflow-hidden text-ellipsis">
            交接摘要 · {author(handoff)} · {relativeTime(handoff.createdAt)}
          </span>
          <span className="mail-text text-[13px] whitespace-pre-wrap [word-break:break-word]">{handoff.text}</span>
        </div>
      )}
      {shown.map((n) => (
        <div key={n.id} className={n.kind === "handoff" ? "note-card flex flex-col gap-1 [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] [&.handoff]:[border-color:var(--primary)] [&.handoff.old]:[border-color:var(--border)] handoff old" : "note-card flex flex-col gap-1 [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] [&.handoff]:[border-color:var(--primary)] [&.handoff.old]:[border-color:var(--border)]"} data-testid="task-note">
          <span className="mail-route text-[12px] [color:var(--text-dim)] whitespace-nowrap overflow-hidden text-ellipsis">
            {n.kind === "handoff" ? "较早的交接 · " : ""}
            {author(n)} · {relativeTime(n.createdAt)}
          </span>
          <span className="mail-text text-[13px] whitespace-pre-wrap [word-break:break-word]">{n.text}</span>
        </div>
      ))}
      {rest.length > SHOWN && (
        <button type="button" className="link-btn" onClick={() => setAll(!all)}>
          {all ? "收起" : `还有 ${rest.length - SHOWN} 条`}
        </button>
      )}
      <form
        className="decision-answer flex gap-1.5 [&_.field]:flex-1 [&_.field]:min-w-0"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input className="field" value={text} onChange={(e) => setText(e.target.value)} placeholder="记一笔进度" aria-label="记一笔进度" />
        <button type="submit" className="btn-ghost small" disabled={!text.trim()}>
          记下
        </button>
      </form>
    </section>
  );
}
