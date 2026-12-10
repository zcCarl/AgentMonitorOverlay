import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTempDir } from "@amo-studio/testkit";
import type { ModelProfile, Workspace } from "@amo-studio/protocol";
import { Store } from "../../store/store.js";
import { HostService } from "../../service.js";
import { BindingResumeUnavailableError } from "../runtime.js";
import type { AmoTool } from "../../mcp/tools.js";
import { ClaudeRuntime } from "./claude-runtime.js";

const sdk = vi.hoisted(() => ({ queries: [] as any[], readyGate: undefined as Promise<void> | undefined }));
vi.mock("./executable.js", () => ({ requireClaudeCode: () => "fake-claude" }));
vi.mock("@anthropic-ai/claude-agent-sdk", async (original) => ({
  ...await original<object>(),
  createSdkMcpServer: (options: any) => options,
  tool: (name: string, _description: string, _schema: any, run: any) => ({ name, run }),
  query: ({ prompt, options }: any) => {
    let wake: (() => void) | undefined;
    const events: any[] = [];
    const q = {
      options, prompts: [] as any[], stopped: false,
      initializationResult: vi.fn(async () => { if (sdk.readyGate) await sdk.readyGate; return {}; }),
      setModel: vi.fn(async () => {}), setPermissionMode: vi.fn(async () => { if (sdk.readyGate) await sdk.readyGate; }), applyFlagSettings: vi.fn(async () => {}),
      close: vi.fn(() => { q.stopped = true; wake?.(); }),
      emit: (event: any) => { events.push(event); wake?.(); },
      async *[Symbol.asyncIterator]() {
        while (!q.stopped) {
          while (events.length) yield events.shift();
          if (!q.stopped) await new Promise<void>(r => { wake = r; });
        }
      },
    };
    void (async () => { for await (const m of prompt) q.prompts.push(m); })();
    sdk.queries.push(q);
    return q;
  },
}));
const profiles: ModelProfile[] = [{ id: "p", label: "Claude", runtime: "claude", provider: "test", model: "model-a" }, { id: "p2", label: "Claude 2", runtime: "claude", provider: "test", model: "model-a" }];
let store: Store, runtime: ClaudeRuntime, workspace: Workspace, dir: string;
beforeEach(() => {
  sdk.queries.length = 0;
  sdk.readyGate = undefined;
  store = new Store(":memory:");
  dir = mkdtempSync(join(tmpdir(), "amo-binding-"));
  workspace = store.addWorkspace({ path: dir, name: "binding" });
  runtime = new ClaudeRuntime({ store, profiles, providers: { test: {} }, credentials: { read: () => "key" }, claudeHome: dir, baseEnv: {} });
});
afterEach(async () => { vi.useRealTimers(); await runtime.closeAll(); store.close(); removeTempDir(dir); });
const start = () => runtime.startSession({ taskId: null, topicId: null, profileId: "p", workspace, options: { model: "model-a", effort: "high" } });
const prepare = (id: string, resumeRef?: string) => runtime.prepareBinding({ sessionId: id, profileId: "p", workspace, options: {}, bindingId: "new", generation: 2, resumeRef });

