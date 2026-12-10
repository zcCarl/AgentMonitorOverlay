import { resolve } from "node:path";
import { LATEST_ITEMS, REPORT_WHEN, type ReportWhen, sessionLatest, type SessionLatest, experimentalEnabled, inTurn, isCommon, type ModelOption, type PendingHandoff, type SubsessionNote, type SubsessionSetup, type Workspace, asyncAnswerText, composeAnnotationRefs, composeRoleUpdate, formContent, type Attachment, type SessionOptions, type ProfileChoices, type ApprovalDecision, type ForkTurn, type Id, type Session, type SessionItem } from "@amo-studio/protocol";
import type { SendMode, SendOptions } from "../../runtime/runtime.js";
import { HostError, isRemoteCopy, optionValue, boundedText } from "../../core/shared.js";
import { FOR_PERSON_KEY, REPORT_PERSON_KEY, REPORT_WHEN_KEY } from "../../core/shared.js";
import { readSquads, memberOfLead } from "../../core/squads.js";
import { startedPeer } from "../../core/owner.js";
import type { Store } from "../../store/store.js";
import { questionReply } from "./question-reply.js";
import { SessionTerminals } from "./terminals.js";
import { isPeerRuntime, peerPermission, PERMISSIONS, PERMISSION_LEVELS, type PermissionLevel } from "./peer-permissions.js";

export { peerPermission } from "./peer-permissions.js";
import { roleUpdate } from "../../core/role.js";
import { tracksHint } from "../../core/tracks.js";
import { whiteboardHint, readWhiteboard } from "../../core/whiteboard.js";
import { readReviewProgress, reviewProgressHint } from "../../core/reviewprogress.js";
import { coworkHint } from "../../core/cowork.js";
import { fillDefaults, readModelPrefs } from "../../core/model-prefs.js";
import { SessionInbox } from "./inbox.js";
import { readSetups, rememberSetups } from "./setups.js";
import { HandoffOrchestrator, isSlashMessage } from "./handoff-orchestrator.js";
import { SessionForks, forkContextKey } from "./fork.js";

/** Options with some changed (model, effort, permission: a value, or null / "" back to the default; fast: a boolean or null). */
export function patchOptions(base: SessionOptions, patch: unknown): SessionOptions {
  const p = patch && typeof patch === "object" ? (patch as Record<string, unknown>) : {};
  const next: SessionOptions = { ...base };
  for (const key of ["model", "effort", "permission"] as const) {
    if (!(key in p)) continue;
    const value = optionValue(p[key], key);
    if (value) next[key] = value;
    else delete next[key];
  }
  if ("fast" in p) {
    if (typeof p.fast === "boolean") next.fast = p.fast;
    else if (p.fast === null) delete next.fast;
    else throw new HostError("bad_request", "fast must be true, false or null");
  }
  return next;
}

/**
 * 预选交接 (模型交接 M1-4): what a handoff to another channel may carry. The target CLI owns its list, so a model it
 * does not offer, an effort that model does not take and a Fast tier it lacks are dropped rather than handed over —
 * refused later, at the switch, they would leave a session that cannot start. Without a list to check against (the
 * CLI could not be asked) the person's words are kept as they are. MCP servers are not carried: they belong to the
 * target runtime and are chosen when the handoff runs.
 */
function handoffOptions(input: unknown, choices: ProfileChoices | null): SessionOptions {
  const asked = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const out: SessionOptions = {};
  const models = choices?.models ?? [];
  const wanted = typeof asked.model === "string" && asked.model ? asked.model : undefined;
  const model = wanted && models.length ? models.find((m) => m.id === wanted) : undefined;
  if (wanted && !models.length) out.model = wanted;
  else if (model) out.model = model.id;
  const runs = model ?? models.find((m) => m.isDefault) ?? models[0];
  const wantedEffort = typeof asked.effort === "string" ? asked.effort : "";
  if (wantedEffort) {
    const effort = models.length ? runs?.efforts.find((e) => e.toLowerCase() === wantedEffort.toLowerCase()) : wantedEffort;
    if (effort) out.effort = effort;
  }
  const wantedPermission = typeof asked.permission === "string" ? asked.permission : "";
  if (wantedPermission) {
    const fits = !choices || !choices.permissions.length || choices.permissions.some((p) => p.id === wantedPermission && !p.unavailable);
    if (fits) out.permission = wantedPermission;
  }
  if (typeof asked.fast === "boolean" && (!models.length || runs?.fast)) out.fast = asked.fast;
  return out;
}

/** The sessions a handoff cannot take, refused with what to do about it (模型交接 M1-4). */
function refuseHandoff(s: Session): void {
  if (s.archivedAt || s.writer === "archived") throw new HostError("read_only", "这个会话已归档，不能预选交接：先恢复它。");
  if (s.runtime === "remote") throw new HostError("read_only", "这是另一台电脑上的远程会话副本，交接在那台电脑上做：这里不能预选。");
  if (s.kind === "sub") throw new HostError("bad_request", "子 agent 不能交接：在它的主会话里预选。");
  if (s.writer !== "workbench") throw new HostError("conflict", "这个会话在终端里接管着（在终端打开）：先在 Studio 收回它，再预选交接。");
}

/** Most images one message can carry. */
const MAX_MESSAGE_IMAGES = 10;
/** A message from the person still on its way after this long is written to host.log (sendMessage). */
export const SLOW_SEND_MS = 5000;
/** A session in the middle of a turn: archiving it (closing its process) would cut the turn off (session_archive). */
const busy = (s: Session) => inTurn(s.status);

/** Sessions: conversation, approvals, branches, archive, names and options, terminals. */
export class SessionsFeature extends SessionTerminals {
  readonly handoffEngine = new HandoffOrchestrator(this.host);
  /** Messages from agents and from Studio: held until the session is free (inbox.ts). */
  readonly inbox = new SessionInbox(this.host, this);
  private readonly branches = new SessionForks(this.host, this.lock);

  /** Renames a session in its own runtime (the stored title follows the runtime's name). */
  renameSession(sessionId: Id, titleIn: unknown): Promise<Session> {
    return this.lock.withLock(sessionId, async () => {
      const s = this.requireSession(sessionId);
      if (s.archivedAt) throw new HostError("read_only", "archived sessions cannot be renamed");
      const title = boundedText(titleIn, "title", 100);
      return this.wrap(() => this.runtime.rename(sessionId, title));
    });
  }

  /** Changes some of the session's options; null (or "") clears one back to the profile's default. */
  updateSessionOptions(sessionId: Id, patch: unknown): Promise<Session> {
    return this.lock.withLock(sessionId, () => this.writeOptions(sessionId, patch));
  }

