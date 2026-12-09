import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Session, Task, Workspace } from "@amo-studio/protocol";
import { listenInStudioRange } from "@amo-studio/testkit";
import { launchStudio, screenshot, type Studio, scopeNav } from "../support/studio.js";

let studio: Studio | undefined;
test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("opens in Orca's workbench, the only layout, and folds its sidebar", async () => {
  // The classic layout is gone (2026-12-08, plans/orca-ui.md): no switch, and an old saved choice of it is ignored.
  studio = await launchStudio();
  const { page, app } = studio;
  await page.evaluate(() => localStorage.setItem("amo.layout.mode", "classic"));
  await page.reload();
  await expect(page.getByTestId("orca-workbench")).toBeVisible();
  await expect(page.getByRole("button", { name: /切回经典|工作台布局/ })).toHaveCount(0);
  await expect(page.getByTestId("host-status")).toHaveText("Host 运行中");
  // Projects and their tasks in the sidebar, as Orca's repos and workspace cards; the ＋ menu of a pane.
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("orca-shell") });
  await studio.api("POST", "/api/workspaces", { path: studio.workspace("second-project") });
  for (const title of ["整理导入流程", "复核导出清单"]) await studio.api("POST", "/api/tasks", { title, workspaceId: workspace.id });
  const nav = page.getByRole("complementary", { name: "工作台导航" });
  await expect(nav.getByTestId("scope-ws-orca-shell")).toBeVisible();
  await nav.locator(".wb-tree-title").filter({ hasText: "整理导入流程" }).click();
  await expect(page.getByRole("tab", { name: "整理导入流程" })).toHaveAttribute("aria-selected", "true");
  await screenshot(app, "studio", "orca-shell", page);
  await page.getByRole("button", { name: "新建标签" }).first().click();
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "终端", exact: true })).toBeVisible();
  await screenshot(app, "studio", "orca-shell-add-menu", page);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "收起工作台导航" }).click();
  await expect(page.getByRole("complementary", { name: "工作台导航" })).toHaveCount(0);
  await screenshot(app, "studio", "orca-shell-folded", page);
  await page.getByRole("button", { name: "展开工作台导航" }).click();
  await expect(page.getByRole("complementary", { name: "工作台导航" })).toBeVisible();
});

test("selects the already open conversation from another pane without replacing either draft", async () => {
  studio = await launchStudio();
  const { page } = studio;
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("split-drafts") });
  const { task } = await studio.api<{ task: Task }>("POST", "/api/tasks", { title: "同一个任务", workspaceId: workspace.id });
  for (const title of ["会话甲", "会话乙"]) {
    await studio.api("POST", `/api/tasks/${task.id}/sessions`, { title, profileId: "codex-mock" });
  }
  const nav = page.getByRole("complementary", { name: "工作台导航" });
  await nav.locator(".wb-tree-session").filter({ hasText: "会话甲" }).click();
  await page.getByRole("button", { name: "左右分屏" }).click();
  await nav.locator(".wb-tree-session").filter({ hasText: "会话乙" }).click();

  const panes = page.getByTestId("workbench-pane");
  const left = panes.nth(0);
  const right = panes.nth(1);
  const leftDraft = left.getByRole("textbox", { name: "输入消息" });
  const rightDraft = right.getByRole("textbox", { name: "输入消息" });
  await leftDraft.fill("甲的草稿");
  await rightDraft.fill("乙的草稿");
  // (The session list is open: e2e starts with it shown, support/studio.ts.)
  await expect(right.getByTestId("sessions-toggle")).toHaveAttribute("aria-pressed", "true");
  await right.getByTestId("session-row").filter({ hasText: "会话甲" }).click();

  await expect(left).toHaveAttribute("data-active", "true");
  await expect(right.getByRole("tab", { name: "会话乙" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "会话甲" })).toHaveCount(1);
  await expect(leftDraft).toHaveValue("甲的草稿");
  await expect(rightDraft).toHaveValue("乙的草稿");
  await page.reload();
  await expect(leftDraft).toHaveValue("甲的草稿");
  await expect(rightDraft).toHaveValue("乙的草稿");
});

