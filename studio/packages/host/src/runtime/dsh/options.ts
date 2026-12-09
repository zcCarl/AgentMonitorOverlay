import type { ModelProfile } from "@amo-studio/protocol";
import type { ApprovalRules } from "../../core/approval-rules.js";
import type { McpIdentities } from "../../mcp/identity.js";
import type { Store } from "../../store/store.js";
import type { CredentialReader } from "../credentials.js";
import type { McpSource } from "../mcp-launch.js";
import type { FolderAccess } from "./folder-access.js";

// DeepSeek sessions on a DeepSeek Harness source clone (stage 17, plans/done/stage-17-dsh.md). Each session runs its own
// `node <clone>/apps/cli/lib/bin.js --profile acp` in its workspace: DSH's sandbox follows the process's working
// directory and its permission mode is the process's environment. Studio's DSH home (`<data>/dsh/home`) keeps DSH's
// own sessions; Studio keeps the conversation (DSH does not replay it on resume). What ACP lacks (spikes s17-00):
// fork, question cards, steering a running turn (a message sent meanwhile waits for the turn to end, `waiting`; 立即发送
// cancels the turn so it goes at once, 2026-11-04). Images go when
// the session's model takes them (2026-10-26: DSH tells at initialize, for the model its ACP agent starts on).

/** A third-party DeepSeek endpoint DSH can be pointed at (an Anthropic Messages root, like https://api.deepseek.com/anthropic). */
export interface DshProviderDef {
  baseUrl?: string;
  /**
   * The site's own model names (2026-10-19): given to DSH as its catalog (a `--patch` overlay), since DSH sends a
   * model's catalog id as is and a relay may know DeepSeek's models by other names (`deepseek/deepseek-v4-pro`).
   */
  models?: string[];
  /** Which of `models` take pictures (2026-11-11, the channel's 能看图); absent: DSH_IMAGE_MODELS among them. */
  imageModels?: string[];
}

export interface DshRuntimeOptions {
  store: Store;
  profiles: readonly ModelProfile[];
  credentials: CredentialReader;
  /** 审批规则 (R5-3): asked before a command goes to the person (core/approval-rules.ts). */
  approvalRules?: ApprovalRules;
  /** Third-party DeepSeek channels by provider id (2026-10-19): the address their sessions' DSH talks to. */
  providers?: Record<string, DshProviderDef>;
  /** Studio's DSH folder: `home/` (DSH_HOME), `logs/`, `probe/`. */
  dir: string;
  /** The AMO MCP's address and its agent token, once the Host listens. */
  mcp?: () => { url: string; token: string } | null;
  /** MCP 设置 (2026-11-04): the session's other MCP servers (Studio's and the person's that are on). */
  mcpServers?: McpSource;
  identities?: McpIdentities;
  /** 停止 not answered by DSH this long: Studio closes the session's process (default STOP_GRACE_MS). */
  stopGraceMs?: number;
  /** Tests: the agent command instead of node + the clone's CLI (a fake ACP agent). */
  agent?: { command: string; args: readonly string[] };
  /** Base environment for the agent processes (tests). */
  env?: NodeJS.ProcessEnv;
  /** A session's process is closed after this long without a turn (it is resumed on the next message). */
  idleMs?: number;
  /**
   * Reads and fixes the Windows permissions DSH's write sandbox needs on a session's folder (folder-access.ts); null
   * turns it off. `icacls` on Windows unless `agent` is given (tests), none elsewhere.
   */
  folderAccess?: FolderAccess | null;
  /** How long a set-up folder waits between scans after write turns (default AUTO_SCAN_MS; tests: 0). */
  folderScanEveryMs?: number;
  /** A turn DSH runs by itself ends this long after its last reply (default AUTO_QUIET_MS) … */
  autoQuietMs?: number;
  /** … or this long after anything else, when no command runs and nothing waits on the person (default AUTO_STALL_MS). */
  autoStallMs?: number;
  now?: () => Date;
}
