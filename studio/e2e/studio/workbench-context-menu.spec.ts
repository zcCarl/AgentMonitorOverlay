import { expect, test } from "@playwright/test";
import type { Session, SessionItem, StateSnapshot, Task, Topic, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

let studio: Studio;
test.beforeEach(async () => { studio = await launchStudio(); });
test.afterEach(async () => { await studio?.close(); });

async function setup() {
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("row-menu") });
  const addTask = (title: string) => studio.api<{ task: Task }>("POST", "/api/tasks", { title, workspaceId: workspace.id });
  const { task } = await addTask("菜单目标");
  const { task: other } = await addTask("原来的任务");
  const addSession = (taskId: string, title: string) => studio.api<Session>("POST", `/api/tasks/${taskId}/sessions`, { title, profileId: "codex-mock" });
  const first = await addSession(task.id, "会话甲");
  const second = await addSession(task.id, "会话乙");
  await addSession(other.id, "保留草稿");
  const { page } = studio;
  const nav = page.getByRole("complementary", { name: "工作台导航" });
  const row = (name: string) => nav.getByRole("button", { name: new RegExp(name) });
  const menu = (name: string) => page.getByRole("menu", { name, exact: true });
  const state = () => studio.api<StateSnapshot>("GET", "/api/state");
  return { page, nav, row, menu, task, other, first, second, state };
}

test("右键归档会话和任务，保持当前会话和草稿", async () => {
  const { page, row, menu, task, first, second, state } = await setup();
  await row("保留草稿").click();
  await page.getByRole("textbox", { name: "输入消息" }).fill("这条草稿应保留");
  await row("会话甲").click({ button: "right" });
  await expect(menu("会话操作")).toBeVisible();
  await expect(menu("任务操作")).toHaveCount(0);
  await screenshot(studio.app, "studio", "workbench-session-context-menu", page);
  await menu("会话操作").getByRole("menuitem", { name: "归档会话" }).click();
  await expect(row("会话甲")).toHaveCount(0);
  await expect(row("会话乙")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue("这条草稿应保留");
  await expect.poll(async () => (await state()).sessions.find((session) => session.id === first.id)?.archivedAt).toBeTruthy();

  await row("会话乙").focus();
  await page.keyboard.press("Shift+F10");
  await page.keyboard.press("Escape");
  await expect(row("会话乙")).toBeFocused();
  await page.keyboard.press("Shift+F10");
  await menu("会话操作").getByRole("menuitem", { name: "归档会话" }).click();
  await expect(row("会话乙")).toHaveCount(0);
  await expect(row("菜单目标")).toBeVisible();
  await expect(row("菜单目标")).toBeFocused();
  await row("菜单目标").focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu("任务操作")).toBeVisible();
  await screenshot(studio.app, "studio", "workbench-task-context-menu", page);
  await menu("任务操作").getByRole("menuitem", { name: "归档任务", exact: true }).click();
  await expect(row("菜单目标")).toHaveCount(0);
  await expect.poll(async () => (await state()).tasks.find((item) => item.id === task.id)?.archivedAt).toBeTruthy();
  await expect.poll(async () => (await state()).sessions.find((item) => item.id === second.id)?.archivedAt).toBeTruthy();
});

test("多选只归档所选会话或任务", async () => {
  const { row, menu, page, state, task, other } = await setup();
  await row("会话甲").click({ button: "right" });
  await menu("会话操作").getByRole("menuitem", { name: "多选会话" }).click();
  await page.getByRole("checkbox", { name: "选择会话 会话乙" }).check();
  await page.getByRole("button", { name: "归档所选会话（2）" }).click();
  await expect(row("会话甲")).toHaveCount(0);
  await expect(row("会话乙")).toHaveCount(0);
  await expect(row("保留草稿")).toBeVisible();
  await expect(row("菜单目标")).toBeVisible();

  await row("菜单目标").click({ button: "right" });
  await menu("任务操作").getByRole("menuitem", { name: "多选任务" }).click();
  await page.getByRole("checkbox", { name: "选择任务 原来的任务" }).check();
  await page.getByRole("button", { name: "归档所选任务（2）" }).click();
  await expect(row("菜单目标")).toHaveCount(0);
  await expect(row("原来的任务")).toHaveCount(0);
  await expect.poll(async () => (await state()).tasks.filter((item) => [task.id, other.id].includes(item.id) && item.archivedAt).length).toBe(2);
  await expect.poll(async () => (await state()).sessions.filter((item) => item.taskId === other.id && item.archivedAt).length).toBe(1);
});

