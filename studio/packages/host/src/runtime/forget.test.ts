import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import { forgetAntigravityConversation } from "./antigravity/forget.js";
import { forgetDshSession } from "./dsh/session-log.js";

// A deleted session's record at agy and DSH (R4-19): that one and nothing beside it. Codex's is in
// codex/codex-runtime.integration.test.ts, against the real app-server.

const A = "f5b49c79-fded-49d6-b0b6-ca4dcfb2bc68";
const B = "fc5b3a5e-729f-4778-b339-5095d4e30ffc";
let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "amo-studio-test-forget-"))));
afterEach(() => removeTempDir(root));

it("Antigravity: only the conversation and summary in its Studio account", () => {
  const data = (account: string) => join(root, account, "antigravity-acp");
  const dbFile = (account: string, id: string) => join(data(account), "conversations", `${id}.db`);
  for (const account of [A, B]) {
    for (const id of [A, B]) {
      mkdirSync(join(data(account), "conversations"), { recursive: true });
      writeFileSync(dbFile(account, id), "");
      mkdirSync(join(data(account), "brain", id), { recursive: true });
    }
  }
  const summary = join(data(A), "conversation_summaries.db");
  const db = new DatabaseSync(summary);
  db.exec("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY)");
  const insert = db.prepare("INSERT INTO conversation_summaries VALUES (?)");
  for (const id of [A, B]) insert.run(id);
  db.close();
  expect(() => forgetAntigravityConversation(root, A, "../" + B)).toThrow("编号无效");
  forgetAntigravityConversation(root, A, A);
  forgetAntigravityConversation(root, A, A);
  expect(existsSync(dbFile(A, A))).toBe(false);
  expect(existsSync(join(data(A), "brain", A))).toBe(false);
  expect(existsSync(dbFile(A, B))).toBe(true);
  expect(existsSync(dbFile(B, A))).toBe(true);
  const read = new DatabaseSync(summary, { readOnly: true });
  try {
    expect(read.prepare("SELECT conversation_id FROM conversation_summaries").all().map((row) => row.conversation_id)).toEqual([B]);
  } finally {
    read.close();
  }
});

it("DSH: the session's folder and cache in Studio's own DSH home", () => {
  const folder = (cwd: string, id: string) => join(root, "sessions", cwd, id);
  const cache = (id: string) => join(root, "storages", "session_projcache", "sessions", `${id}.json`);
  mkdirSync(join(cache(A), ".."), { recursive: true });
  for (const id of [A, B]) {
    mkdirSync(folder("--x--", id), { recursive: true });
    writeFileSync(join(folder("--x--", id), "session.v4.jsonl.zstd"), "");
    writeFileSync(cache(id), "{}");
  }
  for (const odd of ["", "..", `${B}/subagent/1`]) forgetDshSession(root, odd);
  forgetDshSession(root, A);
  expect([folder("--x--", A), cache(A), folder("--x--", B), cache(B)].map((f) => existsSync(f))).toEqual([false, false, true, true]);
});
