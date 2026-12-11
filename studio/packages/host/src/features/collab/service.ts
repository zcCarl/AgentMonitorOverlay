import { inTurn, type Id, type MessageOrigin, type MessageDelivery, type TaskNote, type MailMessage, type MailRecipient, type DecisionRequest, type ChecklistItem, type Session } from "@amo-studio/protocol";
import { asksLeadFirst, memberOfLead, squadPlace, squadTag } from "../../core/squads.js";
import { newId } from "../../store/store.js";
import { HostError, boundedText, MAX_NOTE_CHARS, MAX_QUESTION_CHARS, MAX_OPTION_CHARS } from "../../core/shared.js";
import { Feature } from "../../core/feature.js";
import { createHash } from "node:crypto";

/** Collaboration (stage 5): notes and handoffs, mail, decision requests, checklists. */
export class CollabFeature extends Feature<"sessions"> {
  private readonly forwarding = new Map<Id, { target: unknown; result: Promise<MailMessage> }>();
  taskNotes(taskId: Id): TaskNote[] {
    this.requireTask(taskId);
    return this.store.listTaskNotes(taskId);
  }

  /** A note on a task, by the person (`sessionId` null) or by a session of that task. */
  addTaskNote(taskId: Id, input: { text?: unknown; kind?: TaskNote["kind"] }, sessionId: Id | null = null): TaskNote {
    this.requireTask(taskId);
    const text = boundedText(input?.text, "text", MAX_NOTE_CHARS);
    if (sessionId && this.requireSession(sessionId).taskId !== taskId) throw new HostError("bad_request", "a session can only write to its own task (topic sessions have none; leave mail instead)");
    const note: TaskNote = { id: newId("note"), taskId, sessionId, kind: input.kind === "handoff" ? "handoff" : "progress", text, createdAt: new Date().toISOString() };
    this.store.addTaskNote(note);
    this.publish({ type: "task.note.added", note });
    return note;
  }

  /**
   * Mail by recipient; `forTaskId` / `forTopicId`: everything left for that task or topic or for any of its own
   * sessions.
   */
  mail(filter: { sessionId?: Id; taskId?: Id; topicId?: Id; forTaskId?: Id; forTopicId?: Id; states?: MailMessage["state"][] } = {}): MailMessage[] {
    const { forTaskId, forTopicId, ...rest } = filter;
    if (!forTaskId && !forTopicId) return this.store.listMail(rest);
    const sessions = new Set(this.store.listSessions(forTaskId ? { taskId: forTaskId } : { topicId: forTopicId! }).map((s) => s.id));
    return this.store
      .listMail(rest.states ? { states: rest.states } : {})
      .filter((m) => (m.to.kind === "session" ? sessions.has(m.to.sessionId) : m.to.kind === "task" ? m.to.taskId === forTaskId : m.to.topicId === forTopicId));
  }

  /** Leaves a message for a session or a task. `fromSessionId` null: from the person. */
  sendMail(fromSessionId: Id | null, to: unknown, textIn: unknown, report?: { id: Id; origin: MessageOrigin }): MailMessage {
    const text = boundedText(textIn, "text", MAX_NOTE_CHARS + (report ? 10_000 : 0));
    const recipient = this.validRecipient(to);
    const from = fromSessionId ? this.requireSession(fromSessionId) : null;
    if (from && recipient.kind === "session" && recipient.sessionId === from.id) throw new HostError("bad_request", "a session cannot leave mail for itself");
    const mail: MailMessage = {
      id: report?.id ?? newId("mail"),
      ...(report ? { origin: report.origin } : {}),
      fromSessionId: from?.id ?? null,
      fromTaskId: from?.taskId ?? null,
      fromTopicId: from?.topicId ?? null,
      to: recipient,
      text,
      state: "unread",
      createdAt: new Date().toISOString(),
      handledAt: null,
    };
    this.store.putMail(mail);
    this.publish({ type: "mail.upserted", mail });
    return mail;
  }

