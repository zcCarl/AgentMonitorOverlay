import { recordPromptPart } from "../context/diagnostics.js";
import { governanceEnabled } from "../model-selection/policy.js";
import { contextCompacting } from "../context/policy.js";
import { requestStageCompact } from "../context/policy.js";
import { reportPreview } from "../context/reports.js";
import { inTurn, type Id, type MessageOrigin, type Session, type SessionItem } from "@amo-studio/protocol";
import { newId, type SessionItemInput } from "../../store/store.js";
import { Feature, type FeatureHost } from "../../core/feature.js";
import { reportWhenFor, type SessionsFeature } from "./service.js";
import { REPORT_PERSON_KEY } from "../../core/shared.js";
import { personTyped, memberOfLead } from "../../core/squads.js";
const PERSON_SHOWN = 8;
const PERSON_LINE_MAX = 600;
const REPORT_MAX = 4000;
import { HostError, isRemoteCopy } from "../../core/shared.js";
import { assertDelegationAccepted, delegationStatus } from "./delegation-delivery.js";
import { notificationReceipt } from "./notification.js";
import type { MessageDelivery } from "@amo-studio/protocol";

// 会话收件箱 (2026-11-04, plans/done/message-delivery.md): messages from agents and from Studio itself — a 中转 reply, 值守
// going on in a session, 传话 (task_message), a forwarded mail, session_send, session_start's report — go into the
// conversation at once as a row `delivery: "held"` (「等这一轮结束后送进去」) and are sent once the session is free: not in
// a turn, not waiting on the person, not handed to a terminal. Before, each place called sendMessage as the person's
// messages do: steered into a Codex turn mid-step, queued in memory only for DSH (and lost on an error), and a 中转
// reply that could not go in was lost after the relay had marked it taken. Only session_send waited, in its own kv.
//
// The row is the message (the store keeps it); kv `sessions.inbox` lists the sessions that have some, so a Host
// restart goes on sending. One that cannot go in becomes 没送到 with a line saying why (重新发送 tries again); an
// archived session's become 没送到 too. A copy of a remote session is not held here: its rows are the other computer's.

const GOVERNANCE_PAUSED_KEY = "governance:paused:";
const INBOX_KEY = "sessions.inbox";
/** session_send's queue before the inbox (2026-11-01..11-04): session id → texts. Moved into the inbox at start. */
const PEER_QUEUE_KEY = "sessions.peer-queue";
/** How long the next held message waits for the turn the first one started to show (see deliver). */
const TURN_SEEN_MS = 3000;
/**
 * 打字时不插队 (2026-11-15, plans/collab-framework.md): how long after the person last touched a session's composer what
 * comes for it is still held. Long enough to write a careful answer, short enough that a box left with half a line
 * does not keep a reply out for the afternoon. Behind 设置 → 测试功能 → 打字时不插队 (off by default; the user,
 * 2026-11-15, the day it shipped: 「这个可以先去掉，等我体验一段时间」).
 */
export const TYPING_HOLD_MS = 5 * 60_000;

export class SessionInbox extends Feature<"collab"> {
  constructor(
    host: FeatureHost<"collab">,
    /** The feature the inbox is part of (it sends through it). */
    private readonly sessions: SessionsFeature,
  ) {
    super(host);
  }