test("keeps the minimum pane dimensions when a splitter is adjusted with the keyboard", async () => {
  studio = await launchStudio();
  const { page } = studio;
  const panes = page.getByTestId("workbench-pane");
  await page.getByRole("button", { name: "左右分屏" }).click();
  await panes.first().getByRole("button", { name: "上下分屏" }).click();
  const splitter = (orientation: "horizontal" | "vertical") =>
    page.getByRole("separator", { name: "调整分屏大小" }).and(page.locator(`[aria-orientation=${orientation}]`));
  for (let step = 0; step < 8; step++) await splitter("vertical").press("ArrowLeft");
  for (let step = 0; step < 8; step++) await splitter("horizontal").press("ArrowUp");
  await expect.poll(async () => (await panes.first().boundingBox())!.width).toBeGreaterThanOrEqual(280);
  await expect.poll(async () => (await panes.first().boundingBox())!.height).toBeGreaterThanOrEqual(220);
  for (let step = 0; step < 16; step++) await splitter("vertical").press("ArrowRight");
  for (let step = 0; step < 16; step++) await splitter("horizontal").press("ArrowDown");
  await expect.poll(async () => (await panes.nth(2).boundingBox())!.width).toBeGreaterThanOrEqual(280);
  await expect.poll(async () => (await panes.nth(1).boundingBox())!.height).toBeGreaterThanOrEqual(220);

  await splitter("vertical").dblclick();
  await panes.nth(2).getByRole("button", { name: "左右分屏" }).click();
  await expect(panes).toHaveCount(4);
  for (let step = 0; step < 8; step++) await splitter("vertical").last().press("ArrowRight");
  await expect.poll(async () => (await panes.last().boundingBox())!.width).toBeGreaterThanOrEqual(280);
  for (let step = 0; step < 8; step++) await splitter("vertical").first().press("ArrowRight");
  await expect.poll(async () => (await panes.last().boundingBox())!.width).toBeGreaterThanOrEqual(280);
});

test("opens real AMO sessions in separate panes and restores the layout", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("orca-project") });
  for (const title of ["整理导入流程", "复核导出清单"]) {
    await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title, workspaceId: workspace.id, firstSession: { profileId: "codex-mock", text: title } });
  }
  const nav = page.getByRole("complementary", { name: "工作台导航" });
  await nav.locator(".wb-tree-title").filter({ hasText: "整理导入流程" }).click();
  await expect(page.getByTestId("workbench-pane").getByTestId("msg-agent")).toContainText("MOCK: 整理导入流程", { timeout: 30_000 });
  await page.getByRole("button", { name: "左右分屏" }).click();
  await nav.locator(".wb-tree-title").filter({ hasText: "复核导出清单" }).click();
  const panes = page.getByTestId("workbench-pane");
  await expect(panes).toHaveCount(2);
  await expect(panes.nth(1).getByTestId("msg-agent")).toContainText("MOCK: 复核导出清单", { timeout: 30_000 });
  await panes.nth(1).getByRole("textbox", { name: "输入消息" }).fill("给我看具体清单");
  await screenshot(app, "studio", "orca-workbench", page);
  // Orca's palette follows the root's .dark / .light (lib/theme.ts sets both with data-theme).
  await page.evaluate(() => { const root = document.documentElement; root.dataset.theme = "dark"; root.classList.replace("light", "dark") || root.classList.add("dark"); });
  await screenshot(app, "studio", "orca-workbench-dark", page);

  await page.reload();
  await expect(panes).toHaveCount(2);
  await expect(panes.nth(0).getByTestId("msg-agent")).toContainText("MOCK: 整理导入流程");
  await expect(panes.nth(1).getByRole("textbox", { name: "输入消息" })).toHaveValue("给我看具体清单");
  // The other panes and a dialog, in the workbench's palette (2026-12-08).
  await page.evaluate(() => { const root = document.documentElement; root.dataset.theme = "light"; root.classList.replace("dark", "light") || root.classList.add("light"); });
  await panes.nth(0).getByTestId("new-session-toggle").click();
  await expect(page.getByTestId("new-session-dialog")).toBeVisible();
  await screenshot(app, "studio", "orca-workbench-dialog", page);
  await page.keyboard.press("Escape");
  await nav.getByRole("button", { name: /^总览/ }).click();
  await expect(page.getByRole("tab", { name: "总览" })).toBeVisible();
  await screenshot(app, "studio", "orca-workbench-overview", page);
  await page.getByRole("tab", { name: "任务看板" }).click();
  await screenshot(app, "studio", "orca-workbench-board", page);
  await expect(page.getByTestId("host-status")).toHaveText("Host 运行中");
});

