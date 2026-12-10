import type { ApprovalDecision, Attachment, Id, McpApply, QuestionReply, SessionOptions, SlashCommand, UserDelivery } from "@amo-studio/protocol";
import type { ApprovalRules } from "../../core/approval-rules.js";
import { withDelivery } from "../items.js";
import { mcpSkippedNotice } from "../mcp-launch.js";
import { STOP_GRACE_MS, type RuntimeCore, type SendMode, type SendOptions } from "../runtime.js";
import { CANCELLED, type Opened } from "./native.js";
import { buildPrompt, isVideoAttachment, type PromptBlock } from "./prompt.js";
import { badRequest, checkPrompt, explain, record, str } from "./protocol.js";
import { PendingRequests } from "./requests.js";
import { NativeSubagents } from "./subagents.js";
import { Transcript } from "./transcript.js";

interface AckSignal { promise: Promise<void>; resolve(): void; reject(error: unknown): void; timer?: NodeJS.Timeout }
interface Message { itemId: Id; text: string; attachments: readonly Attachment[]; blocks?: PromptBlock[]; awaitAck?: boolean; submitted?: boolean; ack?: AckSignal }
interface Sent extends Message { accepted: boolean; compact?: Id }

interface FlowOptions {
  native(): Promise<Opened>;
  mcpKey(): string;
  replay(): { text: string; attachments: Attachment[] } | null;
  clearReplay(): void;
  applyConfig(wire: Opened, options: SessionOptions): Promise<void>;
  stopGraceMs?: number;
  approvalRules?: ApprovalRules;
  current?: () => boolean;
  turnSnapshot?: (wire?: Opened) => { bindingId?: Id; profileId?: Id; runtime?: "antigravity"; model?: string; effort?: string };
}

const TURN_ACTIVITY = new Set(["agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan"]);
const PROMPT_INACTIVITY_MS = 15 * 60_000;

export class SessionFlow {
  private wire: Opened | undefined;
  private readonly transcript: Transcript;
  private readonly subagents: NativeSubagents;
  private readonly requests: PendingRequests;
  private serial: Promise<unknown> = Promise.resolve();
  private readonly queue: Message[] = [];
  private sent: Sent | undefined;
  private stopping = false;
  private disposed = false;
  private detached = false;
  private settleTimer?: NodeJS.Timeout;
  private nativeStopTimer?: NodeJS.Timeout;
  private inactivityTimer?: NodeJS.Timeout;
  private stoppedBecause?: string;
  private warnedMcp = "";

  constructor(private readonly core: RuntimeCore, private readonly id: Id, cwd: string, private readonly options: FlowOptions, opened?: Opened) {
    this.subagents = new NativeSubagents(core, id, cwd);
    this.transcript = new Transcript(core, id, cwd, this.subagents);
    this.requests = new PendingRequests(core, id, cwd, this.transcript, () => this.statusFromRequests(), options.approvalRules);
    if (opened) this.bind(opened);
  }

  private exclusive<T>(operation: () => Promise<T> | T): Promise<T> {
    const pending = this.serial.then(operation);
    this.serial = pending.catch(() => undefined);
    return pending;
  }

  private bind(wire: Opened): Opened {
    this.wire = wire;
    this.subagents.bind(wire.agent.sessionId, wire.ruleHome);
    const message = wire.skippedMcp.length ? mcpSkippedNotice(wire.skippedMcp, "Antigravity") : "";
    if (message && message !== this.warnedMcp) this.core.appendItem(this.id, { type: "notice", level: "warning", message }, { method: "antigravity/mcp" });
    this.warnedMcp = message;
    wire.agent.bind({
      update: (update, sessionId) => {
        if (!this.disposed && (this.options.current?.() ?? true) && this.wire === wire && !this.transcript.routeChild(sessionId, update)) this.onUpdate(update);
      },
      permission: (params) => {
        if (this.disposed || !(this.options.current?.() ?? true) || this.stopping || this.wire !== wire) return Promise.resolve(CANCELLED);
        this.openTurn();
        this.acceptSent();
        if (!this.sent) this.detached = true;
        // Tool approvals are handled in Studio, so the saved policy applies to new requests mid-turn.
        // A turn started in native read-only mode stays read-only until the CLI takes the next turn's config.
        const saved = this.core.requireSession(this.id).options.permission;
        const permission = wire.agent.config.permission() === "read-only" ? "read-only" : saved;
        const turnId = this.transcript.turnId;
        return this.requests.request(params, permission, { conversationId: wire.agent.sessionId, ...wire.ruleHome },
          () => !this.disposed && !this.stopping && this.wire === wire && this.transcript.turnId === turnId);
      },
      fileRead: (path) => this.transcript.fileRead(path),
      exit: () => {
        if (this.wire === wire && !this.disposed && (this.options.current?.() ?? true)) this.onExit();
      },
    });
    return wire;
  }

