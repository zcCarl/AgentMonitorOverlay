import type { Id, ForkRequest, ForkTurn, Session, SessionItem, SessionRuntime } from "@amo-studio/protocol";
import { Feature, type FeatureHost } from "../../core/feature.js";
import { HostError, boundedText } from "../../core/shared.js";
import { notPurging } from "../../core/purging.js";
import type { SessionLock } from "./session-lock.js";
import { patchOptions } from "./service.js";
import { newId, type SessionItemInput, type Store } from "../../store/store.js";
import type { ForkSpec, SessionRuntimeApi } from "../../runtime/runtime.js";
import { buildHandoffPayload } from "./handoff-budget.js";

export const forkContextKey = (sessionId: string): string => `sessions.fork-context:${sessionId}`;

/** A native turn id is only meaningful inside the binding that produced it. */
export function forkNeedsReplay(store: Store, session: Session, turnId?: string): boolean {
  if (store.getKv(forkContextKey(session.id)) || store.listSessionBindings(session.id).length > 1) return true;
  const items = store.listItems(session.id);
  if (items.some((i) => i.type === "handoff" && (i.phase === "accepted" || i.phase === "submitted" || i.phase === "uncertain"))) return true;
  const turn = items.find((i) => i.type === "turn" && i.turnId === turnId);
  return turn?.type === "turn" && !!turn.bindingId && turn.bindingId !== session.activeBindingId;
}

/** Start without a provider turn id; explicit copied history is sent on the child's next ordinary message. */
export async function replayFork(store: Store, runtime: SessionRuntimeApi, source: Session, spec: ForkSpec, items: readonly SessionItem[]): Promise<Session> {
  const child = await runtime.startSession({ taskId: source.taskId, topicId: source.topicId, ...(source.squadId ? { squadId: source.squadId } : {}), profileId: spec.profileId ?? source.profileId, workspace: store.getWorkspace(source.workspaceId)!, title: spec.title, options: spec.options });
  const placed = store.setSessionPlacement(child.id, spec.peer ? "main" : "fork", spec.peer ? null : source.id);
  store.transaction(() => {
    const copied = items.map(it => {
      const { seq: _seq, ...rest } = it;
      return store.appendItem({ ...rest, id: newId("i"), sessionId: child.id } as SessionItemInput);
    });
    const payload = buildHandoffPayload({ items: copied, strategy: "full", userText: "" });
    store.setKv(forkContextKey(child.id), payload.renderedContext);
  });
  return placed;
}

// 分支 精确到每轮 (2026-11-10, plans/done/session-fork.md): which turns of a session can be forked through, and the items
// the new session starts with — the conversation through that turn, as the model will remember it.

/** Lifecycle operations share the session scheduler, including native thread teardown. */
export class SessionForks extends Feature<"mcp" | "remote"> {
  constructor(host: FeatureHost<"mcp" | "remote">, private readonly lock: SessionLock) { super(host); }

  /** 分支弹窗: the session's turns and which of them can be forked through. */
  forkTurns(sessionId: Id): ForkTurn[] | Promise<ForkTurn[]> {
    const s = this.requireSession(sessionId);
    // A remote task's copy (远程分支, 2026-11-12): the computer it runs on knows its runtime and fork points.
    if (s.runtime === "remote") return this.f.remote.forkCopyTurns(s.id);
    return forkTurns(this.store.listItems(s.id), s.runtime).map(({ forkPoint: _point, ...t }) => {
      if (t.state !== "running" && forkNeedsReplay(this.store, s, t.turnId)) { const { why: _why, ...rest } = t; return { ...rest, forkable: true }; }
      return t;
    });
  }

  /**
   * 分支 (2026-11-10, plans/done/session-fork.md): a new session from this one's conversation through a turn (the latest
   * finished one by default) — under it (`as: "sub"`) or beside it (`peer`), with its own title and the copied options
   * changed as asked. It starts with the conversation's items up to there, as the model remembers it.
   */
  async fork(sessionId: Id, body: unknown = {}): Promise<Session> {
    return this.lock.withLock(sessionId, () => this.forkLocked(sessionId, body));
  }

