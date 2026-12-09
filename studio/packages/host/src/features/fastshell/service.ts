import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { experimentalEnabled, type Session } from "@amo-studio/protocol";
import { Feature } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import { shellHelpEnv } from "../../runtime/agent-env.js";
import { bashEnvironment, findBash } from "./environment.js";
import { accessMode, restrictedPreparer, restrictedEnvironment, scopedDirectory, type AccessMode } from "./permission.js";
import { ShellPool, type ShellResult } from "./pool.js";
import { WindowsJobs } from "./windows-jobs.js";

export const DEFAULT_OUTPUT = 8800;
export const MAX_OUTPUT = 128 * 1024;
export const MAX_BATCH = 16;
export const MAX_COMMAND = 16 * 1024;
export const MAX_TIMEOUT = 10 * 60 * 1000;
const DEFAULT_TIMEOUT = 30_000;
const BATCH_TIMEOUT = 45_000;
const DSH_MAX_TIMEOUT = 45_000;
const DSH_CALL_TIMEOUT = 50_000;
type ToolName = "shell_run" | "shell_batch";
type Outcome = "exited" | "timeout" | "failed" | "rejected";

interface RunRequest {
  cmd: string;
  cwd?: string;
  timeout_ms?: number;
  max_output_bytes?: number;
}
interface BatchRequest {
  cmds: string[];
  cwd?: string;
}
interface SessionPool {
  pool: ShellPool;
  mode: AccessMode;
  workspaceId: string;
  warmOnly: boolean;
}

export class FastShellFeature extends Feature<"config"> {
  private readonly pools = new Map<string, SessionPool>();
  private readonly preparing = new Map<string, Set<AbortController>>();
  private readonly pausing = new Map<string, number>();
  private readonly cleaning = new Set<Promise<void>>();
  private jobs = process.platform === "win32" ? new WindowsJobs() : undefined;
  private closed = false;

  private enabled(): boolean {
    return !this.closed && experimentalEnabled(this.f.config.experimentalFeatures(), "fastshell");
  }

  private sessionMode(session: Session): AccessMode | null {
    return session.archivedAt || this.pausing.has(session.id) ? null : accessMode(session.runtime, session.options.permission);
  }

  offered(sessionId: string): boolean {
    const session = this.store.getSession(sessionId);
    return this.enabled() && !!session && this.sessionMode(session) !== null;
  }

  offeredDuringDiscovery(runtime: "codex" | "dsh", permission?: string): boolean {
    return this.enabled() && accessMode(runtime, permission) !== null;
  }

  watch(): void {
    let shellHelp = this.f.config.shellHelp();
    let enabled = this.enabled();
    if (enabled) this.jobs?.prewarm();
    this.host.on("event", (event) => {
      if (event.type === "settings.updated") {
        const next = this.enabled();
        if (!next || shellHelp !== this.f.config.shellHelp()) this.releaseAll();
        if (enabled && !next) this.retireJobs();
        if (!enabled && next) this.jobs?.prewarm();
        enabled = next;
        shellHelp = this.f.config.shellHelp();
      } else if (event.type === "session.upserted") {
        const session = event.session;
        const entry = this.pools.get(session.id);
        const mode = this.sessionMode(session);
        if (!mode || ["interrupted", "error", "completed"].includes(session.status) || (entry && (mode !== entry.mode || session.workspaceId !== entry.workspaceId))) this.release(session.id);
      } else if (event.type === "item.appended" && event.item.type === "turn" && event.item.state === "running") {
        this.prewarmSession(event.item.sessionId);
      } else if (event.type === "item.updated" && event.item.type === "turn") {
        const { sessionId, state } = event.item;
        if (state === "interrupted" || state === "failed" || (state === "completed" && this.pools.get(sessionId)?.warmOnly)) this.release(sessionId);
      }
    });
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    this.releaseAll();
    await Promise.all(this.cleaning);
    this.jobs?.close();
  }

