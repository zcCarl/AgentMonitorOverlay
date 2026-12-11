import { randomBytes } from "node:crypto";
import type { Id } from "@amo-studio/protocol";
import type { Store } from "../store/store.js";
import type { CodexConfig } from "../runtime/profiles.js";
import { MCP_SESSION_PREFIX, MCP_TOKEN_PREFIX, MCP_CONNECTION_PREFIX } from "../store/kv-keys.js";

// Who is calling the AMO MCP. A Codex thread sends its own token in a header that Studio set at thread/start (and sets
// again on resume and fork); the Host maps the token back to the session. Tokens are kept in the store so an app-server
// adopted after a Host restart, whose threads still carry the old headers, is still recognised.
//
// 模型交接 (M1-2): a token can also carry the generation of the binding it was issued for. A handoff gives the session a
// new generation and rotates its token; a request still carrying the old one names nobody (sessionFor returns null), so
// a turn of the replaced runtime cannot keep writing under the new binding's name, even after a Host restart.

export const MCP_SESSION_HEADER = "X-AMO-Session-Token";

/** Enough to advertise tools during initial MCP discovery, before the runtime returns the new session ID. */
export interface McpDiscovery {
  runtime: "codex" | "dsh" | "antigravity";
  permission?: string;
}

const byToken = (token: string) => MCP_TOKEN_PREFIX + token;
const bySession = (sessionId: Id) => MCP_SESSION_PREFIX + sessionId;

interface TokenBinding { sessionId: Id; generation: number }

function readBinding(value: string | undefined): TokenBinding | undefined {
  if (!value) return undefined;
  // Migration 31 gives pre-handoff sessions generation 1. Old string tokens belong to that baseline only.
  if (!value.startsWith("{")) return { sessionId: value, generation: 1 };
  try {
    const binding = JSON.parse(value) as TokenBinding;
    if (typeof binding.sessionId === "string" && Number.isSafeInteger(binding.generation) && binding.generation >= 0) return binding;
  } catch { /* A malformed persisted credential must not identify a caller. */ }
  return undefined;
}

export class McpIdentities {
  private readonly pending = new Map<string, McpDiscovery>();
  // Rotation precedes binding activation; this floor protects that short interval too. The persisted session is authoritative after restart.
  private readonly sessionGenerations = new Map<Id, number>();

  constructor(private readonly store: Store) {}

  /** A new token, not yet tied to a session (a thread is started before Studio knows its session id). */
  issue(discovery?: McpDiscovery): string {
    const token = randomBytes(24).toString("hex");
    if (discovery) this.pending.set(token, discovery);
    return token;
  }

  /** Ties a token to a session, optionally for a generation (the session's own generation if left out). */
  bind(token: string, sessionId: Id, generation?: number): void {
    const at = generation ?? this.generationFor(sessionId);
    this.store.transaction(() => {
      this.removeTokens(sessionId, Infinity, token);
      this.store.setKv(byToken(token), JSON.stringify({ sessionId, generation: at }));
      this.store.setKv(bySession(sessionId), token);
    });
    this.discard(token);
    // Binding for a newer generation is how a handoff enables the check for a session that had none.
    if (at > this.generationFor(sessionId)) this.sessionGenerations.set(sessionId, at);
  }

  discard(token: string | undefined): void {
    if (token) this.pending.delete(token);
  }

  discoveryFor(token: string | undefined): McpDiscovery | undefined {
    return token ? this.pending.get(token) : undefined;
  }

  /** The session's token, created on first use (sessions from before stage 5 have none yet). */
  tokenFor(sessionId: Id): string {
    const known = this.store.getKv(bySession(sessionId))?.value;
    // A token from before the session's generation was raised is not handed out again: it would be refused on use.
    if (known && this.sessionFor(known) === sessionId) return known;
    return this.rotateForSession(sessionId, this.generationFor(sessionId));
  }

  sessionFor(token: string | null | undefined): Id | null {
    if (!token) return null;
    const binding = readBinding(this.store.getKv(byToken(token))?.value);
    if (!binding || !this.store.getSession(binding.sessionId)) return null;
    // 旧代次的凭据 (M1-2): a token issued before the session's current generation names nobody.
    if (binding.generation < this.generationFor(binding.sessionId)) return null;
    return binding.sessionId;
  }

  /**
   * 轮换 (M1-2): a new token for `generation`, and the one before it stops identifying the session at once — its token
   * key is deleted, not merely outlived, so a request still in flight reads as unknown. A generation older than the
   * session's own is raised to it: a rotation never goes back.
   */
  rotateForSession(sessionId: Id, generation: number): string {
    const at = Math.max(generation, this.generationFor(sessionId));
    const token = this.issue();
    this.bind(token, sessionId, at);
    return token;
  }

  /**
   * 撤销 (M1-2): tokens issued for a generation before `minGeneration` are refused from now on, and the session's
   * generation becomes at least `minGeneration`. Returns how many tokens this retired (the session then has none until
   * tokenFor makes one for the new generation).
   */
  revokeBeforeGeneration(sessionId: Id, minGeneration: number): number {
    const at = Math.max(minGeneration, this.generationFor(sessionId));
    const count = this.store.transaction(() => this.removeTokens(sessionId, at));
    this.sessionGenerations.set(sessionId, at);
    return count;
  }

  /** Old Hosts could leave several forward mappings behind one reverse key; scan all persisted credentials. */
  private removeTokens(sessionId: Id, before: number, except?: string): number {
    const stored = this.store.getKv(bySession(sessionId))?.value;
    let count = 0;
    const rows = this.store.db.prepare("SELECT key, value FROM kv WHERE key GLOB ?").all(MCP_TOKEN_PREFIX + "*") as Array<{ key: string; value: string }>;
    for (const row of rows) {
      const binding = readBinding(row.value);
      const token = row.key.slice(MCP_TOKEN_PREFIX.length);
      if (token === except || binding?.sessionId !== sessionId || binding.generation >= before) continue;
      this.store.deleteKv(row.key);
      this.store.deleteKv(MCP_CONNECTION_PREFIX+token);
      this.discard(token);
      if (stored === token) this.store.deleteKv(bySession(sessionId));
      count++;
    }
    return count;
  }

  /** The generation the session is on; 0 for one that has never had one (the check is then off). */
  generationFor(sessionId: Id): number {
    return Math.max(this.store.getSession(sessionId)?.generation ?? 0, this.sessionGenerations.get(sessionId) ?? 0);
  }

  /**
   * M1-2: the token does name a session but belongs to a generation the session has left. handleMcpRequest says so in
   * host.log — a request from the replaced runtime can then be told apart from one that never carried a token.
   */
  retired(token: string | null | undefined): boolean {
    if (!token) return false;
    const binding = readBinding(this.store.getKv(byToken(token))?.value);
    if (!binding || !this.store.getSession(binding.sessionId)) return false;
    return binding.generation < this.generationFor(binding.sessionId);
  }

  /** Thread config that makes the AMO MCP send this token. */
  static threadConfig(token: string): CodexConfig {
    return { "mcp_servers.amo.http_headers": { [MCP_SESSION_HEADER]: token } };
  }
}
