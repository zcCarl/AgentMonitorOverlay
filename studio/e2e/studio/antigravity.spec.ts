import { expect, test, type WebSocketRoute } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AntigravityStatus, Attachment, McpState, ModelProfile, ProfileChoices, Session, SessionItem, StateSnapshot, Workspace } from "@amo-studio/protocol";
import { backToBoard, launchStudio, screenshot, type Studio } from "../support/studio.js";

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("the Antigravity composer keeps a picked MP4 as a saved attachment even when the browser omits the MIME type", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("视频附件") });
  const { session } = await studio.api<{ session: Session }>("POST", "/api/tasks", {
    title: "反重力视频附件", workspaceId: workspace.id, firstSession: { profileId: "codex-mock" },
  });
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json() as StateSnapshot;
    await route.fulfill({ response, json: { ...state, sessions: state.sessions.map((item) => item.id === session.id ? { ...item, runtime: "antigravity" } : item) } });
  });
  await page.route(`**/api/sessions/${session.id}/messages`, (route) => route.fulfill({ json: { mode: "start" } }));
  await page.reload();
  await page.getByTestId("task-card").filter({ hasText: "反重力视频附件" }).click();

  const upload = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/attachments");
  await page.getByTestId("attach-input").setInputFiles({ name: "录屏.MP4", mimeType: "application/octet-stream", buffer: Buffer.from([0, 255, 13, 10]) });
  const attachment = await (await upload).json() as Attachment;
  expect(attachment).toMatchObject({ name: "录屏.MP4", mime: "video/mp4", size: 4 });
  await expect(page.getByTestId("attach-media")).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("attach-media")).toContainText("录屏.MP4");
  await screenshot(app, "studio", "antigravity-video-attachment", page);

  const sending = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === `/api/sessions/${session.id}/messages`);
  const input = page.getByLabel("输入消息");
  await input.fill("看下这段录屏");
  await input.press("Enter");
  expect((await sending).postDataJSON()).toMatchObject({ text: "看下这段录屏", attachments: [attachment.id] });
});

test("Antigravity's interrupt indicator follows the old turn when the next one starts immediately", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("打断测试") });
  const { session } = await studio.api<{ session: Session }>("POST", "/api/tasks", {
    title: "反重力打断测试", workspaceId: workspace.id, firstSession: { profileId: "codex-mock" },
  });
  const createdAt = new Date().toISOString();
  const first: Extract<SessionItem, { type: "turn" }> = { type: "turn", id: "old-turn", turnId: "old-turn", sessionId: session.id, seq: 1, createdAt, state: "running", startedAt: createdAt };
  const next = { ...first, id: "new-turn", turnId: "new-turn", seq: 2 };
  const running: Session = { ...session, runtime: "antigravity", status: "running" };
  let events: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/events\?/, (socket) => { events = socket; });
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json() as StateSnapshot;
    await route.fulfill({ response, json: { ...state, sessions: state.sessions.map((entry) => entry.id === running.id ? running : entry) } });
  });
  await page.route((url) => url.pathname === `/api/sessions/${session.id}/items`, (route) => route.fulfill({ json: [first] }));
  await page.route(`**/api/sessions/${session.id}/commands`, (route) => route.fulfill({ json: { commands: [{ name: "compact", description: "压缩上下文", group: "runtime" }] } }));
  let continueSend!: () => void;
  const held = new Promise<void>((resolve) => { continueSend = resolve; });
  await page.route(`**/api/sessions/${session.id}/messages`, async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ now: true });
    await held;
    await route.fulfill({ json: { mode: "queue" } });
  });
  await page.reload();
  await page.getByTestId("task-card").filter({ hasText: "反重力打断测试" }).click();
  const hint = page.locator(".composer-hint:visible");
  await expect(hint).toHaveText("本轮结束后发出 · Ctrl+Enter 立即发送");
  await expect(page.getByTestId("compact-button")).toBeVisible();
  await expect(page.getByTestId("compact-button")).toBeDisabled();
  const composer = page.getByLabel("输入消息");
  await composer.fill("打断并发出这条");
  await composer.press("Control+Enter");
  await expect(hint).toHaveText("正在打断，停下后马上发出…");
  await expect.poll(() => !!events).toBe(true);
  events!.send(JSON.stringify({ seq: 1_000_000, at: createdAt, type: "item.updated", item: { ...first, state: "interrupted", endedAt: createdAt } }));
  events!.send(JSON.stringify({ seq: 1_000_001, at: createdAt, type: "item.appended", item: next }));
  continueSend();
  await expect(hint).toHaveText("本轮结束后发出 · Ctrl+Enter 立即发送");
  await expect(page.getByRole("button", { name: "打断", exact: true })).toBeEnabled();
  await screenshot(app, "studio", "antigravity-interrupt", page);

  await page.route(`**/api/sessions/${session.id}/mcp`, (route) => route.fulfill({ json: {
    sessionId: session.id, runtime: "antigravity", perSession: true, live: true, loadLocal: true,
    entries: [
      { name: "docs", source: "studio", on: true, inherited: true, summary: "", status: { status: "configured", at: createdAt } },
      { name: "legacy", source: "studio", on: true, inherited: true, summary: "", status: { status: "unsupported", at: createdAt, error: "不支持 SSE" } },
    ],
  } }));
  await page.getByTestId("switch-mcp").click();
  await expect(page.getByTestId("mcp-tray-docs")).toContainText("已传给会话");
  await expect(page.getByTestId("mcp-tray-legacy")).toContainText("不支持此连接");
  await expect(page.getByTestId("mcp-tray-legacy").getByTestId("mcp-status")).toHaveAttribute("title", "不支持 SSE");
  await screenshot(app, "studio", "antigravity-mcp-status", page);
});

