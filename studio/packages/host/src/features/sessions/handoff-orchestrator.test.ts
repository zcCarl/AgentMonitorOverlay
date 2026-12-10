import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import type { Attachment, ModelProfile, ProfileChoices, Session } from "@amo-studio/protocol";
import { HostService } from "../../service.js";
import { Store, newId, type SessionItemInput } from "../../store/store.js";
import { BindingResumeUnavailableError, type PrepareBindingInput, type SessionRuntimeApi, type SendOptions } from "../../runtime/runtime.js";
import { McpIdentities } from "../../mcp/identity.js";
import { forkContextKey } from "./fork.js";

const profiles: ModelProfile[] = [
  { id: "a", label: "A", runtime: "codex", provider: "a", model: null },
  { id: "b", label: "B", runtime: "claude", provider: "b", model: null },
  { id: "c", label: "C", runtime: "antigravity", provider: "c", model: null },
  { id: "a2", label: "A2", runtime: "codex", provider: "a2", model: null },
];
let root: string, store: Store, host: HostService, session: Session, identities: McpIdentities;
let runtime: ReturnType<typeof mockRuntime>;
const sends: Array<{ id: string; text: string; options: SendOptions; images: readonly Attachment[] }> = [];

function add(body: Record<string, unknown>, sessionId = session.id) {
  return store.appendItem({ ...body, id: newId("i"), sessionId, createdAt: new Date().toISOString() } as SessionItemInput);
}
function mockRuntime() {
  const events = new EventEmitter();
  const sendMessage = vi.fn(async (id: string, text: string, images: readonly Attachment[] = [], options: SendOptions = {}) => {
    sends.push({ id, text, options, images });
    if (options.userItemId) {
      const item = store.getItem(options.userItemId)!;
      if (item.type === "user") store.replaceItem({ ...item, delivery: undefined });
    } else add({ type: "user", text }, id);
    return { mode: "start" as const };
  });
  return {
    on: events.on.bind(events),
    sendMessage,
    prepareBinding: vi.fn(async (input: PrepareBindingInput) => ({ runtimeRef: input.resumeRef ?? `ref-${input.bindingId}`, resumed: !!input.resumeRef, contextWindow: 128000, nativeUsedTokens: 0 })),
    detachSession: vi.fn(async (_id: string) => {}),
    choices: vi.fn(async (id: string): Promise<ProfileChoices> => ({ profileId: id, models: [], permissions: [], defaultPermission: "", source: "cli" })),
    setOptions: vi.fn(async (id: string, options: Session["options"]) => store.updateSession(id, { options })),
    rename: vi.fn(async (id: string, title: string) => store.updateSession(id, { title })),
    startSession: vi.fn(async (input: Parameters<SessionRuntimeApi["startSession"]>[0]) => store.createSession({ taskId: input.taskId, topicId: input.topicId, parentId: null, kind: "main", runtime: profiles.find((p) => p.id === input.profileId)!.runtime, profileId: input.profileId, workspaceId: input.workspace.id, title: input.title ?? "child", status: "idle", writer: "workbench", runtimeRef: newId("ref"), options: input.options })),
    fork: vi.fn(async (_id: string) => session),
    archive: vi.fn(async (id: string) => store.archiveSubtree(id)),
    unarchive: vi.fn(async (id: string) => store.unarchiveSubtree(id)),
    resend: vi.fn(async (id: string, itemId: string, images: readonly Attachment[], options: SendOptions = {}) => {
      const item = store.getItem(itemId)!;
      return sendMessage(id, item.type === "user" ? item.text : "", images, { ...options, userItemId: itemId });
    }),
    interrupt: vi.fn(async () => {}), putAway: vi.fn(async () => {}), takeBack: vi.fn(async () => {}),
    runCommand: vi.fn(async (_id: string, _name: string, _args: string) => ({ mode: "done" as const })),
    respondApproval: vi.fn(async () => {}), answerQuestion: vi.fn(async () => {}),
    attachInfo: vi.fn(async () => ({ url: "", token: "", threadId: "" })),
    setWriter: vi.fn((id: string, writer: Session["writer"]) => store.updateSession(id, { writer })),
  } satisfies SessionRuntimeApi;
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-handoff-orchestrator-"));
  mkdirSync(join(root, "workspace"));
  store = new Store(join(root, "db.sqlite"));
  runtime = mockRuntime();
  host = new HostService(store, runtime, profiles, { commonDir: join(root, "common") });
  const workspace = store.addWorkspace({ name: "test", path: join(root, "workspace") });
  const task = store.createTask({ title: "交接", workspaceId: workspace.id });
  session = store.createSession({ taskId: task.id, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "a", workspaceId: workspace.id, title: "test", status: "idle", writer: "workbench", runtimeRef: "original-a" });
  identities = new McpIdentities(store);
  host.sessions.handoffEngine.useIdentities(identities);
  sends.length = 0;
});
afterEach(async () => {
  await Promise.resolve();
  vi.restoreAllMocks();
  store.close();
  removeTempDir(root);
});
const pending = (profileId = "b") => host.sessions.setPendingHandoff(session.id, { profileId });
const send = (text = "继续处理") => host.sessions.sendMessage(session.id, text);
const handoffs = () => store.findItems(session.id, "handoff");
async function roundTrip() {
  add({ type: "user", text: "original request" });
  add({ type: "agent", markdown: "original answer", streaming: false });
  await pending();
  await send("first transfer");
  add({ type: "agent", markdown: "new answer", streaming: false });
  await pending("a");
}