  private async native(): Promise<Opened> {
    if (this.disposed) throw badRequest("这个 Antigravity 会话已经关闭");
    const current = this.wire;
    if (current?.agent.conn.alive && (this.transcript.turnId || current.mcpKey === this.options.mcpKey())) return current;
    await this.disconnect();
    const next = await this.options.native();
    if (this.disposed) {
      await next.agent.close();
      throw badRequest("这个 Antigravity 会话已经关闭");
    }
    return this.bind(next);
  }

  private async disconnect(persistSubagents = true): Promise<void> {
    const prior = this.wire;
    this.wire = undefined;
    this.subagents.close(persistSubagents);
    await prior?.agent.close();
  }

  async submit(text: string, attachments: readonly Attachment[], options: SendOptions, item: (delivery: UserDelivery, turnId?: string) => Id): Promise<{ mode: SendMode }> {
    let handoffAck: Promise<void> | undefined;
    const result = await this.exclusive<{ mode: SendMode }>(async () => {
      if (this.disposed || !(this.options.current?.() ?? true)) throw badRequest("这个 Antigravity 会话已经关闭");
      let wire: Opened;
      let blocks: PromptBlock[] | undefined;
      try {
        wire = await this.native();
        // Queued video must use the model and runtime that actually receive the next turn.
        const wireText = [options.handoffContext, text].filter(Boolean).join("\n\n");
        blocks = attachments.some(isVideoAttachment) ? undefined : await buildPrompt(wireText, attachments, wire.capabilities.images);
      } catch (error) {
        if (options.awaitHandoffAck || options.handoffContext) throw Object.assign(explain(error), { handoffNotSubmitted: true });
        throw error;
      }
      const running = !!this.transcript.turnId;
      const needsAck = Boolean(options.awaitHandoffAck || options.handoffContext);
      let ack: AckSignal | undefined;
      if (needsAck) {
        let resolve!: () => void; let reject!: (error: unknown) => void;
        const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
        // startNext may fail before submit reaches its outside-lock await.
        void promise.catch(() => undefined);
        ack = { promise, resolve, reject }; handoffAck = promise;
      }
      let itemId: Id;
      try { itemId = item("waiting", running ? this.transcript.turnId : undefined); }
      catch (error) { if (needsAck) throw Object.assign(explain(error), { handoffNotSubmitted: true }); throw error; }
      const next: Message = { itemId, text, attachments, blocks, ...(options.handoffContext ? { handoffContext: options.handoffContext } : {}), ...(needsAck ? { awaitAck: true, ack } : {}) };
      this.queue.push(next);
      if (running) {
        if (options.now) await this.prioritize(next.itemId);
        return { mode: "queue" };
      }
      await this.startNext();
      return { mode: "start" };
    });
    if (handoffAck) await handoffAck;
    return result;
  }

  async sendNow(itemId: Id): Promise<void> { await this.exclusive(() => this.prioritize(itemId)); }

  private async prioritize(itemId: Id): Promise<void> {
    const index = this.queue.findIndex((message) => message.itemId === itemId);
    if (index < 0) return;
    const [message] = this.queue.splice(index, 1);
    this.queue.unshift(message!);
    if (this.transcript.turnId) this.stop();
    else await this.startNext();
  }

  async applyOptions(options: SessionOptions, save: () => void): Promise<void> {
    await this.exclusive(async () => {
      const wire = this.wire;
      if (!this.transcript.turnId && wire?.agent.conn.alive) {
        try {
          await this.options.applyConfig(wire, options);
        } catch (error) {
          await this.disconnect();
          throw explain(error);
        }
      }
      save();
    });
  }