  /**
   * 改选项，会话的锁已拿着（updateSessionOptions，以及同渠道预选交接）。改当前渠道的选项也就放弃了挂起的交接：
   * 那套选项是给目标渠道的，人已经在这条会话上重新选了。
   */
  private async writeOptions(sessionId: Id, patch: unknown): Promise<Session> {
    const s = this.requireSession(sessionId);
    const next = patchOptions(s.options, patch);
    const updated = await this.wrap(() => this.runtime.setOptions(sessionId, next));
    return this.clearPending(updated);
  }

  /**
   * 预选交接 (模型交接 M1-4): the channel this session goes to at its next handoff, chosen while it is busy. The
   * running turn and the current runtime are not touched — the switch happens when the handoff itself runs — so a
   * session mid-turn may be preselected. The states a handoff could never take are refused now rather than at the
   * switch (a remote copy, a subagent, an archived session, one a terminal holds).
   */
  setPendingHandoff(sessionId: Id, body: unknown): Promise<Session> {
    return this.lock.withLock(sessionId, async () => {
      const s = this.requireSession(sessionId);
      refuseHandoff(s);
      const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
      const profileId = b.profileId;
      if (typeof profileId !== "string" || !profileId) throw new HostError("bad_request", "profileId 是必填的：要交给哪个模型");
      const target = this.profiles.find((p) => p.id === profileId);
      if (!target) throw new HostError("bad_request", `没有模型渠道 ${profileId}：先选一个存在的渠道`);
      if (target.unavailable) throw new HostError("conflict", `「${target.label}」现在用不了：${target.unavailable}`);
      // 已经在目标渠道上：不挂预选；给了选项就按这个渠道改，旧的预选随之作废。
      if (target.id === s.profileId) return b.options !== undefined && b.options !== null ? this.writeOptions(sessionId, b.options) : this.clearPending(s);
      const choices = b.options === undefined || b.options === null ? null : await this.f.config.choices(target.id).catch(() => null);
      const pending: PendingHandoff = { profileId: target.id, runtime: target.runtime, options: handoffOptions(b.options, choices), requestedAt: new Date().toISOString() };
      const next = this.store.updateSession(sessionId, { pendingHandoff: pending });
      this.publish({ type: "session.upserted", session: next });
      return next;
    });
  }

  /** 取消预选交接: the session stays on its channel; nothing else of it changes. */
  clearPendingHandoff(sessionId: Id): Promise<Session> {
    return this.lock.withLock(sessionId, async () => this.clearPending(this.requireSession(sessionId)));
  }

  /** The lock is held: drops the pending handoff, if any, and tells the windows. */
  private clearPending(s: Session): Session {
    if (!s.pendingHandoff) return s;
    const next = this.store.updateSession(s.id, { pendingHandoff: null });
    this.publish({ type: "session.upserted", session: next });
    return next;
  }

  /** `tail`: only the last that many (0: all), and the questions and approvals still waiting from before them. */
  /** 任务列表 · 会话在前 (2026-12-01): each session's row words from its last items (protocol latest.ts). */
  latest(ids: unknown): Record<Id, SessionLatest> {
    if (!Array.isArray(ids) || ids.length > 200 || ids.some((id) => typeof id !== "string")) throw new HostError("bad_request", "ids must be at most 200 session ids");
    const out: Record<Id, SessionLatest> = {};
    for (const id of ids as Id[]) {
      const s = this.store.getSession(id);
      if (s) out[id] = sessionLatest(s, this.store.listLastItems(id, LATEST_ITEMS));
    }
    return out;
  }

  items(sessionId: Id, afterSeq = 0, tail = 0): SessionItem[] {
    this.requireSession(sessionId);
    if (tail <= 0) return this.store.listItems(sessionId, afterSeq);
    const last = this.store.listLastItems(sessionId, tail);
    const from = last[0]?.seq ?? Infinity;
    const waiting = (["question", "approval"] as const).flatMap((type) => this.store.findItems(sessionId, type, { state: "pending" })).filter((i) => i.seq < from);
    return [...waiting, ...last].sort((a, b) => a.seq - b.seq);
  }

  /**
   * `attachments`: ids of uploaded images to send along. `annotations`: annotations of this session the message refers
   * to (批注1…), written after the text (composeAnnotationRefs) and marked sent. With either, the text may be empty.
   * When the session's place in AMO changed since it was last told (its task joined a topic, was referenced on another
   * canvas, became a 主控…), a short note of what changed goes last (composeRoleUpdate).
   */
  async sendMessage(sessionId: Id, text: string, attachments: readonly Id[] = [], annotations: readonly Id[] = [], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    return this.lock.withLock(sessionId, () => this.sendMessageLocked(sessionId, text, attachments, annotations, options));
  }