test("批量归档部分失败后可以重试", async () => {
  const { row, menu, page, task } = await setup();
  const failedArchive = `**/api/tasks/${task.id}/archive`;
  await page.route(failedArchive, (route) => route.abort());
  await row("菜单目标").click({ button: "right" });
  await menu("任务操作").getByRole("menuitem", { name: "多选任务" }).click();
  await page.getByRole("checkbox", { name: "选择任务 原来的任务" }).check();
  await page.getByRole("button", { name: "归档所选任务（2）" }).click();
  await expect(row("原来的任务")).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "选择任务 菜单目标" })).toBeChecked();
  await expect(page.getByText(/1 个失败/)).toBeVisible();
  await page.unroute(failedArchive);
  await page.getByRole("button", { name: "归档所选任务（1）" }).click();
  await expect(row("菜单目标")).toHaveCount(0);
});

test("从左栏改名、改状态、移到专题、置顶、复制和新建会话", async () => {
  const { row, menu, page, state, task, first } = await setup();
  const topic = await studio.api<Topic>("POST", "/api/topics", { title: "右键新专题" });
  const taskMenu = async (action: string) => {
    await row("菜单目标").click({ button: "right" });
    await menu("任务操作").getByRole("menuitem", { name: action }).click();
  };
  await row("菜单目标").click({ button: "right" });
  await menu("任务操作").getByRole("menuitem", { name: "改状态 待办" }).hover();
  await menu("改状态 待办").getByRole("menuitemradio", { name: "待审阅" }).click();
  await expect.poll(async () => (await state()).tasks.find((item) => item.id === task.id)?.column).toBe("review");
  await taskMenu("移到专题…");
  await page.getByRole("option", { name: /右键新专题/ }).click();
  await expect.poll(async () => (await state()).tasks.find((item) => item.id === task.id)?.topicId).toBe(topic.id);
  await taskMenu("在 Focus 中置顶");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("amo.focusPinned") ?? "[]"))).toContain(task.id);
  await taskMenu("取消 Focus 置顶");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("amo.focusPinned") ?? "[]"))).not.toContain(task.id);
  await taskMenu("复制任务编号");
  const copied = () => studio.app.evaluate(() => (globalThis as { __amoCopied?: string[] }).__amoCopied?.at(-1));
  await expect.poll(copied).toContain(task.id);
  await row("会话甲").click({ button: "right" });
  await menu("会话操作").getByRole("menuitem", { name: "复制会话引用" }).click();
  await expect.poll(copied).toContain(first.id);
  await row("会话甲").click({ button: "right" });
  await menu("会话操作").getByRole("menuitem", { name: "重命名会话…" }).click();
  await page.getByRole("textbox", { name: "会话名" }).fill("改名后的会话");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(row("改名后的会话")).toBeVisible();
  await studio.api("PATCH", `/api/tasks/${task.id}`, { firstMessage: "先保留这段待办草稿" });
  await taskMenu("新会话…");
  await page.getByRole("textbox", { name: "会话名称" }).fill("从左边新建");
  await page.getByRole("button", { name: "开始新会话" }).click();
  await expect.poll(async () => (await state()).sessions.find((item) => item.title === "从左边新建")?.taskId).toBe(task.id);
  await expect(page.getByRole("textbox", { name: "输入消息" })).toHaveValue("先保留这段待办草稿");
  await expect.poll(async () => (await state()).tasks.find((item) => item.id === task.id)?.firstMessage).toBeUndefined();
  await taskMenu("重命名任务…");
  await page.getByRole("textbox", { name: "任务名" }).fill("改名后的任务");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(row("改名后的任务")).toBeVisible();
});

