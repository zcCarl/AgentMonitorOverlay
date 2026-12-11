import { expect, test } from "@playwright/test";
import type { HostRoutes, MailMessage, Session, StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

let studio: Studio | undefined;
test.afterEach(async () => { await studio?.close(); studio = undefined; });

test("current compiled UI shows loaded build identity, old-host uncertainty and narrow light/dark layouts", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const health = await studio.api<HostRoutes["GET /api/health"]["res"]>("GET", "/api/health");
  expect(health.build?.host?.sourceHash).toBeTruthy();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置", exact: true });
  await dialog.getByRole("tab", { name: "维护", exact: true }).click();
  const panel = page.getByTestId("build-identity");
  await expect(panel).toContainText("源码内容指纹一致");
  const measurements: unknown[] = [];
  for (const theme of ["light", "dark"]) {
    await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.classList.toggle("dark", theme === "dark");
      document.documentElement.classList.toggle("light", theme === "light");
    }, theme);
    await panel.evaluate(el => { (el as HTMLElement).style.width = "320px"; (el as HTMLElement).style.maxWidth = "100%"; });
    const size = await panel.evaluate(el => ({ width: el.getBoundingClientRect().width, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(size.width).toBeLessThanOrEqual(320);
    expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth + 1);
    measurements.push({ theme, ...size, screenshot: await screenshot(app, "studio", `a2-build-${theme}`, page) });
  }
  await test.info().attach("actual-widths", { body: JSON.stringify(measurements, null, 2), contentType: "application/json" });
  await page.route("**/api/health*", route => route.fulfill({ json: { ok: true, version: "dev", running: 0, pid: 1 } }));
  await panel.getByRole("button", { name: "重新核对" }).click();
  await expect(panel).toContainText("未提供可核验构建身份");
});

test("settings retains the loaded Host and shows uncertainty when the disk files cannot be verified", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const health = await studio.api<HostRoutes["GET /api/health"]["res"]>("GET", "/api/health?verifyBuild=1");
  expect(health.build?.diskVerified).toBe(true);
  const reason = "磁盘 Host 编译文件无法核验，可能正在构建、文件不可读或内容与构建记录不符。";
  await page.route("**/api/health?verifyBuild=1", route => route.fulfill({ json: { ...health, build: { ...health.build, disk: null, diskVerified: false, reason } } }));
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("tab", { name: "维护", exact: true }).click();
  const panel = page.getByTestId("build-identity");
  await expect(panel).toContainText(reason);
  await expect(panel.locator("dd").nth(1)).toContainText(health.build!.host!.commit!.slice(0, 12));
  await expect(panel.locator("dd").nth(2)).toHaveText("身份未知");
  await screenshot(app, "studio", "a2-build-disk-unknown", page);
});

test("a running preselected handoff keeps the draft and never auto-sends when the turn ends", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("reliability") });
  const made = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "交接可靠性", workspaceId: workspace.id, firstSession: { profileId: "codex-mock", text: "准备" } });
  const current = async () => (await studio!.api<StateSnapshot>("GET", "/api/state")).sessions.find(s => s.id === made.session.id)!;
  await expect.poll(async () => (await current()).status).toBe("idle");
  await page.getByTestId("task-card").filter({ hasText: "交接可靠性" }).click();
  const input = page.getByRole("textbox", { name: "输入消息", exact: true });
  await input.fill("保留这条交接草稿");
  await studio.api("PUT", `/api/sessions/${made.session.id}/handoff`, { profileId: "claude-mock" });
  // Start a mock turn on the original profile first: cancel pending, send, then preselect during that turn.
  await studio.api("DELETE", `/api/sessions/${made.session.id}/handoff`);
  await studio.api("POST", `/api/sessions/${made.session.id}/messages`, { text: "[[wait]]" });
  await expect.poll(async () => (await current()).status).toBe("running");
  await studio.api("PUT", `/api/sessions/${made.session.id}/handoff`, { profileId: "claude-mock" });
  await expect(page.getByRole("button", { name: "等待本轮结束", exact: true })).toBeDisabled();
  await expect(input).toHaveValue("保留这条交接草稿");
  await expect(page.getByTestId("pending-handoff")).toContainText("主动发送");
  await expect(input).toHaveAttribute("placeholder", "可先写好交接消息，本轮结束后再发送");
  expect((await current()).status).toBe("running");
  await screenshot(app, "studio", "a2-handoff-running", page);
  await expect.poll(async () => (await current()).status, { timeout: 30000 }).toBe("idle");
  await expect(input).toHaveValue("保留这条交接草稿");
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeEnabled();
  expect((await current()).profileId).toBe("codex-mock");
  await page.getByTestId("pending-handoff").getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByTestId("pending-handoff")).toHaveCount(0);
  await expect(input).toHaveValue("保留这条交接草稿");
});

test("a failed mail keeps a readable reason and recoverable action in a narrow inspector", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("mail-reliability") });
  const made = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "通知状态", workspaceId: workspace.id, firstSession: { profileId: "codex-mock", text: "准备" } });
  const other = await studio.api<Session>("POST", `/api/tasks/${made.task.id}/sessions`, { profileId: "codex-mock", title: "归档的收件人" });
  await studio.api("POST", `/api/sessions/${other.id}/archive`);
  const mail = await studio.api<MailMessage>("POST", "/api/mail", { to: { kind: "session", sessionId: other.id }, text: "交接笔记已经保存。这份消息尚未送入领队会话，恢复目标后可重试原记录；不能把已存储当成已读。" });
  const failed = await studio.api<MailMessage>("POST", `/api/mail/${mail.id}/forward`, {});
  expect(failed.delivery?.state).toBe("failed");
  await page.getByTestId("task-card").filter({ hasText: "通知状态" }).click();
  const card = page.getByTestId("mail-card").filter({ hasText: "交接笔记已经保存" });
  await expect(card).toContainText("通知未送达");
  await expect(card).toContainText("已归档");
  await expect(card.getByRole("button", { name: "转进对话", exact: true })).toBeVisible();
  const size = await card.evaluate(el => ({ width: el.getBoundingClientRect().width, scroll: el.scrollWidth, client: el.clientWidth }));
  expect(size.scroll).toBeLessThanOrEqual(size.client + 1);
  await test.info().attach("mail-card-width", { body: JSON.stringify(size), contentType: "application/json" });
  await screenshot(app, "studio", "a2-mail-failed", page);
});
