import { z } from "zod";
import { fail, type AmoTool } from "./tool-kit.js";
import { toolFootprint, recordPromptFootprint } from "../features/context/diagnostics.js";
import type { PromptFootprintResponse } from "@amo-studio/protocol";
import { governanceEnabled } from "../features/model-selection/policy.js";
import { compactTools } from "./tool-dispatch.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { HostService } from "../service.js";
import { MCP_SESSION_HEADER, type McpDiscovery, type McpIdentities } from "./identity.js";
import { AMO_MCP_NAME, amoInstructions, amoToolsFor, type McpCaller } from "./tools.js";
import { step } from "../core/stalls.js";
import { PROMPTED_WRITE_TOOLS } from "./names.js";
import { recordRole, roleCard } from "../features/guide/role.js";
import { fastShellTools } from "../features/fastshell/mcp.js";
import { toolContext } from "./tool-kit.js";
import { readConnection, saveConnection, connectionTools } from "./connection-state.js";

// AMO MCP over Streamable HTTP, stateless (one server per request), served by the Host at /mcp. Codex sessions reach
// it with a token that opens /mcp only, plus a per-thread header naming the session; Claude sessions get the same
// tools in-process (see tools.ts). DSH sessions (stage 17) come the same way as Codex ones; DSH puts a server's
// instructions into its system prompt, so theirs carry the session's role card (as Claude's do), and DSH runs MCP
// tools without asking, so the writes the person approves first are left out for them.

// Freeze compact discovery until this native client reconnects; legacy discovery still follows its bound role.
const advertisedSnapshots = new WeakMap<object,Map<string,AmoTool[]>>();

/** `connecting`: the request is the client's `initialize`, the one that reads the instructions. */
export function createAmoMcpServer(service: HostService, caller: McpCaller | null = null, connecting = false, discovery?: McpDiscovery, connection?: AbortSignal, connectionKey?: string): McpServer {
  const dsh = caller ? service.store.getSession(caller.sessionId)?.runtime === "dsh" : discovery?.runtime === "dsh";
  const server = new McpServer({ name: AMO_MCP_NAME, version: "0.5.0" }, { instructions: dsh && caller ? dshInstructions(service, caller.sessionId, connecting) : amoInstructions(service) });
  const prompted = new Set<string>(PROMPTED_WRITE_TOOLS);
  const original = () => {
    const available=amoToolsFor(service,caller);
    if(!caller&&discovery)available.push(...fastShellTools(toolContext(service,null),discovery));
    return available.filter(t=>!(dsh&&prompted.has(t.name)));
  };
  const all = original();
  const key=connectionKey??caller?.sessionId;
  const identified=!!(caller||discovery);
  let state=key&&identified?readConnection(service.store,key):null;
  // Missing old metadata is legacy until initialize, never silently upgraded by an ordinary tool call.
  const compacted=!!(key && (caller||discovery) && (connecting?governanceEnabled(service.store):state?.compact));
  const offered=compacted?compactTools(all,original):all;
  let advertised=advertisedSnapshots.get(service.store);if(!advertised)advertisedSnapshots.set(service.store,advertised=new Map());
  if(key && identified && (connecting || !state&&compacted))state=saveConnection(service.store,key,compacted,offered,{...toolFootprint(all,offered,amoInstructions(service)),mode:compacted?"catalog":"full"});
  if(key && identified && (connecting || !advertised.has(key)))advertised.set(key,compacted&&state?connectionTools(state):offered);
  const shapes=compacted&&key?advertised.get(key)??offered:offered;
  const tools=shapes.map(t=>({...t,run:(args:Record<string,unknown>,signal?:AbortSignal)=>{
    const current=(compacted?compactTools(original(),original):original()).find(x=>x.name===t.name);
    if(!current)return fail("该工具当前未启用或身份没有权限。请用 amo_whoami 查看当前规则。");
    if(t.autoApprove&&!current.autoApprove)return fail("该工具现在需要审批，请安全重连后通过原审批通道调用。");
    const parsed=z.object(current.inputSchema).safeParse(args);
    return parsed.success?current.run(parsed.data,signal):fail(`参数无效：${parsed.error.message}`);
  }}));
  if(key){
    if(caller && state && (governanceEnabled(service.store)||state.compact))recordPromptFootprint(service.store,caller.sessionId,state.footprint);
    if(caller) {
      const session=service.store.getSession(caller.sessionId),ready=state?.compact===true;
      if(session&&(governanceEnabled(service.store)||session.options.governanceReady!==undefined)&&session.options.governanceReady!==ready)service.store.updateSession(session.id,{options:{...session.options,governanceReady:ready}});
    }
  }
  for (const t of tools) {
    if (dsh && prompted.has(t.name)) continue;
    const annotations = { readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: false };
    server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.inputSchema, annotations }, (args: Record<string, unknown>, extra) =>
      step(`tool ${t.name}`, () => t.run(args, connection ? AbortSignal.any([connection, extra.signal]) : extra.signal)));
  }
  return server;
}

/** The role card goes into the instructions; the session counts as told only when it connects. */
function dshInstructions(service: HostService, sessionId: string, connecting: boolean): string {
  const instructions = `${amoInstructions(service)}\n\nThis ACP session has no native user-question channel. When you need the person's decision, use decision_request: AMO shows its shared question popup, and the answer returns as mail (mailbox_read) during your turn, or as a message once your turn is over.`;
  try {
    const card = roleCard(service, sessionId);
    if (connecting) recordRole(service, sessionId);
    return `${instructions}

${card}`;
  } catch {
    return instructions;
  }
}

/** Handles one /mcp request (already authenticated). */
export async function handleMcpRequest(service: HostService, req: IncomingMessage, res: ServerResponse, body: unknown, identities?: McpIdentities): Promise<void> {
  const header = req.headers[MCP_SESSION_HEADER.toLowerCase()];
  const token = Array.isArray(header) ? header[0] : header;
  const sessionId = identities?.sessionFor(token) ?? null;
  // 模型交接 (M1-2): a token from before the session's current generation names nobody (identity.ts), so the request
  // goes on as an anonymous one and the write tools refuse it. The line keeps a handoff's stray call out of the dark.
  if (token && !sessionId && identities?.retired(token)) service.log("mcp: refused a session token from before the session's current generation");
  const connecting = !!body && typeof body === "object" && (body as { method?: unknown }).method === "initialize";
  const controller = new AbortController();
  const server = createAmoMcpServer(service, sessionId ? { sessionId } : null, connecting, identities?.discoveryFor(token), controller.signal,token);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    controller.abort();
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
