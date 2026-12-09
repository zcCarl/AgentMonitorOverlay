import { lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function localEntry(path: string, kind: "file" | "directory"): boolean {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return false;
  if (kind === "file" ? !entry.isFile() : !entry.isDirectory()) throw new Error("Antigravity 会话存储的路径无效");
  return true;
}

/**
 * Remove one already-deleted Studio conversation from its own Antigravity ACP profile. ACP writes the
 * conversation database and its summary separately. Some supported CLI releases have no cleanup command.
 */
export function forgetAntigravityConversation(profilesDir: string, accountId: string, ref: string): void {
  if (!UUID.test(accountId) || !UUID.test(ref)) throw new Error("Antigravity 账号或会话的编号无效");
  const profile = join(profilesDir, accountId);
  const data = join(profile, "antigravity-acp");
  if (![profilesDir, profile, data].every((dir) => localEntry(dir, "directory"))) return;

  const conversations = join(data, "conversations");
  const brain = join(data, "brain");
  const notes = join(brain, ref);
  const summaryFile = join(data, "conversation_summaries.db");
  const files = localEntry(conversations, "directory")
    ? [".db", ".db-wal", ".db-shm", ".db-journal"].map((ext) => join(conversations, ref + ext)).filter((file) => localEntry(file, "file"))
    : [];
  const hasNotes = localEntry(brain, "directory") && localEntry(notes, "directory");
  const db = localEntry(summaryFile, "file") ? new DatabaseSync(summaryFile, { timeout: 1000 }) : null;
  try {
    // Refuse a different schema before removing any files. The Host retries a record that is busy.
    const removeSummary = db?.prepare("DELETE FROM conversation_summaries WHERE conversation_id = ?");
    for (const file of files) rmSync(file, { force: true });
    if (hasNotes) rmSync(notes, { recursive: true, force: true });
    removeSummary?.run(ref);
  } finally {
    db?.close();
  }
}
