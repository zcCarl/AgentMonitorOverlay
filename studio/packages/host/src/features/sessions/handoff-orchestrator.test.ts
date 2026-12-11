import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import type { Attachment, ModelProfile, ProfileChoices, Session } from "@amo-studio/protocol";
import { HostService } from "../../service.js";
import { Store, newId, type SessionItemInput } from "../../store/store.js";
import { BindingResumeUnavailableError, type PrepareBindingInput, type PrepareBindingResult, type SessionRuntimeApi, type SendOptions } from "../../runtime/runtime.js";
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
    namespaceFingerprint: vi.fn(async (_profileId: string): Promise<string | null> => null),
    prepareBinding: vi.fn(async (input: PrepareBindingInput): Promise<PrepareBindingResult> => ({ runtimeRef: input.resumeRef ?? `ref-${input.bindingId}`, resumed: !!input.resumeRef, contextWindow: 128000, nativeUsedTokens: 0 })),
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
  it.each(["session","studio"] as const)("a %s retry cannot use the human retry exception to bypass a paused handoff",async kind=>{
    host.sessions.inbox.pause(session.id);
    const item=add({type:"user",text:"automatic",delivery:"held",origin:{kind:"mail",from:"teammate"}});
    await pending();
    await expect(host.sessions.resend(session.id,item.id,{by:{kind}})).rejects.toThrow(/停止|暂停/);
    expect(sends).toHaveLength(0);expect(host.sessions.inbox.isPaused(session.id)).toBe(true);
  });
  it.each([false,true].flatMap(enabled=>(["sendNow","resend"] as const).map(action=>({enabled,action}))))("person $action of an originated message with pending handoff preserves the paused inbox (governance=$enabled)",async({enabled,action})=>{
    host.config.updateSettings({experimentalFeatures:enabled?["agent-governance"]:[]});
    host.sessions.inbox.pause(session.id);
    const origin={kind:"mail" as const,from:"teammate"};
    await host.sessions.inbox.put(session.id,"chosen",origin);
    await host.sessions.inbox.put(session.id,"keep held",origin);
    const item=store.findItems(session.id,"user").find(i=>i.type==="user"&&i.text==="chosen")!;
    if(action==="resend"&&item.type==="user")store.replaceItem({...item,delivery:"unsent"});
    await pending();
    await host.sessions[action](session.id,item.id);
    expect(sends).toHaveLength(1);expect(sends[0]!.options.userItemId).toBe(item.id);
    expect(store.getSession(session.id)).toMatchObject({profileId:"b",pendingHandoff:null});
    expect(host.sessions.inbox.isPaused(session.id)).toBe(true);
    expect(host.sessions.inbox.held(session.id)).toMatchObject([{text:"keep held"}]);
    const delivered=store.getItem(item.id);expect(delivered).toMatchObject({origin});
    expect(delivered?.type==="user"?delivered.delivery:"missing").toBeUndefined();
  });
  it.each([false, true])( "reuses the original binding with a real fingerprint (migrated=%s)", async migrated => {
    runtime.namespaceFingerprint.mockImplementation(async id => `account-${id}`);
    runtime.prepareBinding.mockImplementation(async input => ({ runtimeRef: input.resumeRef ?? `ref-${input.bindingId}`, resumed: !!input.resumeRef, namespaceFingerprint: `account-${input.profileId}` }));
    if (migrated) {
      const binding = store.createSessionBinding({ sessionId: session.id, profileId: "a", runtime: "codex", runtimeRef: "original-a", generation: 1, namespaceFingerprint: null, status: "active" });
      store.updateSession(session.id, { activeBindingId: binding.bindingId });
    }
    await roundTrip();
    const original = store.findReusableBinding(session.id, "a")!;
    expect(original.namespaceFingerprint).toBe("account-a");
    await send();
    expect(store.getSession(session.id)?.activeBindingId).toBe(original.bindingId);
    expect(runtime.prepareBinding.mock.calls.at(-1)?.[0]).toMatchObject({ resumeRef: "original-a", expectedNamespaceFingerprint: "account-a" });
    expect(handoffs().at(-1)).toMatchObject({ phase: "accepted", strategy: "delta" });
  });

  it("starts full history after the original profile changes accounts", async () => {
    runtime.namespaceFingerprint.mockImplementation(async id => `account-${id}`);
    runtime.prepareBinding.mockImplementation(async input => ({ runtimeRef: input.resumeRef ?? `ref-${input.bindingId}`, resumed: !!input.resumeRef, namespaceFingerprint: await runtime.namespaceFingerprint(input.profileId) ?? undefined }));
    await roundTrip();
    const original = store.findReusableBinding(session.id, "a")!;
    expect(original.namespaceFingerprint).toBe("account-a");
    runtime.namespaceFingerprint.mockImplementation(async id => id === "a" ? "new-account-a" : `account-${id}`);
    await send();
    expect(store.getSession(session.id)?.activeBindingId).not.toBe(original.bindingId);
    expect(store.getSessionBinding(original.bindingId)?.namespaceFingerprint).toBe("account-a");
    expect(runtime.prepareBinding.mock.calls.at(-1)?.[0].resumeRef).toBeNull();
    expect(handoffs().at(-1)).toMatchObject({ phase: "accepted", strategy: "full" });
  });

  it("restores the source after a definite failure and transfers history with a brand new message", async () => {
    add({ type: "user", text: "essential earlier history" });
    await pending();
    const oldToken = identities.tokenFor(session.id);
    runtime.sendMessage.mockRejectedValueOnce(Object.assign(new Error("not sent"), { handoffNotSubmitted: true }));
    await expect(send("failed first message")).rejects.toThrow("not sent");
    const restored = store.getSession(session.id)!;
    expect(restored).toMatchObject({ profileId: "a", runtimeRef: "original-a", generation: 3, pendingHandoff: { profileId: "b" } });
    expect(store.getSessionBinding(restored.activeBindingId!)!.status).toBe("active");
    expect(runtime.takeBack).toHaveBeenCalledWith([restored]);
    expect(identities.sessionFor(oldToken)).toBeNull();
    expect(identities.sessionFor(identities.tokenFor(session.id))).toBe(session.id);
    await send("a different new message");
    expect(sends.at(-1)!.options.handoffContext).toContain("essential earlier history");
    expect(handoffs().at(-1)).toMatchObject({ phase: "accepted", strategy: "full" });
  });

  it.each(["projection", "submitted phase"])("rolls back source coverage and recovers its runtime if activation fails at %s", async point => {
    add({ type: "user", text: "source history" });
    const source = store.createSessionBinding({ sessionId: session.id, profileId: "a", runtime: "codex", runtimeRef: "original-a", generation: 1, namespaceFingerprint: null, status: "active" });
    store.updateSession(session.id, { activeBindingId: source.bindingId });
    await pending();
    const oldToken = identities.tokenFor(session.id);
    const rotate = vi.spyOn(identities, "rotateForSession");
    store.db.exec(point === "projection"
      ? "CREATE TRIGGER fail_activation BEFORE UPDATE ON sessions WHEN NEW.profile_id = 'b' BEGIN SELECT RAISE(ABORT, 'activation blocked'); END"
      : "CREATE TRIGGER fail_activation BEFORE UPDATE ON session_handoffs WHEN NEW.phase = 'submitted' BEGIN SELECT RAISE(ABORT, 'activation blocked'); END");
    await expect(send()).rejects.toThrow("activation blocked");
    expect(store.getSession(session.id)).toMatchObject({ activeBindingId: source.bindingId, generation: 1, profileId: "a", pendingHandoff: { profileId: "b" } });
    expect(store.getSessionBinding(source.bindingId)).toMatchObject({ status: "active", coveredItemVersions: {}, scannedSeq: 0 });
    expect(handoffs().at(-1)).toMatchObject({ phase: "failed" });
    expect(identities.sessionFor(oldToken)).toBe(session.id);
    expect(rotate).not.toHaveBeenCalled();
    expect(runtime.takeBack).toHaveBeenCalledWith([store.getSession(session.id)]);
    expect(runtime.sendMessage).not.toHaveBeenCalled();
  });

  it.each(["throw", "unsent"])("stops the inbox at the first failed handoff (%s) and retains the second held row", async failure => {
    await pending();
    const first = add({ type: "user", text: "first held", delivery: "held" });
    const second = add({ type: "user", text: "second held", delivery: "held" });
    store.setKv("sessions.inbox", JSON.stringify([session.id]));
    runtime.sendMessage.mockImplementationOnce(async (_id, _text, _images, options) => {
      if (failure === "throw") throw Object.assign(new Error("not sent"), { handoffNotSubmitted: true });
      const item = store.getItem(options!.userItemId!)!;
      if (item.type === "user") store.replaceItem({ ...item, delivery: "unsent" });
      return { mode: "start" };
    });
    await host.sessions.inbox.flush(session.id);
    await Promise.resolve();
    expect(store.getItem(first.id)).toMatchObject({ delivery: "unsent" });
    expect(store.getItem(second.id)).toMatchObject({ delivery: "held" });
    expect(runtime.sendMessage).toHaveBeenCalledOnce();
    expect(handoffs().at(-1)).not.toMatchObject({ phase: "accepted" });
  });

  it("takes back the source even if persisting the activation failure also fails", async () => {
    await pending();
    store.db.exec("CREATE TRIGGER fail_phase BEFORE UPDATE ON session_handoffs BEGIN SELECT RAISE(ABORT, 'phase storage failed'); END");
    await expect(send()).rejects.toThrow("phase storage failed");
    expect(store.getSession(session.id)).toMatchObject({ profileId: "a", pendingHandoff: { profileId: "b" } });
    expect(runtime.takeBack).toHaveBeenCalledWith([store.getSession(session.id)]);
    expect(runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("keeps coverage and the retry payload pending until the requested runtime acknowledgement", async () => {
    const history = add({ type: "user", text: "acknowledged history" });
    await pending();
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const started = new Promise<void>(r => { entered = r; });
    let requested = false;
    runtime.sendMessage.mockImplementationOnce(async (_id, _text, _images, options) => {
      requested = options?.awaitHandoffAck === true;
      entered(); await gate;
      const item = store.getItem(options!.userItemId!)!;
      if (item.type === "user") store.replaceItem({ ...item, delivery: undefined });
      return { mode: "start" };
    });
    const sending = send();
    await started;
    const binding = store.getSession(session.id)!.activeBindingId!;
    const user = store.findItems(session.id, "user").at(-1)!;
    const key = `sessions.fork-context:${session.id}:handoff:${user.id}`;
    const before = { phase: handoffs().at(-1), coverage: store.getSessionBinding(binding)!.coveredItemVersions, retry: store.getKv(key) };
    release(); await sending;
    expect(requested).toBe(true);
    expect(before.phase).toMatchObject({ phase: "submitted" });
    expect(before.coverage).toEqual({});
    expect(before.retry).toBeDefined();
    expect(store.getSessionBinding(binding)!.coveredItemVersions[history.id]).toBeTruthy();
    expect(store.getKv(key)).toBeUndefined();
  });

  it.each(["source", "target"])("recovers a prepared handoff on the %s binding without guessing it was sent", async active => {
    await pending();
    const source = store.createSessionBinding({ sessionId: session.id, profileId: "a", runtime: "codex", runtimeRef: "original-a", generation: 1, namespaceFingerprint: null, status: "detached" });
    const target = store.createSessionBinding({ sessionId: session.id, profileId: "b", runtime: "claude", runtimeRef: "prepared-b", generation: 2, namespaceFingerprint: null, status: "detached" });
    store.activateSessionBinding(session.id, active === "source" ? source.bindingId : target.bindingId, { pendingHandoff: store.getSession(session.id)!.pendingHandoff });
    const user = add({ type: "user", text: "unsubmitted", delivery: "held" });
    const h = store.createSessionHandoff({ requestId: newId("r"), sessionId: session.id, sourceBindingId: source.bindingId, targetBindingId: target.bindingId, inputItemId: user.id, generation: 2, strategy: "full", deliveryMode: "inline", phase: "prepared" });
    add({ type: "handoff", handoffId: h.handoffId, phase: "prepared", strategy: "full", deliveryMode: "inline", toProfileId: "b", toRuntime: "claude" });
    host.sessions.handoffEngine.recoverPendingHandoffs();
    const phase = active === "source" ? "failed" : "uncertain";
    expect(store.getSessionHandoff(h.handoffId)).toMatchObject({ phase });
    expect(handoffs().at(-1)).toMatchObject({ phase });
    expect(store.getItem(user.id)).toMatchObject({ delivery: "unsent" });
    if (active === "source") {
      await host.sessions.resend(session.id, user.id);
      expect(handoffs().at(-1)).toMatchObject({ phase: "accepted" });
    }
  });

  it.each(["before prepare", "during prepare", "resume refused"])("preserves old account bindings and sends full history when identity changes %s", async change => {
    await roundTrip();
    const old = store.findReusableBinding(session.id, "a")!;
    store.updateSessionBinding(old.bindingId, { namespaceFingerprint: "account-1" });
    runtime.namespaceFingerprint.mockResolvedValue(change === "before prepare" ? "account-2" : "account-1");
    runtime.prepareBinding.mockImplementation(async input => ({ runtimeRef: input.resumeRef ?? `new-${input.bindingId}`, resumed: !!input.resumeRef && change !== "resume refused", namespaceFingerprint: change === "resume refused" ? "account-1" : "account-2" }));
    const count = runtime.prepareBinding.mock.calls.length;
    await send();
    const calls = runtime.prepareBinding.mock.calls.slice(count).map(([input]) => input);
    expect(calls.at(-1)!.resumeRef).toBeNull();
    if (change === "before prepare") expect(calls).toHaveLength(1);
    else expect(calls[0]!.expectedNamespaceFingerprint).toBe("account-1");
    expect(store.getSessionBinding(old.bindingId)).toMatchObject({ namespaceFingerprint: "account-1", runtimeRef: "original-a", status: "detached" });
    expect(store.getSession(session.id)!.activeBindingId).not.toBe(old.bindingId);
    expect(handoffs().at(-1)).toMatchObject({ phase: "accepted", strategy: "full" });
    expect(sends.at(-1)!.options.handoffContext).toContain("original answer");
  });

  it("clears replay fork context after cross-channel delivery before the second ordinary message", async () => {
    add({ type: "user", text: "fork history" });
    add({ type: "turn", turnId: "old", state: "completed", startedAt: new Date().toISOString(), bindingId: "old-binding" });
    const child = await host.sessions.fork(session.id);
    await host.sessions.setPendingHandoff(child.id, { profileId: "b" });
    await host.sessions.sendMessage(child.id, "first child message");
    expect(sends.at(-1)!.options.handoffContext).toContain("fork history");
    expect(store.getKv(forkContextKey(child.id))).toBeUndefined();
    await host.sessions.sendMessage(child.id, "second child message");
    expect(sends.at(-1)!.options.handoffContext).toBeUndefined();
  });

  it("replay fork omitted history references resolve using the child's own item ids", async () => {
    const omitted = add({ type: "user", text: "very long history ".repeat(10000) });
    add({ type: "turn", turnId: "old", state: "completed", startedAt: new Date().toISOString(), bindingId: "old-binding" });
    add({ type: "agent", markdown: "small answer", streaming: false });
    const sourceItems = store.listItems(session.id);
    const child = await host.sessions.fork(session.id);
    const context = store.getKv(forkContextKey(child.id))!.value;
    const ids = JSON.parse(context.match(/omittedItemIds=(\[[^\n]*\])/)![1]!) as string[];
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).not.toContain(omitted.id);
    for (const id of ids) expect(store.listItemsBounded(child.id, { itemId: id }).items).toMatchObject([{ id, sessionId: child.id }]);
    const copied = store.listItems(child.id).filter(i => i.type !== "notice");
    expect(copied).toHaveLength(sourceItems.length);
    expect(copied.every(i => !sourceItems.some(source => source.id === i.id))).toBe(true);
  });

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
    expect(sends.at(-1)!.options).toMatchObject({ userItemId: user.id, awaitHandoffAck: true });
    expect(sends.at(-1)!.options.guard!.generation).toBeGreaterThan(first!.guard!.generation!);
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
  it("governance inbox checks the pending target quota and uses M2 activation with the stable delegation id",async()=>{
    host.config.updateSettings({experimentalFeatures:["agent-governance"]});
    const caller=store.createSession({...session,id:newId("s"),title:"caller",runtimeRef:"caller-ref"});
    store.setSessionStartedBy(session.id,caller.id);
    await pending();
    host.runtime.cachedUsage=(profileId)=>({profileId,label:profileId,windows:[{label:"5h",usedPercent:profileId==="a"?100:10,resetsAt:new Date(Date.now()+3600000).toISOString()}],updatedAt:new Date().toISOString(),note:null});
    const itemId="i-delegation-m2-accepted";
    const origin={kind:"send" as const,from:"caller",sessionId:caller.id};
    expect(await host.sessions.inbox.put(session.id,"handoff work",origin,itemId)).toMatchObject({delivered:true});
    expect(store.getSession(session.id)).toMatchObject({profileId:"b",runtime:"claude",generation:2,pendingHandoff:null});
    expect(handoffs().at(-1)).toMatchObject({phase:"accepted"});
    expect(sends[0]!.options.userItemId).toBe(itemId);
    await host.sessions.inbox.put(session.id,"handoff work",origin,itemId);
    expect(sends).toHaveLength(1);
  });
  it("governance blocks an exhausted pending handoff target before activation",async()=>{
    host.config.updateSettings({experimentalFeatures:["agent-governance"]});
    const caller=store.createSession({...session,id:newId("s"),title:"caller",runtimeRef:"caller-ref"});
    store.setSessionStartedBy(session.id,caller.id);await pending();
    host.runtime.cachedUsage=(profileId)=>({profileId,label:profileId,windows:[{label:"5h",usedPercent:profileId==="b"?100:10,resetsAt:new Date(Date.now()+3600000).toISOString()}],updatedAt:new Date().toISOString(),note:null});
    await expect(host.sessions.sendPeer(caller.id,{sessionId:session.id,text:"continue"})).rejects.toThrow(/quota_blocked/);
    expect(store.getSession(session.id)?.profileId).toBe("a");expect(runtime.prepareBinding).not.toHaveBeenCalled();expect(sends).toHaveLength(0);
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
      const item = store.getItem(options!.userItemId!)!;
      if (item.type === "user") store.replaceItem({ ...item, delivery: undefined });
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