  private async sendMessageLocked(sessionId: Id, text: string, attachments: readonly Id[] = [], annotations: readonly Id[] = [], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    const session = this.requireSession(sessionId);
    const referenced = annotations.length ? this.f.review.referencedAnnotations(sessionId, annotations) : null;
    if (referenced) {
      const result = await this.sendMessageLocked(sessionId, composeAnnotationRefs(text ?? "", referenced.refs), attachments, [], options);
      referenced.markSent();
      return result;
    }
    const switching = !!session.pendingHandoff && !isSlashMessage(text ?? "");
    const targetRuntime = switching ? this.requireProfile(session.pendingHandoff!.profileId).runtime : session.runtime;
    const images = this.images(attachments, targetRuntime === "antigravity" || targetRuntime === "remote");
    if (!text?.trim() && !images.length) throw new HostError("bad_request", "text is required");
    const role = this.roleUpdate(sessionId);
    // 脉络会话 (2026-11-15): its AI is asked to title its rounds, once after it was turned on and after each compaction.
    const tracks = experimentalEnabled(this.f.config.experimentalFeatures(), "tracks") ? tracksHint(this.store, sessionId) : null;
    // 白板 (2026-11-16): its AI is told what the board is (once, and after each compaction), and the notes the person pinned since.
    const board = experimentalEnabled(this.f.config.experimentalFeatures(), "whiteboard") ? whiteboardHint(this.store, sessionId) : null;
    // 审阅进度 (2026-11-16): the blocks the person newly marked 「!」, and how far they read the last reply when only partly.
    const reading = experimentalEnabled(this.f.config.experimentalFeatures(), "review-progress") ? reviewProgressHint(this.store, sessionId) : null;
    // 协作 (2026-11-23): that it was brought into one, and 「协作里有 N 条新的」 (core/cowork.ts).
    const cowork = coworkHint(this.store, sessionId);
    const update = {
      lines: [...role.lines, ...(tracks?.lines ?? []), ...(board?.lines ?? []), ...(reading?.lines ?? []), ...(cowork?.lines ?? [])],
      told: () => {
        role.told();
        tracks?.told();
        cowork?.told();
        if (reading?.lines.length) {
          reading.told();
          this.publish({ type: "reviewprogress.changed", sessionId, replies: readReviewProgress(this.store, sessionId).replies });
        }
        if (!board?.lines.length) return;
        board.told();
        // The notes are 「已发给 AI」 now: the workbench reads the board again.
        const now = readWhiteboard(this.store, sessionId);
        this.publish({ type: "whiteboard.changed", sessionId, on: now.on, rev: now.rev, seenRev: now.seenRev });
      },
    };
    // 2026-11-05: a message the person sent right after 停止 (a DSH session) never came back and left no trace; the
    // composer had already cleared it. One that fails, or is still on its way after SLOW_SEND_MS, is written to host.log.
    const started = Date.now();
    const runtime = this.store.getSession(sessionId)?.runtime ?? "?";
    const slow = setTimeout(() => this.log(`${sessionId} (${runtime}): a message from the person is still on its way after ${SLOW_SEND_MS} ms`), SLOW_SEND_MS);
    slow.unref?.();
    let result: { mode: SendMode };
    try {
      const composed = composeRoleUpdate(text ?? "", update.lines);
      if (switching) {
        result = await this.wrap(() => this.handoffEngine.send(session, composed, images, options, text));
        this.store.deleteKv(forkContextKey(sessionId));
      }
      else {
        if (!isSlashMessage(text ?? "")) await this.handoffEngine.recordModelSwitch(session);
        const replay = !isSlashMessage(text ?? "") ? this.store.getKv(forkContextKey(sessionId))?.value : undefined;
        result = await this.wrap(() => this.runtime.sendMessage(sessionId, composed, images, { ...options, ...(replay ? { handoffContext: replay } : {}) }));
        if (replay) this.store.deleteKv(forkContextKey(sessionId));
      }
    } catch (err) {
      this.log(`${sessionId} (${runtime}): a message from the person failed after ${Date.now() - started} ms: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    } finally {
      clearTimeout(slow);
    }
    if (Date.now() - started >= SLOW_SEND_MS) this.log(`${sessionId} (${runtime}): the message went in after ${Date.now() - started} ms (${result.mode})`);
    update.told();
    // The person wrote: what the inbox held since they stopped the session goes in with it (inbox.ts, pause).
    this.inbox.resume(sessionId);
    return result;
  }

  /** 立即发送 (2026-11-02): a message still waiting is read by the model now (see SessionRuntimeApi.sendNow). */
  async sendNow(sessionId: Id, itemId: Id): Promise<void> {
    return this.lock.withLock(sessionId, () => this.sendNowLocked(sessionId, itemId));
  }

  private async sendNowLocked(sessionId: Id, itemId: Id): Promise<void> {
    const s = this.requireSession(sessionId);
    const item = this.store.getItem(itemId);
    // One held in the inbox (2026-11-04): it goes now, and the running turn gives way to it. A copy's held row is held
    // in A's inbox (2026-11-12): A's sendNow does that there, as for a waiting one.
    if (s.runtime !== "remote" && item?.type === "user" && item.sessionId === sessionId && item.delivery === "held") { await this.resendLocked(sessionId, itemId, { now: true }); return; }
    const rt = this.runtime;
    if (!rt.sendNow) throw new HostError("bad_request", "this Host cannot send a waiting message now");
    await this.wrap(() => rt.sendNow!(sessionId, itemId));
  }

  /** 重新发送 a message its process never read, with the pictures it had (those still kept here). */
  async resend(sessionId: Id, itemId: Id, options: SendOptions = {}): Promise<{ mode: SendMode }> {
    return this.lock.withLock(sessionId, () => this.resendLocked(sessionId, itemId, options));
  }

  /** Called by inbox only while holding this.lock; never reacquire the non-reentrant lock here. */
  async resendLocked(sessionId: Id, itemId: Id, options: SendOptions = {}): Promise<{ mode: SendMode }> {
    const session = this.requireSession(sessionId);
    const item = this.store.getItem(itemId);
    if (item?.type !== "user" || item.sessionId !== sessionId) throw new HostError("not_found", `message ${itemId} not found`);
    const images = (item.images ?? []).flatMap((i) => {
      if (!i.id) return [];
      try {
        return [this.f.attachments.get(i.id)];
      } catch {
        return [];
      }
    });
    const rt = this.runtime;
    const retried = await this.wrap(() => this.handoffEngine.retry(session, itemId, images, options));
    if (retried) {
      this.store.deleteKv(forkContextKey(sessionId));
      return retried;
    }
    if (session.pendingHandoff && !isSlashMessage(item.text)) return this.sendMessageLocked(sessionId, item.text, (item.images ?? []).flatMap((i) => i.id ? [i.id] : []), [], { ...options, userItemId: itemId });
    if (!rt.resend) throw new HostError("bad_request", "this Host cannot send a message again");
    await this.handoffEngine.recordModelSwitch(session);
    const replay = this.store.getKv(forkContextKey(sessionId))?.value;
    const result = await this.wrap(() => rt.resend!(sessionId, itemId, images, { ...options, ...(replay ? { handoffContext: replay } : {}) }));
    if (replay) this.store.deleteKv(forkContextKey(sessionId));
    return result;
  }

  /** The uploaded images a message carries, checked: known ids, at most MAX_MESSAGE_IMAGES. */
  images(attachments: readonly Id[], documents = false): Attachment[] {
    if (!Array.isArray(attachments)) throw new HostError("bad_request", "attachments must be a list of ids");
    if (attachments.length > MAX_MESSAGE_IMAGES) throw new HostError("bad_request", `at most ${MAX_MESSAGE_IMAGES} images per message`);
    return [...new Set(attachments)].map((id) => {
      let attachment: Attachment;
      try {
        attachment = this.f.attachments.get(String(id));
      } catch {
        throw new HostError("bad_request", `attachment ${id} not found`);
      }
      if (!documents && !attachment.mime.startsWith("image/")) throw new HostError("bad_request", "这个模型只支持图片附件，其他文件请用引用文件发送");
      return attachment;
    });
  }

  /** A message with what changed about the session's role written after it (composeRoleUpdate). */
  withRole(text: string, lines: string[]): string {
    return composeRoleUpdate(text, lines);
  }

  /** What changed about the session's role since it was last told; nothing for one that cannot hear it. */
  roleUpdate(sessionId: Id): { lines: string[]; told: () => void } {
    const none = { lines: [], told: () => undefined };
    const s = this.store.getSession(sessionId);
    // A copy of a remote session (远程 step 2): its own computer tells it what changed there.
    if (!s || s.kind === "sub" || s.archivedAt || isRemoteCopy(s)) return none;
    try {
      return roleUpdate(this.host, sessionId);
    } catch {
      return none;
    }
  }

  /** 测试功能 脉络 → 「打字时不插队」 is on (2026-11-15, the user: 先去掉，等我体验一段时间 — off by default; inbox.ts, typed). */
  typingHoldOn(): boolean {
    return experimentalEnabled(this.f.config.experimentalFeatures(), "typing-hold");
  }

  /** 停止, the person's (here or from another device): the inbox holds what comes until they write again (2026-11-04, the user). */
  async interrupt(sessionId: Id): Promise<void> {
    return this.lock.withLock(sessionId, () => this.interruptLocked(sessionId));
  }

  private async interruptLocked(sessionId: Id): Promise<void> {
    this.requireSession(sessionId);
    this.inbox.pause(sessionId);
    const resumeShell = this.f.fastShell.pause(sessionId);
    try {
      await this.wrap(() => this.runtime.interrupt(sessionId));
    } finally {
      resumeShell();
    }
  }

  /** Stage 15: `{ stopLoop: true }` stops the session's loop; `{ autoContinue }` switches going on after a usage limit. */
  setWakeChoice(sessionId: Id, body: unknown): Promise<Session> {
    return this.lock.withLock(sessionId, () => this.setWakeChoiceLocked(sessionId, body));
  }

  private setWakeChoiceLocked(sessionId: Id, body: unknown): Promise<Session> {
    const s = this.requireSession(sessionId);
    if (s.archivedAt) throw new HostError("read_only", "archived sessions have no loop");
    const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const choice: { stopLoop?: boolean; autoContinue?: boolean } = {};
    if (b.stopLoop === true) choice.stopLoop = true;
    else if (typeof b.autoContinue === "boolean") choice.autoContinue = b.autoContinue;
    else throw new HostError("bad_request", "stopLoop: true or autoContinue: boolean is required");
    if (!this.runtime.setWakeChoice) throw new HostError("bad_request", "this Host has no loop");
    return this.wrap(() => this.runtime.setWakeChoice!(sessionId, choice));
  }

  forkTurns(sessionId: Id): ForkTurn[] | Promise<ForkTurn[]> { return this.branches.forkTurns(sessionId); }
  async fork(sessionId: Id, body: unknown = {}): Promise<Session> { return this.branches.fork(sessionId, body); }
  archive(sessionId: Id): Promise<Session[]> { return this.branches.archive(sessionId); }
  unarchive(sessionId: Id): Promise<Session[]> { return this.branches.unarchive(sessionId); }

  async respondApproval(sessionId: Id, approvalId: string, decision: ApprovalDecision): Promise<void> {
    return this.lock.withLock(sessionId, () => this.respondApprovalLocked(sessionId, approvalId, decision));
  }

  private async respondApprovalLocked(sessionId: Id, approvalId: string, decision: ApprovalDecision): Promise<void> {
    const session = this.requireSession(sessionId);
    const native = (session.runtime === "antigravity" || session.runtime === "remote") && !!decision && typeof decision === "object" && typeof decision.optionId === "string" && decision.optionId.length > 0 && decision.optionId.length <= 512;
    if (decision !== "accept" && decision !== "decline" && !native) throw new HostError("bad_request", "无效的审批选项");
    await this.wrap(() => this.runtime.respondApproval(sessionId, approvalId, decision), "conflict");
  }

  /**
   * Answers a pending question item. The reply is checked against the item (its source, its questions, its form)
   * before the runtime sends it on.
   */
  async answerQuestion(sessionId: Id, itemId: Id, body: unknown): Promise<void> {
    return this.lock.withLock(sessionId, () => this.answerQuestionLocked(sessionId, itemId, body));
  }

  private async answerQuestionLocked(sessionId: Id, itemId: Id, body: unknown): Promise<void> {
    this.requireSession(sessionId);
    const item = this.store.getItem(itemId);
    if (!item || item.sessionId !== sessionId || item.type !== "question") throw new HostError("not_found", `question ${itemId} not found`);
    if (item.state !== "pending") throw new HostError("conflict", `question ${itemId} is no longer pending (${item.state})`);
    const reply = questionReply(body);
    const fits =
      reply.action === "dismiss" ||
      (reply.action === "answer" && (item.source === "claude-ask" || item.source === "codex-input" || item.source === "codex-async" || item.source === "antigravity-input")) ||
      (reply.action === "submit" && item.source === "mcp-form") ||
      ((reply.action === "approve" || reply.action === "revise") && item.source === "plan-review");
    if (!fits) throw new HostError("bad_request", `a ${item.source} question cannot take "${reply.action}"`);
    if (reply.action === "submit") {
      const checked = formContent(item.form ?? [], reply.values);
      if ("error" in checked) throw new HostError("bad_request", checked.error);
    }
    // 要修改 from the plan window (2026-11-09): the plan's annotations go after the person's words, as a message refers
    // to them from the composer, and count as sent once Claude has the revision.
    const referenced = reply.action === "revise" && reply.annotations?.length ? this.f.review.referencedAnnotations(sessionId, reply.annotations) : null;
    if (reply.action === "revise" && referenced) reply.feedback = composeAnnotationRefs(reply.feedback, referenced.refs);
    if (reply.action === "revise" && !reply.feedback.trim()) throw new HostError("bad_request", "feedback is required");
    await this.wrap(() => this.runtime.answerQuestion(sessionId, itemId, reply), "conflict");
    referenced?.markSent();
    // Codex's async questions: the answer is the person's next message (the turn did not wait for it).
    if (item.source === "codex-async" && reply.action === "answer") await this.sendMessageLocked(sessionId, asyncAnswerText(item.questions ?? [], reply.answers));
  }

  /**
   * 开会话 (session_start, 2026-10-22): a session of a task starts another main session in the same task, at once (the
   * person chose not to be asked: they watch the task, and can stop it). The model is the caller's unless named. With
   * `report`, each of the new session's turns that ends goes back into the caller's conversation (watchReports).
   * 2026-10-22 (the person's wish, after a task in the common space sent its sessions into the wrong folder):
   * `workspace` runs it in another project (by name, id or path) while it stays the task's; `permission` (read-only /
   * write / full) picks its runtime's matching permission instead of the model's default.
   */
  async startPeer(fromSessionId: Id, input: { text?: unknown; model?: unknown; title?: unknown; report?: unknown; workspace?: unknown; permission?: unknown; effort?: unknown; forPerson?: unknown; setup?: unknown; fast?: unknown; mcp?: unknown; tools?: unknown }, into?: Id | { squadId: Id }, opener = "工作台主控"): Promise<Session> {
    const from = this.requireSession(fromSessionId);
    if (from.kind === "sub") throw new HostError("bad_request", "子 agent 不能开 AMO 会话：交给你的主会话来开。");
    if (from.topicId) throw new HostError("bad_request", "你是专题会话，没有自己的任务：开任务要用 task_plan_propose 提案。");
    const squadId = typeof into === "object" ? into.squadId : into ? undefined : from.squadId;
    const taskId = squadId ? null : typeof into === "string" ? into : from.taskId;
    // 自由 session (the user 12-07): nobody opens one, people or AI — so one does not open more of them.
    if (!squadId && !taskId) throw new HostError("bad_request", "你不在任何任务或小队里，不能开会话。");
    if (squadId && readSquads(this.store).some((q) => q.id === squadId && q.endedAt)) throw new HostError("read_only", "这个小队已归档，不能再开会话");
    const task = taskId ? this.requireTask(taskId) : null;
    const across = !!into && (typeof into === "object" || into !== from.taskId);
    const beside = task ? "本任务的会话" : "小队里的会话";
    const peer = task ? "同一任务里的另一个会话" : "同一小队里的另一个会话";
    // Where it works when not told: its task's project; in a 小队, where the one opening it works.
    const homeId = task?.workspaceId ?? from.workspaceId;
    if (task?.archivedAt) throw new HostError("read_only", "这个任务已归档，不能再开会话");
    const text = boundedText(input.text, "text", 20_000);
    const title = input.title === undefined || input.title === null || input.title === "" ? null : boundedText(input.title, "title", 100);
    if (input.fast !== undefined && input.fast !== null && typeof input.fast !== "boolean") throw new HostError("bad_request", "fast must be true or false");
    if (input.effort !== undefined && input.effort !== null && input.effort !== "" && typeof input.effort !== "string") throw new HostError("bad_request", "effort must be text, e.g. high");
    // 子会话设定 (2026-11-05): what the person set up with @ 开子会话… wins over what the agent writes.
    const setup = this.setupOf(from.id, input.setup);
    let picked: { profileId: Id; model?: string } = setup
      ? { profileId: this.requireProfile(setup.profileId).id, ...(setup.model ? { model: setup.model } : {}) }
      : typeof input.model === "string" && input.model.trim()
        ? await this.modelByRef(input.model.trim())
        : { profileId: from.profileId };
    // For the person (2026-10-26: 「本 task 里另起一个 session，我来处理」 came out as one hung under its starter, which
    // Focus leaves to the starter): a session of the task like one they opened, not reporting back.
    const forPerson = input.forPerson === true;
    const when = reportWhenOf(input.report);
    // R3-4 (2026-12-03): a 手动 队员 is the person's session that still tells its 领队 when it hands over or is stuck.
    if (forPerson && when === "each") throw new HostError("bad_request", "forPerson 的会话是给人自己推进的，结果不回到你这里：去掉 report（要交接或卡住时告诉你，用 report: \"handoff\"）");
    // 2026-11-25 (the user 11-24: 主控和执行): its result comes back by default — as messages of the 委派事项.
    const report = forPerson ? when === "handoff" : when === "each" || when === "handoff";
    const onHandoff = report && when === "handoff";
    const workspace = input.workspace === undefined || input.workspace === null || input.workspace === "" ? this.requireLiveWorkspace(homeId) : this.workspaceByRef(input.workspace);
    // 远程 (step 2, 「授权范围」): a task granted to a paired device keeps its sessions in its own project and on the
    // models allowed for remote use (another one is swapped for the default allowed one, and the new session told).
    const remote = task ? this.f.remote.grants.limitDelegation(task.id, { profileId: picked.profileId, elsewhere: workspace.id !== homeId }) : null;
    if (remote?.note) picked = { profileId: remote.profileId };
    const profileId = picked.profileId;
    // 设置 → 子会话's defaults for this model (2026-11-05, the user's choice): used for what the agent leaves out.
    const defaults = remote?.note ? null : this.noteDefaults(profileId, picked.model ?? null);
    let options: SessionOptions | undefined = picked.model ? { model: picked.model } : undefined;
    if (remote?.permission) options = { ...options, permission: remote.permission };
    else {
      const asked = setup?.permission ?? (input.permission === undefined || input.permission === null || input.permission === "" ? undefined : input.permission);
      const want = asked ?? defaults?.permission;
      let level: PermissionLevel | null = null;
      if (want !== undefined) {
        level = PERMISSION_LEVELS.find((l) => l === want) ?? null;
        if (!level) throw new HostError("bad_request", `permission must be one of: ${PERMISSION_LEVELS.join(", ")}`);
      }
      // The person's own choice (a setup, or their default where the agent named none) is not held to the caller's.
      const personChose = !!setup?.permission || (asked === undefined && !!defaults?.permission);
      const permission = await this.peerPermission(from, profileId, level, personChose);
      if (permission) options = { ...options, permission };
    }
    if (!remote?.note) {
      const effort = setup?.effort ?? (typeof input.effort === "string" && input.effort.trim() ? input.effort.trim() : undefined);
      if (effort) options = { ...options, effort: await this.effortFor(profileId, picked.model, effort) };
      else if (defaults?.effort) {
        // A default the model's list no longer has is passed over.
        const fallback = await this.effortFor(profileId, picked.model, defaults.effort).catch(() => null);
        if (fallback) options = { ...options, effort: fallback };
      }
      const agentFast = typeof input.fast === "boolean" ? input.fast : undefined;
      const fast = setup?.fast ?? agentFast ?? defaults?.fast;
      if (fast !== undefined) {
        const runs = await this.modelOption(profileId, picked.model);
        if (runs?.fast) options = { ...options, fast };
        else if (fast && setup?.fast === undefined && agentFast === true) throw new HostError("bad_request", `${this.requireProfile(profileId).label}（${runs?.label ?? picked.model ?? "默认型号"}）没有 Fast：去掉 fast 再开`);
      }
    }
    // Checked alone: startSession puts the task's latest choices under it.
    const mcp = this.f.mcp.chooseFor(workspace.id, task?.id ?? null, this.requireProfile(profileId).runtime, input.mcp, {});
    if (mcp) options = { ...options, mcp };
    const elsewhere = !!task && workspace.id !== homeId;
    const message = [
      forPerson ? `【${across ? opener : beside}「${from.title || "未命名会话"}」应人的要求开启：人会在这里和你一起推进】` : across ? `【由${opener}「${from.title || "未命名会话"}」开启】` : `【由${beside}「${from.title || "未命名会话"}」开启】`,
      ...(elsewhere ? [`（你在项目「${isCommon(workspace) ? "公共目录" : workspace.name}」的文件夹 ${workspace.path} 里工作，和任务本身的项目不同。）`] : []),
      ...(remote?.note ? [remote.note] : []),
      text,
      ...(setup?.extra ? ["", `【人对这个子会话补充的话（@${setup.name}）】`, setup.extra] : []),
      "",
      forPerson
        ? `（这个会话是${across ? opener : peer}（${from.id}）替人通过 AMO Studio 开的，之后听人的。${onHandoff ? `做完用 handoff_submit 交接、卡住了用 handoff_submit 带 stuck: true，它会收到；出错停下、碰到额度上限时也会告诉它。` : ""}要告诉那个会话什么，用 mailbox_send 给会话 ${from.id}。）`
        : onHandoff
          ? `（这个会话是${across ? opener : peer}（${from.id}）通过 AMO Studio 开的，它不是每轮都收你的回复：做完用 handoff_submit 交接（做了什么、怎么验证的、还剩什么），卡住了用 handoff_submit 带 stuck: true 写清卡在哪，它这时才会收到；出错停下、碰到额度上限时 Studio 也会告诉它。中途要问它或告诉它什么，用 mailbox_send 给会话 ${from.id}。）`
          : report
            ? `（这个会话是${across ? opener : peer}（${from.id}）通过 AMO Studio 开的，每一轮做完后，你最后的回复会自动转给它（被人停下或出错时也会告诉它），不用另外留言；中途要问它或告诉它什么，用 mailbox_send 给会话 ${from.id}，会自动送到它那里。）`
            : `（这个会话是${across ? opener : peer}（${from.id}）通过 AMO Studio 开的，要告诉它什么，用 mailbox_send 给会话 ${from.id}，会自动送到它那里。）`,
      // Claude's read-only is plan mode (2026-11-09): its prompt ends with ExitPlanMode, which Studio declines in a
      // session opened this way (ClaudeAsks) — said up front so the result is not written twice.
      ...(!forPerson && options?.permission === PERMISSIONS.claude["read-only"] ? ["（你是以只读方式开的，用的是 Claude 的计划模式。这里没有人审批计划：做完直接把结果写成最后的回复，不要调用 ExitPlanMode。）"] : []),
    ].join("\n");
    // The title goes in at the start (2026-11-25): renamed only afterwards, a runtime naming an untitled session after
    // its first message as it sends it (Codex) could do so after the rename — the 11-25 run's 执行 kept 「【由本任务的会话…」.
    const started = await this.f.tasks.startSession({ taskId, topicId: null, ...(squadId ? { squadId } : {}) }, workspace,
      { profileId, text: message, ...(title ? { title } : {}), ...(options ? { options } : {}) }, { kind: "session", sessionId: from.id });
    // 委派 (10-22): the session list shows it under the caller; otherwise it is a main session like any other. One for
    // the person stands on its own, beside the caller (and its 背景更新 go in with the person's next message).
    if (!forPerson) this.store.setSessionStartedBy(started.id, from.id);
    else this.store.setKv(FOR_PERSON_KEY + started.id, from.id);
    if (onHandoff) this.store.setKv(REPORT_WHEN_KEY + started.id, "handoff");
    const session = report ? this.store.setSessionReportTo(started.id, from.id) : this.store.getSession(started.id)!;
    this.publish({ type: "session.upserted", session });
    const named = title ? await this.renameSession(session.id, title).catch(() => session) : session;
    // A quick turn may have ended before the session was marked.
    if (report) this.inbox.checkReport(this.requireSession(named.id));
    return named;
  }

  /**
   * 收会话 (session_archive, 2026-11-01, 问题 #6 — the person took the suggestions): a session archives one it started
   * with session_start (startedBy is the caller; one opened forPerson has none, so it stays the person's), unasked, as
   * the session list's 归档 does — branches and subagents with it, and it can be unarchived there. One still in a turn
   * is refused unless `stop` is true: archiving closes its process and would cut the turn off.
   */
  /**
   * session_rename (2026-11-11, the user: 最好能直接修改 session 的名字…给 AMO 补一个接口，让 AI 能够改 session 和 task 的名字):
   * the caller itself (no sessionId), or a session it started with session_start — the same ones it may archive.
   */
  async renamePeer(fromSessionId: Id, input: { sessionId?: unknown; title?: unknown }): Promise<Session> {
    const from = this.requireSession(fromSessionId);
    const id = input.sessionId === undefined || input.sessionId === null || input.sessionId === "" ? from.id : input.sessionId;
    if (typeof id !== "string") throw new HostError("bad_request", "sessionId must be a string");
    const title = boundedText(input.title, "title", 100);
    if (id !== from.id) {
      const s = this.store.getSession(id);
      if (!s || !startedPeer(from, s)) throw new HostError("bad_request", `会话 ${id} 不是你用 session_start 开的，不能改名：只能改你自己，或你自己开的会话（人开的、别的会话开的、forPerson 开给人的都不行）。`);
    }
    return this.renameSession(id, title);
  }

  /**
   * The sessions session_archive may take. A 小队's 领队 archives its own 队员 too, those it opened for the person among them
   * (R3-4 第二批 c: the AMO 维护 领队 could only ask the person to).
   */
  private mayArchive(from: Session, s: Session): boolean {
    return startedPeer(from, s) || memberOfLead(this.store, s.id, from.id);
  }

  /**
   * session_archive's `under` (R5-4): the caller itself or a session it may archive, and which of what hangs there the
   * batch may take — its own subagents and branches, the sessions it may archive, and what goes with those.
   */
  underScope(fromSessionId: Id, under: string): (s: Session) => boolean {
    const from = this.requireSession(fromSessionId);
    const root = this.store.getSession(under);
    if (!root || (root.id !== from.id && !this.mayArchive(from, root))) throw new HostError("bad_request", `会话 ${under} 不是你用 session_start 开的，不能归档它下面的：under 只能是你自己（${from.id}），或你自己开的会话。`);
    return (s) => {
      for (let x: Session | undefined = s; x; x = x.parentId ? this.store.getSession(x.parentId) : undefined) if (x.id === from.id || this.mayArchive(from, x)) return true;
      return false;
    };
  }

  async archivePeer(fromSessionId: Id, input: { sessionId?: unknown; stop?: unknown }): Promise<Session[]> {
    const from = this.requireSession(fromSessionId);
    if (typeof input.sessionId !== "string" || !input.sessionId) throw new HostError("bad_request", "sessionId is required");
    if (input.sessionId === from.id) throw new HostError("bad_request", "不能归档你自己：只能归档你用 session_start 开的会话。");
    const s = this.store.getSession(input.sessionId);
    if (!s || !this.mayArchive(from, s)) throw new HostError("bad_request", `会话 ${input.sessionId} 不是你用 session_start 开的，不能归档：只能归档你自己开的会话，或者你是小队领队时你小队的队员（人开的、别的会话开的、forPerson 开给人的都不行）。`);
    if (s.archivedAt) throw new HostError("bad_request", `会话 ${s.id} 已经归档了`);
    if (busy(s) && input.stop !== true) throw new HostError("conflict", `会话「${s.title || s.id}」还在跑（${s.status}），归档会打断它这一轮：等它做完再归档，或者带 stop: true 停掉它再归档。`);
    if (busy(s)) await this.interrupt(s.id).catch(() => undefined);
    return this.archive(s.id);
  }

  /**
   * 续发 (session_send, 2026-11-01 — a session running a staged test asked for it: 交付 → 复核 → 发下一阶段 without the
   * person relaying each stage): a session sends another message into one it started with session_start (the same
   * sessions session_archive may take), unasked, marked as from it. One in a turn — running, or waiting on the person —
   * gets it once that turn is over (the session's inbox, 2026-11-04: shown there meanwhile, kept across a restart);
   * several waiting go in together. With report, the turn's report reaches the caller first.
   */
  async sendPeer(fromSessionId: Id, input: { sessionId?: unknown; text?: unknown }): Promise<{ session: Session; delivered: boolean; waiting: number }> {
    const from = this.requireSession(fromSessionId);
    if (typeof input.sessionId !== "string" || !input.sessionId) throw new HostError("bad_request", "sessionId is required");
    if (input.sessionId === from.id) throw new HostError("bad_request", "不能发给你自己：只能发给你用 session_start 开的会话。");
    const s = this.store.getSession(input.sessionId);
    if (!s || !startedPeer(from, s)) throw new HostError("bad_request", `会话 ${input.sessionId} 不是你用 session_start 开的，不能往里发：只能发给你自己开的会话（人开的、别的会话开的、forPerson 开给人的都不行）。`);
    if (s.archivedAt) throw new HostError("bad_request", `会话 ${s.id} 已经归档了：要接着做就用 session_start 开个新的。`);
    const text = boundedText(input.text, "text", 20_000);
    const { delivered, waiting } = await this.inbox.put(s.id, `【开启你的会话「${from.title || "未命名会话"}」（${from.id}）发来】\n${text}`, { kind: "send", from: from.title || "未命名会话", sessionId: from.id });
    return { session: this.requireSession(s.id), delivered, waiting };
  }

  /**
   * An agent's effort (session_start, task_plan_propose; 2026-10-26): checked against the model the new session will
   * run (`chosen`, else the person's default in 设置 → 模型, else the CLI's), as its CLI names them; unchecked when the
   * list cannot be had.
   */
  /**
   * 开会话's permission (2026-10-29, the person's decision after a session started with `write` asked them about every
   * read-only command): left out, the new session keeps the caller's own (on the same CLI; on another, that CLI's
   * default); and it is never wider than the caller's — a level that would be is refused, a default that would be is
   * brought down to the caller's level.
   */
  private async peerPermission(from: Session, profileId: Id, level: PermissionLevel | null, personChose = false): Promise<string | undefined> {
    const runtime = this.requireProfile(profileId).runtime;
    if (!isPeerRuntime(runtime)) return undefined;
    const choices = await this.f.config.choices(profileId).catch(() => null);
    if (personChose && level) return peerPermission(null, runtime, level, choices);
    const callerPermission = isPeerRuntime(from.runtime) ? from.options.permission || (await this.f.config.choices(from.profileId).catch(() => null))?.defaultPermission || "" : "";
    const caller = isPeerRuntime(from.runtime) && callerPermission ? { runtime: from.runtime, permission: callerPermission } : null;
    return peerPermission(caller, runtime, level, choices);
  }

  /**
   * A session an agent sets up for later (duty_save, 2026-10-31): model, permission and effort as session_start takes
   * them; the permission left out is the caller's own (an unattended session that asks would wait for nobody).
   */
  async optionsFor(fromSessionId: Id, input: { model?: unknown; permission?: unknown; effort?: unknown }): Promise<{ profileId: Id; options: SessionOptions }> {
    const from = this.requireSession(fromSessionId);
    const picked: { profileId: Id; model?: string } = typeof input.model === "string" && input.model.trim() ? await this.modelByRef(input.model.trim()) : { profileId: from.profileId };
    let options: SessionOptions = picked.model ? { model: picked.model } : {};
    let level: PermissionLevel | null = null;
    if (input.permission !== undefined && input.permission !== null && input.permission !== "") {
      level = PERMISSION_LEVELS.find((l) => l === input.permission) ?? null;
      if (!level) throw new HostError("bad_request", `permission must be one of: ${PERMISSION_LEVELS.join(", ")}`);
    }
    const permission = await this.peerPermission(from, picked.profileId, level);
    if (permission) options = { ...options, permission };
    if (typeof input.effort === "string" && input.effort.trim()) options = { ...options, effort: await this.effortFor(picked.profileId, picked.model, input.effort.trim()) };
    return { profileId: picked.profileId, options };
  }

  /** session_start's `setup`: the 子会话设定 of that name sent to the caller (null when none is asked for). */
  private setupOf(fromId: Id, name: unknown): SubsessionSetup | null {
    if (name === undefined || name === null || name === "") return null;
    if (typeof name !== "string") throw new HostError("bad_request", "setup must be the name of a 子会话设定, e.g. 子会话·Opus·high");
    const want = name.trim().replace(/^@/, "");
    const all = readSetups(this.store, fromId);
    const hit = all.find((s) => s.name === want);
    if (hit) return hit;
    throw new HostError(
      "bad_request",
      all.length
        ? `没有叫「${want}」的子会话设定。人发给你的有：${all.map((s) => `「${s.name}」`).join("、")}`
        : `没有叫「${want}」的子会话设定：人还没在发给你的消息里 @ 过子会话。去掉 setup，自己用 model、effort 开。`,
    );
  }

  /**
   * 设置 → 子会话's defaults for a model as a sub-session: its own entry's (the account's entry is the default model's
   * own), else the account's fast and permission (an effort only fits the list of the model it was set for).
   */
  private noteDefaults(profileId: Id, model: string | null): Pick<SubsessionNote, "effort" | "fast" | "permission"> {
    const notes = this.f.config.subsessionNotes().filter((n) => n.profileId === profileId);
    const own = notes.find((n) => (n.model ?? null) === model);
    const account = notes.find((n) => n.model === null);
    const fast = own?.fast ?? account?.fast;
    const permission = own?.permission ?? account?.permission;
    return { ...(own?.effort ? { effort: own.effort } : {}), ...(fast !== undefined ? { fast } : {}), ...(permission ? { permission } : {}) };
  }

  /** The model a session of `profileId` would run (the chosen one, else the profile's default), as its CLI lists it. */
  private async modelOption(profileId: Id, chosen: string | undefined): Promise<ModelOption | undefined> {
    const choices = await this.f.config.choices(profileId).catch(() => null);
    if (!choices?.models.length) return undefined;
    const model = chosen ?? fillDefaults({}, choices, readModelPrefs(this.store)[profileId]).model;
    return choices.models.find((m) => m.id === model) ?? choices.models.find((m) => m.isDefault) ?? choices.models[0];
  }

  /** Keeps 子会话设定 sent with a message to this session (POST /api/sessions/:id/messages, a task's first session). */
  rememberSetups(sessionId: Id, setups: readonly SubsessionSetup[]): void {
    this.requireSession(sessionId);
    for (const s of setups) this.requireProfile(s.profileId);
    rememberSetups(this.store, sessionId, setups);
  }

  async effortFor(profileId: Id, chosen: string | undefined, want: string): Promise<string> {
    const choices = await this.f.config.choices(profileId).catch(() => null);
    if (!choices?.models.length) return want;
    const model = chosen ?? fillDefaults({}, choices, readModelPrefs(this.store)[profileId]).model;
    const runs = choices.models.find((m) => m.id === model) ?? choices.models.find((m) => m.isDefault) ?? choices.models[0]!;
    const name = `${this.requireProfile(profileId).label}（${runs.label}）`;
    if (!runs.efforts.length) throw new HostError("bad_request", `${name} 没有思考强度可选，去掉 effort 再开`);
    const hit = runs.efforts.find((e) => e.toLowerCase() === want.toLowerCase());
    if (!hit) throw new HostError("bad_request", `${name} 的 effort 只能是：${runs.efforts.join(", ")}`);
    return hit;
  }

  /**
   * An agent's model (session_start, task_plan_propose; 2026-10-26: 「@ 开子会话」 picks a model of an account, not only
   * the account): a model profile as amo_whoami names it; or "<profile>/<model>", one of that profile's models by id or
   * name; or a model's id or name in any profile's list (the first profile that has it).
   */
  async modelByRef(ref: string): Promise<{ profileId: Id; model?: string }> {
    try {
      return { profileId: this.host.profileByRef(ref).id };
    } catch (err) {
      const slash = ref.indexOf("/");
      const named = slash > 0 ? this.profiles.find((p) => !p.hidden && [p.id, p.label].some((x) => x.toLowerCase() === ref.slice(0, slash).trim().toLowerCase())) : undefined;
      const want = (named ? ref.slice(slash + 1) : ref).trim().toLowerCase();
      for (const p of named ? [named] : this.profiles.filter((x) => !x.hidden)) {
        const choices = await this.f.config.choices(p.id).catch(() => null);
        const m = choices?.models.find((x) => x.id.toLowerCase() === want || x.label.toLowerCase() === want);
        if (m) return m.isDefault ? { profileId: p.id } : { profileId: p.id, model: m.id };
      }
      if (named) throw new HostError("bad_request", `${named.label} 没有型号 ${ref.slice(slash + 1).trim()}`);
      throw err;
    }
  }

  /** A live project (or the common space) by id, name or folder path, as project_context lists them. */
  workspaceByRef(ref: unknown): Workspace {
    if (typeof ref !== "string") throw new HostError("bad_request", "workspace must be a project's name, id or path");
    const want = ref.trim();
    const norm = (p: string) => resolve(p).replace(/[\\/]+$/, "").toLowerCase();
    const live = this.store.listWorkspaces().filter((w) => !w.archivedAt);
    const found = live.find((w) => w.id === want) ?? live.find((w) => w.name.toLowerCase() === want.toLowerCase()) ?? live.find((w) => norm(w.path) === norm(want));
    if (!found) throw new HostError("bad_request", `project ${want} not found; choose one of: ${live.filter((w) => !isCommon(w)).map((w) => w.name).join(", ")}`);
    return found;
  }

  /**
   * session_start's report (2026-10-22, after a session stopped by the person reported a half answer as done and its
   * real end went unreported): each turn of the session that ends is told to the one that started it, once — done
   * (its last reply, or only a line when it already left that session mail during the turn), stopped by the person
   * (no answer yet; the turn that finishes the work reports it), or failed (its error). A turn waiting for the person
   * has not ended. Which turn was told last is kept, so a restart neither repeats nor loses one.
   */
  watchReports(): void {
    this.recoverPendingHandoffs();
    this.host.on("event", (e) => {
      if (e.type !== "session.upserted") return;
      if (e.session.reportTo) this.inbox.checkReport(e.session);
    });
    // The inbox (session_send's messages among them) after the reports: the caller hears of the turn first.
    this.inbox.watch();
  }

  recoverPendingHandoffs(): void { this.handoffEngine.recoverPendingHandoffs(); }

  personSince(s: Session): string { return this.inbox.personSince(s); }
  checkReport(s: Session): void { this.inbox.checkReport(s); }
  reportWhen(sessionId: Id): ReportWhen { return reportWhenFor(this.store, sessionId); }
  reportHandoff(sessionId: Id, summary: string, stuck: boolean): boolean { return this.inbox.reportHandoff(sessionId, summary, stuck); }
}

/**
 * From now on (a session joining a 小队, R3-22): what the person said to it before is not told to its caller. 设为领队
 * takes in sessions it opened before; words said to them then were between the person and that session.
 */
export function personToldFromNow(store: Pick<Store, "findItems" | "setKv">, sessionId: Id): void {
  const [last] = store.findItems(sessionId, "user", {}, { newest: true, limit: 1 });
  if (last) store.setKv(REPORT_PERSON_KEY + sessionId, String(last.seq));
}

/** The session that opened this one for the person (session_start forPerson), which then has no startedBy. */
export const openedForPersonBy = (store: { getKv(key: string): { value: string } | undefined }, sessionId: Id): Id | null => store.getKv(FOR_PERSON_KEY + sessionId)?.value || null;

/** The wake rule a session was started with (REPORT_WHEN_KEY). */
export const reportWhenFor = (store: { getKv(key: string): { value: string } | undefined }, sessionId: Id): ReportWhen => (store.getKv(REPORT_WHEN_KEY + sessionId)?.value === "handoff" ? "handoff" : "each");

export function reportWhenOf(v: unknown): ReportWhen | null {
  if (v === undefined || v === null || v === "") return null;
  if (v === true) return "each";
  if (v === false) return "none";
  const w = REPORT_WHEN.find((r) => r === v);
  if (!w) throw new HostError("bad_request", `report must be true, false or one of: ${REPORT_WHEN.join(", ")}`);
  return w;
}
