import { z } from "zod";
import { writeAsync, type AmoTool, type ToolContext } from "../../mcp/tool-kit.js";
import type { McpDiscovery } from "../../mcp/identity.js";
import { MAX_BATCH, MAX_COMMAND, MAX_OUTPUT, MAX_TIMEOUT } from "./service.js";

const cmd = z.string().min(1).max(MAX_COMMAND);
const cwd = z.string().min(1).max(4096).optional();
const runInput = z.object({ cmd, cwd, timeout_ms: z.number().int().min(1).max(MAX_TIMEOUT).optional(), max_output_bytes: z.number().int().min(1).max(MAX_OUTPUT).optional() });
const batchInput = z.object({ cmds: z.array(cmd).min(1).max(MAX_BATCH), cwd });
const OUTPUT = "Truncated results include outputFile. Read it through the native file tool if you need the rest, without re-running the command. The file is temporary and its last bytes can arrive later if a background process inherited stdout.";

export function fastShellTools({ service, caller }: ToolContext, discovery?: McpDiscovery): AmoTool[] {
  const visible = caller ? service.fastShell.offered(caller.sessionId)
    : discovery && discovery.runtime!=="antigravity" && service.fastShell.offeredDuringDiscovery(discovery.runtime, discovery.permission);
  if (!visible) return [];
  return [
    {
      name: "shell_run",
      title: "快速命令",
      description: `Run a non-interactive Git Bash command from the session's workspace or cwd. Scripts use Bash syntax. The default timeout is 30 seconds (the maximum in DSH is 45 seconds) and the default inline UTF-8 output limit is 8,800 bytes. A background job may keep running after the command returns. With limited permissions use this for simple git status/diff/log/show, rg/fd or file reads and use the native command tool for other commands, scripts and approvals. ${OUTPUT}`,
      inputSchema: runInput.shape,
      readOnly: false,
      autoApprove: true,
      run: (args, signal) => writeAsync(caller, (c) => service.fastShell.run(c.sessionId, runInput.parse(args), signal)),
    },
    {
      name: "shell_batch",
      title: "快速命令：并行",
      description: `Run up to ${MAX_BATCH} independent non-interactive Git Bash commands from the same cwd, using at most four concurrent shells. Results are returned in input order. Each command has a 30-second timeout, the batch has 45 seconds including queueing, and aggregate inline output is limited to 8,800 bytes. Use shell_run for commands that depend on earlier results. ${OUTPUT}`,
      inputSchema: batchInput.shape,
      readOnly: false,
      autoApprove: true,
      run: (args, signal) => writeAsync(caller, (c) => service.fastShell.batch(c.sessionId, batchInput.parse(args), signal)),
    },
  ];
}