describe("Claude model bindings", () => {
  it("rolls back a failed default-permission startup and immediately permits another handoff", async () => {
    const session = await start();
    const host = new HostService(store, runtime, profiles, { commonDir: dir });
    vi.spyOn(runtime, "choices").mockImplementation(async profileId => ({ profileId, models: [], permissions: [], defaultPermission: "default", source: "cli" }));
    await host.sessions.setPendingHandoff(session.id, { profileId: "p2" });
    let fail!: (error: Error) => void;
    sdk.readyGate = new Promise<void>((_resolve, reject) => { fail = reject; });
    const sending = host.sessions.sendMessage(session.id, "first transfer");
    const rejected = expect(sending).rejects.toThrow("startup failed");
    await vi.waitFor(() => expect(sdk.queries).toHaveLength(1));
    fail(new Error("startup failed"));
    await rejected;
    expect(store.getSession(session.id)).toMatchObject({ profileId: "p", status: "idle", pendingHandoff: { profileId: "p2" } });
    expect(store.findItems(session.id, "turn", { state: "running" })).toHaveLength(0);
    expect(store.findItems(session.id, "handoff").at(-1)).toMatchObject({ phase: "failed" });
    sdk.readyGate = undefined;
    await host.sessions.sendMessage(session.id, "retry transfer");
    expect(store.getSession(session.id)).toMatchObject({ profileId: "p2", pendingHandoff: null });
    expect(store.findItems(session.id, "handoff").at(-1)).toMatchObject({ phase: "accepted" });
    expect(sdk.queries[1].prompts).toHaveLength(1);
  });

  it("uses supportedCommands when the SDK has no initializationResult", async () => {
    const session = await start();
    // Customize only the next query, before the process starts waiting for initialization.
    const queryModule = await import("@anthropic-ai/claude-agent-sdk");
    const originalQuery = queryModule.query;
    let ready!: () => void;
    const gate = new Promise<void>(resolve => { ready = resolve; });
    const spy = vi.spyOn(queryModule, "query").mockImplementation(input => {
      const q = originalQuery(input) as any;
      delete q.initializationResult;
      q.supportedCommands = vi.fn(async () => { await gate; return []; });
      return q;
    });
    try {
      let settled = false;
      const sending = runtime.sendMessage(session.id, "handoff", [], { awaitHandoffAck: true }).then(() => { settled = true; });
      await vi.waitFor(() => expect(sdk.queries[0]?.supportedCommands).toHaveBeenCalled());
      expect(settled).toBe(false);
      ready();
      await sending;
      expect(sdk.queries[0].prompts).toHaveLength(1);
    } finally { ready(); spy.mockRestore(); }
  });

  it("identifies missing attachment failures before the SDK receives the handoff", async () => {
    const s = await start();
    await expect(runtime.sendMessage(s.id, "retry me", [{ id: "missing", path: join(dir, "missing.png"), mime: "image/png", name: "missing.png", size: 1, createdAt: new Date().toISOString() }], { handoffContext: "history" })).rejects.toMatchObject({ handoffNotSubmitted: true });
    expect(sdk.queries).toHaveLength(0);
  });
  it("waits for Claude readiness before confirming a handoff prompt", async () => {
    const session = await start();
    expect(session.options.permission ?? "default").toBe("default");
    let ready!: () => void;
    sdk.readyGate = new Promise<void>((resolve) => { ready = resolve; });
    let settled = false;
    const sending = runtime.sendMessage(session.id, "original", [], { handoffContext: "history", awaitHandoffAck: true }).then(() => { settled = true; });
    await vi.waitFor(() => expect(sdk.queries).toHaveLength(1));
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(store.findItems(session.id, "turn", { state: "running" })).toHaveLength(0);
    ready();
    await sending;
    expect(sdk.queries[0].prompts[0].message.content).toBe("history\n\noriginal");
  });

  it("marks a failed Claude readiness handshake as not submitted", async () => {
    const session = await start();
    let fail!: (error: Error) => void;
    sdk.readyGate = new Promise<void>((_resolve, reject) => { fail = reject; });
    const sending = runtime.sendMessage(session.id, "original", [], { handoffContext: "history", awaitHandoffAck: true });
    await vi.waitFor(() => expect(sdk.queries).toHaveLength(1));
    fail(new Error("startup failed"));
    await expect(sending).rejects.toMatchObject({ handoffNotSubmitted: true, message: "startup failed" });
    expect(sdk.queries[0]?.prompts).toHaveLength(0);
    expect(sdk.queries[0]?.stopped).toBe(true);
    expect(store.findItems(session.id, "turn", { state: "running" })).toHaveLength(0);
    expect(store.getSession(session.id)?.status).toBe("idle");
    sdk.readyGate = undefined;
    await runtime.sendMessage(session.id, "retry", [], { handoffContext: "history", awaitHandoffAck: true });
    expect(sdk.queries).toHaveLength(2);
    expect(sdk.queries[1].prompts[0].message.content).toBe("history\n\nretry");
  });

  it("rejects a handoff when the process exits before initialization settles", async () => {
    const session = await start();
    sdk.readyGate = new Promise<void>(() => {});
    const sending = runtime.sendMessage(session.id, "original", [], { awaitHandoffAck: true });
    const rejected = expect(sending).rejects.toMatchObject({ handoffNotSubmitted: true });
    await vi.waitFor(() => expect(sdk.queries).toHaveLength(1));
    sdk.queries[0].close();
    await rejected;
    expect(store.findItems(session.id, "turn", { state: "running" })).toHaveLength(0);
    expect(sdk.queries[0].prompts).toHaveLength(0);
  });

  it("resends the handoff context on the wire without changing stored user text", async () => {
    const session = await start();
    store.appendItem({ id: "retry-user", sessionId: session.id, type: "user", text: "clean text", delivery: "unsent", createdAt: new Date().toISOString() });
    await runtime.resend(session.id, "retry-user", [], { handoffContext: "fork history", awaitHandoffAck: true });
    await vi.waitFor(() => expect(sdk.queries[0]?.prompts).toHaveLength(1));
    expect(sdk.queries[0].prompts[0].message.content).toBe("fork history\n\nclean text");
    expect(store.getItem("retry-user")).toMatchObject({ text: "clean text" });
  });

  it("sends to the SDK after archive, detach and restore", async () => {
    const s = await start();
    await runtime.archive(s.id);
    await runtime.detachSession(s.id);
    const restored = await runtime.unarchive(s.id);
    await runtime.takeBack(restored);
    await runtime.sendMessage(s.id, "restored");
    await vi.waitFor(() => expect(sdk.queries[0]?.prompts).toHaveLength(1));
    expect(sdk.queries[0].prompts[0].message.content).toBe("restored");
  });
  it("puts handoff only on the wire, reuses the user item and stores the actual turn snapshot", async () => {
    const s = await start();
    store.updateSession(s.id, { generation: 1, activeBindingId: "a" });
    store.appendItem({ id: "clean-user", sessionId: s.id, type: "user", text: "original", createdAt: new Date().toISOString() });
    await runtime.sendMessage(s.id, "original", [], { handoffContext: "PRIVATE", userItemId: "clean-user", guard: { generation: 1, bindingId: "a" } });
    await vi.waitFor(() => expect(sdk.queries[0].prompts).toHaveLength(1));
    expect(sdk.queries[0].prompts[0].message.content).toBe("PRIVATE\n\noriginal");
    expect(store.listItems(s.id).filter(i => i.type === "user")).toEqual([expect.objectContaining({ id: "clean-user", text: "original" })]);
    expect(store.listItems(s.id).find(i => i.type === "turn")).toMatchObject({ bindingId: "a", profileId: "p", runtime: "claude", model: "model-a", effort: "high" });
  });
  it("checks transcript presence without creating a session and preserves the native file on detach", async () => {
    const s = await start();
    await expect(prepare(s.id, "missing")).rejects.toBeInstanceOf(BindingResumeUnavailableError);
    mkdirSync(join(dir, "projects", "sample"), { recursive: true });
    const path = join(dir, "projects", "sample", `${s.runtimeRef}.jsonl`);
    writeFileSync(path, "{}\n");
    expect(await prepare(s.id, s.runtimeRef!)).toMatchObject({ runtimeRef: s.runtimeRef, resumed: true, namespaceFingerprint: expect.stringContaining(dir) });
    expect(await prepare(s.id)).toMatchObject({ runtimeRef: expect.any(String), resumed: false });
    expect(store.listSessions()).toHaveLength(1);
    await runtime.sendMessage(s.id, "go");
    await runtime.detachSession(s.id);
    expect(sdk.queries[0].stopped).toBe(true);
    expect(existsSync(path)).toBe(true);
  });
  it("does not write errors or restart wake when an old process exits after handoff", async () => {
    const s = await start();
    store.updateSession(s.id, { generation: 1, activeBindingId: "a" });
    await runtime.sendMessage(s.id, "old", [], { guard: { generation: 1, bindingId: "a" } });
    store.updateSession(s.id, { runtime: "codex", generation: 2, activeBindingId: "b", status: "running" });
    const before = store.listItems(s.id);
    sdk.queries[0].close();
    await new Promise(r => setTimeout(r, 20));
    expect(store.getSession(s.id)?.status).toBe("running");
    expect(store.listItems(s.id)).toEqual(before);
  });
  it("keeps the applied model in the next turn when setModel fails", async () => {
    const s = await start();
    await runtime.sendMessage(s.id, "first");
    const q = sdk.queries[0];
    q.emit({ type: "result", subtype: "success", result: "done", usage: {} });
    await vi.waitFor(() => expect(store.getSession(s.id)?.status).toBe("idle"));
    q.setModel.mockRejectedValue(new Error("model unavailable"));
    await runtime.setOptions(s.id, { model: "model-b", effort: "low" });
    await runtime.sendMessage(s.id, "next");
    expect(store.listItems(s.id).filter(i => i.type === "turn").at(-1)).toMatchObject({ model: "model-a", effort: "high" });
  });
  it("supports prepare then detach then activation on the same runtime", async () => {
    const s = await start();
    await runtime.sendMessage(s.id, "old");
    const next = await prepare(s.id);
    await runtime.detachSession(s.id);
    store.updateSession(s.id, { generation: 2, activeBindingId: "new", runtimeRef: next.runtimeRef, status: "idle" });
    await runtime.sendMessage(s.id, "new", [], { guard: { generation: 2, bindingId: "new" } });
    await vi.waitFor(() => expect(sdk.queries[1].prompts).toHaveLength(1));
    expect(sdk.queries[1].prompts[0].session_id).toBe(next.runtimeRef);
  });

  it("does not let a pending wake start a process after the session changes generation", async () => {
    vi.useFakeTimers();
    const s = await start();
    store.updateSession(s.id, { generation: 1, activeBindingId: "old", wake: { loop: { at: new Date(Date.now() + 1000).toISOString(), reason: "", prompt: "wake" } } });
    await runtime.setWakeChoice(s.id, { autoContinue: true });
    // arm is normally called by the persisted loop's result; recover it as after a Host restart.
    await runtime.closeAll();
    runtime = new ClaudeRuntime({ store, profiles, providers: { test: {} }, credentials: { read: () => "key" }, claudeHome: dir, baseEnv: {} });
    store.updateSession(s.id, { generation: 2, activeBindingId: "new", runtime: "codex", status: "running" });
    const before = store.listItems(s.id);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sdk.queries).toHaveLength(0);
    expect(store.getSession(s.id)?.status).toBe("running");
    expect(store.listItems(s.id)).toEqual(before);
  });

  it("rebuilds MCP tools for the active generation and rejects old in-process tools", async () => {
    await runtime.closeAll();
    const ran: number[] = [];
    runtime = new ClaudeRuntime({ store, profiles, providers: { test: {} }, credentials: { read: () => "key" }, claudeHome: dir, baseEnv: {}, mcpTools: id => {
      const generation = store.getSession(id)?.generation ?? 0;
      return [{ name: "generation", title: "generation", description: "generation", inputSchema: {}, readOnly: true, autoApprove: true, run: async () => { ran.push(generation); return { content: [] }; } } as AmoTool];
    } });
    const s = await start();
    store.updateSession(s.id, { generation: 1, activeBindingId: "old" });
    await runtime.sendMessage(s.id, "old");
    const oldTool = sdk.queries[0].options.mcpServers.amo.tools[0];
    await oldTool.run({}, {});
    const next = await prepare(s.id);
    await runtime.detachSession(s.id);
    store.updateSession(s.id, { generation: 2, activeBindingId: "new", runtimeRef: next.runtimeRef, status: "idle" });
    await runtime.sendMessage(s.id, "new");
    await expect(oldTool.run({}, {})).rejects.toThrow(/Stale/);
    await sdk.queries[1].options.mcpServers.amo.tools[0].run({}, {});
    expect(ran).toEqual([1, 2]);
  });

  it("records only successfully applied option fields when the permission update fails", async () => {
    const s = await start();
    await runtime.sendMessage(s.id, "first");
    const q = sdk.queries[0];
    q.emit({ type: "result", subtype: "success", result: "done", usage: {} });
    await vi.waitFor(() => expect(store.getSession(s.id)?.status).toBe("idle"));
    q.setPermissionMode.mockRejectedValue(new Error("permission update failed"));
    await runtime.setOptions(s.id, { model: "model-b", effort: "low" });
    await runtime.sendMessage(s.id, "next");
    expect(store.listItems(s.id).filter(i => i.type === "turn").at(-1)).toMatchObject({ model: "model-b", effort: "high" });
  });

});
