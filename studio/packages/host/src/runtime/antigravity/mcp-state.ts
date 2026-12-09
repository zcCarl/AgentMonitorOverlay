import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { record } from "./protocol.js";

const MCP_STATES = "/exa.language_server_pb.LanguageServerService/GetMcpServerStates";
const START_TIMEOUT_MS = 10_000;
const LOG_PREFIX_BYTES = 64 * 1024;

type State = { name: string; status: "connected" | "failed" | "disabled" | "pending" };

const states = new Map<string, State["status"]>([
  ["MCP_SERVER_STATUS_READY", "connected"],
  ["MCP_SERVER_STATUS_ERROR", "failed"],
  ["MCP_SERVER_STATUS_DISABLED_BY_ADMIN", "disabled"],
]);

/** agy reports native MCP readiness on the language server's loopback API, outside ACP. */
export class AntigravityMcpState {
  private port?: number;

  constructor(private readonly logFile: string, private readonly names: readonly string[]) {}

  async read(timeout = 750): Promise<State[] | null> {
    try {
      const port = this.port ?? await this.readPort();
      if (!port) return null;
      this.port = port;
      const response = await fetch(`http://127.0.0.1:${port}${MCP_STATES}`, {
        method: "POST", headers: { "Content-Type": "application/json", "Connect-Protocol-Version": "1" },
        body: "{}", redirect: "error", signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) return null;
      const result = record(await response.json());
      const rows = Array.isArray(result.states) ? result.states.map(record) : [];
      const statuses = new Map(rows.map((row) => [record(row.spec).serverName, states.get(String(row.status))]));
      // The response includes the MCP specs themselves. Retain only registered names and their public state.
      return this.names.map((name) => ({ name, status: statuses.get(name) ?? "pending" }));
    } catch {
      return null;
    }
  }

  async waitUntilSettled(alive: () => boolean = () => true): Promise<void> {
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (alive() && Date.now() < deadline) {
      const current = await this.read(Math.min(750, Math.max(1, deadline - Date.now())));
      if (!current?.some((row) => row.status === "pending")) return;
      await delay(Math.max(0, Math.min(250, deadline - Date.now())));
    }
  }

  private async readPort(): Promise<number | undefined> {
    const file = await open(this.logFile, "r");
    try {
      const buffer = Buffer.alloc(LOG_PREFIX_BYTES);
      const { bytesRead } = await file.read(buffer);
      const log = buffer.toString("utf8", 0, bytesRead);
      const port = Number(/^I.* server\.go:\d+\] Language server listening on random port at (\d+) for HTTP\r?$/m.exec(log)?.[1]);
      return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : undefined;
    } finally {
      await file.close();
    }
  }
}
