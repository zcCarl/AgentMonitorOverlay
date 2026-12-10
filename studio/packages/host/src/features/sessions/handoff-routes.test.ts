import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelProfile, Session } from "@amo-studio/protocol";
import { removeTempDir } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { startHostServer, type HostServer } from "../../http/server.js";

// 预选交接 (模型交接 M1-4): PUT /api/sessions/:id/handoff remembers the channel the session goes to at its next
// handoff without touching the running turn (a busy session may be preselected); DELETE forgets it; switching back to
// its own channel, or changing that channel's options, drops it. A handoff that could never run is refused up front.

const fetch = (url: string, init: RequestInit = {}) => globalThis.fetch(url, { ...init, headers: { connection: "close", ...(init.headers as Record<string, string> | undefined) } });
// Two channels of the same runtime: enough to tell the two channels apart, and the fake CLI lists "fake-model"
// (efforts low/high, no Fast tier on these providers) and "fake-slow" (no efforts).
const PROFILES: ModelProfile[] = [
  { id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: null },
  { id: "p-gpt", label: "GPT", runtime: "codex", provider: "amo-gpt", model: null },
  { id: "p-off", label: "Off", runtime: "codex", provider: "amo-off", model: null, unavailable: "没登录" },
];
const TOKEN = "test-host-token";

type NewSession = Parameters<Store["createSession"]>[0];

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let http: HostServer;
let session: Session;
let upserted: Session[];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-handoff-routes-"));
  mkdirSync(join(root, "ws"));
  store = new Store(join(root, "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  http = await startHostServer({ service, token: TOKEN, allowedOrigins: [] });
  upserted = [];
  service.on("event", (e) => {
    if (e.type === "session.upserted") upserted.push(e.session);
  });
  const ws = store.addWorkspace({ path: join(root, "ws"), name: "ws" });
  session = newSession({ taskId: store.createTask({ title: "交接", workspaceId: ws.id }).id, workspaceId: ws.id });
});

afterEach(async () => {
  await http.close();
  await servers.close();
  store.close();
  removeTempDir(root);
});

function newSession(over: Partial<NewSession> = {}): Session {
  return store.createSession({ taskId: null, topicId: null, parentId: null, kind: "main", runtime: "codex", profileId: "p-ds", workspaceId: over.workspaceId ?? store.listWorkspaces()[0]!.id, title: "会话", status: "idle", writer: "workbench", runtimeRef: null, ...over });
}