  private prewarmSession(id: string): void {
    if (!this.enabled() || this.pools.has(id) || [...this.pools.values()].some((entry) => entry.warmOnly)) return;
    const session = this.store.getSession(id);
    const mode = session && this.sessionMode(session);
    if (!session || !mode || session.kind === "sub" || session.writer !== "workbench") return;
    const bash = findBash(process.env);
    if (!bash) return;
    const workspace = this.store.getWorkspace(session.workspaceId);
    if (!workspace) return;
    try {
      const dir = scopedDirectory(workspace.path, undefined, mode);
      const entry = this.openPool(session, mode, bash, dir, true);
      entry.pool.prewarm(dir);
    } catch {
      this.releasePool(id);
    }
  }

  pause(sessionId: string): () => void {
    this.pausing.set(sessionId, (this.pausing.get(sessionId) ?? 0) + 1);
    this.release(sessionId);
    return () => {
      const count = this.pausing.get(sessionId) ?? 0;
      if (count <= 1) this.pausing.delete(sessionId);
      else this.pausing.set(sessionId, count - 1);
    };
  }

  async run(sessionId: string, input: RunRequest, signal?: AbortSignal): Promise<ShellResult> {
    const results = await this.execute(sessionId, "shell_run", [input.cmd], input.cwd, input.timeout_ms ?? DEFAULT_TIMEOUT, input.max_output_bytes ?? DEFAULT_OUTPUT, signal);
    return results[0]!;
  }

  async batch(sessionId: string, input: BatchRequest, signal?: AbortSignal): Promise<{ results: ShellResult[] }> {
    const totalTimeout = AbortSignal.timeout(BATCH_TIMEOUT);
    const lifetime = signal ? AbortSignal.any([signal, totalTimeout]) : totalTimeout;
    return { results: await this.execute(sessionId, "shell_batch", input.cmds, input.cwd, DEFAULT_TIMEOUT, DEFAULT_OUTPUT, lifetime) };
  }

  private async execute(sessionId: string, tool: ToolName, cmds: string[], cwd: string | undefined, timeout: number, limit: number, cancellation?: AbortSignal): Promise<ShellResult[]> {
    const callId = randomUUID();
    const start = performance.now();
    const record = (index: number, outcome: Outcome, finishedAt: number, result?: ShellResult, executionMs?: number) => this.log(`fastshell ${JSON.stringify({
      sessionId, callId, tool, index, category: category(cmds[index]!),
      durationMs: Math.round(finishedAt - start), executionMs: executionMs ?? null, exitCode: result?.exitCode ?? null,
      timedOut: result?.timedOut ?? false, truncated: result?.truncated ?? false, outcome,
    })}`);
    let resolved: { cwd: string; pool: ShellPool; scripts: string[] };
    const controller = new AbortController();
    const preparing = this.preparing.get(sessionId) ?? new Set<AbortController>();
    this.preparing.set(sessionId, preparing);
    preparing.add(controller);
    const dsh = this.store.getSession(sessionId)?.runtime === "dsh";
    const signals = [controller.signal];
    if (cancellation) signals.push(cancellation);
    if (dsh) signals.push(AbortSignal.timeout(DSH_CALL_TIMEOUT));
    const lifetime = AbortSignal.any(signals);
    try {
      if (dsh && timeout > DSH_MAX_TIMEOUT) {
        throw new HostError("bad_request", "DSH 的快速命令最长可运行 45 秒。更久的命令请用原生命令工具。");
      }
      resolved = await this.prepare(sessionId, cmds, cwd, lifetime);
    } catch (error) {
      const rejectedAt = performance.now();
      cmds.forEach((_, index) => record(index, "rejected", rejectedAt));
      throw error;
    } finally {
      preparing.delete(controller);
      if (!preparing.size && this.preparing.get(sessionId) === preparing) this.preparing.delete(sessionId);
    }
    const results = await resolved.pool.runMany(resolved.cwd, resolved.scripts, timeout, limit, lifetime);
    return results.map(({ result, finishedAt, executionMs }, index) => {
      record(index, result.timedOut ? "timeout" : result.error ? "failed" : "exited", finishedAt, result, executionMs);
      return result;
    });
  }