test("Antigravity can be set up without an existing account, and a pending Google sign-in can be completed after reopening settings", async () => {
  studio = await launchStudio();
  const { page, app } = studio;

  const installed: AntigravityStatus["runtime"] = { path: "C:/Users/Demo/AppData/Roaming/AMO/antigravity/agy.exe", version: "1.5.12", source: "managed", managedVersion: "1.5.12", latestVersion: "1.5.12", installing: false };
  let runtime: AntigravityStatus["runtime"] = { path: null, version: null, source: null, managedVersion: null, latestVersion: null, installing: false };
  let readsDuringInstall = 0;
  const account = { id: "demo", label: "个人账号", enabled: true, method: "oauth-personal", binaryPath: null, project: null, location: null, keySaved: false, signedIn: false };
  const login = { id: "login-demo", accountId: account.id, phase: "waiting", url: "https://example.com/sign-in", needsCode: true };
  let phase: "empty" | "configured" | "waiting" | "signed-in" = "empty";
  let received: unknown;
  // Replace the Google callback at the Host boundary. No real browser or saved credentials are involved.
  await page.route(/\/api\/antigravity(?:\/.*)?$/, async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (method === "POST" && pathname.endsWith("/install")) {
      runtime = { ...runtime, phase: "downloading", installing: true };
    } else if (method === "GET" && pathname.endsWith("/antigravity") && runtime.installing && ++readsDuringInstall >= 2) {
      runtime = installed;
    } else if (method === "PUT" && pathname.endsWith("/accounts")) {
      received = route.request().postDataJSON();
      phase = "configured";
    } else if (method === "POST" && pathname.endsWith("/login")) {
      phase = "waiting";
      return route.fulfill({ json: login });
    } else if (method === "POST" && pathname.endsWith("/login/complete")) {
      received = route.request().postDataJSON();
      phase = "signed-in";
    }
    const signedIn = phase === "signed-in";
    await route.fulfill({ json: { runtime, accounts: phase === "empty" ? [] : [{ ...account, signedIn, ...(signedIn ? { email: "demo@example.com" } : {}), ...(phase === "waiting" ? { login } : {}) }] } });
  });

  const open = async () => {
    await page.getByRole("button", { name: "设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "设置", exact: true });
    await dialog.getByRole("tab", { name: "模型" }).click();
    await dialog.getByRole("button", { name: /^Antigravity/ }).click();
    return dialog;
  };
  await page.getByTestId("new-task").click();
  await page.getByTestId("draft-model-trigger").click();
  const connect = page.getByTestId("model-drawer").getByRole("button", { name: "连接 Antigravity" });
  await expect(connect.locator('[data-model-icon="antigravity"]')).toBeVisible();
  await connect.click();
  const setup = page.getByRole("dialog", { name: "连接 Antigravity" });
  await expect(setup.getByRole("region", { name: "Antigravity 运行时" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(setup).toHaveCount(0);
  await backToBoard(page);
  let dialog = await open();
  const runtimeRegion = dialog.getByRole("region", { name: "Antigravity 运行时" });
  await expect(runtimeRegion).toContainText("未找到 agy");
  await screenshot(app, "studio", "antigravity-setup", page);
  await runtimeRegion.getByRole("button", { name: "安装 Antigravity", exact: true }).click();
  await expect(runtimeRegion.getByRole("button", { name: "取消安装" })).toBeVisible();
  await expect(runtimeRegion).toContainText("1.5.12");
  await dialog.getByRole("button", { name: "添加账号" }).click();
  await dialog.getByLabel("账号名称").fill("个人账号");
  await dialog.getByRole("button", { name: "保存账号" }).click();
  await expect(dialog.getByRole("button", { name: "登录 Google" })).toBeEnabled();
  expect(received).toMatchObject({ label: "个人账号", method: "oauth-personal" });
  await dialog.getByRole("button", { name: "登录 Google" }).click();
  await expect(dialog.getByLabel("授权码或回调地址")).toBeVisible();
  await screenshot(app, "studio", "antigravity-login", page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  dialog = await open();
  await dialog.getByLabel("授权码或回调地址").fill("demo-code");
  await dialog.getByRole("button", { name: "完成登录" }).click();
  await expect(dialog.getByText("demo@example.com", { exact: true })).toBeVisible();
  expect(received).toEqual({ id: "login-demo", code: "demo-code" });
  await screenshot(app, "studio", "antigravity-account", page);
});

test("MCP settings show Antigravity global servers and respect Studio choices", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  writeFileSync(join(studio.dataDir, "test-agy-mcp.json"), JSON.stringify({ mcpServers: {
    "antigravity-docs": { serverUrl: "https://example.invalid/mcp", headers: { Authorization: "fixture-only-token" } },
    "antigravity-index": { command: "fixture-only-command", disabled: true },
  } }));
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  await dialog.getByRole("tab", { name: "MCP", exact: true }).click();
  const docs = dialog.getByTestId("mcp-entry-antigravity-docs");
  await expect(docs).toContainText("Antigravity 全局配置");
  await expect(docs.getByTestId("mcp-choice-antigravity-docs-follow")).toHaveText("默认（开）");
  await expect(dialog.getByTestId("mcp-entry-antigravity-index")).toContainText("默认（关）");
  expect(JSON.stringify(await studio.api<McpState>("GET", "/api/mcp"))).not.toContain("fixture-only");
  await screenshot(app, "studio", "antigravity-mcp-inheritance", page);
  await docs.getByTestId("mcp-choice-antigravity-docs-off").click();
  await expect(docs.getByTestId("mcp-choice-antigravity-docs-off")).toHaveAttribute("aria-checked", "true");
  const loadLocal = dialog.getByTestId("mcp-load-local");
  await loadLocal.click();
  await expect(loadLocal).not.toBeChecked();
  await expect(docs).toHaveCount(0);
  await loadLocal.click();
  await expect(loadLocal).toBeChecked();
  await expect(docs.getByTestId("mcp-choice-antigravity-docs-off")).toHaveAttribute("aria-checked", "true");
});

test("new sessions keep the chosen Antigravity model and its supported thinking level", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const profile: ModelProfile = { id: "antigravity:demo", label: "Antigravity · 个人账号", runtime: "antigravity", provider: "antigravity", model: null, custom: true };
  const choices: ProfileChoices = {
    profileId: profile.id,
    models: [
      { id: "flash-test", label: "Gemini Flash", efforts: ["low"], defaultEffort: "low", isDefault: true },
      { id: "pro-test", label: "Gemini Pro", efforts: ["medium", "high"], defaultEffort: "medium" },
    ],
    permissions: [{ id: "ask", label: "每次询问", description: "操作前询问你" }],
    defaultPermission: "ask",
    source: "cli",
  };

  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("测试项目") });
  await studio.api("POST", "/api/tasks", { title: "测试模型选择", workspaceId: ws.id, firstSession: { profileId: "codex-mock" } });
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json() as StateSnapshot;
    await route.fulfill({ response, json: { ...state, profiles: [...state.profiles, profile] } });
  });
  await page.route((url) => decodeURIComponent(url.pathname) === `/api/profiles/${profile.id}/choices`, (route) => route.fulfill({ json: choices }));
  await page.route((url) => url.pathname === "/api/mcp/offer" && url.searchParams.get("profile") === profile.id, (route) => route.fulfill({ json: { entries: [], perSession: true } }));
  await page.route((url) => url.pathname === "/api/usage", (route) => route.fulfill({ json: [{
    profileId: profile.id, label: profile.label, note: null, updatedAt: new Date().toISOString(),
    windows: [{ label: "Gemini · 5 小时", usedPercent: 20, resetsAt: null }],
  }] }));
  await page.reload();
  await page.getByTestId("task-card").filter({ hasText: "测试模型选择" }).click();
  await page.getByTestId("new-session-toggle").click();
  const dialog = page.getByTestId("new-session-dialog");
  await dialog.getByTestId("all-models").click();
  await dialog.getByRole("group", { name: profile.label, exact: true }).getByRole("button", { name: "Gemini Pro" }).click();
  const effort = dialog.getByRole("group", { name: "思考强度" });
  await expect(effort.getByRole("button")).toHaveCount(2);
  await expect(effort.getByRole("button", { name: "低", exact: true })).toHaveCount(0);
  await effort.getByRole("button", { name: "高", exact: true }).click();
  await expect(dialog.getByTestId("new-session-mcp")).toContainText("Studio 自带的 amo 一直都在");
  await screenshot(app, "studio", "antigravity-model", page);

  await page.route(/\/api\/tasks\/[^/]+\/sessions$/, (route) => route.fulfill({ status: 400, json: { error: { code: "bad_request", message: "测试用会话" } } }));
  const request = page.waitForRequest((r) => r.method() === "POST" && /\/api\/tasks\/[^/]+\/sessions$/.test(new URL(r.url()).pathname));
  await dialog.getByRole("button", { name: "开始新会话" }).click();
  expect((await request).postDataJSON()).toMatchObject({ profileId: profile.id, options: { model: "pro-test", effort: "high" } });
  await expect(dialog.getByRole("button", { name: "开始新会话" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await backToBoard(page);

  await page.getByRole("button", { name: "设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "设置", exact: true });
  await settings.getByRole("tab", { name: "模型", exact: true }).click();
  await settings.getByTestId("models-nav-quick").click();
  await settings.getByTestId("quick-profile").selectOption(profile.id);
  await expect(settings.getByTestId("quick-model").locator('option[value="pro-test"]')).toHaveText("Gemini Pro");
  await settings.getByTestId("models-nav-presets").click();
  await settings.getByLabel("预设的模型").selectOption(profile.id);
  await settings.getByRole("combobox", { name: "型号", exact: true }).selectOption("pro-test");
  await expect(settings.getByRole("combobox", { name: "思考强度", exact: true }).locator('option[value="high"]')).toHaveText("高");
  await settings.getByRole("tab", { name: "子会话", exact: true }).click();
  await expect(settings.getByTestId("subsession-channel").filter({ hasText: profile.label }).getByTestId("subsession-chip").filter({ hasText: "Gemini Pro" })).toBeVisible();
  await settings.getByRole("tab", { name: "额度", exact: true }).click();
  const quota = settings.getByTestId("quota-row").filter({ hasText: profile.label });
  await expect(quota).toContainText("剩 80%");
  await expect(quota.locator('[data-model-icon="antigravity"]')).toBeVisible();
  await settings.getByRole("button", { name: "关闭设置" }).click();

  await page.getByTestId("new-task").click();
  await page.getByTestId("draft-model-trigger").click();
  await page.getByTestId("model-drawer").locator(`[aria-label="${profile.label}"]`).getByRole("option", { name: "Gemini Pro" }).click();
  const trigger = page.getByTestId("draft-model-trigger");
  await expect(trigger).toContainText("Gemini Pro");
  await expect(trigger.locator('[data-model-icon="antigravity"]')).toBeVisible();
  const upload = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/attachments");
  await page.getByTestId("draft-attach-input").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("用于测试的文本附件") });
  const uploaded = new URL((await upload).url());
  expect(uploaded.searchParams.get("kind")).toBe("antigravity");
  expect(uploaded.searchParams.get("type")).toBe("text/plain");
  await expect(page.getByTestId("attach-media")).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("attach-media")).toContainText("notes.txt");
  await expect(page.getByTestId("attach-tray").locator("img")).toHaveCount(0);

  await page.getByTestId("draft-model-trigger").click();
  await page.getByTestId("model-drawer").locator('[aria-label="Mock Claude"]').getByRole("option").first().click();
  const create = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/tasks");
  await page.route("**/api/tasks", (route) => route.fulfill({ status: 400, json: { error: { code: "bad_request", message: "测试用任务" } } }));
  await page.getByLabel("第一句话").fill("看下这个附件");
  await page.getByLabel("第一句话").press("Enter");
  const first = (await create).postDataJSON().firstSession;
  expect(first).toMatchObject({ profileId: "claude-mock", text: expect.stringContaining("notes.txt") });
  expect(first.attachments).toBeUndefined();
});