  private async forkLocked(sessionId: Id, body: unknown): Promise<Session> {
    const s = this.requireSession(sessionId);
    if (s.archivedAt) throw new HostError("read_only", "archived sessions cannot be forked");
    // 远程分支 (2026-11-12): a copy's branch is made where the task runs; its copy comes back here (RemoteCopies.fork).
    if (s.runtime === "remote") return this.f.remote.forkCopy(s.id, (body && typeof body === "object" ? body : {}) as ForkRequest);
    if (s.runtime === "dsh" && !forkNeedsReplay(this.store, s)) throw new HostError("bad_request", "DeepSeek 会话不能分支：DSH 不支持");
    const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const profileId = typeof b.profileId === "string" && b.profileId ? b.profileId : undefined;
    if (profileId && this.requireProfile(profileId).runtime !== s.runtime) throw new HostError("bad_request", "分支只能用同一个渠道的模型");
    if (b.as !== undefined && b.as !== "sub" && b.as !== "peer") throw new HostError("bad_request", "as 要写 sub（子会话）或 peer（平级会话）");
    const items = this.store.listItems(s.id);
    const turns = forkTurns(items, s.runtime);
    const pick = typeof b.turnId === "string" && b.turnId ? turns.find((t) => t.turnId === b.turnId) : [...turns].reverse().find((t) => t.state !== "running");
    if (b.turnId && !pick) throw new HostError("not_found", "这个会话里没有这一轮");
    const replay = forkNeedsReplay(this.store, s, pick?.turnId);
    if (pick && !pick.forkable && (!replay || pick.state === "running")) throw new HostError("bad_request", pick.why ?? "这一轮不能分支");
    const title = b.title === undefined || b.title === null || b.title === "" ? `${s.title || "会话"} · ${pick ? `第 ${pick.n} 轮分支` : "分支"}` : boundedText(b.title, "title", 100);
    const asked = b.options && typeof b.options === "object" ? (b.options as Record<string, unknown>) : {};
    const options = patchOptions(s.options, asked);
    const mcp = this.f.mcp.chooseFor(s.workspaceId, s.taskId, s.runtime, asked.mcp, s.options.mcp ?? {});
    if (mcp) options.mcp = mcp;
    const through = pick ? { turnId: pick.turnId, ...(s.runtime === "claude" && pick.forkPoint ? { forkPoint: pick.forkPoint } : {}) } : undefined;
    const spec = { ...(profileId ? { profileId } : {}), ...(through ? { through } : {}), title, peer: b.as === "peer", options };
    const child = await this.wrap(() => replay ? replayFork(this.store, this.runtime, s, spec, itemsThrough(items, pick?.turnId)) : this.runtime.fork(s.id, spec));
    // Its conversation in Studio: what the model remembers (the copied transcript or thread), ending where it was cut.
    // Told as they go in: the list may have read the new session already.
    const add = (input: SessionItemInput) => this.publish({ type: "item.appended", item: this.store.appendItem(input) });
    if (replay) for (const item of this.store.listItems(child.id)) this.publish({ type: "item.appended", item });
    else for (const it of itemsThrough(items, pick?.turnId)) {
      const { seq: _seq, ...rest } = it;
      add({ ...rest, id: newId("i"), sessionId: child.id } as SessionItemInput);
    }
    const from = s.title || "会话";
    add({ type: "notice", level: "info", message: pick ? `从「${from}」第 ${pick.n} 轮分出：上面是原会话到这一轮为止的对话，原会话不受影响。` : `从「${from}」分出，原会话不受影响。`, id: newId("i"), sessionId: child.id, createdAt: new Date().toISOString() } as SessionItemInput);
    const session = pick ? this.store.setSessionForkOf(child.id, { sessionId: s.id, turn: pick.n }) : this.store.getSession(child.id)!;
    this.publish({ type: "session.upserted", session });
    return session;
  }

  async archive(sessionId: Id): Promise<Session[]> {
    return this.withTreeLock(sessionId, async () => {
      this.requireSession(sessionId);
      const archived = await this.wrap(() => this.runtime.archive(sessionId));
      for (const s of archived) {
        await this.runtime.detachSession?.(s.id);
        if (s.activeBindingId) this.store.updateSessionBinding(s.activeBindingId, { status: "detached" });
      }
      return archived;
    });
  }

