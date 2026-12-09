import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalSessions, terminalEnvironment } from "./session-pool.js";
import type { TerminalEvent } from "./protocol.js";

describe("workbench terminal", () => {
  const owner = 401;
  const terminals = new TerminalSessions();
  let cwd: string | undefined;

  afterEach(async () => {
    terminals.closeOwner(owner);
    // Windows releases the shell’s working directory after the process closes.
    if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 6 });
    cwd = undefined;
  });

  it("uses a real shell in the requested directory, streams output and reports the exit code", async () => {
    cwd = await mkdtemp(join(tmpdir(), "amo-pty-"));
    const events: TerminalEvent[] = [];
    const open = await terminals.start(owner, { id: "chat-1", cwd, cols: 100, rows: 25 }, (message) => {
      events.push(message);
      if (message.type === "data") queueMicrotask(() => terminals.ack(owner, message.id, message.sequence));
    });
    expect(open.pid).toBeGreaterThan(0);
    expect(open.cwd).toContain("amo-pty-");
    expect(() => terminals.write(owner + 1, "chat-1", "exit\r")).toThrow();
    terminals.resize(owner, "chat-1", 95, 24);
    const command = process.platform === "win32"
      ? "[Console]::WriteLine('AMO_PTY_' + (48 - 7)); (Get-Location).Path; exit 7\r"
      : "printf 'AMO_PTY_%d\\n' $((48-7)); pwd; exit 7\n";
    terminals.write(owner, "chat-1", command);
    await expect.poll(() => events.find((message) => message.type === "exit"), { timeout: 10_000 }).toEqual({ id: "chat-1", type: "exit", exitCode: 7 });
    const output = events.flatMap((message) => message.type === "data" ? [message.data] : []).join("");
    expect(output).toContain("AMO_PTY_41");
    expect(output).toContain(open.cwd);
    expect(() => terminals.write(owner, "chat-1", "more\r")).toThrow();
  }, 15_000);

  it("requires an existing absolute working directory and valid terminal dimensions", async () => {
    const send = () => undefined;
    await expect(terminals.start(owner, { id: "relative", cwd: ".", cols: 80, rows: 24 }, send)).rejects.toThrow("本地绝对目录");
    await expect(terminals.start(owner, { id: "rows", cwd: tmpdir(), cols: 80, rows: -1 }, send)).rejects.toThrow("终端尺寸");
  });

  it("releases the native terminal handles after a shell exits by itself", () => {
    const runner = `
import { TerminalSessions } from "./packages/app/dist/workbench-terminal/session-pool.js";
const pool = new TerminalSessions();
await pool.start(1, {id: "natural", cwd: process.cwd(), cols: 80, rows: 24}, (event) => {
  if (event.type === "data") queueMicrotask(() => pool.ack(1, event.id, event.sequence));
  else console.log("shell exited", event.exitCode);
});
pool.write(1, "natural", process.platform === "win32" ? "exit 17\\r" : "exit 17\\n");`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-"], { cwd: process.cwd(), input: runner, encoding: "utf8", timeout: 9000, windowsHide: true });
    expect(run.stdout).toContain("shell exited 17");
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(0);
  }, 12_000);

  it("filters Studio and agent launch variables without dropping the terminal path", () => {
    expect(terminalEnvironment({ PATH: "person-path", AMO_STUDIO_TOKEN: "studio", ELECTRON_RUN_AS_NODE: "1", ClaudeCode: "child", ANTHROPIC_API_KEY: "key", TERM: "dumb" })).toMatchObject({ PATH: "person-path", TERM: "xterm-256color" });
    const env = terminalEnvironment({ AMO_STUDIO_TOKEN: "studio", ELECTRON_RUN_AS_NODE: "1", ClaudeCode: "child", ANTHROPIC_API_KEY: "key" });
    expect(Object.keys(env).sort()).toEqual(["COLORTERM", "TERM"]);
  });
});