async function api<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(`${http.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, data: (await res.json()) as T };
}

type Refusal = { error: { code: string; message: string } };
const handoffPath = () => `/api/sessions/${session.id}/handoff`;
const lastUpserted = (id: string) => [...upserted].reverse().find((s) => s.id === id);

describe("预选交接 over HTTP", () => {
  it("writes the other channel's pending handoff, keeping only options that channel offers", async () => {
    // 忙时也能预选：这一轮照常跑，当前渠道和状态都不动。
    store.updateSession(session.id, { status: "running" });
    const res = await api<Session>("PUT", handoffPath(), {
      profileId: "p-gpt",
      options: { model: "fake-model", effort: "max", permission: "plan", fast: true, mcp: { docs: true } },
    });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ profileId: "p-ds", runtime: "codex", status: "running" });
    // "max" is not one of fake-model's efforts, "plan" is not a Codex permission, and these providers have no Fast.
    expect(res.data.pendingHandoff).toEqual({ profileId: "p-gpt", runtime: "codex", options: { model: "fake-model" }, requestedAt: expect.any(String) });
    // Kept in the database, and told to the windows.
    expect(store.getSession(session.id)!.pendingHandoff).toMatchObject({ profileId: "p-gpt", runtime: "codex", options: { model: "fake-model" } });
    expect(lastUpserted(session.id)?.pendingHandoff).toMatchObject({ profileId: "p-gpt" });
    expect(store.getSession(session.id)!.status).toBe("running");
  });

  it("keeps an effort and permission the target channel does offer", async () => {
    const res = await api<Session>("PUT", handoffPath(), { profileId: "p-gpt", options: { model: "fake-model", effort: "HIGH", permission: "read-only" } });
    expect(res.status).toBe(200);
    expect(res.data.pendingHandoff?.options).toEqual({ model: "fake-model", effort: "high", permission: "read-only" });
  });

  it("switching back to its own channel drops the pending handoff and changes that channel's options", async () => {
    await api("PUT", handoffPath(), { profileId: "p-gpt" });
    expect(store.getSession(session.id)!.pendingHandoff).not.toBeNull();
    const res = await api<Session>("PUT", handoffPath(), { profileId: "p-ds", options: { effort: "high" } });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ profileId: "p-ds", pendingHandoff: null, options: { effort: "high" } });
    expect(store.getSession(session.id)!.pendingHandoff).toBeNull();
    expect(upserted.some((s) => s.id === session.id && s.pendingHandoff === null)).toBe(true);
  });

  it("switching back without options also drops it", async () => {
    await api("PUT", handoffPath(), { profileId: "p-gpt" });
    const res = await api<Session>("PUT", handoffPath(), { profileId: "p-ds" });
    expect(res.status).toBe(200);
    expect(res.data.pendingHandoff).toBeNull();
    expect(store.getSession(session.id)!.pendingHandoff).toBeNull();
  });

  it("DELETE clears it, is kept in the database, and is told to the windows", async () => {
    await api("PUT", handoffPath(), { profileId: "p-gpt" });
    const res = await api<Session>("DELETE", handoffPath());
    expect(res.status).toBe(200);
    expect(res.data.pendingHandoff).toBeNull();
    expect(store.getSession(session.id)!.pendingHandoff).toBeNull();
    expect(upserted.some((s) => s.id === session.id && s.pendingHandoff === null)).toBe(true);
    // Nothing to clear is still fine.
    expect((await api<Session>("DELETE", handoffPath())).data.pendingHandoff).toBeNull();
  });

  it("changing the current channel's options drops the pending handoff, as on the options route", async () => {
    await api("PUT", handoffPath(), { profileId: "p-gpt" });
    const res = await api<Session>("PATCH", `/api/sessions/${session.id}/options`, { effort: "low" });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ pendingHandoff: null, options: { effort: "low" } });
    expect(store.getSession(session.id)!.pendingHandoff).toBeNull();
  });

  it("refuses a channel that does not exist, and one that cannot be used now", async () => {
    const missing = await api<Refusal>("PUT", handoffPath(), { profileId: "nope" });
    expect(missing.status).toBe(400);
    expect(missing.data.error.message).toMatch(/没有模型渠道/);
    const off = await api<Refusal>("PUT", handoffPath(), { profileId: "p-off" });
    expect(off.status).toBe(409);
    expect(off.data.error.message).toMatch(/用不了/);
  });

  it("refuses a remote copy, a subagent, an archived session and one a terminal holds", async () => {
    const remote = newSession({ runtime: "remote" });
    const copied = await api<Refusal>("PUT", `/api/sessions/${remote.id}/handoff`, { profileId: "p-gpt" });
    expect(copied.status).toBe(409);
    expect(copied.data.error).toMatchObject({ code: "read_only" });
    expect(copied.data.error.message).toMatch(/远程会话副本/);

    const sub = newSession({ kind: "sub", parentId: session.id });
    const subagent = await api<Refusal>("PUT", `/api/sessions/${sub.id}/handoff`, { profileId: "p-gpt" });
    expect(subagent.status).toBe(400);
    expect(subagent.data.error.message).toMatch(/子 agent/);

    const archived = newSession();
    store.setArchived([archived.id], true);
    const put = await api<Refusal>("PUT", `/api/sessions/${archived.id}/handoff`, { profileId: "p-gpt" });
    expect(put.status).toBe(409);
    expect(put.data.error.message).toMatch(/已归档/);

    for (const writer of ["terminal-shared", "terminal-handoff"] as const) {
      const held = newSession();
      store.updateSession(held.id, { writer });
      const terminal = await api<Refusal>("PUT", `/api/sessions/${held.id}/handoff`, { profileId: "p-gpt" });
      expect(terminal.status).toBe(409);
      expect(terminal.data.error).toMatchObject({ code: "conflict" });
      expect(terminal.data.error.message).toMatch(/终端/);
    }
  });
});
