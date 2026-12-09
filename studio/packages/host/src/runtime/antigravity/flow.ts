import type { ApprovalDecision, Attachment, Id, McpApply, QuestionReply, SessionOptions, SlashCommand, UserDelivery } from "@amo-studio/protocol";
import { withDelivery } from "../items.js";
import { mcpSkippedNotice } from "../mcp-launch.js";
import { STOP_GRACE_MS, type RuntimeCore, type SendMode, type SendOptions } from "../runtime.js";
import { CANCELLED, type Opened } from "./native.js";
import { buildPrompt, type PromptBlock } from "./prompt.js";
import { badRequest, checkPrompt, explain, record, str } from "./protocol.js";
import { PendingRequests } from "./requests.js";
import { Transcript } from "./transcript.js";

interface Message { itemId: Id; text: string; attachments: readonly Attachment[]; blocks: PromptBlock[] }
interface Sent extends Message { accepted: boolean; compact?: Id }

interface FlowOptions {
  native(): Promise<Opened>;
  mcpKey(): string;
  replay(): { text: string; attachments: Attachment[] } | null;
  clearReplay(): void;
  defaultModel?: string | null;
  stopGraceMs?: number;
}

const TURN_ACTIVITY = new Set(["agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan"]);
const PROMPT_INACTIVITY_MS = 15 * 60_000;

export class SessionFlow {
  private wire: Opened | undefined;
  private readonly transcript: Transcript;
  private readonly requests: PendingRequests;
  private serial: Promise<unknown> = Promise.resolve();
  private readonly queue: Message[] = [];
  private readonly sent = new Set<Sent>();
  private stopping = false;
  private disposed = false;
  private detached = false;
  private settleTimer?: NodeJS.Timeout;
  private nativeStopTimer?: NodeJS.Timeout;
  private inactivityTimer?: NodeJS.Timeout;
  private stoppedBecause?: string;
  private warnedMcp = "";

  constructor(private readonly core: RuntimeCore, private readonly id: Id, cwd: string, private readonly options: FlowOptions, opened?: Opened) {
    this.transcript = new Transcript(core, id, cwd);
    this.requests = new PendingRequests(core, id, cwd, this.transcript, () => this.statusFromRequests());
    if (opened) this.bind(opened);
  }

  private exclusive<T>(operation: () => Promise<T> | T): Promise<T> {
    const pending = this.serial.then(operation);
    this.serial = pending.catch(() => undefined);
    return pending;
  }

