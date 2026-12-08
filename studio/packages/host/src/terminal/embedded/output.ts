import type { IPty } from "node-pty";
import type { TerminalEvent } from "./protocol.js";

type Send = (message: TerminalEvent) => void;
const PAUSE_AT = 256 * 1024;
const RESUME_AT = 64 * 1024;
const BATCH_AT = 32 * 1024;
const MAX_QUEUE = 1024 * 1024;

/** Acknowledging rendered output applies backpressure when the renderer is busy or its tab is hidden. */
export class TerminalOutput {
  private readonly chunks: string[] = [];
  private queued = 0;
  private sequence = 0;
  private waiting = false;
  private paused = false;
  private disposed = false;
  private overflow = false;
  private exitCode: number | undefined;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly subscription: { dispose(): void };

  constructor(private readonly id: string, private readonly child: IPty, private readonly send: Send) {
    this.subscription = child.onData((data) => this.append(data));
  }

  append(data: string): void {
    if (!data || this.disposed || this.overflow) return;
    if (this.queued + data.length > MAX_QUEUE) {
      this.overflow = true;
      this.chunks.push("\r\n[终端输出积压，终端已停止。]\r\n");
      this.child.kill();
    } else {
      this.chunks.push(data);
      this.queued += data.length;
      if (!this.paused && this.queued >= PAUSE_AT) {
        this.paused = true;
        this.child.pause();
      }
    }
    this.schedule();
  }

  exited(exitCode: number): void {
    this.exitCode = exitCode;
    this.schedule();
  }

  acknowledge(sequence: unknown): void {
    if (!this.waiting || sequence !== this.sequence) return;
    this.waiting = false;
    this.flush();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.flushTimer);
    this.subscription.dispose();
    this.chunks.length = 0;
    this.queued = 0;
  }

  private schedule(): void {
    if (this.waiting || this.flushTimer || this.disposed) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flush();
    }, 12);
  }

  private flush(): void {
    if (this.waiting || this.disposed) return;
    if (this.chunks.length) {
      const batch: string[] = [];
      let length = 0;
      do {
        const part = this.chunks.shift()!;
        length += part.length;
        batch.push(part);
      } while (this.chunks.length && length < BATCH_AT);
      this.queued = Math.max(0, this.queued - length);
      this.waiting = true;
      this.send({ id: this.id, type: "data", data: batch.join(""), sequence: ++this.sequence });
    } else if (this.exitCode !== undefined) {
      this.send({ id: this.id, type: "exit", exitCode: this.exitCode });
    }
    if (this.paused && this.exitCode === undefined && this.queued < RESUME_AT && !this.disposed) {
      this.paused = false;
      this.child.resume();
    }
  }
}
