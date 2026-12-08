import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { firstOnPath } from "@amo-studio/locate";
import type { EmbeddedTerminalEvent, Id } from "@amo-studio/protocol";
import { HostError, TERMINAL_TOKEN_ENV } from "../../core/shared.js";
import { resolveCodexCommand, type CodexCommand } from "../../runtime/codex/command.js";
import type { SessionRuntimeApi } from "../../runtime/runtime.js";
import type { Store } from "../../store/store.js";
import { PtyProxy, type TerminalEvent } from "../../terminal/embedded/index.js";

const LEASE_MS = 90_000;
const READ_WAIT_MS = 1500;

interface Entry {
  id: Id;
  sessionId: Id;
  writerInstalled: boolean;
  closed: boolean;
  process?: PtyProxy;
  event?: EmbeddedTerminalEvent;
  lease?: ReturnType<typeof setTimeout>;
  waiters: Set<() => void>;
  stopping?: Promise<void>;
}

function dimensions(raw: unknown): { cols: number; rows: number } {
  const { cols, rows } = (raw ?? {}) as { cols?: unknown; rows?: unknown };
  if (typeof cols !== "number" || typeof rows !== "number" || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1 || cols > 1000 || rows > 400) {
    throw new HostError("bad_request", "终端尺寸无效。");
  }
  return { cols, rows };
}

/** Codex's attach token stays in its PTY child environment. The UI only sees a leased stream ID. */
export class CodexEmbeddedTerminals {
  private readonly streams = new Map<Id, Entry>();
  private readonly sessions = new Map<Id, Entry>();
  private readonly external = new Set<Id>();

  constructor(
    private readonly store: Pick<Store, "getSession" | "getWorkspace">,
    private readonly runtime: Pick<SessionRuntimeApi, "attachInfo" | "setWriter">,
    private readonly command: () => CodexCommand = resolveCodexCommand,
  ) {}

  async start(sessionId: Id, rawSize: unknown): Promise<{ terminalId: Id; cwd: string }> {
    const size = dimensions(rawSize);
    const session = this.store.getSession(sessionId);
    if (!session) throw new HostError("not_found", "会话不存在。");
    if (session.archivedAt || session.kind === "sub" || session.runtime !== "codex") throw new HostError("bad_request", "只有未归档的本地 Codex 会话可以在内嵌终端接续。");
    if (session.writer !== "workbench" || this.sessions.has(sessionId) || this.external.has(sessionId)) throw new HostError("conflict", "这条会话已在终端打开，请先关闭已有终端。");
    if (this.streams.size >= 64) throw new HostError("conflict", "内嵌会话终端太多，请先关闭一个。");

    const entry: Entry = { id: randomUUID(), sessionId, writerInstalled: false, closed: false, waiters: new Set() };
    this.sessions.set(sessionId, entry);
    this.streams.set(entry.id, entry);
    this.touch(entry);
    try {
      const cwd = this.store.getWorkspace(session.workspaceId)?.path ?? process.cwd();
      const attach = await this.runtime.attachInfo(sessionId);
      if (entry.closed || this.store.getSession(sessionId)?.archivedAt) throw new HostError("conflict", "会话终端已经关闭。");
      const chosen = this.command();
      // Resolve PATH fallbacks before setting a workspace cwd. A project binary must not receive the attach token.
      const file = isAbsolute(chosen.command) ? chosen.command : firstOnPath(process.platform === "win32" ? ["codex.exe"] : ["codex"]);
      if (!file || !isAbsolute(file)) throw new HostError("bad_request", "找不到本机 Codex 可执行文件。请检查模型设置。");
      entry.process = new PtyProxy({
        id: entry.id,
        cwd,
        ...size,
        program: {
          file,
          args: [...chosen.prefixArgs, "--remote", attach.url, "--remote-auth-token-env", TERMINAL_TOKEN_ENV, "resume", attach.threadId],
          env: { ...chosen.env, [TERMINAL_TOKEN_ENV]: attach.token },
        },
      }, (message) => this.receive(entry, message));
      await entry.process.ready;
      if (entry.closed || this.store.getSession(sessionId)?.archivedAt) throw new HostError("conflict", "会话终端已经关闭。");
      if (entry.event?.type !== "exit") {
        this.runtime.setWriter(sessionId, "terminal-shared");
        entry.writerInstalled = true;
      }
      return { terminalId: entry.id, cwd };
    } catch (error) {
      await this.stop(entry);
      if (error instanceof HostError) throw error;
      throw new HostError("conflict", "无法接入 Codex 会话。请确认本机 Codex 可以运行，并重试。");
    }
  }

