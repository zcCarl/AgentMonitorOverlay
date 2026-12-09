import type { ModelProfile, Id } from "@amo-studio/protocol";
import type { ApprovalRules } from "../../core/approval-rules.js";
import type { AmoTool } from "../../mcp/tools.js";
import type { Store } from "../../store/store.js";
import type { CredentialReader } from "../credentials.js";
import type { McpSource } from "../mcp-launch.js";
import type { ClaudeAccounts } from "./accounts.js";
import type { ClaudeProviderDef } from "./claude-env.js";

// Drives Claude sessions through the Claude Agent SDK. Behaviour follows spikes/RESULTS.md section h:
// - permissionMode is passed as "default" (the CLI otherwise picks "auto", where a classifier approves instead of a
//   person) and switched to the session's mode once running; "auto" only when the person picks 帮我审批 (10-19);
//   canUseTool waits for the person and becomes an approval card (asks.ts);
// - a message sent while a turn runs waits at the CLI: it is folded into the turn after its next tool call, or runs as
//   the next turn (CLI 2.1.304; checked 2026-11-02 against the mock). command_lifecycle says when the model got it
//   (`delivery` on the user item); 立即发送 makes the turn give way to it (sendNow; not `priority: "now"`, see deliver);
// - interrupt() ends the turn with error_during_execution, treated as "interrupted"; the query goes on, and messages
//   still waiting run right after (as the CLI's "esc to interrupt and send");
// - one query can produce several results (a background subagent's notification starts another turn);
// - a subagent has no session of its own in Claude: its messages carry parent_tool_use_id (subagents.ts);
// - forks copy the transcript with forkSession() (no model call).
// - "在终端打开" hands the session to `claude --resume` in a terminal: Studio closes its own process first (one
//   process per session id), stays read-only meanwhile, and on reclaim imports what the terminal added.
// The runtime coordinates session operations. The CLI processes, their messages, turn rows, loops and quotas each
// live in their own modules.

export interface ClaudeRuntimeOptions {
  store: Store;
  profiles: readonly ModelProfile[];
  providers: Record<string, ClaudeProviderDef>;
  credentials: CredentialReader;
  /** Studio's own CLAUDE_CONFIG_DIR; transcripts live under <claudeHome>/projects. */
  claudeHome: string;
  /** The person's Claude Code config dir, used by sessions started with the local login (default: theirs, ~/.claude). */
  localClaudeHome?: string;
  /** Claude 多账号 (2026-11-03): the subscription's accounts; default: the person's own dir only. */
  accounts?: ClaudeAccounts;
  /** 审批规则 (R5-3): asked before a command goes to the person (core/approval-rules.ts). */
  approvalRules?: ApprovalRules;
  now?: () => Date;
  /** An idle query (no turn, no background task) is closed after this long; the next message resumes it. */
  idleCloseMs?: number;
  /** 停止 not answered by the CLI this long: Studio closes its process (and, as long again later, gives up on it). */
  stopGraceMs?: number;
  /** Variables the child environment starts from (default: process.env). */
  baseEnv?: NodeJS.ProcessEnv;
  /** The AMO MCP tools, given to every Claude session in-process (no token reaches the CLI). */
  mcpTools?: (sessionId: Id) => AmoTool[];
  /** The MCP server's instructions for this session (its role card after the general ones); the general ones when absent. */
  mcpInstructions?: (sessionId: Id) => string;
  /** MCP 设置 (2026-11-04): the session's other MCP servers. Without it, only amo (strict with the local login, as before). */
  mcp?: McpSource;
}