  async unarchive(sessionId: Id): Promise<Session[]> {
    return this.withTreeLock(sessionId, async () => {
      this.requireSession(sessionId);
      notPurging(this.store, sessionId);
      const restored = await this.wrap(() => this.runtime.unarchive(sessionId));
      for (const s of restored) if (s.activeBindingId) this.store.updateSessionBinding(s.activeBindingId, { status: "active" });
      await this.wrap(() => this.runtime.takeBack(restored));
      return restored;
    });
  }

  /** Archive changes descendants too; hold ancestors before descendants so overlapping trees cannot deadlock. */
  private withTreeLock<T>(sessionId: Id, run: () => Promise<T>): Promise<T> {
    return this.lock.withLock(sessionId, async () => {
      const children = this.store.listSessions().filter((s) => s.parentId === sessionId).map((s) => s.id).sort();
      const next = (index: number): Promise<T> => index < children.length ? this.withTreeLock(children[index]!, () => next(index + 1)) : run();
      return next(0);
    });
  }
}

type TurnItem = Extract<SessionItem, { type: "turn" }>;

/** Shown in the list: this many characters of the turn's message and of its reply. */
const EXCERPT = 80;

/** What a copy leaves out: what only the source's own process had (its suggestions, its background commands). */
const notCopied = (i: SessionItem) =>
  i.type === "suggestion" || i.type === "background" || ((i.type === "question" || i.type === "approval") && i.state === "pending");

/**
 * Where each turn's part of the item list ends (exclusive): at the next turn, less the person's messages just before it
 * that are not this turn's — they open the next one (Claude writes the message, then the turn starts; Codex's items say
 * their turn, and its endedAt is in whole seconds, so times cannot tell). The last turn runs to the end, less such
 * messages (still on their way).
 */
function cuts(items: readonly SessionItem[]): Array<{ turn: TurnItem; at: number; end: number }> {
  const at = items.flatMap((i, k) => (i.type === "turn" ? [k] : []));
  return at.map((k, n) => {
    const turn = items[k] as TurnItem;
    let end = at[n + 1] ?? items.length;
    while (end - 1 > k) {
      const it = items[end - 1]!;
      if (it.type !== "user" || it.raw?.turnId === turn.turnId) break;
      end--;
    }
    return { turn, at: k, end };
  });
}

const excerpt = (text: string) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > EXCERPT ? `${one.slice(0, EXCERPT)}…` : one;
};

/** The session's turns, oldest first, with whether each can be forked through and why not. */
export function forkTurns(items: readonly SessionItem[], runtime: SessionRuntime): Array<ForkTurn & { forkPoint?: string }> {
  const spans = cuts(items);
  return spans.map(({ turn, end }, n) => {
    const from = n ? spans[n - 1]!.end : 0;
    const part = items.slice(from, end);
    const prompt = part.find((i) => i.type === "user" && i.text.trim());
    const reply = [...part].reverse().find((i) => i.type === "agent" && i.markdown.trim());
    const latest = n === spans.length - 1;
    const why =
      runtime === "dsh"
        ? "DeepSeek 会话不能分支：DSH 不支持"
        : turn.state === "running"
          ? "这一轮还在跑，等它结束再分支"
          : runtime === "claude" && !turn.forkPoint && !latest
            ? "这一轮是 Studio 开始记录分支位置之前跑的，只能从最新一轮分支"
            : undefined;
    return {
      turnId: turn.turnId,
      n: n + 1,
      state: turn.state,
      ...(turn.endedAt ? { endedAt: turn.endedAt } : {}),
      prompt: prompt?.type === "user" ? excerpt(prompt.text) : "",
      reply: reply?.type === "agent" ? excerpt(reply.markdown) : "",
      forkable: !why,
      ...(why ? { why } : {}),
      ...(turn.forkPoint ? { forkPoint: turn.forkPoint } : {}),
    };
  });
}

/** The items a session forked through this turn starts with (all of them when the session has no turns). */
export function itemsThrough(items: readonly SessionItem[], turnId: string | undefined): SessionItem[] {
  const span = turnId ? cuts(items).find((c) => c.turn.turnId === turnId) : undefined;
  return items.slice(0, span ? span.end : items.length).filter((i) => !notCopied(i));
}
