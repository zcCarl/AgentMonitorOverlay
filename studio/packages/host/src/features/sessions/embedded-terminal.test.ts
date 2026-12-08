import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session, Workspace } from "@amo-studio/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { TERMINAL_TOKEN_ENV } from "../../core/shared.js";
import { CodexEmbeddedTerminals } from "./embedded-terminal.js";

describe("embedded Codex session terminal", () => {
  let directory = "";
  let terminals: CodexEmbeddedTerminals | undefined;
  afterEach(async () => {
    terminals?.closeFor("session-a");
    terminals = undefined;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  it("resumes the same Codex thread and gives its startup credential only to the PTY child", async () => {
    directory = await mkdtemp(join(tmpdir(), "amo-codex-pty-"));
    const testToken = "only-codex-child-receives-this-token";
    const script = join(directory, "fake-codex.cjs");
    await writeFile(script, `
const expected = ["--remote", "ws://127.0.0.1/unused", "--remote-auth-token-env", ${JSON.stringify(TERMINAL_TOKEN_ENV)}, "resume", "existing-thread"];
const matches = JSON.stringify(process.argv.slice(2)) === JSON.stringify(expected);
const correctEnv = process.env[${JSON.stringify(TERMINAL_TOKEN_ENV)}] === ${JSON.stringify(testToken)};
process.stdout.write(matches && correctEnv ? "AMO_EMBEDDED_CODEX_READY" : "WRONG_LAUNCH", () => process.exit(matches && correctEnv ? 0 : 19));
`);
    const session = { id: "session-a", kind: "main", runtime: "codex", writer: "workbench", workspaceId: "workspace-a" } as Session;
    const writers: Session["writer"][] = [];
    const store = {
      getSession: (id: string) => id === session.id ? session : undefined,
      getWorkspace: (id: string | null) => id === session.workspaceId ? { id, path: directory } as Workspace : undefined,
    };
    const runtime = {
      attachInfo: async (id: string) => {
        expect(id).toBe(session.id);
        return { url: "ws://127.0.0.1/unused", token: testToken, threadId: "existing-thread" };
      },
      setWriter: (_id: string, writer: Session["writer"]) => {
        writers.push(writer);
        session.writer = writer;
        return session;
      },
    };
    terminals = new CodexEmbeddedTerminals(store, runtime, () => ({ command: process.execPath, prefixArgs: [script], env: {}, source: "env" }));
    const opened = await terminals.start(session.id, { cols: 80, rows: 24 });
    expect(JSON.stringify(opened)).not.toContain(testToken);
    await expect(terminals.read("other-session", opened.terminalId, null)).rejects.toThrow();
    let last: number | null = null;
    let output = "";
    let exitCode: number | undefined;
    const until = Date.now() + 10_000;
    while (exitCode === undefined && Date.now() < until) {
      const { event } = await terminals.read(session.id, opened.terminalId, last);
      if (event?.type === "data") {
        output += event.data;
        last = event.sequence;
      } else if (event?.type === "exit") {
        exitCode = event.exitCode;
      }
    }
    expect(exitCode).toBe(0);
    expect(output).toContain("AMO_EMBEDDED_CODEX_READY");
    expect(output).not.toContain(testToken);
    expect(writers).toEqual(["terminal-shared", "workbench"]);
  }, 16_000);
});
