import { randomUUID } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { StringDecoder } from "node:string_decoder";
import { ShellWorker, cancelled, type CommandEnd, type WorkerResult } from "./worker.js";
import { WindowsJobs } from "./windows-jobs.js";

export const WORKER_LIMIT = 4;
const KEPT_OUTPUTS = 32;
const poolClosed = (signal?: AbortSignal): Capture => ({ ...cancelled(signal), size: 0, finishedAt: performance.now() });
export interface ShellResult extends CommandEnd {
  output: string;
  truncated: boolean;
  outputFile?: string;
}

interface Slot {
  worker?: ShellWorker;
  busy: boolean;
}
interface Capture extends WorkerResult {
  size: number;
  file?: string;
  finishedAt: number;
}
interface TimedResult {
  result: ShellResult;
  finishedAt: number;
  executionMs?: number;
}

export class ShellPool {
  private readonly outputDir = mkdtempSync(join(tmpdir(), "amo-fastshell-"));
  private readonly slots: Slot[] = Array.from({ length: WORKER_LIMIT }, () => ({ busy: false }));
  private readonly waiting = new Set<() => void>();
  private readonly active = new Set<Promise<unknown>>();
  private readonly kept: string[] = [];
  private readonly jobs: WindowsJobs | undefined;
  private readonly ownsJobs: boolean;
  private closed?: Promise<void>;

  constructor(private readonly bash: string, private readonly env: NodeJS.ProcessEnv, jobs?: WindowsJobs) {
    this.ownsJobs = process.platform === "win32" && !jobs;
    this.jobs = jobs ?? (this.ownsJobs ? new WindowsJobs() : undefined);
  }

  prewarm(cwd: string): void {
    if (this.closed) return;
    for (const slot of this.slots) {
      if (!slot.busy && !slot.worker) slot.worker = new ShellWorker(this.bash, cwd, this.env, this.jobs);
    }
  }

  runMany(cwd: string, commands: string[], timeoutMs: number, totalBytes: number, signal?: AbortSignal): Promise<TimedResult[]> {
    const operation = this.collect(cwd, commands, timeoutMs, totalBytes, signal);
    this.active.add(operation);
    void operation.then(() => this.active.delete(operation), () => this.active.delete(operation));
    return operation;
  }

  private async collect(cwd: string, commands: string[], timeoutMs: number, totalBytes: number, signal?: AbortSignal): Promise<TimedResult[]> {
    const wake = () => this.notify();
    signal?.addEventListener("abort", wake, { once: true });
    const captures = await Promise.all(commands.map(async (cmd): Promise<Capture> => {
      try {
        return await this.execute(cwd, cmd, timeoutMs, signal);
      } catch (error) {
        return { exitCode: null, timedOut: false, size: 0, finishedAt: performance.now(), error: message(error) };
      }
    }));
    signal?.removeEventListener("abort", wake);
    const limits = shareOutput(captures, totalBytes);
    return captures.map(({ size, file, finishedAt, executionMs, ...end }, index) => {
      try {
        const limit = limits[index]!;
        const output = file && size ? readOutput(file, size, limit) : { output: "", truncated: false };
        if (file && output.truncated) {
          this.kept.push(file);
          if (this.kept.length > KEPT_OUTPUTS) removeOutput(this.kept.shift()!);
        } else if (file) {
          removeOutput(file);
        }
        return { result: { ...end, ...output }, finishedAt, executionMs };
      } catch (error) {
        return { result: { ...end, output: "", truncated: false, error: message(error) }, finishedAt, executionMs };
      }
    });
  }

  close(): Promise<void> {
    return this.closed ??= this.shutdown();
  }

  private async shutdown(): Promise<void> {
    this.notify();
    await Promise.all(this.slots.map((slot) => slot.worker?.stop()));
    await Promise.allSettled(this.active);
    if (this.ownsJobs) this.jobs?.close();
    rmSync(this.outputDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 });
  }

  private async execute(cwd: string, cmd: string, timeoutMs: number, signal?: AbortSignal): Promise<Capture> {
    let slot: Slot | undefined;
    while (!this.closed && !signal?.aborted) {
      const idle = this.slots.filter((candidate) => !candidate.busy);
      slot = idle.find((candidate) => candidate.worker?.alive && candidate.worker.cwd === cwd)
        ?? idle.find((candidate) => !candidate.worker?.alive) ?? idle[0];
      if (slot) break;
      await new Promise<void>((resolve) => this.waiting.add(resolve));
    }
    if (!slot || this.closed || signal?.aborted) return poolClosed(signal);
    slot.busy = true;
    try {
      if (!slot.worker?.alive || slot.worker.cwd !== cwd) {
        if (slot.worker) await slot.worker.stop();
        if (this.closed || signal?.aborted) return poolClosed(signal);
        slot.worker = new ShellWorker(this.bash, cwd, this.env, this.jobs);
      }
      const file = join(this.outputDir, `${randomUUID()}.log`);
      const end = await slot.worker.run(cmd, file, timeoutMs, signal);
      const finishedAt = performance.now();
      if (!slot.worker.alive) await slot.worker.stop();
      return { ...end, finishedAt, file, size: statSync(file, { throwIfNoEntry: false })?.size ?? 0 };
    } finally {
      slot.busy = false;
      this.notify();
    }
  }

  private notify(): void {
    for (const resume of this.waiting) resume();
    this.waiting.clear();
  }
}

function shareOutput(captures: Capture[], limit: number): number[] {
  const sizes = captures.map(({ size }, index) => ({ size, index })).sort((a, b) => a.size - b.size);
  const limits: number[] = [];
  for (const [position, { size, index }] of sizes.entries()) {
    const bytes = Math.min(size, Math.floor(limit / (sizes.length - position)));
    limits[index] = bytes;
    limit -= bytes;
  }
  return limits;
}

function readOutput(file: string, size: number, limit: number): Pick<ShellResult, "output" | "truncated" | "outputFile"> {
  const fd = openSync(file, "r");
  try {
    const bytes = Buffer.alloc(Math.min(size, limit));
    const n = readSync(fd, bytes, 0, bytes.length, 0);
    const truncated = size > n;
    const text = bytes.subarray(0, n);
    return truncated ? { output: new StringDecoder("utf8").write(text), truncated, outputFile: file } : { output: text.toString("utf8"), truncated };
  } finally {
    closeSync(fd);
  }
}

function message(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code ?? "unknown";
  return `快速命令执行器出错（${code}）。可以用原生命令工具重试。`;
}

function removeOutput(file: string): void {
  try { rmSync(file, { force: true }); } catch { /* A background command may still hold it. The pool will clean it up. */ }
}