describe("handoff orchestration with real storage and lightweight runtimes", () => {
  it.each(["terminal", "command"])("serializes %s entry with an ongoing handoff", async kind => {
    await pending("a2");
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const started = new Promise<void>(r => { entered = r; });
    runtime.prepareBinding.mockImplementationOnce(async () => {
      entered(); await gate;
      return { runtimeRef: "prepared", resumed: false, contextWindow: 128000, nativeUsedTokens: 0 };
    });
    const sending = send();
    await started;
    const action = kind === "terminal" ? host.sessions.terminal(session.id, false) : host.cli.runCommand(session.id, { name: "compact" });
    await new Promise(r => setTimeout(r, 10));
    const enteredBeforeSwitch = runtime.attachInfo.mock.calls.length + runtime.runCommand.mock.calls.length;
    release();
    await Promise.all([sending, action]);
    expect(enteredBeforeSwitch).toBe(0);
    expect(store.getSession(session.id)!.profileId).toBe("a2");
  });
  it("resends the persisted handoff after a definitely unsubmitted failure and Host restart", async () => {
    add({ type: "user", text: "essential earlier request" });
    await pending();
    let first: SendOptions | undefined;
    runtime.sendMessage.mockImplementationOnce(async (_id, _text, _images, options) => {
      first = options;
      throw Object.assign(new Error("local preparation failed"), { handoffNotSubmitted: true });
    });
    await expect(send()).rejects.toThrow("local preparation failed");
    const user = store.findItems(session.id, "user").at(-1)!;
    const restarted = new HostService(store, runtime, profiles, { commonDir: join(root, "common") });
    await restarted.sessions.resend(session.id, user.id);
    expect(sends.at(-1)!.options).toMatchObject({ userItemId: user.id, handoffContext: first!.handoffContext, guard: first!.guard });
    expect(sends.at(-1)!.options.handoffContext).toContain("essential earlier request");
    expect(handoffs().at(-1)).toMatchObject({ phase: "accepted" });
    expect(store.findItems(session.id, "user")).toHaveLength(2);
  });

  it("does not silently replay an uncertain handoff through resend", async () => {
    await pending();
    runtime.sendMessage.mockRejectedValueOnce(new Error("lost acknowledgement"));
    await expect(send()).rejects.toThrow("lost acknowledgement");
    const user = store.findItems(session.id, "user").at(-1)!;
    await expect(host.sessions.resend(session.id, user.id)).rejects.toMatchObject({ code: "conflict" });
    expect(runtime.resend).not.toHaveBeenCalled();
    expect(runtime.sendMessage).toHaveBeenCalledOnce();
  });

  it("restores the source and retries safely if a background task arrives during detach", async () => {
    await pending();
    let background: ReturnType<typeof add>;
    runtime.detachSession.mockImplementationOnce(async () => {
      background = add({ type: "background", state: "running", taskId: "raced", command: "work", startedAt: new Date().toISOString() });
    });
    await expect(send()).rejects.toMatchObject({ code: "conflict" });
    expect(store.getSession(session.id)).toMatchObject({ profileId: "a", pendingHandoff: { profileId: "b" } });
    expect(handoffs().at(-1)).toMatchObject({ phase: "failed" });
    expect(runtime.takeBack).toHaveBeenCalledOnce();
    const user = store.findItems(session.id, "user").at(-1)!;
    store.replaceItem({ ...background!, state: "completed" } as typeof background);
    await host.sessions.resend(session.id, user.id);
    expect(handoffs().at(-1)).toMatchObject({ phase: "accepted" });
    expect(sends.at(-1)!.options.userItemId).toBe(user.id);
  });
  it.each(["running", "terminal", "approval", "question", "background"])("rechecks %s arriving during prepare before detaching", async kind => {
    await pending();
    runtime.prepareBinding.mockImplementationOnce(async () => {
      if (kind === "running") add({ type: "turn", turnId: "raced", state: "running", startedAt: new Date().toISOString() });
      else if (kind === "terminal") store.updateSession(session.id, { writer: "terminal-shared" });
      else if (kind === "approval") add({ type: "approval", state: "pending", approvalId: "raced", kind: "command", summary: "approve" });
      else if (kind === "question") add({ type: "question", state: "pending", source: "codex-input", questions: [] });
      else add({ type: "background", state: "running", taskId: "bg", command: "work", startedAt: new Date().toISOString() });
      return { runtimeRef: "prepared", resumed: false, contextWindow: 128000, nativeUsedTokens: 0 };
    });
    await expect(send()).rejects.toMatchObject({ code: "conflict" });
    expect(store.getSession(session.id)).toMatchObject({ profileId: "a", pendingHandoff: { profileId: "b" } });
    expect(runtime.detachSession).not.toHaveBeenCalled();
    expect(sends).toHaveLength(0);
  });
  it("full transfer persists a clean user, rotates MCP identity and activates before sending", async () => {
    const oldToken = identities.tokenFor(session.id);
    const rotate = vi.spyOn(identities, "rotateForSession");
    const historical = add({ type: "user", text: "earlier request" });
    add({ type: "agent", markdown: "earlier answer", streaming: false });
    await pending();
    await send();
    const active = store.getSession(session.id)!;
    expect(active).toMatchObject({ runtime: "claude", profileId: "b", generation: 2, pendingHandoff: null });
    expect(runtime.detachSession).toHaveBeenCalledWith(session.id);
    expect(rotate).toHaveBeenCalledWith(session.id, 2);
    expect(identities.sessionFor(oldToken)).toBeNull();
    expect(sends[0]!.options).toMatchObject({ guard: { bindingId: active.activeBindingId, generation: 2 }, handoffContext: expect.stringContaining("earlier request") });
    expect(store.getItem(sends[0]!.options.userItemId!)).toMatchObject({ type: "user", text: "继续处理" });
    expect(handoffs()).toMatchObject([{ phase: "accepted", strategy: "full", includedItemIds: expect.arrayContaining([historical.id]) }]);
    expect(store.listSessionBindings(session.id).map((b) => b.status)).toEqual(["detached", "active"]);
  });

  it("returning to an existing channel sends only the uncovered delta", async () => {
    await roundTrip();
    await send("return");
    expect(runtime.prepareBinding.mock.calls.at(-1)![0]).toMatchObject({ profileId: "a", resumeRef: "original-a" });
    expect(handoffs().at(-1)).toMatchObject({ strategy: "delta", phase: "accepted" });
    expect(sends.at(-1)!.options.handoffContext).toContain("new answer");
    expect(sends.at(-1)!.options.handoffContext).not.toContain("original answer");
    expect(store.getSession(session.id)!.generation).toBe(3);
  });

  it("missing resume ref supersedes its binding and falls back to one fresh full transfer", async () => {
    await roundTrip();
    const old = store.findReusableBinding(session.id, "a")!;
    runtime.prepareBinding.mockRejectedValueOnce(new BindingResumeUnavailableError("missing native record"));
    await send();
    expect(runtime.prepareBinding.mock.calls.slice(-2).map(([i]) => i.resumeRef)).toEqual(["original-a", null]);
    expect(store.getSessionBinding(old.bindingId)!.status).toBe("superseded");
    expect(handoffs().at(-1)).toMatchObject({ strategy: "full", phase: "accepted" });
  });

  it.each(["network disconnected", "authentication denied", "quota exceeded"])("does not create a new binding on %s", async (message) => {
    await roundTrip();
    const before = store.listSessionBindings(session.id);
    runtime.prepareBinding.mockRejectedValueOnce(new Error(message));
    await expect(send()).rejects.toThrow(message);
    expect(store.listSessionBindings(session.id)).toEqual(before);
    expect(store.getSession(session.id)!.profileId).toBe("b");
    expect(store.getSession(session.id)!.pendingHandoff!.profileId).toBe("a");
    expect(runtime.prepareBinding).toHaveBeenCalledTimes(2);
  });

  it("rechecks native usage after resume and falls back when delta has no budget", async () => {
    await roundTrip();
    runtime.prepareBinding.mockResolvedValueOnce({ runtimeRef: "original-a", resumed: true, contextWindow: 20000, nativeUsedTokens: 19000 });
    await send();
    expect(runtime.prepareBinding.mock.calls.at(-1)![0].resumeRef).toBeNull();
    expect(handoffs().at(-1)).toMatchObject({ strategy: "full", phase: "accepted" });
  });

  it("persisted native usage can skip resume before an over-budget delta", async () => {
    await roundTrip();
    const binding = store.findReusableBinding(session.id, "a")!;
    add({ type: "turn", turnId: "old", state: "completed", startedAt: new Date().toISOString(), bindingId: binding.bindingId, usage: { input: 1, output: 1, cachedInput: 0, reasoning: 0, context: 19000, contextWindow: 20000 } });
    await send();
    expect(runtime.prepareBinding.mock.calls.at(-1)![0].resumeRef).toBeNull();
    expect(store.getSessionBinding(binding.bindingId)!.status).toBe("superseded");
  });

  it.each(["running", "approval", "question", "background"])("keeps pending handoff and refuses while %s", async (kind) => {
    await pending();
    if (kind === "running") store.updateSession(session.id, { status: "running" });
    else if (kind === "approval") add({ type: "approval", state: "pending", approvalId: "approval", kind: "command", summary: "approve" });
    else if (kind === "question") add({ type: "question", state: "pending", source: "codex-input", questions: [] });
    else add({ type: "background", state: "running", taskId: "bg", command: "work", startedAt: new Date().toISOString() });
    await expect(send()).rejects.toMatchObject({ code: "conflict" });
    expect(store.getSession(session.id)!.pendingHandoff!.profileId).toBe("b");
    expect(runtime.prepareBinding).not.toHaveBeenCalled();
    expect(sends).toHaveLength(0);
  });

  it("slash commands defer the handoff until a normal message", async () => {
    await pending();
    await send("  /compact");
    expect(runtime.prepareBinding).not.toHaveBeenCalled();
    expect(store.getSession(session.id)!.profileId).toBe("a");
    expect(store.getSession(session.id)!.pendingHandoff).toBeTruthy();
    await send();
    expect(handoffs()).toHaveLength(1);
  });

  it("validates documents against the target runtime before preparation", async () => {
    const file = { id: "document", path: join(root, "test.pdf"), mime: "application/pdf", name: "test.pdf", size: 5 } as Attachment;
    vi.spyOn(host.attachments, "get").mockReturnValue(file);
    await pending();
    await expect(host.sessions.sendMessage(session.id, "read", [file.id])).rejects.toThrow("只支持图片");
    expect(runtime.prepareBinding).not.toHaveBeenCalled();
    await pending("c");
    await host.sessions.sendMessage(session.id, "read", [file.id]);
    expect(sends.at(-1)!.images).toEqual([file]);
  });

  it("a lost send acknowledgement is uncertain and its binding is never reused", async () => {
    await pending();
    runtime.sendMessage.mockRejectedValueOnce(new Error("lost acknowledgement"));
    await expect(send()).rejects.toThrow("lost acknowledgement");
    const uncertain = store.getSession(session.id)!.activeBindingId!;
    expect(handoffs().at(-1)).toMatchObject({ phase: "uncertain" });
    await pending("a");
    await send();
    await pending("b");
    await send();
    expect(runtime.prepareBinding.mock.calls.at(-1)![0].resumeRef).toBeNull();
    expect(store.getSession(session.id)!.activeBindingId).not.toBe(uncertain);
  });

  it.each(["prepared", "submitted"] as const)("Host startup settles %s before inbox can replay it", async (phase) => {
    const user = add({ type: "user", text: "held across restart", delivery: "held" });
    store.setKv("sessions.inbox", JSON.stringify([session.id]));
    const handoff = store.createSessionHandoff({ requestId: newId("req"), sessionId: session.id, generation: 2, strategy: "full", deliveryMode: "inline", phase, inputItemId: user.id });
    add({ type: "handoff", handoffId: handoff.handoffId, phase, strategy: "full", deliveryMode: "inline", toProfileId: "b", toRuntime: "claude" });
    const restarted = new HostService(store, runtime, profiles, { commonDir: join(root, "common") });
    await restarted.sessions.inbox.flush(session.id);
    expect(store.getSessionHandoff(handoff.handoffId)!.phase).toBe("uncertain");
    expect(handoffs().at(-1)).toMatchObject({ phase: "uncertain" });
    expect(store.getItem(user.id)).toMatchObject({ delivery: "unsent" });
    expect(runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("serializes send, resend and inbox, without blocking a different session", async () => {
    const retry = add({ type: "user", text: "retry", delivery: "unsent" });
    let release!: () => void;
    const barrier = new Promise<void>((r) => { release = r; });
    let entered!: () => void;
    const started = new Promise<void>((r) => { entered = r; });
    runtime.sendMessage.mockImplementationOnce(async () => { entered(); await barrier; return { mode: "start" }; });
    const sending = send("first");
    await started;
    const resending = host.sessions.resend(session.id, retry.id);
    const putting = host.sessions.inbox.put(session.id, "inbox");
    await Promise.resolve();
    expect(runtime.resend).not.toHaveBeenCalled();
    const other = store.createSession({ ...session, id: newId("s"), title: "other" });
    await host.sessions.sendMessage(other.id, "independent");
    expect(sends.at(-1)!.id).toBe(other.id);
    release();
    await Promise.all([sending, resending, putting]);
    expect(sends.filter((s) => s.id === session.id).map((s) => s.text)).toEqual(["retry", expect.stringContaining("inbox")]);
  });

  it("inbox consumes pending handoff through the same pipeline and keeps its existing user id", async () => {
    await pending();
    await host.sessions.inbox.put(session.id, "incoming", { kind: "mail", from: "teammate" });
    const users = store.findItems(session.id, "user");
    expect(users).toHaveLength(1);
    expect(sends[0]!.options.userItemId).toBe(users[0]!.id);
    expect(handoffs().at(-1)).toMatchObject({ phase: "accepted" });
  });

  it("records same-channel model and effort changes once against the last completed snapshot", async () => {
    add({ type: "turn", turnId: "done", state: "completed", startedAt: new Date().toISOString(), model: "old", effort: "low", profileId: "a", runtime: "codex" });
    await host.sessions.updateSessionOptions(session.id, { model: "new", effort: "high" });
    await send();
    await send();
    expect(store.findItems(session.id, "model_switch")).toMatchObject([{ fromModel: "old", fromEffort: "low", model: "new", effort: "high" }]);
  });

  it("forking an old binding starts a fresh conversation with explicit history replay", async () => {
    add({ type: "user", text: "old request" });
    add({ type: "turn", turnId: "old-native-turn", state: "completed", startedAt: new Date().toISOString(), bindingId: "old-binding" });
    add({ type: "agent", markdown: "old answer", streaming: false });
    const child = await host.sessions.fork(session.id, { turnId: "old-native-turn" });
    expect(runtime.fork).not.toHaveBeenCalled();
    expect(child).toMatchObject({ parentId: session.id, kind: "fork" });
    expect(store.getKv(forkContextKey(child.id))!.value).toContain("old answer");
    await host.sessions.sendMessage(child.id, "continue child");
    expect(sends.at(-1)!.options.handoffContext).toContain("old answer");
    expect(store.getKv(forkContextKey(child.id))).toBeUndefined();
  });

  it("archive detaches the active binding and unarchive restores it under the lock", async () => {
    await pending();
    await send();
    await host.sessions.archive(session.id);
    expect(store.getSessionBinding(store.getSession(session.id)!.activeBindingId!)!.status).toBe("detached");
    expect(runtime.detachSession).toHaveBeenCalledTimes(2);
    await host.sessions.unarchive(session.id);
    expect(store.getSessionBinding(store.getSession(session.id)!.activeBindingId!)!.status).toBe("active");
    expect(runtime.takeBack).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: session.id })]));
  });

  it("switching profiles of the same runtime still prepares, detaches, rotates and sends with a new guard", async () => {
    const order: string[] = [];
    runtime.prepareBinding.mockImplementationOnce(async (input) => {
      order.push("prepare");
      expect(store.getSession(session.id)!.profileId).toBe("a");
      return { runtimeRef: `ref-${input.bindingId}`, resumed: false, contextWindow: 128000, nativeUsedTokens: 0 };
    });
    runtime.detachSession.mockImplementationOnce(async () => { order.push("detach"); });
    const rotate = identities.rotateForSession.bind(identities);
    vi.spyOn(identities, "rotateForSession").mockImplementation((id, generation) => { order.push("rotate"); return rotate(id, generation); });
    runtime.sendMessage.mockImplementationOnce(async (_id, _text, _images, options) => {
      order.push("send");
      expect(store.getSession(session.id)).toMatchObject({ profileId: "a2", activeBindingId: options!.guard!.bindingId, generation: 2 });
      return { mode: "start" };
    });
    await pending("a2");
    await send();
    expect(order).toEqual(["prepare", "detach", "rotate", "send"]);
  });

  it("clearing explicit options compares the actual CLI defaults with the completed snapshot", async () => {
    add({ type: "turn", turnId: "done", state: "completed", startedAt: new Date().toISOString(), model: "old", effort: "low", profileId: "a" });
    runtime.choices.mockResolvedValue({ profileId: "a", models: [{ id: "default", label: "Default", description: "", efforts: ["high"], defaultEffort: "high", isDefault: true }], permissions: [], defaultPermission: "", source: "cli" });
    await send();
    expect(store.findItems(session.id, "model_switch")).toMatchObject([{ model: "default", effort: "high", fromModel: "old" }]);
  });

  it("changed versions of an older answered question are included when returning to a binding", async () => {
    const question = add({ type: "question", state: "answered", source: "codex-input", questions: [{ id: "q", question: "which?", options: [] }], answers: [{ id: "q", selected: ["old"] }] });
    await roundTrip();
    store.replaceItem({ ...question, answers: [{ id: "q", selected: ["revised"] }] } as typeof question);
    await send();
    expect(sends.at(-1)!.options.handoffContext).toContain("revised");
  });

  it("annotation composition does not recursively acquire the session lock", async () => {
    const markSent = vi.fn();
    vi.spyOn(host.review, "referencedAnnotations").mockReturnValue({ refs: [], markSent });
    await pending();
    await host.sessions.sendMessage(session.id, "annotated", [], ["annotation"]);
    expect(markSent).toHaveBeenCalledOnce();
    expect(handoffs().at(-1)).toMatchObject({ phase: "accepted" });
  });

  it("archiving a parent waits for a child's ongoing send", async () => {
    const child = store.createSession({ ...session, id: newId("s"), parentId: session.id, kind: "fork" });
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const enteredSend = new Promise<void>((r) => { entered = r; });
    runtime.sendMessage.mockImplementationOnce(async () => { entered(); await gate; return { mode: "start" }; });
    const sending = host.sessions.sendMessage(child.id, "child send");
    await enteredSend;
    const archiving = host.sessions.archive(session.id);
    await Promise.resolve();
    expect(runtime.archive).not.toHaveBeenCalled();
    release();
    await Promise.all([sending, archiving]);
    expect(store.getSession(child.id)!.archivedAt).toBeTruthy();
  });
});