  private async prepare(sessionId: string, cmds: string[], cwd: string | undefined, signal: AbortSignal) {
    const session = this.requireSession(sessionId);
    const mode = this.sessionMode(session);
    if (!this.enabled() || !mode) throw new HostError("read_only", "本会话没有启用快速命令。请用原生命令工具。");
    if (cmds.some((cmd) => !cmd.trim() || cmd.includes("\0"))) throw new HostError("bad_request", "快速命令不能为空，也不能包含 NUL 字符。");
    const bash = findBash(process.env);
    if (!bash) throw new HostError("not_found", "找不到 Git Bash。请安装 Git for Windows 或使用原生命令工具。");
    const workspace = this.requireWorkspace(session.workspaceId).path;
    const dir = scopedDirectory(workspace, cwd, mode);
    const scripts = mode === "full" ? cmds : await Promise.all(cmds.map(restrictedPreparer(workspace, dir, bash, signal)));
    const current = this.requireSession(sessionId);
    if (signal.aborted || !this.enabled() || mode !== this.sessionMode(current) || session.workspaceId !== current.workspaceId) {
      throw new HostError("read_only", "快速命令执行前，会话的权限、项目或功能开关已改变。请重试。");
    }
    let entry = this.pools.get(sessionId);
    if (!entry || entry.mode !== mode || entry.workspaceId !== session.workspaceId) {
      if (entry) this.releasePool(sessionId);
      const root = mode === "write" ? scopedDirectory(workspace, undefined, mode) : workspace;
      entry = this.openPool(session, mode, bash, root, false);
    }
    entry.warmOnly = false;
    return { cwd: dir, pool: entry.pool, scripts };
  }

  private openPool(session: Session, mode: AccessMode, bash: string, workspace: string, warmOnly: boolean): SessionPool {
    const env = mode === "write" ? restrictedEnvironment(process.env, workspace) : process.env;
    const pool = new ShellPool(bash, bashEnvironment(bash, env, shellHelpEnv(this.store)), this.jobs);
    const entry = { pool, mode, workspaceId: session.workspaceId, warmOnly };
    this.pools.set(session.id, entry);
    return entry;
  }

  private release(id: string): void {
    const preparing = this.preparing.get(id);
    this.preparing.delete(id);
    for (const controller of preparing ?? []) controller.abort();
    this.releasePool(id);
  }

  private releaseAll(): void {
    for (const id of new Set([...this.preparing.keys(), ...this.pools.keys()])) this.release(id);
  }

  private releasePool(id: string): void {
    const entry = this.pools.get(id);
    if (!entry) return;
    this.pools.delete(id);
    this.finishCleanup(entry.pool.close());
  }

  private retireJobs(): void {
    const jobs = this.jobs;
    if (!jobs) return;
    this.jobs = new WindowsJobs();
    this.finishCleanup(Promise.all(this.cleaning).then(() => jobs.close()));
  }

  private finishCleanup(closing: Promise<void>): void {
    const close = closing.catch((error: NodeJS.ErrnoException) => this.log(`fastshell cleanup: ${error.code ?? "unknown"}`));
    this.cleaning.add(close);
    void close.then(() => this.cleaning.delete(close));
  }
}

function category(cmd: string): string {
  const first = /^[\s]*(?:['"])?([a-z-]+)(?:\s|['"]|$)/i.exec(cmd)?.[1]?.toLowerCase();
  switch (first) {
    case "git": return "git";
    case "rg": case "grep": case "fd": case "find": return "search";
    case "npm": case "npx": case "pnpm": case "yarn": case "node": case "tsc": return "node";
    case "python": case "python3": case "py": return "python";
    case "ls": case "cat": case "head": case "tail": case "wc": case "pwd": case "echo": case "printf": return "small";
    default: return "other";
  }
}
