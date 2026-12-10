import type { Id } from "@amo-studio/protocol";

// 会话互斥 (模型交接 M1-2): one piece of work at a time per session. A session's turns and a handoff share its runtime
// process, its transcript and its stored generation; two of them running at once would write over each other (a handoff
// reading items a running turn is still appending, then switching the generation under it). They queue here instead.
//
// Nothing crosses sessions: a Claude session waiting on its model must not hold up a Codex one, so the lock is one
// queue per session rather than one for the Host. A failure only reaches the caller that caused it — the queue's tail
// never rejects — so a request that throws cannot leave its session locked for good.

export class SessionLock {
  /** session → the last call queued for it; resolves when that call has finished, never rejects. */
  private readonly tails = new Map<Id, Promise<void>>();

  /**
   * Whether the session has work: true from the moment a call arrives until the last one for that session has
   * finished. A call waiting behind another counts — the session is busy with it already.
   */
  isLocked(sessionId: Id): boolean {
    return this.tails.has(sessionId);
  }

  /** Runs `fn` after every call before it for the same session; different sessions run side by side. */
  async withLock<T>(sessionId: Id, fn: () => Promise<T>): Promise<T> {
    const turn = this.tails.get(sessionId) ?? Promise.resolve();
    let release = () => {};
    const mine = new Promise<void>((resolve) => (release = resolve));
    const tail = turn.then(() => mine);
    this.tails.set(sessionId, tail);
    await turn;
    try {
      return await fn();
    } finally {
      release();
      // Only the last one queued clears the entry: an earlier holder must not unlock the session for the one after it.
      if (this.tails.get(sessionId) === tail) this.tails.delete(sessionId);
    }
  }
}