  updateMail(id: Id, state: unknown): MailMessage {
    if (state !== "read" && state !== "dismissed") throw new HostError("bad_request", "state must be read or dismissed");
    return this.setMailState(this.requireMail(id), state);
  }

  /**
   * The person puts a message into a conversation; it goes in as a user message, marked as coming from AMO mail —
   * through the session's inbox (2026-11-04): an agent's words, so once the session's turn is over (立即发送 on the row
   * sends it at once).
   */
  async forwardMail(id: Id, input: { sessionId?: unknown } = {}): Promise<MailMessage> {
    const mail = this.requireMail(id);
    const target = mail.to.kind === "session" ? mail.to.sessionId : input.sessionId;
    const active = this.forwarding.get(id);
    if (active) {
      if (active.target !== target) throw new HostError("conflict", "这条留言正在转入另一个会话，请等待结果后核对原消息");
      return active.result;
    }
    const result = this.forwardOneMail(id, input).finally(() => this.forwarding.delete(id));
    this.forwarding.set(id, { target, result });
    return result;
  }

  private async forwardOneMail(id: Id, input: { sessionId?: unknown }): Promise<MailMessage> {
    const mail = this.requireMail(id);
    if (mail.state === "forwarded" && !mail.delivery?.itemId) throw new HostError("conflict", "this message was already forwarded");
    if (mail.delivery?.itemId && ["queued", "delivered", "unknown"].includes(mail.delivery.state) && !this.store.getItem(mail.delivery.itemId)) {
      const next: MailMessage = { ...mail, delivery: { ...mail.delivery, state: "unknown", reason: "原投递记录已不存在，不能据此重新发送；请先核对接收会话。" } };
      this.store.putMail(next);
      this.publish({ type: "mail.upserted", mail: next });
      return next;
    }
    const target = mail.to.kind === "session" ? mail.to.sessionId : typeof input.sessionId === "string" ? input.sessionId : null;
    if (!target) throw new HostError("bad_request", "name the session to forward this message to");
    const session = this.requireSession(target);
    if (mail.to.kind === "task" && session.taskId !== mail.to.taskId) throw new HostError("bad_request", "that session is not part of the task the message was left for");
    if (mail.to.kind === "topic" && session.topicId !== mail.to.topicId) throw new HostError("bad_request", "that session is not one of the topic's own sessions");
    const priorItem = this.store.getItem(`i-delegation-mail-${mail.id}`);
    if (priorItem && priorItem.sessionId !== target) throw new HostError("conflict", "这条留言已关联另一个会话中的消息，不能改收件人后重新发送");
    let delivery: MessageDelivery;
    try { delivery = await this.f.sessions.inbox.put(target, this.mailAsMessage(mail), this.mailOrigin(mail), `i-delegation-mail-${mail.id}`); }
    catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      delivery = { state: reason.includes("delivery_unknown") ? "unknown" : "failed", sessionId: target, itemId: `i-delegation-mail-${mail.id}`, reason };
    }
    const accepted = delivery.state === "queued" || delivery.state === "delivered";
    const latest = this.requireMail(id);
    const next: MailMessage = { ...latest, delivery, ...(accepted && latest.state !== "dismissed" ? { state: "forwarded", handledAt: new Date().toISOString() } : {}) };
    this.store.putMail(next);
    this.publish({ type: "mail.upserted", mail: next });
    return next;
  }

  /** Mail an agent reads for itself (`mailbox_read`): its own and its owner's unread messages, then marked read. */
  readMailFromSession(sessionId: Id): MailMessage[] {
    const s = this.requireSession(sessionId);
    const unread = this.store.listMail({ sessionId, ...(s.taskId ? { taskId: s.taskId } : s.topicId ? { topicId: s.topicId } : {}), states: ["unread"] });
    return unread.filter(m => !this.forwarding.has(m.id)).map((m) => this.setMailState({ ...m, readBySessionId: sessionId }, "read"));
  }

  decisions(filter: { state?: DecisionRequest["state"]; sessionId?: Id } = {}): DecisionRequest[] {
    return this.store.listDecisions(filter).filter((d) => !filter.sessionId || d.sessionId === filter.sessionId);
  }

  requestDecisionFromSession(sessionId: Id, questionIn: unknown, optionsIn: unknown, notice = false, details: { recommend?: unknown; background?: unknown; item?: unknown } = {}): DecisionRequest {
    const s = this.requireSession(sessionId);
    const question = boundedText(questionIn, "question", MAX_QUESTION_CHARS);
    const options = Array.isArray(optionsIn) ? optionsIn.filter((o): o is string => typeof o === "string" && !!o.trim()).map((o) => o.trim().slice(0, MAX_OPTION_CHARS)).slice(0, 6) : [];
    const askLead = asksLeadFirst(this.store, sessionId);
    if (askLead) throw new HostError("bad_request", askLead);
    const place = squadPlace(this.store, sessionId);
    if (notice && place?.role === "lead") throw new HostError("bad_request", "领队的知会请用 desk_tell");
    if (notice && options.length) throw new HostError("bad_request", "知会不需要选择，去掉 options");
    const squad = squadTag(this.store, sessionId);
    if (squad && typeof details.item === "string" && details.item.trim()) squad.item = details.item.trim().slice(0, 120);
    const extras = this.decisionDetail(options, details);

    const d: DecisionRequest = { id: newId("dec"), sessionId, taskId: s.taskId, topicId: s.topicId, question, options, ...extras, ...(squad ? { squad } : {}), ...(notice ? { notice: true } : {}), state: "open", answer: null, createdAt: new Date().toISOString(), answeredAt: null };
    this.store.putDecision(d);
    this.publish({ type: "decision.upserted", decision: d });
    return d;
  }

  private decisionDetail(options: string[], details: { recommend?: unknown; background?: unknown }): { recommend?: string; detail?: string } {
    const recommend = typeof details.recommend === "string" ? details.recommend.trim() : "";
    if (recommend && !options.includes(recommend)) throw new HostError("bad_request", "推荐项必须是已有选项");
    const detail = typeof details.background === "string" ? details.background.trim().slice(0, 2000) : "";
    return { ...(recommend ? { recommend } : {}), ...(detail ? { detail } : {}) };
  }

  reviseDecision(sessionId: Id, id: Id, input: { withdraw?: boolean; question?: unknown; options?: unknown; notice?: unknown; recommend?: unknown; background?: unknown }): DecisionRequest {
    const d = this.requireDecision(id);
    if (d.sessionId !== sessionId) throw new HostError("bad_request", "只能撤回或修改自己提的问题");
    if (d.state !== "open") throw new HostError("conflict", d.notice ? "这条知会已知道了" : "这个问题已经处理");
    let next: DecisionRequest;
    if (input.withdraw) next = { ...d, state: "withdrawn", withdrawnAt: new Date().toISOString() };
    else {
      if (input.notice !== undefined && input.notice !== !!d.notice) throw new HostError("bad_request", "知会和提问不能互相转换");
      const question = input.question === undefined ? d.question : boundedText(input.question, "question", MAX_QUESTION_CHARS);
      const options = input.options === undefined ? d.options : Array.isArray(input.options) ? input.options.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, MAX_OPTION_CHARS)).slice(0, 6) : [];
      if (d.notice && options.length) throw new HostError("bad_request", "知会不需要选择");
      const recommend = input.recommend ?? (d.recommend && options.includes(d.recommend) ? d.recommend : undefined);
      const details = this.decisionDetail(options, { recommend, background: input.background ?? d.detail });
      next = { ...d, question, options, recommend: undefined, detail: undefined, ...details, editedAt: new Date().toISOString() };
    }
    this.store.putDecision(next);
    this.publish({ type: "decision.upserted", decision: next });
    return next;
  }

  answerDecision(id: Id, answerIn: unknown): DecisionRequest {
    const d = this.store.getDecision(id);
    if (!d) throw new HostError("not_found", `decision ${id} not found`);
    if (d.state !== "open") throw new HostError("conflict", "this decision was already answered");
    const answer = boundedText(answerIn, "answer", MAX_QUESTION_CHARS);
    const mail = this.sendMail(null, { kind: "session", sessionId: d.sessionId }, d.notice ? `你知会我的「${d.question}」，我回一句：${answer}` : `针对你的问题「${d.question}」，我的决定：${answer}`);
    const next: DecisionRequest = { ...d, state: "answered", answer, answeredAt: new Date().toISOString(), mailId: mail.id };
    this.store.putDecision(next);
    this.publish({ type: "decision.upserted", decision: next });
    this.deliverAnswer(next);
    return next;
  }

  seeNotice(id: Id): DecisionRequest {
    const d = this.requireDecision(id);
    if (!d.notice) throw new HostError("bad_request", "这不是知会，需要回复");
    if (d.state !== "open") return d;
    const next: DecisionRequest = { ...d, state: "answered", answeredAt: new Date().toISOString() };
    this.store.putDecision(next);
    this.publish({ type: "decision.upserted", decision: next });
    return next;
  }

  declineDecision(id: Id, reasonIn: unknown): DecisionRequest {
    const d = this.requireDecision(id);
    if (d.notice) return this.seeNotice(id);
    if (d.state !== "open") throw new HostError("conflict", "这个问题已经处理");
    const reason = typeof reasonIn === "string" ? reasonIn.trim().slice(0, 500) : "";
    const mail = this.sendMail(null, { kind: "session", sessionId: d.sessionId }, `针对你的问题「${d.question}」，我没答${reason ? `：${reason}` : "。"}`);
    const next: DecisionRequest = { ...d, state: "declined", answeredAt: new Date().toISOString(), mailId: mail.id, ...(reason ? { declineReason: reason } : {}) };
    this.store.putDecision(next);
    this.publish({ type: "decision.upserted", decision: next });
    this.deliverAnswer(next);
    return next;
  }

  private requireDecision(id: Id): DecisionRequest {
    const d = this.store.getDecision(id);
    if (!d) throw new HostError("not_found", `decision ${id} not found`);
    return d;
  }

  async handoff(sessionId: Id, summary: unknown, stuck: boolean, retryNoteId?: string, requestId?: string): Promise<{ note: TaskNote; woke: boolean; notification: MessageDelivery; reused: boolean }> {
    const s = this.requireSession(sessionId);
    const text = boundedText(summary, "summary", MAX_NOTE_CHARS);
    if (!s.taskId && !s.squadId) throw new HostError("bad_request", "这个会话不属于任务或小队");
    if (retryNoteId && requestId) throw new HostError("bad_request", "retryNoteId 和 requestId 只能使用一个");
    const id = retryNoteId ?? (requestId ? `note-handoff-${createHash("sha256").update(`${sessionId}:${boundedText(requestId, "requestId", 128)}`).digest("hex")}` : newId("note"));
    const prior = retryNoteId || requestId ? this.store.listSessionNotes(sessionId).find(n => n.id === id && n.kind === "handoff") : undefined;
    if (retryNoteId && !prior) throw new HostError("not_found", "只能重试本会话已有的交接记录");
    if (requestId && prior && (prior.text !== text || prior.handoffStuck !== stuck)) throw new HostError("conflict", "这个 requestId 已用于另一份交接内容；新的交接请使用新的 requestId");
    const inbox = this.f.sessions.inbox;
    const note: TaskNote = prior ?? { id, taskId: s.taskId, sessionId, kind: "handoff", handoffStuck: stuck, handoffReportTo: inbox.handoffRecipient(s, stuck), text, createdAt: new Date().toISOString() };
    if (!prior) {
      this.store.addTaskNote(note);
      this.publish({ type: "task.note.added", note });
    }
    const notification = await inbox.notifyHandoff(s, note.text, note.handoffStuck ?? stuck, note.handoffReportTo, `note:${note.id}`);
    return { note, woke: notification.state === "delivered", notification, reused: !!prior };
  }

  async leaveMail(sessionId: Id, to: MailRecipient, text: unknown): Promise<MailMessage> {
    const lead = to.kind === "session" && memberOfLead(this.store, sessionId, to.sessionId);
    const member = to.kind === "session" && memberOfLead(this.store, to.sessionId, sessionId);
    const mail = this.sendMail(sessionId, to, text);
    return lead || member ? this.forwardMail(mail.id) : mail;
  }

  /**
   * decision_request does not hold the turn, so the answer often comes after the turn ended — and then it sat in the
   * mailbox unread with nothing happening (2026-11-05, the user: "回复过慢，在会话结束之后才选完，则没有任何反应"; a
   * Codex session of 10-22 and a DSH one of 10-27 still had theirs unread). The answer stays mail while the turn runs
   * (mailbox_read finds it there); once the session is out of its turn and has not read it, it goes into the
   * conversation as a message (the inbox: held while the session is not free, see sessions/inbox.ts).
   */
  watchAnswers(): void {
    this.host.on("event", (e) => {
      if ((e.type === "item.updated" || e.type === "item.appended") && e.item.id.startsWith("i-delegation-mail-")) this.refreshMailDelivery(e.item.sessionId, e.item.id);
      if (e.type === "session.upserted" && this.answersFor.has(e.session.id) && !inTurn(e.session.status)) this.forwardAnswers(e.session);
    });
    // Inbox recovery runs before this listener is installed; reconcile its durable markers by indexed item id.
    for (const mail of this.store.listMail()) if (mail.delivery?.itemId && mail.delivery.sessionId && this.store.getSession(mail.delivery.sessionId) && this.store.getItem(mail.delivery.itemId)) this.refreshMailDelivery(mail.delivery.sessionId, mail.delivery.itemId);
    // Answers a Host before a restart had not handed on yet (a decision without mailId predates this: left as it was).
    for (const d of this.store.listDecisions()) if ((d.state === "answered" || d.state === "declined") && d.mailId && this.store.getMail(d.mailId)?.state === "unread") this.deliverAnswer(d);
  }

  private refreshMailDelivery(sessionId: Id, itemId: Id): void {
    const mail = this.store.getMail(itemId.slice("i-delegation-mail-".length));
    if (!mail || mail.state === "dismissed") return;
    const delivery = this.f.sessions.inbox.receipt(sessionId, itemId);
    if (JSON.stringify(delivery) === JSON.stringify(mail.delivery)) return;
    const next = { ...mail, delivery };
    this.store.putMail(next);
    this.publish({ type: "mail.upserted", mail: next });
  }

  /** Sessions with an answered decision still to hand on: session id -> mail ids. */
  private readonly answersFor = new Map<Id, Set<Id>>();

  private deliverAnswer(d: DecisionRequest): void {
    const s = this.store.getSession(d.sessionId);
    // A subagent cannot take a message of its own, an archived session none: the answer stays mail, as before.
    if (!d.mailId || !s || s.archivedAt || s.kind === "sub") return;
    const ids = this.answersFor.get(s.id) ?? new Set<Id>();
    ids.add(d.mailId);
    this.answersFor.set(s.id, ids);
    if (!inTurn(s.status)) this.forwardAnswers(s);
  }

  private forwardAnswers(s: Session): void {
    const ids = this.answersFor.get(s.id);
    this.answersFor.delete(s.id);
    for (const id of ids ?? []) {
      if (this.store.getMail(id)?.state !== "unread") continue; // read with mailbox_read during the turn
      void this.forwardMail(id).catch((err: unknown) => this.log(`${s.id}: the answer to a decision could not go into the session: ${err instanceof Error ? err.message : String(err)}`));
    }
  }

  /** Who a forwarded 留言 is from, as its row in the conversation says (2026-11-15, MessageOrigin). */
  private mailOrigin(mail: MailMessage): MessageOrigin {
    if (mail.origin) return mail.origin;
    if (!mail.fromSessionId) return { kind: "mail", from: "我" };
    const from = this.store.getSession(mail.fromSessionId);
    return { kind: "mail", from: `会话「${from?.title || "会话"}」`, sessionId: mail.fromSessionId };
  }

  private mailAsMessage(mail: MailMessage): string {
    if (mail.origin?.kind === "report") return mail.text;
    if (!mail.fromSessionId) return `[AMO 留言] 来自我：\n\n${mail.text}`;
    const from = this.store.getSession(mail.fromSessionId);
    if (mail.fromTopicId) {
      const topic = this.store.getTopic(mail.fromTopicId);
      return `[AMO 留言] 来自专题「${topic?.title || "未命名专题"}」的会话「${from?.title || "会话"}」：\n\n${mail.text}`;
    }
    const task = mail.fromTaskId ? this.store.getTask(mail.fromTaskId) : undefined;
    return `[AMO 留言] 来自任务「${task?.title || "未命名任务"}」的会话「${from?.title || "会话"}」：\n\n${mail.text}`;
  }

  private setMailState(mail: MailMessage, state: MailMessage["state"]): MailMessage {
    if (mail.state === state) return mail;
    const next: MailMessage = { ...mail, state, handledAt: new Date().toISOString() };
    this.store.putMail(next);
    this.publish({ type: "mail.upserted", mail: next });
    return next;
  }

  private requireMail(id: Id): MailMessage {
    const m = this.store.getMail(id);
    if (!m) throw new HostError("not_found", `mail ${id} not found`);
    return m;
  }

  private validRecipient(to: unknown): MailRecipient {
    const r = to as Partial<{ kind: string; sessionId: string; taskId: string; topicId: string }> | null;
    if (r?.kind === "session" && typeof r.sessionId === "string") {
      this.requireSession(r.sessionId);
      return { kind: "session", sessionId: r.sessionId };
    }
    if (r?.kind === "task" && typeof r.taskId === "string") {
      this.requireTask(r.taskId);
      return { kind: "task", taskId: r.taskId };
    }
    if (r?.kind === "topic" && typeof r.topicId === "string") {
      this.requireTopic(r.topicId);
      return { kind: "topic", topicId: r.topicId };
    }
    throw new HostError("bad_request", "to must be { kind: \"session\", sessionId }, { kind: \"task\", taskId } or { kind: \"topic\", topicId }");
  }

  checklist(taskId?: Id): ChecklistItem[] {
    if (taskId) this.requireTask(taskId);
    return this.store.listChecklist(taskId);
  }

  /** Ticks or unticks a checklist step; a session may only tick its own task's steps. */
  setChecklistDone(id: Id, done: unknown, sessionId: Id | null = null): ChecklistItem {
    const item = this.store.getChecklistItem(id);
    if (!item) throw new HostError("not_found", `checklist item ${id} not found`);
    if (typeof done !== "boolean") throw new HostError("bad_request", "done must be true or false");
    if (sessionId && this.requireSession(sessionId).taskId !== item.taskId) throw new HostError("bad_request", "a session can only tick its own task's checklist");
    const next: ChecklistItem = { ...item, done, doneBySessionId: done ? sessionId : null, doneAt: done ? new Date().toISOString() : null };
    this.store.putChecklistItem(next);
    this.publish({ type: "checklist.upserted", item: next });
    return next;
  }
}