  private async startNext(): Promise<void> {
    if (!this.queue.length || this.transcript.turnId) return;
    if (this.disposed || !(this.options.current?.() ?? true)) { this.failQueue(); return; }
    const message = this.queue.shift()!;
    try {
      const wire = await this.native();
      const options = this.core.requireSession(this.id).options;
      checkPrompt(message.text, options.permission);
      await this.options.applyConfig(wire, options);
      if (this.disposed || !wire.agent.conn.alive) throw badRequest("Antigravity 会话进程已经退出");
      await this.runPrompt(wire, message);
    } catch (error) {
      this.delivery(message.itemId, "unsent");
      const detail = explain(error).message;
      const failure = explain(error);
      this.failQueue();
      this.finish("error", detail);
      const notSubmitted = !message.submitted;
      const ackError = notSubmitted ? Object.assign(failure, { handoffNotSubmitted: true }) : failure;
      this.settleAck(message, ackError);
      if (message.awaitAck && notSubmitted) throw ackError;
      throw failure;
    }
  }

  private async runPrompt(wire: Opened, message: Message): Promise<void> {
    if (this.disposed || !(this.options.current?.() ?? true)) {
      this.delivery(message.itemId, "unsent");
      this.settleAck(message, Object.assign(badRequest("Antigravity handoff prompt was not submitted"), { handoffNotSubmitted: true }));
      return;
    }
    this.clearSettleTimer();
    const replay = this.options.replay();
    const attachments = replay ? [...message.attachments, ...replay.attachments.filter((file) => !message.attachments.some((current) => current.id === file.id))] : message.attachments;
    // Use one attachment budget for the inherited history and the new message.
    const caps = wire.capabilities.images;
    const handoff = (message as Message & { handoffContext?: string }).handoffContext;
    const userText = [handoff, message.text].filter(Boolean).join("\n\n");
    const text = replay ? `${replay.text}\n\n当前新消息：\n${userText}` : userText;
    const blocks = (!replay && message.blocks) || await buildPrompt(text, attachments, { ...caps, video: caps.video && wire.agent.config.acceptsVideo() });
    await wire.agent.allowAttachments(attachments);
    if (this.disposed || this.wire !== wire || !wire.agent.conn.alive) {
      this.delivery(message.itemId, "unsent");
      throw badRequest("Antigravity 会话进程已经退出");
    }
    this.openTurn();
    const sent: Sent = { ...message, accepted: false };
    if (sent.ack) { sent.ack.timer = setTimeout(() => this.settleAck(sent, new Error("Antigravity did not acknowledge the handoff prompt within 30 seconds")), 30_000); sent.ack.timer.unref?.(); }
    if (/^\/compact(?:\s|$)/.test(message.text)) sent.compact = this.core.appendItem(this.id, { type: "compaction", trigger: "manual", state: "running" }, this.transcript.raw("session/prompt")).id;
    this.sent = sent;
    this.watchPrompt();
    message.submitted = true;
    wire.agent.conn.request("session/prompt", { sessionId: wire.agent.sessionId, prompt: blocks }, 0)
      .then((result) => this.promptDone(sent, result), (error: unknown) => this.promptDone(sent, undefined, explain(error).message))
      .catch((error: unknown) => this.core.log(`${this.id}: Antigravity turn completion failed: ${String(error)}`));
  }

  private promptDone(sent: Sent, value: unknown, error?: string): void {
    if (this.sent !== sent || this.disposed || !(this.options.current?.() ?? true)) return;
    this.sent = undefined;
    const response = record(value);
    const reason = this.stopping ? "cancelled" : str(response.stopReason) ?? "end_turn";
    if (!error && reason !== "cancelled") this.markAccepted(sent);
    else if (!sent.accepted) this.delivery(sent.itemId, "unsent");
    if (!error && reason !== "cancelled") this.settleAck(sent);
    else this.settleAck(sent, new Error(error ?? "Antigravity prompt ended before acceptance"));
    if (!error) this.transcript.promptUsage(response.usage);
    this.completeCompact(sent.compact, !error && reason !== "cancelled", error);
    if (this.stopping || reason === "cancelled") this.finish("cancelled", this.stoppedBecause);
    else if (error) {
      this.failQueue();
      this.finish("error", error);
    } else if (this.transcript.hasBackground() || this.requests.size) {
      this.detached = true;
      this.armDetached();
    } else this.finish(reason);
    this.drain();
  }

