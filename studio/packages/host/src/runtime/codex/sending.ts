import { randomUUID } from "node:crypto";
import type { Attachment, Id, Session, SessionOptions, UserDelivery, codex } from "@amo-studio/protocol";
import type { SendOptions } from "../runtime.js";
import { withDelivery } from "../items.js";
import type { CodexCore, SessionState } from "./state.js";
import type { CodexAsks } from "./asks.js";
import type { CodexServerHandle } from "./server-manager.js";
import type { ParamsOf } from "./rpc-client.js";

interface SendingParts {
  writable(id: Id): Session;
  turnOptions(options: SessionOptions): Partial<ParamsOf<"turn/start">>;
  serviceTier(session: Session): Promise<{ serviceTier?: string }>;
  sendNow(sessionId: Id, itemId: Id): Promise<void>;
}

/** Outgoing prompts and unread-message continuation belong to the binding that sent them. */
export class CodexSending {
  constructor(private readonly core: CodexCore, private readonly asks: CodexAsks, private readonly parts: SendingParts) {}
  /** `extra`: more input (a skill); `again`: the row of a message sent again (重新发送), reused instead of a new one. */
  async send(sessionId: Id, text: string, images: readonly Attachment[], extra: readonly codex.v2.UserInput[], options: SendOptions = {}, again?: Id): Promise<{ mode: "start" | "steer" }> {
    const session = this.parts.writable(sessionId);
    const guard = options.guard ?? { generation: session.generation ?? 0, ...(session.activeBindingId ? { bindingId: session.activeBindingId } : {}) };
    if (!this.core.isCurrent(sessionId, guard)) throw new Error("Stale Codex binding");
    const st = this.core.sessionState(sessionId);
    st.guard = guard;
    const current = () => this.core.knownState(sessionId) === st && this.core.isCurrent(sessionId, guard);
    const handle = await this.core.handleFor(session.profileId);
    if (!current()) throw new Error("Stale Codex binding");
    const wireText = options.handoffContext ? `${options.handoffContext}\n\n${text}` : text;
    const input: codex.v2.UserInput[] = [...(wireText ? [{ type: "text" as const, text: wireText, text_elements: [] }] : []), ...images.map((a) => ({ type: "localImage" as const, path: a.path })), ...extra];
    if (!session.title) this.core.updateSession(sessionId, { title: (text || "图片").slice(0, 60) });
    // The person's next message is the answer to request_user_input_async (the card, or typed by hand).
    this.asks.closeAsync(sessionId);
    const setDelivery = (itemId: Id, delivery: UserDelivery | undefined) => current() && this.core.updateItem(itemId, (it) => (it.type === "user" ? withDelivery(it, delivery) : it));
    let row = again ?? options.userItemId;
    if (row) {
      const existing = this.core.store.getItem(row);
      if (existing && (existing.type !== "user" || existing.sessionId !== sessionId)) throw new Error("Invalid user item for Codex binding");
      if (!existing) row = undefined;
    }
    if (st.activeTurnId) {
      // Studio's row from the start; Codex echoes the id back with the message once it read it (events.ts).
      const clientId = randomUUID();
      if (row) setDelivery(row, "waiting");
      else {
        const pictures = images.map((a) => ({ id: a.id, path: a.path }));
        row = this.core.appendItem(sessionId, { type: "user", text, ...(options.by ? { by: options.by } : {}), ...(pictures.length ? { images: pictures } : {}), delivery: "waiting" }, { method: "user/steer", turnId: st.activeTurnId }).id;
      }
      const entry = { itemId: row, kind: "steer" as const, input };
      this.associate(row, clientId);
      st.sent.set(clientId, entry);
      try {
        await handle.client.request("turn/steer", { threadId: session.runtimeRef!, expectedTurnId: st.activeTurnId, input, clientUserMessageId: clientId });
        if (!current()) return { mode: "steer" };
        // An async question answered while its turn still runs: the session runs again (unless something else waits).
        if (this.core.store.getSession(sessionId)?.status === "awaiting-answer") this.asks.afterAnswer(sessionId);
        if (options.now) await this.parts.sendNow(sessionId, row);
        return { mode: "steer" };
      } catch (err) {
        if (!current()) throw err;
        // The turn ended meanwhile and afterTurn took the message on to the next turn: it is on its way.
        if (st.sent.get(clientId) !== entry) return { mode: "start" };
        st.sent.delete(clientId);
        // The turn ended as the message went out (its turn/completed not handled yet): it starts the next turn instead
        // of failing (2026-10-21: "turn/steer: no active turn to steer").
        if (!/no active turn/i.test(err instanceof Error ? err.message : String(err))) {
          setDelivery(row, "unsent");
          throw err;
        }
      }
    }
    if (!row && (options.by || options.handoffContext || options.userItemId)) {
      const pictures = images.map((a) => ({ id: a.id, path: a.path }));
      row = this.core.appendItem(sessionId, { type: "user", text, ...(options.by ? { by: options.by } : {}), ...(pictures.length ? { images: pictures } : {}) }, { method: "user" }).id;
    }
    // A row shown already goes with an id, so its echo settles it rather than adding another.
    const clientId = row ? randomUUID() : undefined;
    if (row && clientId) {
      setDelivery(row, undefined);
      this.associate(row, clientId);
      st.sent.set(clientId, { itemId: row, kind: "start", input });
    }
    // Status and the active turn come from turn/started and turn/completed: a short turn can finish before this
    // response arrives, so setting them here would leave the session stuck in "running".
    try {
      const tier = await this.parts.serviceTier(session);
      if (!current()) throw new Error("Stale Codex binding");
      this.snapshot(session, st);
      await handle.client.request("turn/start", { threadId: session.runtimeRef!, input, ...(clientId ? { clientUserMessageId: clientId } : {}), ...this.parts.turnOptions(session.options), ...tier });
    } catch (err) {
      if (current() && row && clientId) {
        st.sent.delete(clientId);
        setDelivery(row, "unsent");
      }
      throw err;
    }
    return { mode: "start" };
  }

