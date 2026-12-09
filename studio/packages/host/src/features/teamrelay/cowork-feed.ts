import type { CoworkInboxItem, Message, RelayClient, Thread } from "@amo-studio/relay/light";
import { COWORK_BRIEF } from "./cowork-text.js";

// Reading a 协作's messages past the service's pages and back from a seq, for cowork_read and an @'s 前文 (cowork.ts).
// Moved out of cowork.ts as it was (2026-12-09); every call goes through the 中转 client's error handling (`call`).

/** The service's pages: GET …/feed gives at most this many messages, a thread's GET …/messages this many (relay server.ts). */
const FEED_PAGE = 500;
const THREAD_PAGE = 200;
/** Reading back (cowork_read before, an @'s 前文): at most this many messages, and this many calls to the service. */
export const BACK_MAX = 80;
const BACK_CALLS = 12;

export class CoworkFeed {
  constructor(private readonly call: <T>(run: () => Promise<T>) => Promise<T>) {}

  /** The feed after `after`, past the service's page (a long absence), at most BACK_CALLS pages. */
  async feedAll(client: RelayClient, coworkId: string, after: number, mark?: string): Promise<{ messages: Message[]; lastSeq: number }> {
    const messages: Message[] = [];
    let cursor = after;
    for (let i = 0; i < BACK_CALLS; i++) {
      const page = await this.call(() => client.coworkFeed(coworkId, cursor, mark));
      messages.push(...page.messages);
      cursor = Math.max(cursor, page.lastSeq);
      if (page.messages.length < FEED_PAGE) break;
    }
    return { messages, lastSeq: cursor };
  }

  /** One message of the 协作 by its seq (the feed after seq − 1 starts with it when it is the 协作's). */
  async messageAt(client: RelayClient, coworkId: string, seq: number): Promise<Message | null> {
    const page = await this.call(() => client.coworkFeed(coworkId, seq - 1));
    return page.messages[0]?.seq === seq ? page.messages[0] : null;
  }

  /**
   * The latest `need` messages of the 协作 (of one thread: threadId) before `before`, oldest first. The service's feed only
   * reads forward, and seqs count every message on the service, so this reads windows back from there, each 4× the last,
   * at most BACK_CALLS calls. `more`: older ones may be left.
   */
  async feedBefore(client: RelayClient, coworkId: string, before: number, need: number, threadId?: string): Promise<{ messages: Message[]; more: boolean }> {
    const got: Message[] = [];
    let hi = before;
    let span = 200;
    let calls = 0;
    while (hi > 0 && got.length < need && calls < BACK_CALLS) {
      const lo = Math.max(0, hi - span);
      const chunk: Message[] = [];
      for (let cursor = lo; calls < BACK_CALLS; ) {
        calls++;
        const page = await this.call(() => client.coworkFeed(coworkId, cursor));
        const under = page.messages.filter((m) => m.seq < hi);
        chunk.push(...under);
        if (page.messages.length < FEED_PAGE || under.length < page.messages.length) break;
        cursor = page.messages[page.messages.length - 1]!.seq;
      }
      got.unshift(...chunk.filter((m) => !threadId || m.threadId === threadId));
      hi = lo;
      span *= 4;
    }
    return { messages: got.slice(-need), more: got.length > need || hi > 0 };
  }

  /** A 子会话's messages, past the service's page. */
  async threadAll(client: RelayClient, threadId: string): Promise<{ thread: Thread; messages: Message[] }> {
    let out = await this.call(() => client.messages(threadId, 0));
    const messages = [...out.messages];
    for (let i = 1; i < BACK_CALLS && out.messages.length >= THREAD_PAGE; i++) {
      const cursor = messages[messages.length - 1]!.seq;
      out = await this.call(() => client.messages(threadId, cursor));
      messages.push(...out.messages);
    }
    return { thread: out.thread, messages };
  }

  /** A 子会话's messages before `before` (the latest BACK_MAX of them). */
  async threadBefore(client: RelayClient, threadId: string, before: number): Promise<{ messages: Message[]; more: boolean }> {
    const all = (await this.threadAll(client, threadId)).messages.filter((m) => m.seq < before);
    return { messages: all.slice(-BACK_MAX), more: all.length > BACK_MAX };
  }

  /**
   * An @'s 前文 (COWORK_BRIEF): the message each one answers, and the contextBefore messages before the first in each place.
   * Best effort: without it the @s still go in.
   */
  async context(client: RelayClient, coworkId: string, items: CoworkInboxItem[]): Promise<Message[]> {
    const out = new Map<string, Message>();
    const given = new Set(items.map((i) => i.message.id));
    const first = new Map<string, number>();
    for (const i of items) first.set(i.thread.id, Math.min(first.get(i.thread.id) ?? Infinity, i.message.seq));
    for (const [threadId, seq] of first) {
      for (const m of (await this.feedBefore(client, coworkId, seq, COWORK_BRIEF.contextBefore, threadId)).messages) out.set(m.id, m);
    }
    const seqs = new Set([...out.values()].map((m) => m.seq));
    for (const i of items) {
      const r = i.message.replyTo;
      if (!r || seqs.has(r) || items.some((x) => x.message.seq === r)) continue;
      const m = await this.messageAt(client, coworkId, r);
      if (m) {
        out.set(m.id, m);
        seqs.add(r);
      }
    }
    return [...out.values()].filter((m) => !given.has(m.id)).sort((a, b) => a.seq - b.seq);
  }
}
