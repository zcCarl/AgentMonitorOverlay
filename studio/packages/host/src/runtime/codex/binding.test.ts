import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelProfile, Workspace } from "@amo-studio/protocol";
import { Store } from "../../store/store.js";
import { BindingResumeUnavailableError } from "../runtime.js";
import { CodexRuntime } from "./codex-runtime.js";
import { FakeServers } from "./fake-servers.test-support.js";
import { McpIdentities, MCP_SESSION_HEADER } from "../../mcp/identity.js";
import { RpcError } from "./rpc-client.js";

const profiles: ModelProfile[] = [{ id: "p", label: "Codex", runtime: "codex", provider: "provider", model: "model-a" }];
let identities: McpIdentities;
let store: Store, servers: FakeServers, runtime: CodexRuntime, workspace: Workspace;
beforeEach(() => {
  store = new Store(":memory:");
  workspace = store.addWorkspace({ path: "C:/sandbox/binding", name: "binding" });
  servers = new FakeServers(profiles);
  identities = new McpIdentities(store);
  runtime = new CodexRuntime({ store, servers, profiles, identities });
});
afterEach(async () => { vi.restoreAllMocks(); await servers.close(); store.close(); });
const start = () => runtime.startSession({ taskId: null, topicId: null, profileId: "p", workspace });
const prepare = (id: string, resumeRef?: string) => runtime.prepareBinding({ sessionId: id, profileId: "p", workspace, options: { model: "model-b", effort: "high" }, bindingId: "binding-new", generation: 2, resumeRef });
const settled = async (id: string) => vi.waitFor(() => expect(store.listItems(id).some(i => i.type === "turn" && i.state === "completed")).toBe(true));

