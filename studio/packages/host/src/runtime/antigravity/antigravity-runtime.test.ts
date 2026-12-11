import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Attachment, McpServerSpec, ModelProfile } from "@amo-studio/protocol";
import { newId, Store, type SessionItemInput } from "../../store/store.js";
import { McpIdentities } from "../../mcp/identity.js";
import { itemsThrough } from "../../features/sessions/fork.js";
import { AntigravityRuntime, type AntigravityRuntimeOptions } from "./antigravity-runtime.js";
import { buildPrompt } from "./prompt.js";

const profile: ModelProfile = { id: "antigravity:a", label: "反重力", model: null, provider: "antigravity", runtime: "antigravity", credentialId: "a" };
const fake = fileURLToPath(new URL("./fake-agy.mjs", import.meta.url));
let folder: string;
let store: Store;
let runtime: AntigravityRuntime;
let workspace: ReturnType<Store["addWorkspace"]>;
let taskId: string;

function makeRuntime(flags: string[] = [], options: Partial<AntigravityRuntimeOptions> = {}) {
  return new AntigravityRuntime({ store, profiles: [profile], identities: new McpIdentities(store), mcp: () => ({ url: "http://127.0.0.1:47900/mcp", token: "fake" }),
    spawnSpec: async (_accountId, cwd) => ({ command: process.execPath, args: [fake, ...flags], cwd, env: {} }), ...options });
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "amo-studio-test-antigravity-"));
  store = new Store(":memory:");
  workspace = store.addWorkspace({ path: folder, name: "项目" });
  taskId = store.createTask({ workspaceId: workspace.id, title: "任务" }).id;
  runtime = makeRuntime();
});