  /**
   * What the person said to it directly since it last woke its caller (R3-4 第二批 a: the AMO 维护 领队 stopped a 队员 that
   * was following the person's own words, which it had not seen). Its own messages: a user item with no origin (not
   * another session's, not a report), not its first message (its starter's). The newest few, each on one line. By the
   * items' order (seq), not their times: a runtime may store a message after its turn.
   */
  personSince(s: Session): string {
    const key = REPORT_PERSON_KEY + s.id;
    const marked = this.store.getKv(key)?.value;
    const after = marked !== undefined ? Number(marked) || 0 : this.personToldBefore(s);
    const users = this.store.findItems(s.id, "user", {}, { after });
    const first = this.store.findItems(s.id, "user", {}, { limit: 1 })[0]?.id;
    const last = users.at(-1);
    if (last) this.store.setKv(key, String(last.seq));
    const said = users.flatMap((u) => {
      const text = u.id !== first ? personTyped(u) : null;
      return text ? [{ createdAt: u.createdAt, text }] : [];
    });
    if (!said.length) return "";
    const shown = said.slice(-PERSON_SHOWN);
    const when = (iso: string) => {
      const d = new Date(iso);
      return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    const line = (t: string) => {
      const one = t.trim().replace(/\s*\n\s*/g, " / ");
      return one.length > PERSON_LINE_MAX ? `${one.slice(0, PERSON_LINE_MAX)}…` : one;
    };
    return [
      "",
      "",
      `【这段时间人直接对它说过的话（${said.length} 条）：它照这些做的，不算越权】`,
      ...(said.length > shown.length ? [`（前面还有 ${said.length - shown.length} 条，见它的对话）`] : []),
      ...shown.map((u) => `- ${when(u.createdAt)}：${line(u.text)}`),
    ].join("\n");
  }

  /**
   * Where personSince starts for a session with no mark yet: after its last report to its caller, or from its start when
   * it never reported. R3-22 (2026-12-05): the mark came with R3-4 第二批, and the first report of a session started
   * before then carried every word since its start — the AMO 维护 领队 got 「12-03 21:07：先修 main.ts:613…」 with a report
   * of 12-04, said a day before, long dealt with. By the times here: a report has no item of the session to count by.
   */
  private personToldBefore(s: Session): number {
    const last = this.store
      .listMail({ sessionId: s.reportTo! })
      .filter((m) => m.fromSessionId === s.id && m.to.kind === "session" && m.to.sessionId === s.reportTo)
      .at(-1);
    if (!last) return 0;
    return this.store.findItems(s.id, "user").filter((u) => u.createdAt <= last.createdAt).at(-1)?.seq ?? 0;
  }

  async reportHandoff(sessionId: Id, summary: string, stuck: boolean, ref?:string): Promise<boolean> {
    const s = this.store.getSession(sessionId);
    if (!s) return false;
    const receipt = await this.notifyHandoff(s, summary, stuck, this.handoffRecipient(s, stuck), ref);
    return receipt.state === "delivered";
  }

  handoffRecipient(s: Session, stuck: boolean): Id | null {
    if (s.archivedAt || isRemoteCopy(s) || (!stuck && reportWhenFor(this.store, s.id) !== "handoff")) return null;
    return s.reportTo ?? null;
  }

  async notifyHandoff(s: Session, summary: string, stuck: boolean, originalTarget: Id | null | undefined, ref?: string): Promise<MessageDelivery> {
    requestStageCompact(this.store,s.id,ref??summary.slice(0,100));
    this.sessions.scheduleCompact(s.id);
    if (s.archivedAt || isRemoteCopy(s)) return { state: "not-requested", reason: "已归档会话或远程副本不发送交接通知" };
    if(ref&&governanceEnabled(this.store))summary=reportPreview(summary,undefined,ref).text;
    const mailId = ref ? `mail-handoff-${ref}` : newId("mail");
    const itemId = `i-delegation-mail-${mailId}`;
    const existing = this.store.getMail(mailId);
    const target = existing ? (existing.to.kind === "session" ? existing.to.sessionId : undefined) : originalTarget;
    if (target === undefined) return { state: "unknown", reason: "无法从交接记录或原邮件确认收件会话。请先核对原通知，再决定是否另行留言。" };
    if (target === null) return { state: "not-requested", reason: "首次交接未配置接收方或使用逐轮汇报" };
    try {
      if (!existing) this.store.transaction(() => {
        const text = `【你开的会话「${s.title || "未命名会话"}」（${s.id}）${stuck ? "卡住了" : "交接了"}】\n${summary}${memberOfLead(this.store, s.id, target) ? this.personSince({ ...s, reportTo: target }) : ""}`;
        this.f.collab.sendMail(s.id, { kind: "session", sessionId: target }, text, { id: mailId, origin: { kind: "report", from: s.title || "未命名会话", sessionId: s.id, state: stuck ? "failed" : "done" } });
      });
      const sent = await this.f.collab.forwardMail(mailId);
      return sent.delivery!;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return { state: reason.includes("delivery_unknown") ? "unknown" : "failed", sessionId: target, itemId, reason };
    }
  }

  checkReport(s: Session): void {
    // A copy of a remote session (远程 step 2) is reported where it runs, never again from here.
    if (isRemoteCopy(s)) return;
    if (!s.reportTo || s.archivedAt || !(s.status === "idle" || s.status === "completed" || s.status === "interrupted" || s.status === "error")) return;
    const [turn] = this.store.findItems(s.id, "turn", {}, { newest: true, limit: 1 });
    if (!turn || turn.type !== "turn" || turn.state === "running") return;
    if (reportWhenFor(this.store, s.id) === "handoff" && turn.state !== "failed" && turn.state !== "interrupted" && !s.wake?.limit) return;
    const key = `report-turn:${s.id}`;
    if (this.store.getKv(key)?.value === turn.id) return;
    this.store.setKv(key, turn.id);
    const to = s.reportTo;
    const name = `「${s.title || "未命名会话"}」（${s.id}）`;
    let text: string;
    if (turn.state === "interrupted") text = `【你开的会话${name}被人停下了，还没有结论】它接着做完后，结果会再转给你。`;
    else if (turn.state === "failed") text = `【你开的会话${name}出错停下了】\n${turn.error ?? "（没有错误信息）"}`;
    else {
      const mailed = this.store.listMail({ sessionId: to }).some((m) => m.fromSessionId === s.id && m.createdAt >= turn.startedAt);
      const [last] = this.store.findItems(s.id, "agent", {}, { newest: true, limit: 1 });
      const reply = last && last.type === "agent" && last.createdAt >= turn.startedAt ? last.markdown.trim() : "";
      const excerpt = governanceEnabled(this.store)&&last?reportPreview(reply,undefined,`item:${last.id}`).text:reply.length > REPORT_MAX ? `${reply.slice(0, REPORT_MAX)}…（后面省略；完整的用 session_tree 或打开会话看）` : reply;
      text = mailed ? `【你开的会话${name}这一轮做完了，它已经用留言把结果发给你】` : `【你开的会话${name}这一轮做完了】\n${excerpt || "（它没有回复文字）"}`;
    }
    // Into the caller's inbox (2026-11-04): it goes in once the caller is free, rather than into its running turn.
    if (memberOfLead(this.store, s.id, to)) text += this.personSince(s);
    this.put(to, text, { kind: "report", from: s.title || "未命名会话", sessionId: s.id, state: turn.state === "interrupted" ? "stopped" : turn.state === "failed" ? "failed" : "done" }).catch(() => {
      // The caller is gone or archived: it can still read it as mail.
      try {
        this.f.collab.sendMail(s.id, { kind: "session", sessionId: to }, text);
      } catch {
        // Nowhere to report to.
      }
    });
  }

  private known: Set<Id> | null = null;
  /** One delivery at a time per session; `again`: something came meanwhile, look once more after it. */
  private readonly flushing = new Map<Id, Promise<void>>();
  private readonly again = new Set<Id>();
  /** Of `again`: the look once more is the person's message ending a pause (withTurn), not to be lost behind a running delivery. */
  private readonly againWithTurn = new Set<Id>();
  /**
   * Sessions the person stopped (2026-11-04, the user): what is held waits for their next message, and goes in with it,
   * or for 立即发送 — a session stopped on purpose is not started again by a reply arriving. Until the Host restarts.
   */
  private readonly paused = new Set<Id>();
  /** Paused sessions already told so in a notice. */
  private readonly told = new Set<Id>();
  /**
   * Sessions whose composer the person is writing in (see TYPING_HOLD_MS): what is held waits for the message they are
   * writing and goes in behind it — a reply arriving does not start a turn under their hands. The timer lets it in
   * once the box has been still that long. In memory only: after a Host restart nobody is typing yet.
   */
  private readonly typing = new Map<Id, ReturnType<typeof setTimeout>>();
  /** How long a touched composer holds the inbox; a test shortens it. */
  typingHoldMs = TYPING_HOLD_MS;

  /** 停止 by the person: hold what comes until they write again. */
  pause(sessionId: Id): void {
    this.paused.add(sessionId);
    if(governanceEnabled(this.store)) this.store.setKv(GOVERNANCE_PAUSED_KEY+sessionId,"1");
    this.told.delete(sessionId);
    if (this.held(sessionId).length) this.tellPaused(sessionId);
  }

  /** The person wrote again: what is held goes in now, with their message (queued or steered as theirs would be). */
  resume(sessionId: Id): void {
    const typed = this.stopTyping(sessionId);
    const persisted=this.store.getKv(GOVERNANCE_PAUSED_KEY+sessionId)?.value === "1";
    if(persisted)this.store.deleteKv(GOVERNANCE_PAUSED_KEY+sessionId);
    if (!this.paused.delete(sessionId) && !typed && !persisted) return;
    this.told.delete(sessionId);
    void this.flush(sessionId, true).catch(() => undefined);
  }

  /**
   * The composer of `sessionId` was touched (`active`), or emptied by hand (not `active`: nothing is being written any
   * more, what is held goes in as usual). The UI says so at most once a minute while the person types.
   */
  typed(sessionId: Id, active: boolean): void {
    const s = this.store.getSession(sessionId);
    if (!s || isRemoteCopy(s)) return;
    const was = this.stopTyping(sessionId);
    // Off unless the person turned it on (设置 → 测试功能 → 打字时不插队; the user, 2026-11-15: 这个可以先去掉).
    if (active && this.sessions.typingHoldOn()) {
      const timer = setTimeout(() => {
        this.typing.delete(sessionId);
        void this.flush(sessionId).catch(() => undefined);
      }, this.typingHoldMs);
      timer.unref?.();
      this.typing.set(sessionId, timer);
    } else if (was) void this.flush(sessionId).catch(() => undefined);
  }

  private stopTyping(sessionId: Id): boolean {
    const timer = this.typing.get(sessionId);
    if (!timer) return false;
    clearTimeout(timer);
    this.typing.delete(sessionId);
    return true;
  }

  private tellPaused(sessionId: Id): void {
    const s = this.store.getSession(sessionId);
    if (!s || this.told.has(sessionId)) return;
    this.told.add(sessionId);
    const message = "你停下了这个会话：别的会话、中转、值守发来的消息先不送进去，等你发下一条消息时，排在它后面一起送进去；想现在送就点它旁边的「立即发送」。";
    this.publish({ type: "item.appended", item: this.store.appendItem(this.row(s, { type: "notice", level: "info", message }, "inbox/paused")) });
  }

  /**
   * A message from an agent or from Studio into `sessionId`: shown at once, sent now when the session is free, else
   * when it is. `delivered`: it went in now; `waiting`: how many of the session's are still held. `origin` (2026-11-15,
   * plans/collab-framework.md): who it is from, kept on the row — the conversation shows it as theirs, not the person's.
   */
  async put(sessionId: Id, text: string, origin?: MessageOrigin, itemId?: Id): Promise<MessageDelivery & { delivered: boolean; waiting: number }> {
    const s = this.requireSession(sessionId);
    if (s.archivedAt || s.writer === "archived") throw new HostError("read_only", "这个会话已归档，不能再往里发消息");
    if (s.kind === "sub") throw new HostError("read_only", "子 agent 不能单独接收消息");
    if (!text.trim()) throw new HostError("bad_request", "text is required");
    if (isRemoteCopy(s)) {
      await this.sessions.sendMessage(sessionId, text);
      return { state: "delivered", sessionId, delivered: true, waiting: 0 };
    }
    if(itemId)await this.flushing.get(sessionId);
    const item = await this.sessions.lock.withLock(sessionId, async () => {
      const current=this.requireSession(sessionId);
      if(current.archivedAt||current.writer==="archived")throw new HostError("read_only","这个会话已归档，不能再往里发消息");
      const prior=itemId?this.store.getItem(itemId):undefined;
      if(prior){
        if(prior.sessionId!==sessionId||prior.type!=="user")throw new HostError("conflict","派活消息 ID 已被其他会话使用。");
        if(delegationStatus(prior)==="not-sent"){
          const retry=this.store.replaceItem({...prior,delivery:"held",delegationDelivery:undefined});
          this.publish({type:"item.updated",item:retry});this.remember(sessionId);return retry;
        }
        assertDelegationAccepted(prior);return prior;
      }
      const role=this.sessions.roleUpdate(sessionId),message=this.sessions.withRole(text,role.lines);
      const row=this.append(current,message,origin,itemId);role.told();
      if(governanceEnabled(this.store))recordPromptPart(this.store,sessionId,"首条消息（含委派前缀）",message);
      this.remember(sessionId);if(this.isPaused(sessionId))this.tellPaused(sessionId);
      return row;
    });
    await this.flush(sessionId);
    const now = this.store.getItem(item.id);
    if (itemId) assertDelegationAccepted(now);
    return { ...this.receipt(sessionId, item.id), waiting: this.held(sessionId).length };
  }

  receipt(sessionId: Id, itemId: Id): MessageDelivery & { delivered: boolean } {
    return notificationReceipt(this.requireSession(sessionId), this.store.getItem(itemId),
      this.isPaused(sessionId) ? "用户已暂停，等待用户继续或主动发送" : this.typing.has(sessionId) ? "等待用户完成输入" : contextCompacting(this.store, sessionId) ? "等待上下文整理完成" : undefined);
  }

  /** 立即发送 on a held row: it goes now — into the running turn as the person's would, which then gives way to it. */
  async sendNow(sessionId: Id, itemId: Id): Promise<void> {
    const item = this.store.getItem(itemId);
    if (item?.type !== "user" || item.sessionId !== sessionId || item.delivery !== "held") return;
    await this.sessions.resend(sessionId, itemId, { now: true });
  }

  /** Watches sessions get free; sends what the last Host left held, and moves session_send's old queue in. */
  watch(): void {
    this.migratePeerQueue();
    // A prior Host may have died after marking an attempt but before learning whether the CLI accepted it.
    for(const id of [...this.ids()]){
      for(const item of this.held(id))if(item.type==="user"&&item.delegationDelivery==="sending"){
        this.publish({type:"item.updated",item:this.store.replaceItem({...item,delivery:"unsent",delegationDelivery:"unknown"})});
        const s=this.store.getSession(id);
        if(s)this.publish({type:"item.appended",item:this.store.appendItem(this.row(s,{type:"notice",level:"warning",message:"上次派活发送期间 Host 已停止，无法确认模型是否收到。没有自动重发，请先核对对话再决定是否重新发送。"},"inbox/recovered-unknown"))});
      }
      if(!this.held(id).length)this.forget(id);
    }
    this.host.on("event", (e) => {
      if (e.type === "session.upserted" && this.ids().has(e.session.id)) void this.flush(e.session.id).catch(() => undefined);
    });
    for (const id of this.ids()) void this.flush(id).catch(() => undefined);
  }

  /** The person stopped it and has not written since (协作 counts its agent 等主人 then, 2026-11-23). */
  isPaused(sessionId: Id): boolean {
    return this.paused.has(sessionId) || this.store.getKv(GOVERNANCE_PAUSED_KEY+sessionId)?.value === "1";
  }

  /** The session's held rows, oldest first. */
  held(sessionId: Id): SessionItem[] {
    return this.store.findItems(sessionId, "user", { delivery: "held" });
  }

  /** `withTurn`: also into a turn already running (the person's message that ended a pause). */
  flush(sessionId: Id, withTurn = false): Promise<void> {
    const running = this.flushing.get(sessionId);
    if (running) {
      this.again.add(sessionId);
      if (withTurn) this.againWithTurn.add(sessionId);
      return running;
    }
    const p = this.sessions.lock.withLock(sessionId, () => {
      // A person's resume can arrive while this flush waits for their send to release the shared lock.
      const resumed = this.againWithTurn.delete(sessionId);
      return this.deliver(sessionId, withTurn || resumed);
    }).finally(() => {
      this.flushing.delete(sessionId);
      const turn = this.againWithTurn.delete(sessionId);
      if (this.again.delete(sessionId)) void this.flush(sessionId, turn).catch(() => undefined);
    });
    this.flushing.set(sessionId, p);
    return p;
  }

  private async deliver(sessionId: Id, withTurn = false): Promise<void> {
    const s = this.store.getSession(sessionId);
    const held = s ? this.held(sessionId) : [];
    if (!s || !held.length) return this.forget(sessionId);
    if (s.archivedAt || s.writer === "archived") {
      for (const it of held) this.mark(it.id, "unsent");
      return this.forget(sessionId);
    }
    if (this.isPaused(sessionId) || contextCompacting(this.store,sessionId)) return;
    // The person is writing here: with their message (resume), or once the box has been still (typed's timer).
    if (this.typing.has(sessionId) && !withTurn) return;
    if (!free(s) && !(withTurn && s.status === "running" && writable(s))) return;
    // Behind the person's message (2026-11-08): marked so the row says it goes in by itself (see `withPerson`). Not by
    // status: a Codex session shows `running` only once turn/started comes back, after the person's send has returned.
    const behindPerson = withTurn;
    // The first starts a turn; the others follow it at once (queued at the CLI, steered in, or DSH's next turn) — once
    // the turn is seen to run: Codex tells it (turn/started) only after its turn/start, and a second turn/start before
    // that would not be a steer.
    let before: number | null = null;
    for (const it of held) {
      const current = this.store.getItem(it.id);
      if (current?.type !== "user" || current.delivery !== "held") continue;
      const durable=it.id.startsWith("i-delegation-");
      if(durable&&(current.delegationDelivery==="sending"||current.delegationDelivery==="unknown"))continue;
      if (before !== null) await this.turnSeen(sessionId, before);
      if(this.isPaused(sessionId) || contextCompacting(this.store,sessionId)) return;
      const liveSession=this.store.getSession(sessionId);
      if(!liveSession || liveSession.archivedAt) return;
      before = current.seq;
      try {
        const sender=current.origin?.kind==="send"?current.origin.sessionId:undefined;
        const senderBefore=sender?this.store.getSession(sender):undefined;
        if(governanceEnabled(this.store)&&current.origin?.kind==="send"&&current.origin.sessionId)await this.sessions.preflightContinuation(current.origin.sessionId,liveSession,it.id);
        // The person can stop/archive/withdraw while quota or model metadata is being read.
        // No asynchronous boundary is allowed between these checks and beginning the actual send.
        const ready=this.store.getSession(sessionId),latest=this.store.getItem(it.id);
        if(this.isPaused(sessionId)||contextCompacting(this.store,sessionId)||this.typing.has(sessionId)&&!withTurn)return;
        if(!ready||ready.archivedAt||ready.writer==="archived"){this.mark(it.id,"unsent");return this.forget(sessionId);}
        if(latest?.type!=="user"||latest.delivery!=="held")continue;
        if(!free(ready)&&!(withTurn&&ready.status==="running"&&writable(ready)))return;
        const senderAfter=sender?this.store.getSession(sender):undefined;
        if(sender&&(!senderAfter||senderAfter.archivedAt)){this.mark(it.id,"unsent");continue;}
        if(JSON.stringify(ready.options)!==JSON.stringify(liveSession.options)||JSON.stringify(senderBefore?.options)!==JSON.stringify(senderAfter?.options)){this.again.add(sessionId);return;}
        // Set before sending: the runtime keeps the item's other fields when it changes its delivery.
        if (behindPerson) this.publish({ type: "item.updated", item: this.store.replaceItem({ ...latest, withPerson: true }) });
        if(durable)this.store.replaceItem({...this.store.getItem(it.id)!,delegationDelivery:"sending"} as SessionItem);
        await this.sessions.resendLocked(sessionId, it.id,{by:sender?{kind:"session",sessionId:sender}:{kind:"studio"}});
        if(durable){const sent=this.store.getItem(it.id);if(sent?.type==="user")this.store.replaceItem({...sent,delegationDelivery:undefined});}
        const sent=this.store.getItem(it.id);
        if(sent?.type==="user"&&sent.delivery==="unsent"){
          this.again.delete(sessionId);this.againWithTurn.delete(sessionId);break;
        }
      } catch (err) {
        if(durable){
          const failed=this.store.getItem(it.id);
          const handoff=this.store.findItems(sessionId,"handoff").reverse().find(i=>i.type==="handoff"&&this.store.getSessionHandoff(i.handoffId)?.inputItemId===it.id);
          const knownRejected=handoff?.type==="handoff"&&handoff.phase==="failed"||!!err&&typeof err==="object"&&"handoffNotSubmitted" in err&&err.handoffNotSubmitted===true;
          if(failed?.type==="user")this.store.replaceItem({...failed,delegationDelivery:knownRejected||failed.delivery==="held"?"not-sent":"unknown"});
        }
        this.mark(it.id, "unsent");
        const why = err instanceof Error ? err.message : String(err);
        this.publish({ type: "item.appended", item: this.store.appendItem(this.row(s, { type: "notice", level: "warning", message: `这条消息没能送进会话：${why}。可以点它下面的「重新发送」再试。` }, "inbox/failed")) });
        // Activation/recovery emits session events while flushing. Do not let those events immediately send the next row.
        this.again.delete(sessionId);
        this.againWithTurn.delete(sessionId);
        break;
      } finally {
        // Runtime events can precede clearing the durable attempt marker. Publish the final receipt as well.
        const latest = durable ? this.store.getItem(it.id) : undefined;
        if (latest) this.publish({ type: "item.updated", item: latest });
      }
    }
    if (!this.held(sessionId).length) this.forget(sessionId);
  }

  /**
   * Until the turn the message at `afterSeq` started shows: the session in a turn, or a turn row after the message (a
   * short turn may be over already) — or TURN_SEEN_MS passed (none started).
   */
  private async turnSeen(sessionId: Id, afterSeq: number): Promise<void> {
    const end = Date.now() + TURN_SEEN_MS;
    while (Date.now() < end) {
      const s = this.store.getSession(sessionId);
      if (!s || inTurn(s.status)) return;
      const [turn] = this.store.findItems(sessionId, "turn", {}, { newest: true, limit: 1 });
      if (turn && turn.seq > afterSeq) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  private append(s: Session, text: string, origin?: MessageOrigin, itemId?: Id): SessionItem {
    const item = this.store.appendItem({ ...this.row(s, { type: "user", text, delivery: "held", ...(origin ? { origin } : {}) }, "user/inbox"), ...(itemId ? { id: itemId } : {}) });
    this.publish({ type: "item.appended", item });
    return item;
  }

  /** A row of Studio's own in the session; in the turn running now, if one is (the transcript groups rows by turn). */
  private row(s: Session, body: Record<string, unknown>, method: string): SessionItemInput {
    const [turn] = this.store.findItems(s.id, "turn", { state: "running" }, { newest: true, limit: 1 });
    const turnId = turn?.type === "turn" ? turn.turnId : undefined;
    return { ...body, id: newId("i"), sessionId: s.id, createdAt: new Date().toISOString(), raw: { runtime: s.runtime, method, ...(turnId ? { turnId } : {}) } } as SessionItemInput;
  }

  private mark(itemId: Id, delivery: "unsent"): void {
    const it = this.store.getItem(itemId);
    if (it?.type !== "user" || it.delivery !== "held") return;
    this.publish({ type: "item.updated", item: this.store.replaceItem({ ...it, delivery }) });
  }

  private ids(): Set<Id> {
    if (!this.known) {
      try {
        const list = JSON.parse(this.store.getKv(INBOX_KEY)?.value ?? "[]") as unknown;
        this.known = new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
      } catch {
        this.known = new Set();
      }
    }
    return this.known;
  }

  /** The sessions with messages still waiting to go in. */
  waiting(): Id[] {
    return [...this.ids()];
  }

  private remember(sessionId: Id): void {
    const ids = this.ids();
    if (ids.has(sessionId)) return;
    ids.add(sessionId);
    this.store.setKv(INBOX_KEY, JSON.stringify([...ids]));
  }

  private forget(sessionId: Id): void {
    const ids = this.ids();
    if (!ids.delete(sessionId)) return;
    this.store.setKv(INBOX_KEY, JSON.stringify([...ids]));
  }

  /** session_send's own queue (kv `sessions.peer-queue`), left by a Host before the inbox: its texts become held rows. */
  private migratePeerQueue(): void {
    const kv = this.store.getKv(PEER_QUEUE_KEY);
    if (!kv?.value) return;
    let queue: Record<Id, string[]> = {};
    try {
      queue = JSON.parse(kv.value) as Record<Id, string[]>;
    } catch {
      // Unreadable: nothing to move.
    }
    for (const [sessionId, texts] of Object.entries(queue)) {
      const s = this.store.getSession(sessionId);
      if (!s || s.archivedAt || !Array.isArray(texts)) continue;
      for (const text of texts) if (typeof text === "string" && text.trim()) this.append(s, text);
      this.remember(sessionId);
    }
    this.store.setKv(PEER_QUEUE_KEY, "");
  }
}

/** Free for a message of an agent's: not in a turn or waiting on the person, and Studio may write to it. */
function free(s: Session): boolean {
  return !inTurn(s.status) && writable(s);
}

function writable(s: Session): boolean {
  return s.writer === "workbench" || s.writer === "terminal-shared";
}
