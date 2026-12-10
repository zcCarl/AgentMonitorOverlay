import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelProfile, SessionRuntime } from "@amo-studio/protocol";
import { fakeAcpAgent, removeTempDir } from "@amo-studio/testkit";
import { Store, newId } from "../../store/store.js";
import { McpIdentities } from "../../mcp/identity.js";
import { StaticCredentialReader } from "../credentials.js";
import { BindingResumeUnavailableError, type PrepareBindingInput } from "../runtime.js";
import { AntigravityRuntime } from "../antigravity/antigravity-runtime.js";
import { AcpConnection, AcpError } from "./acp.js";
import { DshRuntime } from "./dsh-runtime.js";

describe.each(["dsh", "antigravity"] as const)("%s binding handoff", (kind) => {
  let store: Store;
  let folder: string;
  let runtime: DshRuntime | AntigravityRuntime;
  let workspace: ReturnType<Store["addWorkspace"]>;
  let profile: ModelProfile;
  let nextProfile: ModelProfile;
  let identities: McpIdentities;
  let input: PrepareBindingInput;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "amo-studio-test-binding-"));
    store = new Store(":memory:");
    workspace = store.addWorkspace({ path: folder, name: "binding" });
    profile = { id: `${kind}-profile`, runtime: kind, provider: kind === "dsh" ? "deepseek-official" : "antigravity", label: kind, credentialId: "test", model: null };
    nextProfile = { ...profile, id: `${kind}-profile-two`, credentialId: "test-two", label: `${kind} two` };
    identities = new McpIdentities(store);
    runtime = kind === "dsh"
      ? new DshRuntime({ store, profiles: [profile, nextProfile], dir: join(folder, "dsh"), agent: fakeAcpAgent(), credentials: new StaticCredentialReader({ test: "fixture", "test-two": "fixture-two" }), env: {}, identities, mcp: () => ({ url: "https://mcp.example.test/", token: "host-token" }) })
      : new AntigravityRuntime({ store, profiles: [profile, nextProfile], identities, mcp: () => ({ url: "https://mcp.example.test/", token: "host-token" }), spawnSpec: async (_account, cwd) => ({ command: process.execPath, args: [fileURLToPath(new URL("../antigravity/fake-agy.mjs", import.meta.url))], cwd, env: {} }) });
    input = { sessionId: "existing-studio-session", profileId: profile.id, workspace, options: {}, generation: 1, bindingId: "binding-one" };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await runtime.closeAll();
    store.close();
    removeTempDir(folder);
  });

  const start = () => runtime.startSession({ taskId: null, topicId: null, workspace, profileId: profile.id });

  it("prepares and resumes native references without creating or changing Studio sessions", async () => {
    const fresh = await runtime.prepareBinding(input);
    expect(fresh).toMatchObject({ resumed: false, runtimeRef: expect.any(String), namespaceFingerprint: expect.stringContaining(profile.id) });
    expect(store.listSessions()).toEqual([]);
    expect(await runtime.prepareBinding({ ...input, resumeRef: fresh.runtimeRef })).toMatchObject({ resumed: true, runtimeRef: fresh.runtimeRef });
    const fingerprint = await runtime.namespaceFingerprint(profile.id);
    const isolated = await runtime.prepareBinding({ ...input, resumeRef: fresh.runtimeRef, expectedNamespaceFingerprint: "different-namespace" });
    expect(isolated).toMatchObject({ resumed: false, namespaceFingerprint: fingerprint });
    expect(isolated.runtimeRef).not.toBe(fresh.runtimeRef);
    expect(store.listSessions()).toEqual([]);
  });

  it("stages a same-runtime profile switch without reading the identity until after detach and rotation", async () => {
    const session = await start();
    const before = store.getSession(session.id)!;
    const tokenFor = vi.spyOn(identities, "tokenFor");
    const prepared = await runtime.prepareBinding({ ...input, sessionId: session.id, profileId: nextProfile.id, resumeRef: null });
    expect(tokenFor).not.toHaveBeenCalled();
    expect(store.getSession(session.id)).toEqual(before);

    await runtime.detachSession(session.id);
    const rotated = identities.rotateForSession(session.id, 2);
    store.updateSession(session.id, { profileId: nextProfile.id, runtimeRef: prepared.runtimeRef, generation: 2, activeBindingId: "binding-two", status: "idle" });
    const user = store.appendItem({ id: newId("i"), sessionId: session.id, createdAt: new Date().toISOString(), type: "user", text: "original", delivery: "held" });
    const request = AcpConnection.prototype.request;
    let resumedServers: unknown;
    let resumedRef: string | undefined;
    vi.spyOn(AcpConnection.prototype, "request").mockImplementation(function (this: AcpConnection, method, params, timeout) {
      if (method === "session/resume") {
        resumedServers = (params as { mcpServers?: unknown }).mcpServers;
        resumedRef = (params as { sessionId?: string }).sessionId;
      }
      return request.call(this, method, params, timeout);
    });
    await runtime.sendMessage(session.id, "original", [], { userItemId: user.id, handoffContext: "handoff context", guard: { generation: 2, bindingId: "binding-two" } });
    await vi.waitFor(() => expect(store.getSession(session.id)?.status).toBe("idle"));

    expect(tokenFor).toHaveBeenCalledWith(session.id);
    expect(JSON.stringify(resumedServers)).toContain(rotated);
    expect(resumedRef).toBe(prepared.runtimeRef);
    expect(store.listItems(session.id).filter((item) => item.type === "user")).toMatchObject([{ id: user.id, text: "original" }]);
    expect(store.listItems(session.id).find((item) => item.type === "turn")).toMatchObject({ profileId: nextProfile.id, bindingId: "binding-two" });
  });

  it.each(["Session not found", "Session expired", "Session record is corrupt"])("classifies explicit native resume failure: %s", async (message) => {
    const request = AcpConnection.prototype.request;
    vi.spyOn(AcpConnection.prototype, "request").mockImplementation(function (this: AcpConnection, method, params, timeout) {
      return method === "session/resume" ? Promise.reject(new AcpError(message, -32000)) : request.call(this, method, params, timeout);
    });
    await expect(runtime.prepareBinding({ ...input, resumeRef: "old" })).rejects.toBeInstanceOf(BindingResumeUnavailableError);
  });

  it.each(["authentication required", "Network connection lost", "Quota exceeded", "authentication session expired"])("preserves operational resume errors: %s", async (message) => {
    const failure = new AcpError(message, -32000);
    const request = AcpConnection.prototype.request;
    vi.spyOn(AcpConnection.prototype, "request").mockImplementation(function (this: AcpConnection, method, params, timeout) {
      return method === "session/resume" ? Promise.reject(failure) : request.call(this, method, params, timeout);
    });
    await expect(runtime.prepareBinding({ ...input, resumeRef: "old" })).rejects.toBe(failure);
  });

  it("rejects outgoing messages from a stale generation or binding", async () => {
    const session = await start();
    store.updateSession(session.id, { generation: 2, activeBindingId: "binding-two" });
    await expect(runtime.sendMessage(session.id, "stale", [], { guard: { generation: 1, bindingId: "binding-one" } })).rejects.toMatchObject({ code: "conflict" });
    expect(store.listItems(session.id).filter((item) => item.type === "user")).toHaveLength(0);
  });

  it("sends wire-only handoff context, reuses the user item and persists effective turn metadata", async () => {
    const session = await start();
    store.updateSession(session.id, { generation: 1, activeBindingId: "binding-one" });
    await runtime.detachSession(session.id);
    const user = store.appendItem({ id: newId("i"), sessionId: session.id, createdAt: new Date().toISOString(), type: "user", text: "original", delivery: "held" });
    await runtime.sendMessage(session.id, "original", [], { userItemId: user.id, handoffContext: "handoff context", guard: { generation: 1, bindingId: "binding-one" } });
    await vi.waitFor(() => expect(store.getSession(session.id)?.status).toBe("idle"));
    const items = store.listItems(session.id);
    expect(items.filter((i) => i.type === "user")).toMatchObject([{ id: user.id, text: "original" }]);
    expect(items.find((i) => i.type === "agent")?.markdown).toContain("handoff context\n\noriginal");
    expect(items.find((i) => i.type === "turn")).toMatchObject({ bindingId: "binding-one", profileId: profile.id, runtime: kind as SessionRuntime,
      model: kind === "dsh" ? "deepseek-official/deepseek-v4-flash" : "gemini", effort: kind === "dsh" ? "high" : "low", state: "completed" });
  });

  it("waits for the first valid provider update before confirming a handoff prompt", async () => {
    const session = await start();
    await runtime.detachSession(session.id);
    let connection: AcpConnection | undefined;
    let complete: ((result: unknown) => void) | undefined;
    const request = AcpConnection.prototype.request;
    vi.spyOn(AcpConnection.prototype, "request").mockImplementation(function (this: AcpConnection, method, params, timeout) {
      if (method === "session/prompt") { connection = this; return new Promise((resolve) => { complete = resolve; }); }
      return request.call(this, method, params, timeout);
    });
    let settled = false;
    const sending = runtime.sendMessage(session.id, "handoff", [], { handoffContext: "context", awaitHandoffAck: true }).then(() => { settled = true; });
    await vi.waitFor(() => expect(connection).toBeDefined());
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    connection!.emit("notification", "session/update", { sessionId: session.runtimeRef, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "accepted" } } });
    await sending;
    expect(settled).toBe(true);
    complete!({ stopReason: "end_turn" });
  });

  it("resends DSH handoff history on the wire and leaves the stored item text intact", async () => {
    if (kind !== "dsh") return;
    const session = await start();
    const user = store.appendItem({ id: newId("i"), sessionId: session.id, createdAt: new Date().toISOString(), type: "user", text: "clean text", delivery: "unsent" });
    let prompt: unknown;
    const request = AcpConnection.prototype.request;
    vi.spyOn(AcpConnection.prototype, "request").mockImplementation(function (this: AcpConnection, method, params, timeout) {
      if (method === "session/prompt") { prompt = params; return Promise.resolve({ stopReason: "end_turn" }) as never; }
      return request.call(this, method, params, timeout);
    });
    await runtime.resend(session.id, user.id, [], { handoffContext: "fork history", awaitHandoffAck: true });
    expect(prompt).toMatchObject({ prompt: [{ type: "text", text: "fork history\n\nclean text" }] });
    expect(store.getItem(user.id)).toMatchObject({ text: "clean text" });
  });

  it("marks DSH and Antigravity image preparation failures as not submitted", async () => {
    const session = await start();
    const attachment = { id: "missing", name: "missing.png", mime: "image/png", size: 1, path: join(folder, "missing.png"), createdAt: new Date().toISOString() };
    await expect(runtime.sendMessage(session.id, "handoff", [attachment], { handoffContext: "context", awaitHandoffAck: true })).rejects.toMatchObject({ handoffNotSubmitted: true });
  });

  it("kills a DSH process whose resume finishes after its binding was detached", async () => {
    if (kind !== "dsh") return;
    const session = await start();
    store.updateSession(session.id, { generation: 1, activeBindingId: "binding-one" });
    await runtime.detachSession(session.id);
    let connection: AcpConnection | undefined;
    let killed = false;
    let resume!: (result: unknown) => void;
    const request = AcpConnection.prototype.request;
    vi.spyOn(AcpConnection.prototype, "request").mockImplementation(function (this: AcpConnection, method, params, timeout) {
      if (method === "session/resume") { connection = this; const kill = this.kill.bind(this); vi.spyOn(this, "kill").mockImplementation(() => { killed = true; kill(); }); return new Promise((resolve) => { resume = resolve; }); }
      return request.call(this, method, params, timeout);
    });
    const pending = (runtime as unknown as { ensureLive(session: import("@amo-studio/protocol").Session): Promise<unknown> }).ensureLive(session);
    await vi.waitFor(() => expect(connection).toBeDefined());
    await runtime.detachSession(session.id);
    store.updateSession(session.id, { generation: 2, activeBindingId: "binding-two", runtime: "codex" });
    resume({ configOptions: [] });
    await expect(pending).rejects.toThrow("Stale DSH binding");
    expect(killed).toBe(true);
    expect((runtime as unknown as { live: Map<string, unknown> }).live.has(session.id)).toBe(false);
  });

  it("rejects stale DSH permission requests and autonomous turn endings", async () => {
    if (kind !== "dsh") return;
    const session = await start();
    store.updateSession(session.id, { generation: 1, activeBindingId: "binding-one" });
    const live = (runtime as unknown as { live: Map<string, { generation?: number; bindingId?: string; auto: unknown }> }).live.get(session.id)!;
    store.updateSession(session.id, { generation: 2, activeBindingId: "binding-two", runtime: "codex", status: "running" });
    const before = store.listItems(session.id);
    const reply = await (runtime as unknown as { onRequest(method: string, params: unknown): Promise<unknown> }).onRequest("session/request_permission", { sessionId: session.runtimeRef, toolCall: { toolCallId: "old" }, options: [{ optionId: "allow", kind: "allow_once" }] });
    expect(reply).toEqual({ outcome: { outcome: "cancelled" } });
    live.auto = { timer: null };
    const setStatus = vi.spyOn(runtime as unknown as { setStatus: (...args: unknown[]) => void }, "setStatus");
    (runtime as unknown as { endAuto(id: string, live: unknown, reason: string): void }).endAuto(session.id, live, "end_turn");
    expect(setStatus).not.toHaveBeenCalled();
    expect(store.listItems(session.id)).toEqual(before);
  });

  it("clears inflight when applying options fails before an acknowledged prompt is submitted", async () => {
    if (kind !== "dsh") return;
    const session = await start();
    const applyOptions = vi.spyOn(runtime as unknown as { applyOptions(sessionId: string, live: unknown): Promise<void> }, "applyOptions").mockRejectedValueOnce(new Error("options failed"));
    await expect(runtime.sendMessage(session.id, "handoff", [], { handoffContext: "context", awaitHandoffAck: true })).rejects.toMatchObject({ handoffNotSubmitted: true });
    const live = (runtime as unknown as { live: Map<string, { inflight: boolean }> }).live.get(session.id);
    expect(applyOptions).toHaveBeenCalled();
    expect(live?.inflight).toBe(false);
  });

  it.each(["detach", "closing"] as const)("rejects handoff waiters when the DSH process exits through %s", async (exit) => {
    if (kind !== "dsh") return;
    const session = await start();
    let connection: AcpConnection | undefined;
    let complete: ((result: unknown) => void) | undefined;
    const request = AcpConnection.prototype.request;
    vi.spyOn(AcpConnection.prototype, "request").mockImplementation(function (this: AcpConnection, method, params, timeout) {
      if (method === "session/prompt") { connection = this; return new Promise((resolve) => { complete = resolve; }); }
      return request.call(this, method, params, timeout);
    });
    await runtime.sendMessage(session.id, "first");
    const waiting = runtime.sendMessage(session.id, "handoff", [], { handoffContext: "context", awaitHandoffAck: true });
    await vi.waitFor(() => expect((runtime as unknown as { live: Map<string, { turnEndedWaiters?: unknown[] }> }).live.get(session.id)?.turnEndedWaiters).toHaveLength(1));
    const exited = exit === "detach" ? runtime.detachSession(session.id) : runtime.closeAll();
    await expect(Promise.race([waiting.then(() => "resolved", (error) => error), new Promise((resolve) => setTimeout(() => resolve("pending"), 100))])).resolves.toMatchObject({ handoffNotSubmitted: true });
    complete?.({ stopReason: "cancelled" });
    await exited;
    await expect(waiting).rejects.toMatchObject({ handoffNotSubmitted: true });
    expect(connection).toBeDefined();
  });

  it("drops late updates and prompt completions after a generation changes, then detaches without overwriting the successor", async () => {
    const session = await start();
    store.updateSession(session.id, { generation: 1, activeBindingId: "binding-one" });
    await runtime.detachSession(session.id);
    let connection: AcpConnection | undefined;
    let complete: ((result: unknown) => void) | undefined;
    const request = AcpConnection.prototype.request;
    vi.spyOn(AcpConnection.prototype, "request").mockImplementation(function (this: AcpConnection, method, params, timeout) {
      if (method === "session/prompt") { connection = this; return new Promise((resolve) => { complete = resolve; }); }
      return request.call(this, method, params, timeout);
    });
    await runtime.sendMessage(session.id, "old turn");
    await runtime.sendMessage(session.id, "queued old turn");
    store.updateSession(session.id, { generation: 2, activeBindingId: "binding-two", status: "idle" });
    const before = store.listItems(session.id);
    connection!.emit("notification", "session/update", { sessionId: session.runtimeRef, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late write" } } });
    complete!({ stopReason: "end_turn" });
    await new Promise((resolve) => setImmediate(resolve));
    await runtime.detachSession(session.id);
    expect(connection!.alive).toBe(false);
    expect(store.listItems(session.id)).toEqual(before);
    expect(store.getSession(session.id)).toMatchObject({ status: "idle", generation: 2, activeBindingId: "binding-two", runtimeRef: session.runtimeRef });
  });
});