afterEach(async () => {
  await runtime.closeAll();
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

const start = (text?: string) => runtime.startSession({ taskId, topicId: null, profileId: profile.id, workspace, text });
const done = (sessionId: string) => vi.waitFor(() => expect(store.getSession(sessionId)?.status).toBe("idle"));
it("issues discovery identity for both new and forked Antigravity native sessions",async()=>{
  const identities=new McpIdentities(store),issue=vi.spyOn(identities,"issue");
  await runtime.closeAll();runtime=makeRuntime([],{identities});
  const s=await start("first");await done(s.id);
  await runtime.fork(s.id);
  expect(issue.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(issue.mock.calls.every(([discovery])=>discovery?.runtime==="antigravity")).toBe(true);
  issue.mockRestore();
});

it("marks a failed pre-submit Antigravity handoff as not submitted without an unhandled rejection", async () => {
  const session = await start();
  const flow = (runtime as any).flows.get(session.id)!;
  vi.spyOn(flow.options, "applyConfig").mockRejectedValueOnce(new Error("config failed"));
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    await expect(runtime.sendMessage(session.id, "handoff", [], { handoffContext: "context", awaitHandoffAck: true })).rejects.toMatchObject({ handoffNotSubmitted: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

it.each(["interrupt", "detach"] as const)("releases the Antigravity serial lock while waiting for handoff ack so %s can proceed", async (action) => {
  const session = await start();
  const flow = (runtime as any).flows.get(session.id)!;
  const connection = flow.wire.agent.conn;
  let complete!: (result: unknown) => void;
  const originalRequest = connection.request.bind(connection);
  vi.spyOn(connection, "request").mockImplementation((method: unknown, ...args: unknown[]) => method === "session/prompt"
    ? new Promise((resolve) => { complete = resolve; })
    : originalRequest(method, ...args));
  const sending = runtime.sendMessage(session.id, "handoff", [], { handoffContext: "context", awaitHandoffAck: true }).then(() => null, (error) => error);
  await vi.waitFor(() => expect(flow.sent).toBeDefined());
  const actionPromise = action === "interrupt" ? runtime.interrupt(session.id) : runtime.detachSession(session.id);
  const actionResult = await Promise.race([actionPromise.then(() => "done"), new Promise((resolve) => setTimeout(() => resolve("pending"), 100))]);
  if (actionResult === "pending") flow.sent?.ack?.reject(new Error("test cleanup"));
  expect(actionResult).toBe("done");
  complete({ stopReason: "cancelled" });
  expect(await sending).toBeInstanceOf(Error);
  await actionPromise;
});

it("discovers the CLI's commands when they arrive just after session creation", async () => {
  await runtime.closeAll();
  runtime = makeRuntime(["delayed-commands"]);
  const session = await start();
  expect((await runtime.listCommands(session.id)).commands).toMatchObject([{ name: "compact", group: "runtime" }]);
});

it("discovers each model's thinking options and streams thought, tool diff, text and usage", async () => {
  const choices = await runtime.choices(profile.id);
  expect(choices.models).toMatchObject([{ id: "gemini", efforts: ["low", "high"] }, { id: "claude", efforts: ["max"] }]);
  const session = await start();
  await runtime.setOptions(session.id, { model: "claude", effort: "max" });
  await runtime.sendMessage(session.id, "files");
  await done(session.id);
  const items = store.listItems(session.id);
  expect(items).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "reasoning", streaming: false, text: "思考" }),
    expect.objectContaining({ type: "tool", status: "completed", kind: "edit", files: [expect.objectContaining({ path: "note.txt", added: 1, removed: 1 })] }),
    expect.objectContaining({ type: "agent", streaming: false, markdown: "模型 claude/max" }),
    expect.objectContaining({ type: "turn", state: "completed", usage: expect.objectContaining({ input: 42, contextWindow: 1000 }) }),
  ]));
});

it("routes native child events from both ACP envelopes to the same persisted batch without splitting the parent reply", async () => {
  const session = await start("parallel native work");
  await done(session.id);
  const items = store.listItems(session.id);
  expect(items.filter((item) => item.type === "agent")).toMatchObject([{ markdown: "父会话 回复连续" }]);
  expect(items.filter((item) => item.type === "tool")).toMatchObject([{ kind: "subagent", nativeSubagents: { children: [
    { role: "读模块", prompt: "读取环境模块", activity: [{ title: "读取 README", status: "completed" }] },
    { role: "查记录", prompt: "确认记录来源", activity: [{ text: "已确认来源。" }] },
  ] } }]);
});

it("restores the account model and model-specific effort when a live selection is cleared", async () => {
  const session = await start();
  await runtime.setOptions(session.id, { model: "gemini", effort: "high" });
  await runtime.setOptions(session.id, { model: "gemini" });
  await runtime.sendMessage(session.id, "files");
  await done(session.id);
  expect(store.listItems(session.id).filter((item) => item.type === "agent").at(-1)?.markdown).toBe("模型 gemini/low");
  await runtime.setOptions(session.id, { model: "claude", effort: "max" });
  await runtime.setOptions(session.id, {});
  await runtime.sendMessage(session.id, "files");
  await done(session.id);
  expect(store.listItems(session.id).filter((item) => item.type === "agent").at(-1)?.markdown).toBe("模型 gemini/low");
});

it("uses the account defaults on resume when the loaded ACP session still carries an older selection", async () => {
  const session = await start();
  await runtime.closeAll();
  runtime = makeRuntime(["load", "resume-alternate-model"]);
  await runtime.sendMessage(session.id, "files");
  await done(session.id);
  expect(store.listItems(session.id).filter((item) => item.type === "agent").at(-1)?.markdown).toBe("模型 gemini/low");
});

it("preserves native option IDs for approvals and always asks fixed-choice questions", async () => {
  const session = await start("approval");
  const approval = await vi.waitFor(() => {
    const item = store.listItems(session.id).find((i) => i.type === "approval");
    expect(item).toBeDefined();
    return item!;
  });
  await runtime.respondApproval(session.id, approval.approvalId, { optionId: "grant-always" });
  await expect(runtime.respondApproval(session.id, approval.approvalId, "decline")).rejects.toMatchObject({ code: "conflict" });
  await done(session.id);
  await runtime.setOptions(session.id, { permission: "full-access" });
  await runtime.sendMessage(session.id, "question");
  const question = await vi.waitFor(() => {
    const item = store.listItems(session.id).find((i) => i.type === "question");
    expect(item?.source).toBe("antigravity-input");
    return item!;
  });
  const prompt = question.questions![0]!;
  await expect(runtime.answerQuestion(session.id, question.id, { action: "answer", answers: [{ id: prompt.id, selected: ["非法选项"] }] })).rejects.toThrow();
  await runtime.answerQuestion(session.id, question.id, { action: "answer", answers: [{ id: prompt.id, selected: [prompt.options[1]!.label] }] });
  await done(session.id);
  expect(store.listItems(session.id).filter((i) => i.type === "agent").map((i) => i.markdown)).toEqual(["grant-always", "second"]);
});

it("uses a local rule to approve a native command once and records the exact request", async () => {
  await runtime.closeAll();
  const approvalRules = vi.fn(() => [{ id: "pr-test", label: "git status …" }]);
  runtime = makeRuntime([], { approvalRules });
  const session = await start("rule command");
  await vi.waitFor(() => expect(store.listItems(session.id)).toContainEqual(expect.objectContaining({
    type: "approval", state: "accepted", rules: [{ id: "pr-test", label: "git status …" }],
  })));
  await done(session.id);
  expect(approvalRules).toHaveBeenCalledWith(expect.objectContaining({
    sessionId: session.id, kind: "command", text: "git status --short", shell: "powershell",
  }));
  expect(store.listItems(session.id)).toContainEqual(expect.objectContaining({ type: "agent", markdown: "grant-once" }));
});

it("applies full access to tool requests that arrive after an in-turn permission change", async () => {
  const session = await start("approval then edit");
  const approval = await vi.waitFor(() => {
    const item = store.listItems(session.id).find((entry) => entry.type === "approval");
    expect(item?.state).toBe("pending");
    return item!;
  });
  await runtime.setOptions(session.id, { permission: "full-access" });
  await runtime.respondApproval(session.id, approval.approvalId, { optionId: "grant-once" });
  await done(session.id);
  expect(store.listItems(session.id).filter((entry) => entry.type === "approval")).toHaveLength(1);
  expect(store.listItems(session.id).filter((entry) => entry.type === "agent").map((entry) => entry.markdown).join("")).toBe("grant-onceallow");
});

it("stops the old turn before sending an immediate message and preserves other queued messages", async () => {
  const session = await start("wait");
  expect(await runtime.sendMessage(session.id, "queued")).toEqual({ mode: "queue" });
  await runtime.sendMessage(session.id, "middle", [], { now: true });
  await done(session.id);
  expect(store.listItems(session.id).filter((i) => i.type === "turn").map((i) => i.state)).toEqual(["interrupted", "completed", "completed"]);
  expect(store.listItems(session.id).filter((i) => i.type === "agent").map((i) => i.markdown)).toEqual(["middle", "queued"]);
  await runtime.closeAll();
  runtime = makeRuntime(["load"]);
  await runtime.sendMessage(session.id, "resumed");
  await done(session.id);
  expect(store.listItems(session.id).filter((i) => i.type === "agent").map((i) => i.markdown)).toEqual(["middle", "queued", "resumed"]);
});

it("resumes the same conversation and delivers the urgent message if the CLI ignores cancellation", async () => {
  await runtime.closeAll();
  runtime = makeRuntime(["ignore-cancel"], { stopGraceMs: 50 });
  const session = await start("wait");
  await runtime.sendMessage(session.id, "after cancellation", [], { now: true });
  await done(session.id);
  const items = store.listItems(session.id);
  expect(items.filter((i) => i.type === "turn").map((i) => i.state)).toEqual(["interrupted", "completed"]);
  expect(items.filter((i) => i.type === "agent").map((i) => i.markdown)).toEqual(["after cancellation"]);
  expect(items.filter((i) => i.type === "user").at(-1)).not.toHaveProperty("delivery");
  expect(store.getSession(session.id)?.runtimeRef).toBe(session.runtimeRef);
});

it("sends a queued message after a plain stop and declines mode changes in read-only sessions", async () => {
  const session = await start("wait");
  await runtime.sendMessage(session.id, "later");
  await runtime.interrupt(session.id);
  await done(session.id);
  const items = store.listItems(session.id);
  expect(items.filter((i) => i.type === "turn").map((i) => i.state)).toEqual(["interrupted", "completed"]);
  expect(items.find((i) => i.type === "user" && i.text === "wait")).toMatchObject({ delivery: "unsent" });
  expect(items.find((i) => i.type === "user" && i.text === "later")).not.toHaveProperty("delivery");
  expect(items.find((i) => i.type === "agent")).toMatchObject({ markdown: "later" });
  await runtime.setOptions(session.id, { permission: "read-only" });
  await expect(runtime.sendMessage(session.id, "/plan")).rejects.toThrow("只读会话");
  await runtime.sendMessage(session.id, "unsafe-mode-change");
  await vi.waitFor(() => expect(store.getSession(session.id)?.status).toBe("error"));
  expect(store.listItems(session.id).filter((i) => i.type === "error").at(-1)).toMatchObject({ message: "Antigravity 离开了只读计划模式，本轮已停止。" });
});

it("does not send a new prompt while the previous turn still has a foreground command", async () => {
  const session = await start("leave command running");
  await vi.waitFor(() => expect(store.listItems(session.id).find((item) => item.type === "tool")).toMatchObject({ status: "running" }));
  expect(await runtime.sendMessage(session.id, "queued behind command")).toEqual({ mode: "queue" });
  const queued = store.listItems(session.id).find((i) => i.type === "user" && i.text === "queued behind command");
  expect(queued).toMatchObject({ delivery: "waiting" });
  await runtime.sendNow(session.id, queued!.id);
  await done(session.id);
  const items = store.listItems(session.id);
  expect(items.filter((i) => i.type === "turn").map((i) => i.state)).toEqual(["interrupted", "completed"]);
  expect(items.find((i) => i.type === "agent")).toMatchObject({ markdown: "queued behind command" });
  expect(store.getItem(queued!.id)).not.toHaveProperty("delivery");
});

it("passes AMO and extra MCP over stdio when needed and reloads changes on the same conversation", async () => {
  let extra = false;
  await runtime.closeAll();
  runtime = makeRuntime(["no-http"], { mcpServers: { launch: () => {
    const explicit: Record<string, McpServerSpec> = extra ? { docs: { type: "http", url: "https://example.invalid/mcp" } } : {};
    return { explicit, deny: [], enableJson: [], strict: false };
  } } });
  const session = await start("verify mcp");
  await done(session.id);
  expect(store.listItems(session.id).filter((i) => i.type === "agent").map((i) => i.markdown)).toEqual(["amo:stdio"]);
  extra = true;
  expect(await runtime.refreshMcp(session.id)).toBe("next-message");
  await runtime.sendMessage(session.id, "verify mcp");
  await done(session.id);
  expect(store.getSession(session.id)?.runtimeRef).toBe(session.runtimeRef);
  expect(store.listItems(session.id).filter((i) => i.type === "agent").map((i) => i.markdown)).toEqual(["amo:stdio", "amo:stdio,docs:stdio"]);
});

it("passes each native MCP selection to its process and refreshes it on the same conversation", async () => {
  await runtime.closeAll();
  const docs = { serverUrl: "https://example.invalid/mcp", enabledTools: ["search"] };
  const spawnSpec = vi.fn<AntigravityRuntimeOptions["spawnSpec"]>(async (_id, cwd) => ({ command: process.execPath, args: [fake], cwd, env: {} }));
  runtime = makeRuntime([], {
    spawnSpec,
    mcpServers: { launch: (target) => {
      const off = typeof target === "string" ? store.getSession(target)?.options.mcp?.docs === false : target.mcp?.docs === false;
      return { explicit: {}, deny: [], enableJson: [], strict: true, antigravity: Object.fromEntries(off ? [] : [["docs", docs]]) };
    } },
  });
  const session = await start("verify mcp");
  await done(session.id);
  expect(spawnSpec).toHaveBeenCalledWith("a", workspace.path, { docs });
  expect(await runtime.mcpStatus(session.id)).toContainEqual({ name: "docs", status: "configured" });
  expect(store.listItems(session.id).filter((item) => item.type === "agent").map((item) => item.markdown)).toEqual(["amo:http"]);
  await runtime.setOptions(session.id, { mcp: { docs: false } });
  expect(await runtime.refreshMcp(session.id)).toBe("next-message");
  await runtime.sendMessage(session.id, "verify mcp");
  await done(session.id);
  expect(spawnSpec.mock.calls.filter(([, cwd]) => cwd === workspace.path).at(-1)).toEqual(["a", workspace.path, {}]);
  expect(await runtime.mcpStatus(session.id)).not.toContainEqual(expect.objectContaining({ name: "docs" }));
  expect(store.getSession(session.id)?.runtimeRef).toBe(session.runtimeRef);
});

it("uses ACP media blocks for supported image and audio attachments and links files when the capability is absent", async () => {
  const attachment = (name: string, mime: string): Attachment => {
    const path = join(folder, name);
    writeFileSync(path, "fake file");
    return { id: name, name, mime, size: 9, path, createdAt: "" };
  };
  const attachments = [attachment("画面.webp", "image/webp"), attachment("音频.wav", "audio/wav"), attachment("文档.pdf", "application/pdf")];
  const text = "查看这些文件";
  const rich = await buildPrompt(text, attachments, { image: true, audio: true, embeddedContext: true });
  expect(rich).toMatchObject([{ type: "text", text }, { type: "image", mimeType: "image/webp" }, { type: "audio", mimeType: "audio/wav" }, { type: "resource_link", mimeType: "application/pdf" }]);
  const plain = await buildPrompt("", attachments, {});
  expect(plain.map((block) => block.type)).toEqual(["resource_link", "resource_link", "resource_link"]);
});

it("sends the original video through ACP for the live Gemini model and keeps a file reference when the queued turn switches to Claude", async () => {
  await runtime.closeAll();
  runtime = makeRuntime(["video-capable"]);
  const path = join(folder, "录屏 #1.MP4");
  const bytes = Buffer.from([0, 255, 13, 10, 0]);
  writeFileSync(path, bytes);
  // An older stored file may only have the generic MIME type.
  const video: Attachment = { id: "first-video", name: "录屏 #1.MP4", mime: "application/octet-stream", size: bytes.length, path, createdAt: "" };
  const session = await start();
  await runtime.sendMessage(session.id, "verify video", [video]);
  await done(session.id);
  const replies = () => store.listItems(session.id).flatMap((item) => item.type === "agent" ? [item.markdown] : []);
  expect(replies()).toEqual([`video/mp4:${bytes.toString("base64")}`]);

  await runtime.sendMessage(session.id, "wait");
  await runtime.setOptions(session.id, { model: "claude" });
  await runtime.sendMessage(session.id, "verify video", [video], { now: true });
  await done(session.id);
  expect(replies().at(-1)).toBe(`verify video\n\n引用文件：\n- ${path}`);
});

it.each([{ flags: [] }, { flags: ["video-capable", "no-embedded-context"] }])("keeps a video path when the ACP version or embedded context does not support native video ($flags)", async ({ flags }) => {
  await runtime.closeAll();
  runtime = makeRuntime(flags);
  const path = join(folder, "video.mp4");
  writeFileSync(path, "video");
  const session = await start();
  await runtime.sendMessage(session.id, "", [{ id: "video", name: "video.mp4", mime: "video/mp4", size: 5, path, createdAt: "" }]);
  await done(session.id);
  expect(store.listItems(session.id)).toContainEqual(expect.objectContaining({ type: "agent", markdown: `引用文件：\n- ${path}` }));
});

it("keeps oversized or unrecognized videos as saved file references", async () => {
  await runtime.closeAll();
  runtime = makeRuntime(["video-capable"]);
  const video = (name: string, mime: string, size: number): Attachment => {
    const path = join(folder, name);
    writeFileSync(path, "");
    truncateSync(path, size);
    return { id: name, name, mime, size, path, createdAt: "" };
  };
  const files = [video("too-large.mp4", "video/mp4", 20 * 1024 * 1024 + 1), video("other.mkv", "video/x-matroska", 8)];
  const session = await start();
  await runtime.sendMessage(session.id, "verify video", files);
  await done(session.id);
  expect(store.listItems(session.id)).toContainEqual(expect.objectContaining({ type: "agent", markdown: `verify video\n\n引用文件：\n- ${files[0]!.path}\n- ${files[1]!.path}` }));
});

it("keeps videos beyond the ACP aggregate inline-media limit as file references even in a mixed prompt", async () => {
  await runtime.closeAll();
  runtime = makeRuntime(["video-capable"]);
  const media = (name: string, mime: string, size: number): Attachment => {
    const path = join(folder, name);
    writeFileSync(path, "");
    truncateSync(path, size);
    return { id: name, name, mime, size, path, createdAt: "" };
  };
  const files = [media("image.png", "image/png", 10 * 1024 * 1024), media("first.mp4", "video/mp4", 20 * 1024 * 1024), media("second.mp4", "video/mp4", 1)];
  const session = await start();
  await runtime.sendMessage(session.id, "verify video budget", files);
  await done(session.id);
  expect(store.listItems(session.id)).toContainEqual(expect.objectContaining({ type: "agent", markdown: `image=1, video=1\nverify video budget\n\n引用文件：\n- ${files[2]!.path}` }));
});

it("embeds supported attachments and replays only the selected conversation when forking", async () => {
  const imagePath = join(folder, "first.png");
  writeFileSync(imagePath, "fixture");
  const image: Attachment = { id: "first-image", name: "first.png", mime: "image/png", size: 7, path: imagePath, createdAt: "" };
  runtime = makeRuntime([], { attachment: (id) => id === image.id ? image : undefined });
  const session = await start();
  await runtime.sendMessage(session.id, "first", [image]);
  await done(session.id);
  const turnId = store.listItems(session.id).find((i) => i.type === "turn")!.turnId;
  await runtime.sendMessage(session.id, "later");
  await done(session.id);
  const child = await runtime.fork(session.id, { through: { turnId } });
  for (const { seq: _seq, ...item } of itemsThrough(store.listItems(session.id), turnId)) {
    store.appendItem({ ...item, id: newId("i"), sessionId: child.id } as SessionItemInput);
  }
  expect(store.listItems(child.id).filter((i) => i.type === "user").map((i) => i.text)).toEqual(["first"]);
  const path = join(folder, "note.txt");
  writeFileSync(path, "正文");
  await runtime.sendMessage(child.id, "verify replay", [{ id: "file", name: "note.txt", mime: "text/plain", size: 6, path, createdAt: "" }]);
  await done(child.id);
  expect(store.listItems(child.id).filter((i) => i.type === "agent").map((i) => i.markdown)).toEqual(["first", "replay=true, doc=正文, inherited-image=true"]);
});

// 2026-12-10 review: a replayed fork must hand the model its inherited attachments again, each kind as a new message
// would, after the new message's own and within the same 20 MiB per-video / 30 MiB inline-media budget.
it("rebuilds every kind of inherited attachment when replaying a fork and keeps what is over budget as references", async () => {
  const file = (name: string, mime: string, size: number, content?: string): Attachment => {
    const path = join(folder, name);
    if (content !== undefined) writeFileSync(path, content);
    else {
      writeFileSync(path, "");
      truncateSync(path, size);
    }
    return { id: name, name, mime, size, path, createdAt: "" };
  };
  const first = [file("image.png", "image/png", 8), file("song.mp3", "audio/mpeg", 8), file("clip.mp4", "video/mp4", 8), file("doc.pdf", "application/pdf", 8), file("note.txt", "text/plain", 6, "正文")];
  const second = [file("big.mp4", "video/mp4", 20 * 1024 * 1024), file("over.mp4", "video/mp4", 10 * 1024 * 1024), file("huge.wav", "audio/wav", 20 * 1024 * 1024 + 1)];
  const stored = new Map([...first, ...second].map((attachment) => [attachment.id, attachment]));
  await runtime.closeAll();
  runtime = makeRuntime(["video-capable"], { attachment: (id) => stored.get(id) });
  const session = await start();
  for (const [text, files] of [["first", first], ["second", second], ["later", []]] as const) {
    await runtime.sendMessage(session.id, text, [...files]);
    await done(session.id);
  }
  const turnId = store.listItems(session.id).filter((i) => i.type === "turn")[1]!.turnId;
  const child = await runtime.fork(session.id, { through: { turnId } });
  for (const { seq: _seq, ...item } of itemsThrough(store.listItems(session.id), turnId)) {
    store.appendItem({ ...item, id: newId("i"), sessionId: child.id } as SessionItemInput);
  }
  await runtime.sendMessage(child.id, "verify inherited", [file("fresh.png", "image/png", 5)]);
  await done(child.id);
  expect(store.listItems(child.id).findLast((i) => i.type === "agent")).toMatchObject({ markdown: [
    "image:image/png:5,image:image/png:8,audio:audio/mpeg:8,resource:video/mp4:8,link:doc.pdf,resource:text/plain:正文,resource:video/mp4:20971520,link:huge.wav",
    "later=false",
    `引用文件：\n- ${second[1]!.path}`,
  ].join("\n") });
});