  async read(sessionId: Id, id: Id, ack: unknown): Promise<{ event: EmbeddedTerminalEvent | null }> {
    const entry = this.require(sessionId, id);
    if (ack !== null && (typeof ack !== "number" || !Number.isSafeInteger(ack))) throw new HostError("bad_request", "终端输出序号无效。");
    if (entry.event?.type === "data" && entry.event.sequence === ack) {
      entry.process?.send({ type: "ack", sequence: ack });
      entry.event = undefined;
    }
    this.touch(entry);
    if (!entry.event && !entry.closed) {
      await new Promise<void>((resolve) => {
        const wake = () => { clearTimeout(timeout); entry.waiters.delete(wake); resolve(); };
        const timeout = setTimeout(wake, READ_WAIT_MS);
        entry.waiters.add(wake);
      });
    }
    return { event: entry.event ?? null };
  }

  input(sessionId: Id, id: Id, data: unknown): void {
    if (typeof data !== "string" || data.length > 256 * 1024) throw new HostError("bad_request", "终端输入超过长度限制。");
    const entry = this.require(sessionId, id);
    this.touch(entry);
    entry.process?.send({ type: "write", data });
  }

  resize(sessionId: Id, id: Id, rawSize: unknown): void {
    const entry = this.require(sessionId, id);
    entry.process?.send({ type: "resize", ...dimensions(rawSize) });
  }

  close(sessionId: Id, id: Id): Promise<void> {
    const entry = this.streams.get(id);
    // Closing the same tab twice is safe, but a different session cannot close its stream.
    return entry?.sessionId === sessionId ? this.stop(entry) : Promise.resolve();
  }

  closeFor(sessionId: Id): Promise<void> {
    const entry = this.sessions.get(sessionId);
    return entry ? this.stop(entry) : Promise.resolve();
  }

  async runExternal<T>(sessionId: Id, launch: () => Promise<T>): Promise<T> {
    if (this.sessions.has(sessionId) || this.external.has(sessionId)) throw new HostError("conflict", "这条会话已在终端打开，请先关闭已有终端。");
    this.external.add(sessionId);
    try {
      return await launch();
    } finally {
      this.external.delete(sessionId);
    }
  }

  private receive(entry: Entry, message: TerminalEvent): void {
    if (entry.closed || message.type === "connected") return;
    if (message.type === "data") {
      entry.event = { type: "data", data: message.data, sequence: message.sequence };
    } else {
      entry.event = { type: "exit", exitCode: message.exitCode };
      this.releaseWriter(entry);
    }
    this.wake(entry);
  }

  private require(sessionId: Id, id: Id): Entry {
    const entry = this.streams.get(id);
    if (!entry || entry.sessionId !== sessionId || entry.closed) throw new HostError("not_found", "会话终端已关闭。");
    return entry;
  }

  private touch(entry: Entry): void {
    if (entry.closed) return;
    clearTimeout(entry.lease);
    entry.lease = setTimeout(() => { void this.stop(entry); }, LEASE_MS);
    entry.lease.unref();
  }

  private wake(entry: Entry): void {
    for (const wake of entry.waiters) wake();
  }

  private stop(entry: Entry): Promise<void> {
    if (entry.stopping) return entry.stopping;
    entry.closed = true;
    this.streams.delete(entry.id);
    clearTimeout(entry.lease);
    this.wake(entry);
    entry.process?.close();
    entry.stopping = (async () => {
      await entry.process?.completion;
      this.releaseWriter(entry);
    })();
    return entry.stopping;
  }

  private releaseWriter(entry: Entry): void {
    if (this.sessions.get(entry.sessionId) !== entry) return;
    this.sessions.delete(entry.sessionId);
    if (entry.writerInstalled) {
      const current = this.store.getSession(entry.sessionId);
      if (current?.writer === "terminal-shared" && !current.archivedAt) this.runtime.setWriter(entry.sessionId, "workbench");
    }
  }
}
