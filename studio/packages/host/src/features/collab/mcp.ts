import { digestSchema, digestText } from "../context/reports.js";
import { z } from "zod";
import type { Id, MailRecipient } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";
import { askPersonNow } from "../../core/squads.js";
import { write, writeAsync, type AmoTool, type ToolContext } from "../../mcp/tool-kit.js";

/** The AMO MCP tools of this feature (gathered in mcp/tools.ts). */
export function collabTools({ service, caller, ownTask }: ToolContext): AmoTool[] {
  return [
    {
      name: "task_note_add",
      title: "记进度",
      description: "Add a short progress note to your own AMO task (what was done, what is next, what blocks). The person sees it on the task page. Cannot move the task between board columns.",
      inputSchema: { text: z.string() },
      readOnly: false,
      autoApprove: true,
      run: (args) => write(caller, (c) => service.collab.addTaskNote(ownTask(c), { text: args.text, kind: "progress" }, c.sessionId)),
    },
    {
      name: "handoff_submit",
      title: "提交交接",
      description: "Save your handoff and report the notification separately. queued means waiting, delivered means handed to the runtime, neither means read. Supply a stable requestId for the first submission and reuse it if the response is lost (same content); use a new id for new work. Alternatively retry a saved note with retryNoteId. Unknown must be checked in the recipient conversation before retrying; no automatic resend.",
      inputSchema: { summary: z.string(), digest: digestSchema.optional(), stuck: z.boolean().optional(), retryNoteId: z.string().optional(), requestId: z.string().min(1).max(128).optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) => writeAsync(caller, async (c) => {
        const stuck = args.stuck === true;
        const summary = args.digest ? `${digestText(digestSchema.parse(args.digest))}\n${args.summary}` : args.summary;
        const { note, woke, notification, reused } = await service.collab.handoff(c.sessionId, summary, stuck, typeof args.retryNoteId === "string" ? args.retryNoteId : undefined, typeof args.requestId === "string" ? args.requestId : undefined);
        service.desk.noteHandoff(c.sessionId, note.text, note.handoffStuck ?? stuck, woke, { receipt: notification, retry: reused, noteId: note.id });
        return { ...note, saved: true, notification, retryNoteId: note.id };
      }),
    },
    {
      name: "mailbox_send",
      title: "留言",
      description:
        "Leave mail for a session, task or topic. Lead/member messages within the same squad automatically enter the recipient inbox; other mail stays unread until read or manually forwarded. delivery distinguishes stored, queued, delivered, failed and unknown; forwarded never means read. User pauses are respected. Tasks/topics are shared queues consumed by the first reader, not broadcasts: use toSessionId for directed work. Ordinary notifications remain allowed after mode changes; decisions follow the current role card.",
      inputSchema: { toSessionId: z.string().optional(), toTaskId: z.string().optional(), toTopicId: z.string().optional(), text: z.string() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          const to: MailRecipient | null =
            typeof args.toSessionId === "string"
              ? { kind: "session", sessionId: args.toSessionId }
              : typeof args.toTaskId === "string"
                ? { kind: "task", taskId: args.toTaskId }
                : typeof args.toTopicId === "string"
                  ? { kind: "topic", topicId: args.toTopicId }
                  : null;
          if (!to) throw new HostError("bad_request", "give toSessionId, toTaskId or toTopicId");
          const m = await service.collab.leaveMail(c.sessionId, to, args.text);
          const advice = to.kind === "session" ? askPersonNow(service.store, c.sessionId, to.sessionId) : null;
          return { id: m.id, to: m.to, state: m.state, delivery: m.delivery ?? { state: "stored", reason: "已存入共享或定向邮箱，尚未自动转发" }, ...(advice ? { advice } : {}) };
        }),
    },
    {
      name: "checklist_check",
      title: "勾清单",
      description: "Tick (or untick with done=false) a step of your own task's checklist; find the item ids with task_get. The person sees who ticked it.",
      inputSchema: { itemId: z.string(), done: z.boolean().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        write(caller, (c) => {
          const item = service.collab.setChecklistDone(String(args.itemId), args.done !== false, c.sessionId);
          return { id: item.id, text: item.text, done: item.done };
        }),
    },
    {
      name: "decision_request",
      title: "请求决策",
      description:
        "Ask the person to decide something you should not decide alone (offer short options when you can). It is shown in the workbench's question popup and the Focus window; it does not block your turn. While your turn goes on, the answer comes back as mail (mailbox_read); if your turn has ended before the person answers (or you have not read it by then), it comes into this conversation as a message.",
      inputSchema: { question: z.string().optional(), options: z.array(z.string()).optional(), notice: z.boolean().optional(), item: z.string().optional(), recommend: z.string().optional(), background: z.string().optional(), edit: z.string().optional(), withdraw: z.string().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        write(caller, (c) => {
          const id = typeof args.withdraw === "string" ? args.withdraw : typeof args.edit === "string" ? args.edit : null;
          const d = id
            ? service.collab.reviseDecision(c.sessionId, id, { ...args, withdraw: typeof args.withdraw === "string" })
            : service.collab.requestDecisionFromSession(c.sessionId, args.question, args.options, args.notice === true, args);
          return { id: d.id, state: d.state, note: "During this turn the answer arrives as mail (mailbox_read); after the turn it comes in as a message." };
        }),
    },
    {
      name: "mailbox_read",
      title: "读留言",
      description: "Read unread mail for your session and its task/topic, then mark it read. A task/topic inbox is shared: the first reader consumes it for all sessions, not a broadcast. Forwarded mail is already in the conversation inbox and is not returned here; forwarded does not prove it was read. Send to a specific session when that session must handle the message.",
      inputSchema: {},
      readOnly: false,
      autoApprove: true,
      run: () =>
        write(caller, (c) => {
          const title = (id: Id | null) => (id ? service.store.getSession(id)?.title || "会话" : "我（人）");
          return {
            // The text first: it is what the agent needs, the routing is context.
            messages: service.collab.readMailFromSession(c.sessionId).map((m) => ({
              id: m.id, readBySessionId: m.readBySessionId,
              text: m.text,
              from: m.fromSessionId ? { sessionId: m.fromSessionId, title: title(m.fromSessionId), taskId: m.fromTaskId, topicId: m.fromTopicId ?? null } : "person",
              to: m.to,
              at: m.createdAt,
            })),
          };
        }),
    },
  ];
}