describe("Codex model bindings", () => {
  it("identifies local handoff setup failures before submitting a turn", async () => {
    const s = await start();
    const unavailable = vi.spyOn(servers, "ensure").mockRejectedValueOnce(new Error("server unavailable"));
    await expect(runtime.sendMessage(s.id, "retry me", [], { handoffContext: "history" })).rejects.toMatchObject({ handoffNotSubmitted: true });
    expect(servers.fakes.get("p")!.calls.filter(c => c.method === "turn/start")).toHaveLength(0);
    unavailable.mockRestore();
  });
  it("sends a real turn after archive, detach and restore", async () => {
    const s = await start();
    await runtime.archive(s.id);
    await runtime.detachSession(s.id);
    await runtime.unarchive(s.id);
    await runtime.sendMessage(s.id, "restored");
    await settled(s.id);
    expect(store.listItems(s.id).filter(i => i.type === "user")).toEqual([expect.objectContaining({ text: "restored" })]);
  });
  it("keeps original user text across repeated echoes without clientId", async () => {
    const s = await start();
    store.updateSession(s.id, { activeBindingId: "binding-a", generation: 1 });
    const user = store.appendItem({ id: "clean-user", sessionId: s.id, type: "user", text: "original", createdAt: new Date().toISOString() });
    await runtime.sendMessage(s.id, "original", [], { handoffContext: "PRIVATE HANDOFF", userItemId: user.id, guard: { generation: 1, bindingId: "binding-a" } });
    await settled(s.id);
    const fake = servers.fakes.get("p")!;
    const sent = fake.calls.find(c => c.method === "turn/start")!.params as { input: unknown };
    expect(sent.input).toEqual([{ type: "text", text: "PRIVATE HANDOFF\n\noriginal", text_elements: [] }]);
    const t = fake.threads.get(s.runtimeRef!)!.turns[0]!;
    const echo = t.items.find((i: any) => i.type === "userMessage")!;
    const handle = servers.handles.get("p")!;
    handle.client.emit("notification", { method: "item/completed", params: { threadId: s.runtimeRef!, turnId: t.id, item: echo } } as never);
    handle.client.emit("notification", { method: "item/completed", params: { threadId: s.runtimeRef!, turnId: t.id, item: { ...echo, clientId: null } } } as never);
    expect(store.listItems(s.id).filter(i => i.type === "user")).toEqual([expect.objectContaining({ id: user.id, text: "original" })]);
    expect(store.listItems(s.id).find(i => i.type === "turn")).toMatchObject({ bindingId: "binding-a", profileId: "p", runtime: "codex", model: "model-a" });
  });
  it("creates a clean user row for handoff without a pre-persisted item", async () => {
    const s = await start();
    await runtime.sendMessage(s.id, "original", [], { handoffContext: "PRIVATE" });
    await settled(s.id);
    expect(store.listItems(s.id).filter(i => i.type === "user")).toEqual([expect.objectContaining({ text: "original" })]);
  });
  it("prepares a native thread without creating a logical session", async () => {
    const s = await start();
    expect(await prepare(s.id)).toMatchObject({ resumed: false, runtimeRef: expect.any(String), namespaceFingerprint: expect.stringContaining("p") });
    expect(store.listSessions()).toHaveLength(1);
    expect(store.getSession(s.id)?.runtimeRef).toBe(s.runtimeRef);
    expect(servers.fakes.get("p")!.calls.filter(c => c.method === "thread/start").at(-1)?.params).toMatchObject({ cwd: workspace.path, model: "model-b" });
  });
  it("starts a fresh Codex thread when the expected account fingerprint changed", async () => {
    const s = await start();
    const fingerprint = await runtime.namespaceFingerprint("p");
    const prepared = await runtime.prepareBinding({ sessionId: s.id, profileId: "p", workspace, options: { model: "model-b", effort: "high" }, bindingId: "binding-new", generation: 2, resumeRef: s.runtimeRef, expectedNamespaceFingerprint: "old-account" });
    expect(prepared).toMatchObject({ resumed: false, namespaceFingerprint: fingerprint });
    expect(prepared.runtimeRef).not.toBe(s.runtimeRef);
    expect(servers.fakes.get("p")!.calls.map((call) => call.method)).toContain("thread/start");
  });

  it("distinguishes missing records from network/auth/quota failures", async () => {
    const s = await start();
    const client = servers.handles.get("p")!.client;
    for (const message of ["thread missing was not found", "no rollout found for thread id missing", "thread is archived and cannot be resumed", "corrupt rollout for thread missing"]) {
      const spy = vi.spyOn(client, "request").mockRejectedValue(new RpcError("thread/resume", -32600, message));
      await expect(prepare(s.id, "missing")).rejects.toBeInstanceOf(BindingResumeUnavailableError);
      spy.mockRestore();
    }
    for (const error of [new Error("connection closed"), new RpcError("thread/resume", -32603, "401 Unauthorized"), new RpcError("thread/resume", -32603, "quota exceeded")]) {
      const spy = vi.spyOn(client, "request").mockRejectedValue(error);
      await expect(prepare(s.id, "missing")).rejects.toBe(error);
      spy.mockRestore();
    }
  });
  it("detaches one session while preserving the shared server and native thread", async () => {
    const a = await start(), b = await start();
    const client = servers.handles.get("p")!.client;
    await runtime.detachSession(a.id);
    client.emit("notification", { method: "turn/started", params: { threadId: a.runtimeRef!, turn: { id: "late-turn", startedAt: null } } } as never);
    expect(store.listItems(a.id)).toHaveLength(0);
    expect(client.isOpen).toBe(true);
    expect(servers.fakes.get("p")!.threads.has(a.runtimeRef!)).toBe(true);
    await runtime.sendMessage(b.id, "still works");
    await settled(b.id);
  });
  it("rejects late notifications after a generation change", async () => {
    const s = await start();
    store.updateSession(s.id, { activeBindingId: "a", generation: 1 });
    await runtime.sendMessage(s.id, "first", [], { guard: { generation: 1, bindingId: "a" } });
    await settled(s.id);
    store.updateSession(s.id, { activeBindingId: "b", generation: 2 });
    const before = store.listItems(s.id);
    servers.handles.get("p")!.client.emit("notification", { method: "turn/started", params: { threadId: s.runtimeRef!, turn: { id: "late", startedAt: null } } } as never);
    expect(store.listItems(s.id)).toEqual(before);
    expect(store.getSession(s.id)?.status).toBe("idle");
  });
  it("stages preparation until activation, including detach and credential rotation on the same runtime", async () => {
    const s = await start();
    const oldToken = identities.tokenFor(s.id);
    const result = await prepare(s.id);
    expect(identities.sessionFor(oldToken)).toBe(s.id);
    await runtime.detachSession(s.id);
    identities.rotateForSession(s.id, 2);
    store.updateSession(s.id, { runtimeRef: result.runtimeRef, generation: 2, activeBindingId: "binding-new", options: { model: "model-b", effort: "high" } });
    await runtime.sendMessage(s.id, "go", [], { handoffContext: "history", guard: { generation: 2, bindingId: "binding-new" } });
    await settled(s.id);
    const params = servers.fakes.get("p")!.calls.filter(c => c.method === "thread/start").at(-1)!.params as { config: Record<string, any> };
    expect(identities.sessionFor(params.config["mcp_servers.amo.http_headers"][MCP_SESSION_HEADER])).toBe(s.id);
    expect(store.listItems(s.id).find(i => i.type === "turn")).toMatchObject({ bindingId: "binding-new", model: "model-b", effort: "high" });
  });

  it("does not continue unread input when detach races the automatic next turn", async () => {
    const s = await start();
    store.updateSession(s.id, { generation: 1, activeBindingId: "old" });
    await runtime.sendMessage(s.id, "[[busy: 10000]]");
    await vi.waitFor(() => expect(store.getSession(s.id)?.status).toBe("running"));
    await runtime.sendMessage(s.id, "queued");
    const handle = servers.handles.get("p")!;
    let release!: () => void;
    const wait = new Promise<void>(r => { release = r; });
    const ensure = vi.spyOn(servers, "ensure").mockImplementation(async () => { await wait; return handle; });
    const turn = servers.fakes.get("p")!.threads.get(s.runtimeRef!)!.activeTurn!;
    handle.client.emit("notification", { method: "turn/completed", params: { threadId: s.runtimeRef!, turn: { ...turn, status: "completed" } } } as never);
    await runtime.detachSession(s.id);
    store.updateSession(s.id, { generation: 2, activeBindingId: "new", status: "idle" });
    const before = store.listItems(s.id);
    release();
    await new Promise(r => setTimeout(r, 30));
    expect(servers.fakes.get("p")!.calls.filter(c => c.method === "turn/start")).toHaveLength(1);
    expect(store.listItems(s.id)).toEqual(before);
    ensure.mockRestore();
  });

});
