import type { EmbeddedTerminalEvent } from "@amo-studio/protocol";
import { call, type HostLink } from "../../host/client.js";
import type { TerminalBridge, TerminalEvent, TerminalStartRequest } from "./bridge.js";

type Identity = { id: string; terminalId: string };

interface Connection {
  localId: string;
  remote?: Identity;
  closed: boolean;
  input: Promise<void>;
  removePageHide?: () => void;
  wait?: { sequence: number; resolve(): void };
}

export class HostTerminalBridge implements TerminalBridge {
  private connection: Connection | undefined;
  private readonly listeners = new Set<(event: TerminalEvent) => void>();

  constructor(private readonly link: HostLink, private readonly sessionId: string) {}

  async start({ id, cols, rows }: TerminalStartRequest): Promise<{ cwd: string }> {
    const connection: Connection = { localId: id, closed: false, input: Promise.resolve() };
    this.connection = connection;
    const opened = await call(this.link, "POST /api/sessions/:id/embedded-terminal", { id: this.sessionId }, { cols, rows });
    const remote = { id: this.sessionId, terminalId: opened.terminalId };
    connection.remote = remote;
    if (connection.closed) {
      await call(this.link, "DELETE /api/sessions/:id/embedded-terminal/:terminalId", remote);
      throw new Error("会话终端已经关闭。");
    }
    const onPageHide = () => {
      connection.closed = true;
      connection.wait?.resolve();
      // Host lives after the window exits, so send the release even during a renderer reload or window close.
      const path = `/api/sessions/${encodeURIComponent(remote.id)}/embedded-terminal/${encodeURIComponent(remote.terminalId)}`;
      void fetch(this.link.url + path, { method: "DELETE", keepalive: true, headers: { authorization: `Bearer ${this.link.token}` } }).catch(() => undefined);
    };
    window.addEventListener("pagehide", onPageHide, { once: true });
    connection.removePageHide = () => window.removeEventListener("pagehide", onPageHide);
    void this.read(connection, remote);
    return { cwd: opened.cwd };
  }

  async close(id: string): Promise<void> {
    const connection = this.for(id);
    if (!connection) return;
    connection.closed = true;
    connection.wait?.resolve();
    connection.removePageHide?.();
    if (connection.remote) await call(this.link, "DELETE /api/sessions/:id/embedded-terminal/:terminalId", connection.remote);
  }

  write(id: string, data: string): Promise<void> {
    const connection = this.for(id);
    if (!connection) return Promise.resolve();
    // Fetches may use parallel connections. Queue them so keystrokes and pasted text keep their order.
    connection.input = connection.input.then(async () => {
      if (!connection.closed && connection.remote) {
        for (let offset = 0; offset < data.length;) {
          let end = Math.min(data.length, offset + 16 * 1024);
          const last = data.charCodeAt(end - 1);
          if (end < data.length && last >= 0xd800 && last <= 0xdbff) end--;
          await call(this.link, "POST /api/sessions/:id/embedded-terminal/:terminalId/input", connection.remote, { data: data.slice(offset, end) });
          offset = end;
        }
      }
    });
    return connection.input;
  }

  async resize(id: string, cols: number, rows: number): Promise<void> {
    const connection = this.for(id);
    if (connection?.remote) await call(this.link, "POST /api/sessions/:id/embedded-terminal/:terminalId/resize", connection.remote, { cols, rows });
  }

  async ack(id: string, sequence: number): Promise<void> {
    const wait = this.for(id)?.wait;
    if (wait?.sequence === sequence) wait.resolve();
  }

  onEvent(listener: (event: TerminalEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private for(id: string): Connection | undefined {
    return this.connection?.localId === id ? this.connection : undefined;
  }

  private emit(event: TerminalEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private async read(connection: Connection, remote: Identity): Promise<void> {
    let ack: number | null = null;
    try {
      while (!connection.closed) {
        const result: { event: EmbeddedTerminalEvent | null } = await call(this.link, "POST /api/sessions/:id/embedded-terminal/:terminalId/read", remote, { ack });
        if (connection.closed) return;
        ack = null;
        if (result.event?.type === "exit") {
          this.emit({ id: connection.localId, ...result.event });
          return;
        }
        if (result.event?.type === "data") {
          const event = result.event;
          await new Promise<void>((resolve) => {
            connection.wait = { sequence: event.sequence, resolve };
            this.emit({ id: connection.localId, ...event });
          });
          connection.wait = undefined;
          ack = event.sequence;
        }
      }
    } catch (error) {
      if (!connection.closed) this.emit({ id: connection.localId, type: "error", error: error instanceof Error ? error.message : "会话终端连接中断。" });
    }
  }
}