  private onUpdate(update: Record<string, unknown>): void {
    if (this.stopping) return;
    const kind = str(update.sessionUpdate) ?? "";
    if ((kind === "config_option_update" || kind === "current_mode_update") && this.transcript.turnId && this.wire?.agent.config.leftReadOnly()) {
      this.stop("Antigravity 离开了只读计划模式，本轮已停止。");
      return;
    }
    const activity = TURN_ACTIVITY.has(kind);
    if (!activity && kind !== "usage_update") return;
    if (activity) {
      if (!this.transcript.turnId) {
        if (kind === "tool_call_update" && !this.transcript.hasTool(update.toolCallId)) {
          this.transcript.lateChildLaunch(update);
          return;
        }
        this.openTurn();
        if (!this.sent) this.detached = true;
      }
      this.acceptSent();
    }
    this.transcript.update(update);
    this.watchPrompt();
    if (this.detached && !this.sent) {
      if (kind === "usage_update" && !this.transcript.hasBackground() && !this.requests.size) {
        this.finish("end_turn");
        this.drain();
      } else this.armDetached();
    }
  }

  private openTurn(): void {
    this.transcript.openTurn(this.options.turnSnapshot?.(this.wire));
    this.statusFromRequests();
  }

  private statusFromRequests(): void {
    if (!this.transcript.turnId || this.disposed) return;
    this.core.setStatus(this.id, this.requests.hasApproval ? "awaiting-approval" : this.requests.size ? "awaiting-answer" : "running");
    this.watchPrompt();
  }

  private markAccepted(sent: Sent): void {
    if (sent.accepted) return;
    sent.accepted = true;
    this.settleAck(sent);
    this.delivery(sent.itemId, undefined);
    this.options.clearReplay();
  }

  private acceptSent(): void {
    if (this.sent) this.markAccepted(this.sent);
  }

  private delivery(id: Id, state: UserDelivery | undefined): void {
    this.core.updateItem(id, (i) => i.type === "user" ? withDelivery(i, state) : i);
  }

  private settleAck(message: Message, error?: unknown): void {
    const ack = message.ack;
    if (!ack) return;
    if (ack.timer) clearTimeout(ack.timer);
    message.ack = undefined;
    if (error) ack.reject(error);
    else ack.resolve();
  }

  private rejectQueuedAcks(): void {
    const error = Object.assign(badRequest("Antigravity handoff prompt was not submitted"), { handoffNotSubmitted: true });
    for (const message of this.queue) this.settleAck(message, error);
  }

  private failQueue(): void {
    const error = Object.assign(badRequest("Antigravity handoff prompt was not submitted"), { handoffNotSubmitted: true });
    for (const message of this.queue.splice(0)) {
      this.delivery(message.itemId, "unsent");
      this.settleAck(message, error);
    }
  }

  private completeCompact(id: Id | undefined, ok: boolean, error?: string): void {
    if (id) this.core.updateItem(id, (i) => i.type === "compaction" ? { ...i, state: ok ? "completed" : "failed", error } : i);
  }

  private finish(reason: string, error?: string): void {
    this.clearSettleTimer();
    if (this.inactivityTimer) clearTimeout(this.inactivityTimer);
    this.inactivityTimer = undefined;
    if (this.nativeStopTimer) clearTimeout(this.nativeStopTimer);
    this.nativeStopTimer = undefined;
    this.transcript.closeTurn(reason, error);
    this.requests.cancel();
    this.stopping = false;
    this.stoppedBecause = undefined;
    this.detached = false;
    if (error) this.core.appendItem(this.id, { type: "error", message: error }, { method: "session/prompt" });
    this.core.setStatus(this.id, error ? "error" : reason === "cancelled" ? "interrupted" : "idle");
  }

  private drain(): void {
    if (this.queue.length && !this.disposed) void this.exclusive(() => this.startNext()).catch(() => undefined);
  }

  private clearSettleTimer(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
  }

  private armDetached(): void {
    this.clearSettleTimer();
    if (this.requests.size) return;
    this.settleTimer = setTimeout(() => {
      if (this.detached && !this.sent && !this.requests.size) {
        this.finish("end_turn");
        this.drain();
      }
    }, this.transcript.hasBackground() ? 30 * 60_000 : 3500).unref();
  }

  private watchPrompt(): void {
    if (this.inactivityTimer) clearTimeout(this.inactivityTimer);
    this.inactivityTimer = undefined;
    if (!this.sent || this.stopping || this.requests.size || this.transcript.toolsRunning()) return;
    this.inactivityTimer = setTimeout(() => this.stop("Antigravity 已超过 15 分钟没有回复，这一轮已停止。"), PROMPT_INACTIVITY_MS).unref();
  }