test("对未打开的会话分屏、停止和打开分支", async () => {
  const { row, menu, page, state, first, second } = await setup();
  await row("保留草稿").click();
  await page.getByRole("textbox", { name: "输入消息" }).fill("左侧草稿");
  await row("会话甲").click({ button: "right" });
  await menu("会话操作").getByRole("menuitem", { name: "在右侧分屏打开" }).click();
  const panes = page.getByTestId("workbench-pane");
  await expect(panes).toHaveCount(2);
  await expect(panes.first().getByRole("textbox", { name: "输入消息" })).toHaveValue("左侧草稿");
  await expect(panes.last().getByRole("tab", { selected: true })).toHaveText("会话甲");
  // Shrink the right pane below the existing minimum, then check the menu uses the same limit as the title bar.
  await page.locator('[aria-label="调整分屏大小"]').press("ArrowRight");
  await page.locator('[aria-label="调整分屏大小"]').press("ArrowRight");
  await expect(panes.last().getByRole("button", { name: "左右分屏" })).toBeDisabled();
  await row("会话乙").click({ button: "right" });
  await expect(menu("会话操作").getByRole("menuitem", { name: "在右侧分屏打开" })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");

  await studio.api("POST", `/api/sessions/${second.id}/messages`, { text: "[[slow]]" });
  await expect.poll(async () => (await state()).sessions.find((s) => s.id === second.id)?.status).toBe("running");
  await row("会话乙").click({ button: "right" });
  await menu("会话操作").getByRole("menuitem", { name: "停止生成" }).click();
  await expect.poll(async () => (await studio.api<SessionItem[]>("GET", `/api/sessions/${second.id}/items`))
    .some((item) => item.type === "turn" && item.state === "interrupted")).toBe(true);
  await expect(panes.last().getByRole("tab", { selected: true })).toHaveText("会话甲");

  await studio.api("POST", `/api/sessions/${first.id}/messages`, { text: "给分支的原会话" });
  await expect.poll(async () => (await studio.api<SessionItem[]>("GET", `/api/sessions/${first.id}/items`))
    .some((item) => item.type === "turn" && item.state === "completed")).toBe(true);
  await row("会话甲").click({ button: "right" });
  await menu("会话操作").getByRole("menuitem", { name: "从最新一轮分支…" }).click();
  await expect(page.getByTestId("fork-dialog")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "标题" })).toHaveValue(/会话甲.*分支/);
});

test("深色窄窗底部的菜单保留归档入口", async () => {
  const { page, nav, row, menu, task } = await setup();
  await studio.app.evaluate(({ BrowserWindow }, url) => {
    const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL() === url);
    if (!window) throw new Error("Could not find Studio's main window");
    window.setContentSize(980, 640);
  }, page.url());
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(1_000);
  await page.evaluate(() => {
    const root = document.documentElement;
    root.dataset.theme = "dark";
    root.classList.replace("light", "dark") || root.classList.add("dark");
  });
  for (let index = 0; index < 10; index++) {
    await studio.api("POST", `/api/tasks/${task.id}/sessions`, { title: `底部会话 ${index}`, profileId: "codex-mock" });
  }
  await row("底部会话 9").scrollIntoViewIfNeeded();
  await row("底部会话 9").click({ button: "right" });
  const archive = menu("会话操作").getByRole("menuitem", { name: "归档会话" });
  await expect(archive).toBeInViewport();
  await expect(nav.getByText("底部会话 9")).toBeVisible();
  await screenshot(studio.app, "studio", "workbench-session-context-menu-dark", page);
});