test("runs a project terminal and keeps its output when switching workbench tabs", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("local-terminal") });
  // Tools open from a pane's ＋, as Orca opens a terminal or a browser (2026-12-08).
  await page.getByTestId("workbench-pane").last().getByRole("button", { name: "新建标签" }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "终端", exact: true }).click();
  const terminal = page.getByRole("region", { name: "内嵌终端" });
  await expect(terminal.getByRole("status")).toHaveText("终端运行中");
  await terminal.locator(".xterm-helper-textarea").focus();
  const isWindows = process.platform === "win32";
  await page.keyboard.type(isWindows ? "Write-Output ('AMO-' + 'PTY-OK')" : "printf '%s%s\\n' AMO- PTY-OK");
  await page.keyboard.press("Enter");
  await expect(terminal.locator(".xterm-rows")).toContainText("AMO-PTY-OK");
  await page.getByRole("tab", { name: "任务看板" }).click();
  await expect(terminal).toBeHidden();
  await page.getByRole("tab", { name: "local-terminal" }).click();
  await expect(terminal.locator(".xterm-rows")).toContainText("AMO-PTY-OK");
  await page.getByRole("button", { name: "左右分屏" }).click();
  const emptyPane = page.getByTestId("workbench-pane").nth(1);
  await page.locator(".wb-tab").filter({ has: page.getByRole("tab", { name: "local-terminal" }) }).dragTo(emptyPane.locator(".wb-pane-chrome"));
  await expect(emptyPane.getByRole("region", { name: "内嵌终端" }).locator(".xterm-rows")).toContainText("AMO-PTY-OK");
  await screenshot(app, "studio", "orca-workbench-terminal", page);
  await terminal.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("exit 7");
  await page.keyboard.press("Enter");
  await expect(terminal.getByRole("status")).toHaveText("终端已退出 · 7");
});

test("opens a local development page in an isolated browser tab", async () => {
  const web = createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end("<title>工作台网页验收</title><main><h1>本地网页</h1></main>");
  });
  const port = await listenInStudioRange(web);
  const url = `http://127.0.0.1:${port}/`;
  try {
    studio = await launchStudio();
    const { page, app } = studio;
      // Tools open from a pane's ＋, as Orca opens a terminal or a browser (2026-12-08).
    await page.getByTestId("workbench-pane").last().getByRole("button", { name: "新建标签" }).click();
    await page.getByRole("menu").getByRole("menuitem", { name: "浏览器", exact: true }).click();
    const address = page.getByRole("textbox", { name: "网页地址" });
    await address.fill(url);
    await address.press("Enter");
    await expect(page.getByRole("button", { name: "检视元素" })).toBeEnabled();
    expect(await app.evaluate(async (electron, site) => {
      const guest = electron.webContents.getAllWebContents().find((candidate) => candidate.getURL() === site);
      return guest?.executeJavaScript("({ title: document.title, desktopBridge: typeof window.amo })");
    }, url)).toEqual({ title: "工作台网页验收", desktopBridge: "undefined" });
    await expect.poll(() => page.locator(".workbench-browser-viewport").evaluate((node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      const occluder = document.querySelector("[aria-modal='true'], .modal-backdrop, .context-menu, [data-hide-workbench-browser]");
      const left = Math.max(0, Math.ceil(x));
      const top = Math.max(0, Math.ceil(y));
      const right = Math.min(window.innerWidth, Math.floor(x + width));
      const bottom = Math.min(window.innerHeight, Math.floor(y + height));
      const edgeHits = [[left, top], [right - 1, top], [left, bottom - 1], [right - 1, bottom - 1]].map(([a, b]) => {
        const match = document.elementFromPoint(a!, b!);
        return node.contains(match) ? "viewport" : match?.className ?? null;
      });
      return {
        visible: document.visibilityState,
        area: width > 0 && height > 0,
        hit: node.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
        occluder: occluder?.className ?? null,
        edgeHits,
      };
    })).toEqual({ visible: "visible", area: true, hit: true, occluder: null, edgeHits: ["viewport", "viewport", "viewport", "viewport"] });
    await expect.poll(() => app.evaluate((electron, site) => {
      const owner = electron.BrowserWindow.getAllWindows().find((window) => window.getTitle() === "AMO Studio");
      return owner?.contentView.children.some((view) => "webContents" in view && (view as Electron.WebContentsView).webContents.getURL() === site && view.getVisible()) ?? false;
    }, url)).toBe(true);
    await page.getByRole("button", { name: "检视元素" }).click();
    await expect(page.getByRole("status").filter({ hasText: "点选网页上的元素" })).toBeVisible();
    await page.getByRole("button", { name: "取消检视" }).click();
    await page.getByRole("button", { name: new RegExp(`关闭标签 127.0.0.1:${port}`) }).click();
    await expect.poll(() => app.evaluate((electron, site) => electron.webContents.getAllWebContents().some((candidate) => candidate.getURL() === site), url)).toBe(false);
  } finally {
    await new Promise<void>((resolve) => web.close(() => resolve()));
  }
});

