import type { MailMessage, Session, Task } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { upsertById, useLiveResource } from "../host/live.js";

/** Mail left for a task or any of its sessions, kept live. */
export function useTaskMail(link: HostLink, task: Task, sessions: readonly Session[]) {
  const sessionIds = sessions.filter((s) => s.taskId === task.id).map((s) => s.id).join(",");
  const mine = new Set(sessionIds.split(",").filter(Boolean));
  const forThisTask = (m: MailMessage) => (m.to.kind === "task" ? m.to.taskId === task.id : m.to.kind === "session" && mine.has(m.to.sessionId));
  const [mail] = useLiveResource<readonly MailMessage[]>(
    {
      load: () => call(link, "GET /api/mail", {}, undefined, { forTask: task.id }),
      initial: [],
      onEvent: (cur, e) => (e.type === "mail.upserted" && forThisTask(e.mail) ? upsertById(cur, e.mail) : cur),
    },
    [link, task.id, sessionIds],
  );

  return mail;
}

interface MailPanelProps {
  mail: readonly MailMessage[];
  sessions: readonly Session[];
  tasks: readonly Task[];
  /** The session in view: task mail is forwarded into it. */
  current: Session | null;
  busy: boolean;
  onForward(mail: MailMessage, sessionId: string): void;
  onDismiss(mail: MailMessage): void;
}

/**
 * Messages agents left for this task or its sessions. Nothing enters a conversation until the person forwards it
 * ("转进对话"); "忽略" files it away.
 */
export function MailPanel({ mail, sessions, tasks, current, busy, onForward, onDismiss }: MailPanelProps) {
  const open = mail.filter((m) => m.state === "unread" || m.state === "read");
  if (!open.length) return null;
  const sessionTitle = (id: string) => sessions.find((s) => s.id === id)?.title || "会话";
  const from = (m: MailMessage) => {
    if (!m.fromSessionId) return "我";
    const task = tasks.find((t) => t.id === m.fromTaskId);
    return `${task?.title || "未命名任务"} · ${sessionTitle(m.fromSessionId)}`;
  };
  return (
    <section className="mail-panel flex flex-col gap-2 mb-3.5" aria-label="留言">
      <div className="anno-head flex items-baseline gap-2">
        <span className="anno-title font-semibold [font-size:var(--fs-sm)]">留言</span>
        <span className="anno-count text-[12px] [color:var(--text-dim)]" data-testid="mail-count">
          {open.length}
        </span>
      </div>
      {open.map((m) => {
        const target = m.to.kind === "session" ? m.to.sessionId : current && !current.archivedAt ? current.id : null;
        return (
          <div key={m.id} className={m.state === "unread" ? "mail-card flex flex-col gap-1.5 [padding:10px_12px] [border-radius:10px] [border:1px_solid_var(--border)] [background:var(--panel)] [&.unread]:[border-color:var(--attention-border)] unread" : "mail-card flex flex-col gap-1.5 [padding:10px_12px] [border-radius:10px] [border:1px_solid_var(--border)] [background:var(--panel)] [&.unread]:[border-color:var(--attention-border)]"} data-testid="mail-card">
            <span className="mail-route text-[12px] [color:var(--text-dim)] whitespace-nowrap overflow-hidden text-ellipsis">
              来自 {from(m)} → {m.to.kind === "session" ? sessionTitle(m.to.sessionId) : "本任务"}
            </span>
            <span className="mail-text text-[13px] whitespace-pre-wrap [word-break:break-word]">{m.text}</span>
            <div className="mail-actions flex items-center gap-2.5">
              <button
                type="button"
                className="btn-ghost small"
                disabled={busy || !target}
                title={target ? "作为一条消息发进会话" : "先选中这个任务里的一个会话"}
                onClick={() => target && onForward(m, target)}
              >
                转进{m.to.kind === "session" ? "对话" : "当前会话"}
              </button>
              <button type="button" className="link-btn" disabled={busy} onClick={() => onDismiss(m)}>
                忽略
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
