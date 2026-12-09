import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