  private bind(wire: Opened): Opened {
    this.wire = wire;
    const message = wire.skippedMcp.length ? mcpSkippedNotice(wire.skippedMcp, "Antigravity") : "";
    if (message && message !== this.warnedMcp) this.core.appendItem(this.id, { type: "notice", level: "warning", message }, { method: "antigravity/mcp" });
    this.warnedMcp = message;
    wire.agent.bind({
      update: (update) => {
        if (!this.disposed && this.wire === wire) this.onUpdate(update);
      },
      permission: (params) => {
        if (this.disposed || this.stopping || this.wire !== wire) return Promise.resolve(CANCELLED);
        this.openTurn();
        this.acceptSent();
        if (!this.sent.size) this.detached = true;
        return this.requests.request(params, wire.agent.config.permission());
      },
      fileRead: (path) => this.transcript.fileRead(path),
      exit: () => {
        if (this.wire === wire && !this.disposed) this.onExit();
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

  private async disconnect(): Promise<void> {
    const prior = this.wire;
    this.wire = undefined;
    await prior?.agent.close();
  }

  async submit(text: string, attachments: readonly Attachment[], options: SendOptions, item: (delivery: UserDelivery, turnId?: string) => Id): Promise<{ mode: SendMode }> {
    return this.exclusive(async () => {
      if (this.disposed) throw badRequest("这个 Antigravity 会话已经关闭");
      const wire = await this.native();
      const blocks = await buildPrompt(text, attachments, wire.capabilities.images);
      const running = this.sent.size > 0 || this.requests.size > 0 || this.stopping;
      if (running && options.now && wire.capabilities.steer) checkPrompt(text, wire.agent.config.permission());
      const next = { itemId: item("waiting", running ? this.transcript.turnId : undefined), text, attachments, blocks };
      if (running) {
        this.queue.push(next);
        if (options.now) return { mode: await this.steer(next.itemId) };
        return { mode: "queue" };
      }
      this.queue.push(next);
      await this.startNext();
      return { mode: "start" };
    });
  }

  async sendNow(itemId: Id): Promise<void> { await this.exclusive(() => this.steer(itemId)); }

  private async steer(itemId: Id): Promise<"steer" | "queue"> {
    const index = this.queue.findIndex((message) => message.itemId === itemId);
    if (index < 0) return "queue";
    const [message] = this.queue.splice(index, 1);
    const wire = this.wire;
    if (wire && wire.capabilities.steer && this.sent.size && !this.stopping) {
      try { checkPrompt(message!.text, wire.agent.config.permission()); } catch (error) {
        this.queue.splice(index, 0, message!);
        throw error;
      }
      await this.runPrompt(wire, message!, false);
      return "steer";
    }
    this.queue.unshift(message!);
    if (this.sent.size || this.requests.size) this.stop();
    else await this.startNext();
    return "queue";
  }

  async applyOptions(options: SessionOptions, save: () => void): Promise<void> {
    await this.exclusive(async () => {
      const wire = this.wire;
      if (!this.sent.size && !this.requests.size && !this.detached && wire?.agent.conn.alive) {
        try {
          await wire.agent.config.apply(options, this.options.defaultModel);
        } catch (error) {
          await this.disconnect();
          throw explain(error);
        }
      }
      save();
    });
  }

  private async startNext(): Promise<void> {
    if (this.disposed || this.sent.size || this.stopping || this.requests.size || !this.queue.length) return;
    const message = this.queue.shift()!;
    try {
      const wire = await this.native();
      const options = this.core.requireSession(this.id).options;
      checkPrompt(message.text, options.permission);
      await wire.agent.config.apply(options, this.options.defaultModel);
      if (this.disposed || !wire.agent.conn.alive) throw badRequest("Antigravity 会话进程已经退出");
      if (this.stopping) { this.queue.unshift(message); return; }
      await this.runPrompt(wire, message, true);
    } catch (error) {
      this.delivery(message.itemId, "unsent");
      const detail = explain(error).message;
      this.failQueue();
      this.finish("error", detail);
      throw explain(error);
    }
  }

  private async runPrompt(wire: Opened, message: Message, withReplay: boolean): Promise<void> {
    this.clearSettleTimer();
    const replay = withReplay ? this.options.replay() : null;
    const attachments = replay ? [...message.attachments, ...replay.attachments.filter((file) => !message.attachments.some((current) => current.id === file.id))] : message.attachments;
    // Use one attachment budget for the inherited history and the new message.
    const blocks = replay ? await buildPrompt(`${replay.text}\n\n当前新消息：\n${message.text}`, attachments, wire.capabilities.images) : message.blocks;
    await wire.agent.allowAttachments(attachments);
    if (this.disposed || this.wire !== wire || !wire.agent.conn.alive) {
      this.delivery(message.itemId, "unsent");
      throw badRequest("Antigravity 会话进程已经退出");
    }
    this.openTurn();
    const sent: Sent = { ...message, accepted: false };
    if (/^\/compact(?:\s|$)/.test(message.text)) sent.compact = this.core.appendItem(this.id, { type: "compaction", trigger: "manual", state: "running" }, this.transcript.raw("session/prompt")).id;
    this.sent.add(sent);
    this.watchPrompt();
    wire.agent.conn.request("session/prompt", { sessionId: wire.agent.sessionId, prompt: blocks }, 0)
      .then((result) => this.promptDone(sent, result), (error: unknown) => this.promptDone(sent, undefined, explain(error).message))
      .catch((error: unknown) => this.core.log(`${this.id}: Antigravity turn completion failed: ${String(error)}`));
  }

  private promptDone(sent: Sent, value: unknown, error?: string): void {
    if (!this.sent.delete(sent) || this.disposed) return;
    const response = record(value);
    const reason = this.stopping ? "cancelled" : str(response.stopReason) ?? "end_turn";
    if (!error) {
      this.markAccepted(sent);
      this.transcript.promptUsage(response.usage);
    } else if (!sent.accepted) this.delivery(sent.itemId, "unsent");
    this.completeCompact(sent.compact, !error && reason !== "cancelled", error);
    if (this.sent.size) {
      if (error && !this.stopping) this.core.appendItem(this.id, { type: "error", message: error }, this.transcript.raw("session/prompt"));
      return;
    }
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
    const kind = str(update.sessionUpdate) ?? "";
    if ((kind === "config_option_update" || kind === "current_mode_update") && this.transcript.turnId && this.wire?.agent.config.leftReadOnly()) {
      this.stop("Antigravity 离开了只读计划模式，本轮已停止。");
      return;
    }
    const activity = TURN_ACTIVITY.has(kind);
    if (!activity && kind !== "usage_update") return;
    if (activity) {
      if (!this.transcript.turnId) {
        if (kind === "tool_call_update" && !this.transcript.hasTool(update.toolCallId)) return;
        this.openTurn();
        if (!this.sent.size) this.detached = true;
      }
      this.acceptSent();
    }
    this.transcript.update(update);
    this.watchPrompt();
    if (this.detached && !this.sent.size) {
      if (kind === "usage_update" && !this.transcript.hasBackground() && !this.requests.size) {
        this.finish("end_turn");
        this.drain();
      } else this.armDetached();
    }
  }

  private openTurn(): void {
    this.transcript.openTurn();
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
    this.delivery(sent.itemId, undefined);
    this.options.clearReplay();
  }

  private acceptSent(): void {
    // Updates have no prompt identifier. Only the original prompt can be acknowledged from a turn event;
    // a concurrent steering message waits for its own prompt response.
    const sent = this.sent.values().next().value;
    if (this.sent.size === 1 && sent) this.markAccepted(sent);
  }

  private delivery(id: Id, state: UserDelivery | undefined): void {
    this.core.updateItem(id, (i) => i.type === "user" ? withDelivery(i, state) : i);
  }

  private failQueue(): void {
    for (const message of this.queue.splice(0)) this.delivery(message.itemId, "unsent");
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
      if (this.detached && !this.sent.size && !this.requests.size) {
        this.finish("end_turn");
        this.drain();
      }
    }, this.transcript.hasBackground() ? 30 * 60_000 : 3500).unref();
  }

  private watchPrompt(): void {
    if (this.inactivityTimer) clearTimeout(this.inactivityTimer);
    this.inactivityTimer = undefined;
    if (!this.sent.size || this.stopping || this.requests.size || this.transcript.toolsRunning()) return;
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
    if (!this.sent.size) {
      this.finish("cancelled", because);
      this.drain();
    } else {
      this.nativeStopTimer = setTimeout(() => {
        if (this.wire === wire && this.stopping) void wire.agent.conn.close(250).catch(() => undefined);
      }, this.options.stopGraceMs ?? STOP_GRACE_MS).unref();
    }
  }

  interrupt(): Promise<void> { return this.exclusive(() => { this.failQueue(); this.stop(); }); }

  private onExit(): void {
    this.wire = undefined;
    if (!this.transcript.turnId) return;
    const stopping = this.stopping;
    for (const sent of this.sent) {
      if (!sent.accepted) this.delivery(sent.itemId, "unsent");
      this.completeCompact(sent.compact, false);
    }
    this.sent.clear();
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

  mcpStatus(): Array<{ name: string; status: string; error?: string }> | null {
    if (!this.wire?.agent.conn.alive) return null;
    const { mcpNames, skippedMcp } = this.wire;
    return [...mcpNames.map((name) => ({ name, status: "configured" })), ...skippedMcp.map((item) => ({ name: item.name, status: "failed", error: item.failed ?? `不支持 ${item.type.toUpperCase()} 连接` }))];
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

  async close(): Promise<void> {
    this.disposed = true;
    this.failQueue();
    for (const sent of this.sent) {
      if (!sent.accepted) this.delivery(sent.itemId, "unsent");
      this.completeCompact(sent.compact, false);
    }
    this.sent.clear();
    if (this.transcript.turnId) this.finish("cancelled");
    else this.requests.cancel();
    await this.disconnect();
    await this.serial;
  }
}