test("opens and reuses the named agent's real conversation", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  await page.getByRole("button", { name: "智能体", exact: true }).click();
  await page.getByRole("button", { name: "新建智能体", exact: true }).first().click();
  await page.getByRole("textbox", { name: "名称", exact: true }).fill("导出审阅员");
  await page.getByRole("combobox", { name: "模型渠道" }).selectOption("codex-mock");
  await page.getByRole("textbox", { name: "角色指令" }).fill("检查导出任务的清单。");
  await page.getByRole("textbox", { name: "记忆" }).fill("保留每次审阅的验收结果。");
  await page.getByRole("button", { name: "保存档案" }).click();
  await expect(page.getByRole("heading", { name: "导出审阅员" })).toBeVisible();
  await screenshot(app, "studio", "orca-workbench-bot", page);
  await page.getByRole("button", { name: "打开常驻会话" }).click();
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("检查目前的导出清单");
  await composer.press("Enter");
  await expect(page.getByTestId("msg-agent")).toContainText("MOCK: 检查目前的导出清单", { timeout: 30_000 });
  await page.getByRole("tab", { name: "智能体" }).click();
  await page.getByRole("button", { name: "打开常驻会话" }).click();
  await expect(page.getByTestId("msg-agent")).toContainText("MOCK: 检查目前的导出清单");
  expect((await studio.api<{ sessions: Session[] }>("GET", "/api/state")).sessions).toHaveLength(1);
});

test("references a project file by dropping it into another pane's composer", async () => {
  // Without the 检查器: in a half-width pane it is a drawer over the conversation, its composer too.
  studio = await launchStudio({ taskSidebar: false });
  const { page } = studio;
  const folder = studio.workspace("workbench-files");
  await writeFile(join(folder, "review-checklist.md"), "# Review checklist");
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: folder });
  await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", {
    title: "文件验收", workspaceId: workspace.id, firstSession: { profileId: "codex-mock", text: "文件验收" },
  });
  await page.locator(".wb-tree-title").filter({ hasText: "文件验收" }).click();
  await page.getByRole("button", { name: "左右分屏" }).click();
  // Tools open from a pane's ＋, as Orca opens a terminal or a browser (2026-12-08).
  await page.getByTestId("workbench-pane").last().getByRole("button", { name: "新建标签" }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "文件", exact: true }).click();
  const file = page.getByRole("button", { name: "review-checklist.md" });
  await expect(file).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await file.dragTo(page.getByRole("textbox", { name: "输入消息" }));
  await expect(page.getByTestId("file-chip")).toContainText("review-checklist.md");
  await screenshot(studio.app, "studio", "orca-workbench-files", page);
});
