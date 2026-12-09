import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { SessionRuntime } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAmoMcpServer } from "../../mcp/amo-mcp.js";
import { McpIdentities } from "../../mcp/identity.js";
import { amoToolsFor } from "../../mcp/tools.js";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { findBash } from "./environment.js";
import { ShellPool } from "./pool.js";
import { WindowsJobs } from "./windows-jobs.js";

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let workspaceId: string;
let taskId: string;
let logs: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-fastshell-"));
  const project = join(root, "project");
  mkdirSync(project);
  writeFileSync(join(project, "sample.txt"), "local", "utf8");
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers([]);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: [] }), [], { commonDir: join(root, "common") });
  workspaceId = store.addWorkspace({ path: project, name: "project" }).id;
  taskId = store.createTask({ title: "quick", workspaceId }).id;
  logs = [];
  service.on("log", (line) => logs.push(line));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await service.fastShell.shutdown();
  await servers.close();
  store.close();
  removeTempDir(root);
});

function caller(runtime: SessionRuntime, permission: string) {
  const session = store.createSession({ kind: "main", parentId: null, taskId, topicId: null, runtime, profileId: "test", workspaceId, title: "quick", status: "running", writer: "workbench", runtimeRef: null, options: { permission } });
  return { sessionId: session.id };
}

const tools = (who: ReturnType<typeof caller> | null) => amoToolsFor(service, who).filter((tool) => tool.name.startsWith("shell_"));

it.skipIf(process.platform !== "win32")("starts the Windows cleanup broker when enabled and releases it when disabled", async () => {
  const warm = vi.spyOn(WindowsJobs.prototype, "prewarm").mockImplementation(() => undefined);
  const close = vi.spyOn(WindowsJobs.prototype, "close");
  expect(warm).not.toHaveBeenCalled();
  service.config.updateSettings({ experimentalFeatures: ["fastshell"] });
  expect(warm).toHaveBeenCalledTimes(1);
  service.config.updateSettings({ shellHelp: false });
  expect(warm).toHaveBeenCalledTimes(1);
  service.config.updateSettings({ experimentalFeatures: [] });
  await expect.poll(() => close.mock.calls.length).toBe(1);
  service.config.updateSettings({ experimentalFeatures: ["fastshell"] });
  expect(warm).toHaveBeenCalledTimes(2);
  expect(warm.mock.contexts[0]).not.toBe(warm.mock.contexts[1]);
});

it.skipIf(!findBash(process.env))("prewarms at most one unused session and reclaims its shells at the end of the turn", () => {
  const warm = vi.spyOn(ShellPool.prototype, "prewarm").mockImplementation(() => undefined);
  const close = vi.spyOn(ShellPool.prototype, "close");
  const start = (sessionId: string) => {
    const id = randomUUID();
    const startedAt = new Date().toISOString();
    const item = { type: "turn" as const, state: "running" as const, turnId: id, sessionId, id, seq: 1, startedAt, createdAt: startedAt };
    service.publish({ type: "item.appended", item });
    return item;
  };
  const a = caller("codex", "full-auto").sessionId;
  const b = caller("dsh", "workspace-write").sessionId;
  start(a);
  expect(warm).not.toHaveBeenCalled();
  service.config.updateSettings({ experimentalFeatures: ["fastshell"] });
  start(caller("claude", "plan").sessionId);
  expect(warm).not.toHaveBeenCalled();
  const current = start(a);
  start(b);
  expect(warm).toHaveBeenCalledTimes(1);
  service.publish({ type: "item.updated", item: { ...current, state: "completed", endedAt: current.startedAt } });
  expect(close).toHaveBeenCalledTimes(1);
  start(b);
  expect(warm).toHaveBeenCalledTimes(2);
});

it("only offers the two tools when enabled, to a known local caller above read-only", () => {
  const claude = caller("claude", "bypassPermissions");
  const codex = caller("codex", "workspace-write");
  const dsh = caller("dsh", "full-access");
  expect(tools(claude)).toEqual([]);
  service.config.updateSettings({ experimentalFeatures: ["fastshell"] });
  for (const who of [claude, codex, dsh]) expect(tools(who).map((tool) => tool.name)).toEqual(["shell_run", "shell_batch"]);
  for (const who of [null, caller("claude", "plan"), caller("codex", "read-only"), caller("dsh", "read-only")]) expect(tools(who)).toEqual([]);
});

it("advertises DSH tools during initial discovery without granting permission to call", async () => {
  service.config.updateSettings({ experimentalFeatures: ["fastshell"] });
  const identities = new McpIdentities(store);
  for (const permission of ["read-only", "workspace-write"]) {
    const token = identities.issue({ runtime: "dsh", permission });
    const server = createAmoMcpServer(service, null, true, identities.discoveryFor(token));
    const client = new Client({ name: "startup", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const advertised = (await client.listTools()).tools.filter(({ name }) => name.startsWith("shell_"));
      expect(advertised.map(({ name }) => name)).toEqual(permission === "read-only" ? [] : ["shell_run", "shell_batch"]);
      if (advertised.length) expect(await client.callTool({ name: "shell_run", arguments: { cmd: "cat sample.txt" } })).toMatchObject({ isError: true });
      expect(identities.sessionFor(token)).toBeNull();
      const dsh = caller("dsh", permission);
      identities.bind(token, dsh.sessionId);
      expect(identities.sessionFor(token)).toBe(dsh.sessionId);
      expect(identities.discoveryFor(token)).toBeUndefined();
    } finally {
      await client.close();
      await server.close();
    }
  }
});

it.skipIf(!findBash(process.env))("uses the same permission for DSH MCP and at call time if Claude has a cached tool", async () => {
  service.config.updateSettings({ experimentalFeatures: ["fastshell"] });
  const dsh = caller("dsh", "workspace-write");
  const server = createAmoMcpServer(service, dsh);
  const client = new Client({ name: "test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const bad = await client.callTool({ name: "shell_run", arguments: { cmd: "touch unauthorized" } });
    expect(bad).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("原生命令") }] });
    const valid = await client.callTool({ name: "shell_run", arguments: { cmd: "cat sample.txt" } });
    expect(valid).toMatchObject({ content: [{ text: expect.stringContaining('"output": "local"') }] });
  } finally {
    await client.close();
    await server.close();
  }
  const claude = caller("claude", "bypassPermissions");
  const [run, batch] = tools(claude);
  const result = await batch!.run({ cmds: ["printf 'first'", "printf 'second'"] });
  expect(result.content[0]).toMatchObject({ text: expect.stringMatching(/first[\s\S]*second/) });
  store.updateSession(claude.sessionId, { options: { permission: "plan" } });
  const blocked = await run!.run({ cmd: "printf forbidden" });
  expect(blocked).toMatchObject({ isError: true });
  expect(logs.filter((line) => line.startsWith("fastshell "))).toHaveLength(5);
  expect(logs.join("\n")).not.toMatch(/forbidden|unauthorized|sample\.txt|first/);
  store.updateSession(claude.sessionId, { options: { permission: "bypassPermissions" } });
  service.config.updateSettings({ experimentalFeatures: [] });
  expect((await run!.run({ cmd: "printf disabled" })).isError).toBe(true);
}, 15000);
import { randomUUID } from "node:crypto";
