import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelProfile } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { roleCardFor } from "../guide/role.js";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { startHostServer } from "../../http/server.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";

const PROFILES: ModelProfile[] = [{ id: "bot-model", label: "Bot model", runtime: "codex", provider: "mock", model: "test" }];
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "amo-workbench-bots-"));
  cleanups.push(() => removeTempDir(dir));
  const store = new Store(join(dir, "studio.db"));
  const servers = new FakeServers(PROFILES);
  const runtime = new CodexRuntime({ store, servers, profiles: PROFILES });
  const host = new HostService(store, runtime, PROFILES, { commonDir: join(dir, "common") });
  cleanups.push(async () => { host.duty.stop(); await servers.close(); store.close(); });
  const path = join(dir, "workspace");
  mkdirSync(path);
  const workspace = store.addWorkspace({ path, name: "本地项目" });
  return { host, store, runtime, workspace, bots: host.workbenchBots };
}

function input(workspaceId: string) {
  return { name: "排查助手", workspaceId, profileId: PROFILES[0]!.id, options: {}, instructions: "先看日志再推断。", memory: "旧项目的代码在 tools 下。" };
}

it("keeps a single real conversation on simultaneous opens and restores it after archive", async () => {
  const { bots, host, store, workspace } = setup();
  const bot = await bots.create(input(workspace.id));
  const [first, second] = await Promise.all([bots.open(bot.id), bots.open(bot.id)]);
  expect(second).toEqual(first);
  expect(store.getSession(first.sessionId)).toMatchObject({ taskId: first.taskId, profileId: "bot-model", title: "排查助手" });
  expect(store.listTasks().map((task) => task.id)).toEqual([first.taskId]);
  await host.tasks.archiveTask(first.taskId);
  expect(store.getTask(first.taskId)?.archivedAt).toBeTruthy();
  expect(await bots.open(bot.id)).toEqual(first);
  expect(store.getTask(first.taskId)?.archivedAt).toBeNull();
  expect(store.getSession(first.sessionId)?.archivedAt).toBeNull();
});

it("retries failed model startup in the same durable bot task", async () => {
  const { bots, host, store, workspace } = setup();
  const bot = await bots.create(input(workspace.id));
  const failOnce = vi.spyOn(host.tasks, "addSession").mockRejectedValueOnce(new Error("CLI unavailable"));
  await expect(bots.open(bot.id)).rejects.toThrow("CLI unavailable");
  const taskId = store.listTasks()[0]?.id;
  const recovered = await bots.open(bot.id);
  expect(recovered.taskId).toBe(taskId);
  expect(store.listTasks()).toHaveLength(1);
  expect(failOnce).toHaveBeenCalledTimes(2);
});

it("supplies full role and memory to the real task and reports later changes", async () => {
  const { bots, host, store, workspace } = setup();
  const draft = input(workspace.id);
  const bot = await bots.create(draft);
  const link = await bots.open(bot.id);
  const card = roleCardFor(host, { taskId: link.taskId, topicId: null, kind: "main", workspaceId: workspace.id, runtime: "codex" });
  expect(card).toContain(draft.instructions);
  expect(card).toContain(draft.memory);
  const marker = host.sessions.roleUpdate(link.sessionId);
  marker.told();
  const updated = await bots.update(bot.id, { ...draft, memory: "迁移后的入口在 packages/cli。" });
  expect(updated.sessionId).toBe(link.sessionId);
  expect(host.sessions.roleUpdate(link.sessionId).lines.join("\n")).toContain("迁移后的入口在 packages/cli。");
  expect(store.getSession(link.sessionId)?.taskId).toBe(link.taskId);
});

it("unlinks the old task's role when a bot moves to another workspace", async () => {
  const { bots, host, store, workspace } = setup();
  const draft = input(workspace.id);
  const bot = await bots.create(draft);
  const old = await bots.open(bot.id);
  host.sessions.roleUpdate(old.sessionId).told();
  const other = store.addWorkspace({ path: workspace.path + "-other", name: "另一个项目" });

  await bots.update(bot.id, { ...draft, workspaceId: other.id });
  expect(store.getKv("workbench-bot-role:" + old.taskId)).toBeUndefined();
  expect(host.sessions.roleUpdate(old.sessionId).lines.join("\n")).toContain("不再绑定");
  expect(store.getTask(old.taskId)).toBeDefined();
});

it("ignores a role left in the database by an older version after a bot moved or was deleted", async () => {
  const { bots, host, store, workspace } = setup();
  const draft = input(workspace.id);
  const bot = await bots.create(draft);
  const current = await bots.open(bot.id);
  const old = store.createTask({ title: "旧项目任务", workspaceId: workspace.id, column: "todo" });
  const oldRole = { name: bot.name, instructions: draft.instructions, memory: "仅属于旧项目的记忆" };
  store.setKv("workbench-bot-role:" + old.id, JSON.stringify(oldRole));
  const card = (taskId: string) => roleCardFor(host, { taskId, topicId: null, kind: "main", workspaceId: workspace.id, runtime: "codex" });

  expect(card(current.taskId)).toContain(draft.memory);
  expect(card(old.id)).not.toContain(oldRole.memory);
  await bots.remove(bot.id);
  expect(card(old.id)).not.toContain(oldRole.memory);
});

it("stores one explicitly enabled Duty item and runs it in the bot's task", async () => {
  const { bots, host, store, workspace } = setup();
  const bot = await bots.create(input(workspace.id));
  const off = await bots.schedule(bot.id, { enabled: false, cadence: { every: 60 }, prompt: "检查项目日志" });
  expect(off.schedule?.enabled).toBe(false);
  expect(host.duty.items()).toHaveLength(1);
  const enabled = await bots.schedule(bot.id, { enabled: true, cadence: { every: 60 }, prompt: "检查项目日志" });
  expect(enabled.schedule).toMatchObject({ enabled: true, prompt: "检查项目日志" });
  expect(host.duty.items()).toHaveLength(1);
  const duty = host.duty.items()[0]!;
  expect(duty.action).toMatchObject({ kind: "session", taskId: enabled.taskId, profileId: "bot-model", prompt: "检查项目日志" });
  await bots.runScheduled(bot.id);
  await vi.waitFor(() => {
    expect(host.duty.runs()[0]?.taskId).toBe(enabled.taskId);
    expect(store.getSession(host.duty.runs()[0]!.sessionId!)?.taskId).toBe(enabled.taskId);
  });
});

it("requires the Host token and persists the user's Bot profile after reopening the store", async () => {
  const { host, store, workspace } = setup();
  const http = await startHostServer({ service: host, token: "workbench-bots-test-token" });
  cleanups.push(() => http.close());
  const url = http.url + "/api/workbench-bots";
  const send = (method: string, body?: unknown, token?: string) => globalThis.fetch(url, {
    method, headers: {
      connection: "close", "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const profile = input(workspace.id);
  expect((await send("POST", profile)).status).toBe(401);
  expect(host.workbenchBots.list()).toEqual([]);
  const accepted = await send("POST", profile, "workbench-bots-test-token");
  expect(accepted.status).toBe(200);
  const created = await accepted.json();
  expect(created).toMatchObject(profile);
  const reopened = new Store(store.path);
  const servers = new FakeServers(PROFILES);
  try {
    const runtime = new CodexRuntime({ store: reopened, servers, profiles: PROFILES });
    const reloaded = new HostService(reopened, runtime, PROFILES);
    expect(reloaded.workbenchBots.list()).toEqual([created]);
  } finally {
    await servers.close();
    reopened.close();
  }
});
