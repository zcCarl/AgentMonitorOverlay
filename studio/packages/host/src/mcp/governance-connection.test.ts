import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { selectionFixture } from "../features/model-selection/selection.test-support.js";
import { createAmoMcpServer } from "./amo-mcp.js";
import { Store } from "../store/store.js";
import { HostService } from "../service.js";
import { join } from "node:path";
import { CodexRuntime } from "../runtime/codex/codex-runtime.js";
import { McpIdentities } from "./identity.js";
import { MCP_CONNECTION_PREFIX } from "../store/kv-keys.js";

let f: Awaited<ReturnType<typeof selectionFixture>>;
beforeEach(async () => { f = await selectionFixture(); });
afterEach(async () => { vi.restoreAllMocks(); await f.service.fastShell.shutdown(); await f.close(); });

async function connected(server: ReturnType<typeof createAmoMcpServer>) {
  const client = new Client({ name: "connection-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

it("legacy discovery acquires scheduler-only tools after the token is bound", async () => {
  const before = await connected(createAmoMcpServer(f.service, null, true, { runtime: "codex" }, undefined, "legacy"));
  expect((await before.client.listTools()).tools.some(t => t.name === "schedule_propose")).toBe(false);
  await before.close();
  vi.spyOn(f.service.planning, "isSchedulerSession").mockReturnValue(true);
  const after = await connected(createAmoMcpServer(f.service, { sessionId: f.caller.id }, false, undefined, undefined, "legacy"));
  try {
    expect((await after.client.listTools()).tools.some(t => t.name === "schedule_propose")).toBe(true);
    expect(f.store.getSession(f.caller.id)?.options.governanceReady).toBe(false);
  } finally { await after.close(); }
});

it("compact discovery includes fastshell schemas before binding but never grants calls without identity", async () => {
  f.service.config.updateSettings({ experimentalFeatures: ["agent-governance", "fastshell"] });
  const connection = await connected(createAmoMcpServer(f.service, null, true, { runtime: "dsh", permission: "workspace-write" }, undefined, "compact"));
  try {
    const names = (await connection.client.listTools()).tools.map(t => t.name);
    expect(names).toContain("amo_tools");
    expect(names).not.toContain("shell_run");
    const found = await connection.client.callTool({ name: "amo_tools", arguments: { names: ["shell_run"] } });
    expect(JSON.stringify(found)).toContain("shell_run");
    expect(await connection.client.callTool({ name: "amo_tool_call", arguments: { name: "shell_run", args: { cmd: "cat sample.txt" } } })).toMatchObject({ isError: true });
  } finally { await connection.close(); }
});

it.each([true,false])("retains connection protocol across a rebuilt Host and a toggle (started enabled=%s)",async enabled=>{
  f.service.config.updateSettings({experimentalFeatures:enabled?["agent-governance"]:[]});
  const first=await connected(createAmoMcpServer(f.service,{sessionId:f.caller.id},true,undefined,undefined,"restart-token"));
  await first.close();
  f.service.config.updateSettings({experimentalFeatures:enabled?[]:["agent-governance"]});
  const reopened=new Store(join(f.root,"studio.db"));
  const host=new HostService(reopened,new CodexRuntime({store:reopened,servers:f.servers,profiles:f.profiles}),f.profiles,{commonDir:join(f.root,"common")});
  const next=await connected(createAmoMcpServer(host,{sessionId:f.caller.id},false,undefined,undefined,"restart-token"));
  try {
    const names=(await next.client.listTools()).tools.map(t=>t.name);
    expect(names.includes("amo_tool_call")).toBe(enabled);
    expect(names.includes("project_context")).toBe(!enabled);
    expect(await next.client.callTool(enabled?{name:"amo_tool_call",arguments:{name:"project_context",args:{}}}:{name:"project_context",arguments:{}})).not.toMatchObject({isError:true});
    expect(reopened.getSession(f.caller.id)?.options.governanceReady).toBe(enabled);
  }finally{await next.close();reopened.close();}
});
it("retires the old connection snapshot with its binding token without carrying readiness into a legacy generation",async()=>{
  f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});
  const ids=new McpIdentities(f.store),old=ids.tokenFor(f.caller.id);
  const first=await connected(createAmoMcpServer(f.service,{sessionId:f.caller.id},true,undefined,undefined,old));
  await first.close();expect(f.store.getKv(MCP_CONNECTION_PREFIX+old)).toBeDefined();
  f.store.updateSession(f.caller.id,{generation:2});
  const next=ids.rotateForSession(f.caller.id,2);
  expect(ids.sessionFor(old)).toBeNull();expect(f.store.getKv(MCP_CONNECTION_PREFIX+old)).toBeUndefined();
  f.service.config.updateSettings({experimentalFeatures:[]});
  const connection=await connected(createAmoMcpServer(f.service,{sessionId:f.caller.id},true,undefined,undefined,next));
  try{expect((await connection.client.listTools()).tools.map(t=>t.name)).not.toContain("amo_tool_call");expect(f.store.getSession(f.caller.id)?.options.governanceReady).toBe(false);}finally{await connection.close();}
});
it.each(["codex","dsh","antigravity"] as const)("advertises report_read before %s identity binding and authorizes it after binding",async runtime=>{
  f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});
  const before=await connected(createAmoMcpServer(f.service,null,true,{runtime},undefined,"prebind-report"));
  try{
    expect((await before.client.listTools()).tools.map(t=>t.name)).toContain("report_read");
    expect(await before.client.callTool({name:"report_read",arguments:{ref:"item:report"}})).toMatchObject({isError:true});
  }finally{await before.close();}
  f.store.appendItem({id:"report",sessionId:f.caller.id,type:"agent",markdown:"owned full report",streaming:false,createdAt:new Date().toISOString()});
  const after=await connected(createAmoMcpServer(f.service,{sessionId:f.caller.id},false,undefined,undefined,"prebind-report"));
  try{
    const result=await after.client.callTool({name:"report_read",arguments:{ref:"item:report"}});
    expect(result).not.toMatchObject({isError:true});expect(JSON.stringify(result)).toContain("owned full report");
    expect(f.store.getSession(f.caller.id)?.options.governanceReady).toBe(true);
  }finally{await after.close();}
});
it("does not persist experimental state for a fresh disabled or unbound connection",async()=>{
  const {governanceReady:_drop,...options}=f.store.getSession(f.caller.id)!.options;f.store.updateSession(f.caller.id,{options});
  const fresh=await connected(createAmoMcpServer(f.service,{sessionId:f.caller.id},true,undefined,undefined,"off-new"));
  await fresh.close();
  expect(f.store.getSession(f.caller.id)?.options).not.toHaveProperty("governanceReady");
  expect(f.store.getKv(MCP_CONNECTION_PREFIX+"off-new")).toBeUndefined();
  f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});
  const unknown=await connected(createAmoMcpServer(f.service,null,true,undefined,undefined,"untrusted"));await unknown.close();
  expect(f.store.getKv(MCP_CONNECTION_PREFIX+"untrusted")).toBeUndefined();
});