  private stop(because?: string): void {
    const wire = this.wire;
    if (!wire || !this.transcript.turnId || this.stopping) return;
    this.stopping = true;
    this.stoppedBecause = because;
    this.clearSettleTimer();
    wire.agent.conn.notify("session/cancel", { sessionId: wire.agent.sessionId });
    this.requests.cancel();
    if (!this.sent) {
      // There is no prompt response to wait for once the CLI has left tools running in the background.
      void wire.agent.conn.close(250).catch(() => undefined);
    } else {
      this.nativeStopTimer = setTimeout(() => {
        if (this.wire === wire && this.stopping) void wire.agent.conn.close(250).catch(() => undefined);
      }, this.options.stopGraceMs ?? STOP_GRACE_MS).unref();
    }
  }

  interrupt(): Promise<void> { return this.exclusive(() => this.stop()); }

  private onExit(): void {
    this.wire = undefined;
    this.subagents.close();
    if (!this.transcript.turnId) return;
    const stopping = this.stopping;
    this.abandonPrompt();
    if (!stopping) this.failQueue();
    this.finish(stopping ? "cancelled" : "error", stopping ? this.stoppedBecause : "Antigravity 会话进程已退出，可继续发送消息恢复会话。");
    if (stopping) this.drain();
  }

  respondApproval(approvalId: string, decision: ApprovalDecision): void {
    this.requests.respondApproval(approvalId, decision);
    if (this.detached) this.armDetached();
  }

  answerQuestion(itemId: Id, reply: QuestionReply): void {
    this.requests.answerQuestion(itemId, reply);
    if (this.detached) this.armDetached();
  }

  commands(): Promise<SlashCommand[]> { return this.exclusive(async () => (await this.native()).agent.listCommands()); }

  async mcpStatus(): Promise<Array<{ name: string; status: string; error?: string }> | null> {
    const wire = this.wire;
    if (!wire?.agent.conn.alive) return null;
    const { mcpNames, skippedMcp, nativeMcpState } = wire;
    const native = new Map((await nativeMcpState?.read() ?? []).map(({ name, status }) => [name, status]));
    if (this.wire !== wire || !wire.agent.conn.alive) return null;
    return [...mcpNames.map((name) => ({ name, status: native.get(name) ?? "configured" })), ...skippedMcp.map((item) => ({
      name: item.name, status: item.failed === undefined ? "unsupported" : "failed", error: item.failed ?? `不支持 ${item.type.toUpperCase()} 连接`,
    }))];
  }

  refreshMcp(): Promise<McpApply> {
    return this.exclusive(async () => {
      if (!this.wire) return "next-message";
      if (this.wire.mcpKey === this.options.mcpKey()) return "now";
      if (this.transcript.turnId) return "after-turn";
      await this.disconnect();
      return "next-message";
    });
  }

  async detach(): Promise<void> {
    this.disposed = true;
    const notSubmitted = Object.assign(badRequest("Antigravity handoff prompt was not submitted"), { handoffNotSubmitted: true });
    this.rejectQueuedAcks();
    this.queue.length = 0;
    const sent = this.sent;
    this.sent = undefined;
    if (sent) this.settleAck(sent, notSubmitted);
    this.clearSettleTimer();
    if (this.inactivityTimer) clearTimeout(this.inactivityTimer);
    if (this.nativeStopTimer) clearTimeout(this.nativeStopTimer);
    this.inactivityTimer = undefined;
    this.nativeStopTimer = undefined;
    this.requests.cancel(false);
    await this.disconnect(false);
    await this.serial;
  }

  async close(): Promise<void> {
    this.disposed = true;
    this.failQueue();
    this.abandonPrompt();
    if (this.transcript.turnId) this.finish("cancelled");
    else this.requests.cancel();
    await this.disconnect();
    await this.serial;
  }

  private abandonPrompt(): void {
    const sent = this.sent;
    this.sent = undefined;
    if (!sent) return;
    if (!sent.accepted) this.delivery(sent.itemId, "unsent");
    this.settleAck(sent, new Error("Antigravity process exited before accepting the prompt"));
    this.completeCompact(sent.compact, false);
  }
}
