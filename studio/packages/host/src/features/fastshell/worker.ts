import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { performance } from "node:perf_hooks";
import type { WindowsJobs } from "./windows-jobs.js";

export const quoteBash = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";
const bashPath = (path: string): string => quoteBash(process.platform === "win32" ? path.replaceAll("\\", "/") : path);

export interface CommandEnd {
  exitCode: number | null;
  timedOut: boolean;
  error?: string;
}

export const cancelled = (signal?: AbortSignal): CommandEnd => signal?.reason instanceof DOMException && signal.reason.name === "TimeoutError"
  ? { exitCode: null, timedOut: true }
  : { exitCode: null, timedOut: false, error: "快速命令已停止。" };

interface ActiveCommand {
  token: string;
  end(result: CommandEnd): void;
}

export interface WorkerResult extends CommandEnd {
  executionMs?: number;
}

export class ShellWorker {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly ready: Promise<void>;
  private active?: ActiveCommand;
  private stopping?: Promise<void>;
  private exited = false;

  constructor(bash: string, readonly cwd: string, env: NodeJS.ProcessEnv, private readonly jobs?: WindowsJobs) {
    const child = spawn(bash, ["--noprofile", "--norc"], { cwd, env, detached: process.platform !== "win32", windowsHide: true });
    this.child = child;
    createInterface({ input: child.stdout }).on("line", (line) => {
      const active = this.active;
      if (!active || !line.startsWith(active.token)) return;
      const code = /^(\d{1,3})\x1f$/.exec(line.slice(active.token.length));
      if (code) active.end({ exitCode: Number(code[1]), timedOut: false });
    });
    child.stderr.resume();
    let exited: () => void;
    const exit = new Promise<void>((resolve) => { exited = resolve; });
    const lost = () => {
      this.exited = true;
      exited();
      this.active?.end({ exitCode: null, timedOut: false, error: "Git Bash 意外退出。下次调用会启动新进程。" });
      if (!this.stopping) void this.stop();
    };
    child.once("exit", lost);
    child.once("error", lost);
    child.stdin.on("error", () => {
      this.active?.end({ exitCode: null, timedOut: false, error: "无法向 Git Bash 发送命令。" });
      void this.stop();
    });
    this.exit = exit;
    this.ready = child.pid && jobs ? jobs.attach(child.pid) : Promise.resolve();
    void this.ready.catch(() => { void this.stop(); });
  }

  private readonly exit: Promise<void>;

  get alive(): boolean {
    return !this.exited && !this.stopping;
  }

  async run(cmd: string, outputFile: string, timeoutMs: number, signal?: AbortSignal): Promise<WorkerResult> {
    try {
      await this.ready;
    } catch (error) {
      return { exitCode: null, timedOut: false, error: String(error) };
    }
    if (signal?.aborted) return cancelled(signal);
    if (!this.alive) return { exitCode: null, timedOut: false, error: "Git Bash 已关闭。下次调用会启动新进程。" };
    const frame = `AMO_${randomUUID().replaceAll("-", "")}:`;
    return new Promise((resolve) => {
      const start = performance.now();
      const finish = (result: CommandEnd) => {
        this.active?.end(result);
        void this.stop();
      };
      const timeout = setTimeout(() => finish({ exitCode: null, timedOut: true }), timeoutMs);
      const abort = () => finish(cancelled(signal));
      signal?.addEventListener("abort", abort, { once: true });
      this.active = {
        token: "\x1e" + frame,
        end: (result) => {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          this.active = undefined;
          resolve({ ...result, executionMs: Math.round(performance.now() - start) });
        },
      };
      // The marker goes out on the control pipe. Every command gets its own output file and
      // subshell, so redirects, exit, cwd/env changes and late background output stay local.
      this.child.stdin.write(`( builtin cd -- ${bashPath(this.cwd)} && builtin eval -- ${quoteBash(cmd)} ) </dev/null >${bashPath(outputFile)} 2>&1; builtin printf '\\036${frame}%d\\037\\n' "$?"\n`);
    });
  }

  stop(): Promise<void> {
    if (!this.stopping) this.stopping = this.stopTree();
    return this.stopping;
  }

  private async stopTree(): Promise<void> {
    this.active?.end({ exitCode: null, timedOut: false, error: "快速命令已停止。" });
    const pid = this.child.pid;
    await this.ready.catch(() => undefined);
    if (pid && this.jobs) await this.jobs.kill(pid);
    if (pid && !this.jobs) {
      try { process.kill(-pid, "SIGKILL"); } catch { /* The whole group is already gone. */ }
    }
    if (!this.exited) this.child.kill();
    await this.exit;
  }
}
