import { readFileSync } from "node:fs";
import type { Attachment, Id } from "@amo-studio/protocol";
import type { AcpConnection } from "./acp.js";
import type { DshPermissionMode } from "./install.js";
import type { DshTranscript } from "./transcript.js";

export interface Waiting {
  approvalId: string;
  itemId: Id;
  options: Array<{ optionId: string; kind: string }>;
  answer(result: unknown): void;
}

export interface Live {
  conn: AcpConnection;
  acpId: string;
  permission: DshPermissionMode;
  /** Model and effort last set on the DSH session. */
  applied: { model?: string; effort?: string };
  inflight: boolean;
  /**
   * Messages sent while a turn runs (their rows `waiting`), sent together when it ends — also after 停止, as Claude's
   * and Codex's are (2026-11-02, plans/done/send-now.md). An error, the process going or archiving makes them 没送到.
   */
  queue: QueuedMessage[];
  /** 停止 went unanswered and Studio closed the process: the turn ends as stopped, not as an error. */
  killedOnStop?: boolean;
  /** DSH said at initialize that this process takes images (for `model`, its ACP agent's default). */
  images: boolean;
  /** What the channel said takes pictures when the process started (imageKey). */
  imageKey: string;
  /** The session's model when the process started (its ACP agent's default); undefined = DSH's own default. */
  model: string | undefined;
  transcript: DshTranscript;
  waiting: Map<string, Waiting>;
  idleTimer: NodeJS.Timeout | null;
  /** When the running turn's speed was last read from DSH's log. */
  measuredAt: number;
  /** A turn DSH runs by itself, outside any prompt of Studio's (a goal's next round), and the timer that ends it. */
  auto: { timer: NodeJS.Timeout | null; stopping?: boolean } | null;
  /** MCP 设置 (2026-11-04): the other MCP servers the process was given (session/new or resume), to tell a change. */
  mcpKey: string;
  generation?: number;
  bindingId?: Id;
  handoffAck?: { resolve(): void; reject(error: unknown): void; timer: NodeJS.Timeout };
  turnEndedWaiters?: Array<() => void>;
}

export interface QueuedMessage {
  itemId: Id;
  text: string;
  images: ImageBlock[];
}

/** An ACP inline image (prompt content). */
export interface ImageBlock {
  type: "image";
  mimeType: string;
  data: string;
}

/** Images as ACP inline blocks, read now (a missing file fails the send before anything is shown or queued). */
export function imageBlocks(images: readonly Attachment[]): ImageBlock[] {
  return images.map((a) => ({ type: "image", mimeType: a.mime, data: readFileSync(a.path).toString("base64") }));
}

/** Messages queued during a turn, as one: their texts one after another, all their images, and their rows. */
export function takeQueue(live: Live): { text: string; images: ImageBlock[]; items: Id[] } | null {
  const queued = live.queue.splice(0);
  if (!queued.length) return null;
  return { text: queued.map((q) => q.text).filter(Boolean).join("\n\n"), images: queued.flatMap((q) => q.images), items: queued.map((q) => q.itemId) };
}
