import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { newId, Store, type SessionItemInput } from "../../store/store.js";
import type { RuntimeCore } from "../runtime.js";
import { NativeSubagents } from "./subagents.js";
import { launchDetails, readSubagentRecords } from "./subagent-records.js";
import { Transcript } from "./transcript.js";

const root = "9be6b3b0-98af-4550-ad29-407ef6954476";
const first = "4d9d9f0c-d7a0-4f46-90df-52c4651cc081";
const second = "76c3205d-8ee6-4ad8-bed9-901aac46dee0";
const locations: string[] = [];

afterEach(async () => {
  for (const location of locations.splice(0)) await rm(location, { recursive: true, force: true });
});

it("reads only the selected provider profile and pairs detached records by the proven parent and call ID", async () => {
  const geminiHome = await mkdtemp(join(tmpdir(), "amo-studio-test-agy-subagent-"));
  locations.push(geminiHome);
  const appDataDir = "antigravity-acp";
  const put = async (name: string[], value: unknown) => {
    const file = join(geminiHome, appDataDir, "brain", ...name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(value) + "\n");
  };
  for (const id of [first, second]) {
    await put([root, ".system_generated", "subagents", `${id}.json`], { conversationId: id, subagentDescriptor: { role: "研究" }, state: "SUBAGENT_STATE_ALIVE" });
    await put([id, ".system_generated", "messages", "launch.json"], { sender: id === first ? root : id, content: "读源文件", sourceMetadata: { tool: { conversationId: root, toolCall: { name: "invoke_subagent", id: "call_start" } } } });
    await put([id, ".system_generated", "logs", "transcript.jsonl"], { step_index: 2, type: "PLANNER_RESPONSE", status: "DONE", content: "我的结论" });
  }
  await put([root, ".system_generated", "messages", "reported.json"], { sender: first, content: "已交回", timestamp: "2026-12-09T09:00:00Z" });
  const records = await readSubagentRecords({ geminiHome, appDataDir, conversationId: root }, new Map([["call_start", []]]));
  expect(records.get("call_start")).toEqual([expect.objectContaining({ id: first, role: "研究", prompt: "读源文件", state: "idle", steps: [expect.objectContaining({ text: "我的结论" })] })]);
  expect(await readSubagentRecords({ geminiHome, appDataDir: "../antigravity-acp", conversationId: root }, new Map([["call_start", []]]))).toEqual(new Map());
});

it("recognizes classic and Swarm launches without treating unrelated or MCP tools as launches", () => {
  expect(launchDetails({ title: "Running invoke_subagent", rawInput: { Subagents: [{ Role: "读代码", Prompt: "读 A" }, { Role: "查日志", Prompt: "查 B" }] } })?.children).toMatchObject([{ role: "读代码", prompt: "读 A" }, { role: "查日志", prompt: "查 B" }]);
  expect(launchDetails({ title: "Add swarm worker @scan", _meta: { antigravity: { swarm: { tool: "swarm" } } }, rawInput: { action: "add", name: "scan", task: "读 A", model: "model-1" }, rawOutput: { conversation_id: first } })?.children).toMatchObject([{ id: first, role: "@scan", model: "model-1" }]);
  expect(launchDetails({ title: "Running invoke_subagent", _meta: { is_mcp_tool_call: true } })).toBeUndefined();
  expect(launchDetails({ title: "Running swarm", rawInput: { action: "remove" } })).toBeUndefined();
});

it("keeps child tools off the parent timeline, separates parallel streams and persists in the parent record", () => {
  const store = new Store(":memory:");
  try {
    const project = store.addWorkspace({ path: "D:/test", name: "测试" });
    const task = store.createTask({ workspaceId: project.id, title: "任务" });
    const session = store.createSession({ taskId: task.id, topicId: null, workspaceId: project.id, parentId: null, kind: "main", status: "idle", writer: "workbench", runtime: "antigravity", runtimeRef: root, title: "父会话", profileId: "agy" });
    const core: RuntimeCore = {
      store, now: () => new Date(), emitTransient: () => undefined, log: () => undefined,
      requireSession: (id) => store.getSession(id)!,
      createSession: (input) => store.createSession({ ...input, runtime: "antigravity", status: "idle", writer: "workbench" }),
      updateSession: (id, patch) => store.updateSession(id, patch),
      setStatus: (id, status) => { store.updateSession(id, { status }); },
      appendItem: (sessionId, body, raw) => store.appendItem({ ...body, sessionId, id: newId("i"), createdAt: new Date().toISOString(), ...(raw ? { raw: { runtime: "antigravity", ...raw } } : {}) } as SessionItemInput),
      updateItem: (id, fn) => store.replaceItem(fn(store.getItem(id)!)),
    };
    const tracker = new NativeSubagents(core, session.id, "D:/test");
    const transcript = new Transcript(core, session.id, "D:/test", tracker);
    tracker.bind(root);
    transcript.openTurn();
    transcript.update({ sessionUpdate: "tool_call", toolCallId: "launch", title: "Run invoke_subagent", status: "in_progress", content: [{ type: "session", sessionId: first }, { type: "session", sessionId: second }] });
    expect(transcript.routeChild(root, { sessionUpdate: "tool_call", toolCallId: `${first}:call_read`, title: "Read A", kind: "read", status: "in_progress" })).toBe(true);
    expect(transcript.routeChild(second, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "B-1" } })).toBe(true);
    transcript.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "父-1" } });
    transcript.routeChild(root, { sessionUpdate: "tool_call_update", toolCallId: `${first}:call_read`, status: "completed" });
    transcript.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "父-2" } });
    transcript.closeTurn("end_turn");
    // A child can outlive the parent prompt and keep updating the same persisted record.
    transcript.routeChild(second, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: " B-2" } });
    tracker.flush();
    const items = store.listItems(session.id);
    expect(items.filter((item) => item.type === "agent")).toMatchObject([{ markdown: "父-1父-2" }]);
    expect(items.filter((item) => item.type === "tool")).toMatchObject([{ nativeSubagents: { children: [
      { id: first, activity: [{ kind: "tool", title: "Read A", status: "completed" }] }, { id: second, activity: [{ kind: "reply", text: "B-1 B-2" }] },
    ] } }]);
    const resumed = new NativeSubagents(core, session.id, "D:/test");
    resumed.bind(root);
    expect(resumed.route(second, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "B resumed" } })).toBe(true);
    resumed.flush();
    expect(store.listItems(session.id).filter((item) => item.type === "tool")).toMatchObject([{ nativeSubagents: { children: [{ id: first }, { id: second, activity: [{ text: "B-1 B-2" }, { text: "B resumed" }] }] } }]);
    tracker.close();
    resumed.close();
  } finally {
    store.close();
  }
});