  /**
   * A turn ended with steered messages it never read (stopped, given way to 立即发送, or ended as they came): Codex has
   * dropped them, so they go on as the next turn, as the TUI does — the first starts it, the rest are steered into it.
   * 2026-11-02, the user: a message waiting when 停止 is pressed is sent, not lost (as the Claude Code CLI does too).
   */
  async afterTurn(sessionId: Id): Promise<void> {
    const st = this.core.knownState(sessionId);
    if (!st || !this.core.isCurrent(sessionId, st.guard)) return;
    const current = () => this.core.knownState(sessionId) === st && this.core.isCurrent(sessionId, st.guard);
    const left = [...st.sent].filter(([, m]) => m.kind === "steer");
    if (!left.length) return;
    for (const [clientId] of left) st.sent.delete(clientId);
    const lost = (from: number) => {
      if (!current()) return;
      for (const [, m] of left.slice(from)) this.core.updateItem(m.itemId, (it) => (it.type === "user" ? withDelivery(it, "unsent") : it));
    };
    const session = this.core.store.getSession(sessionId);
    if (!session?.runtimeRef || session.archivedAt || session.writer !== "workbench") return lost(0);
    const [firstId, first] = left[0]!;
    // The rest stay waiting (fresh entries, so a later afterTurn taking them on is seen): steered into the new turn
    // below, or on to the one after it when that turn ends first (its afterTurn).
    const rest = left.slice(1).map(([clientId, m]) => [clientId, { ...m }] as const);
    st.sent.set(firstId, { ...first, kind: "start" });
    for (const [clientId, m] of rest) st.sent.set(clientId, m);
    this.core.updateItem(first.itemId, (it) => (it.type === "user" ? withDelivery(it, undefined) : it));
    let handle: CodexServerHandle;
    try {
      handle = await this.core.handleFor(session.profileId);
      const tier = await this.parts.serviceTier(session);
      if (!current()) return;
      this.snapshot(session, st);
      await handle.client.request("turn/start", { threadId: session.runtimeRef, input: first.input, clientUserMessageId: firstId, ...this.parts.turnOptions(session.options), ...tier });
    } catch (err) {
      this.core.log(`could not send the unread messages of ${sessionId}: ${String(err)}`);
      for (const [clientId] of left) st.sent.delete(clientId);
      return lost(0);
    }
    for (const [clientId, m] of rest) {
      if (!current()) return;
      if (st.sent.get(clientId) !== m) continue;
      // The new turn is over already (a short one): what is left starts the next.
      if (!st.activeTurnId) return void this.afterTurn(sessionId);
      try {
        await handle.client.request("turn/steer", { threadId: session.runtimeRef, expectedTurnId: st.activeTurnId, input: m.input, clientUserMessageId: clientId });
      } catch {
        if (current() && !st.activeTurnId && st.sent.get(clientId) === m) void this.afterTurn(sessionId);
        return;
      }
    }
  }

  /** Persist the client alias before the RPC so a reconnected Host can confirm the same row. */
  private associate(itemId: Id, clientId: string): void {
    this.core.updateItem(itemId, it => it.type === "user" ? { ...it, raw: { runtime: "codex", method: "user/send", itemId: clientId } } : it);
  }

  private snapshot(session: Session, st: SessionState): void {
    const profile = this.core.profile(session.profileId);
    const model = session.options.model ?? st.applied?.model ?? profile.model;
    const effort = session.options.effort ?? st.applied?.effort ?? profile.reasoningEffort;
    st.applied = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
    st.nextTurnSnapshot = { ...(session.activeBindingId ? { bindingId: session.activeBindingId } : {}), profileId: session.profileId, runtime: "codex", ...st.applied };
  }
}
