import { expect, test, type Page } from "@playwright/test";
import type { Session, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

// A walk through Studio's pages in Orca's look (2026-12-09, plans/orca-ui.md): the conversation, the board, 设置 and the
// new-task dialog, light and dark, for checking the restyle by eye. The session is Mock DSH's, which needs no CLI.

let studio: Studio | undefined;
test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

async function dark(page: Page, on: boolean): Promise<void> {
  await page.evaluate((on) => {
    const root = document.documentElement;
    root.dataset.theme = on ? "dark" : "light";
    root.classList.toggle("dark", on);
    root.classList.toggle("light", !on);
  }, on);
}

test("Studio's pages in Orca's look, light and dark", async () => {
  studio = await launchStudio({ dsh: true });
  const { page, app } = studio;
  const ws = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("orca-tour") });
  await studio.api("POST", "/api/tasks", { title: "复核导出清单", workspaceId: ws.id });
  const { task } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "整理导入流程", workspaceId: ws.id, firstSession: { profileId: "dsh-mock", text: "把导入流程整理一下 [[ask: New-Item notes.md]]" } });
  expect(task.id).toBeTruthy();

  await expect(page.getByTestId("task-card").first()).toBeVisible();
  await screenshot(app, "studio", "orca-board", page);

  await page.getByTestId("task-card").filter({ hasText: "整理导入流程" }).click();
  const card = page.getByTestId("approval").first();
  await expect(card).toContainText("New-Item notes.md", { timeout: 30_000 });
  await screenshot(app, "studio", "orca-conversation-approval", page);
  await card.getByRole("button", { name: "批准" }).click();
  await expect(page.getByTestId("msg-agent").filter({ hasText: "DONE New-Item notes.md" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "发送" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("textbox", { name: "输入消息" }).first().fill("再检查一遍导出");
  const finishedTurn = page.getByTestId("turn-fold");
  await expect(finishedTurn).toContainText("已完成");
  await expect(finishedTurn).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await screenshot(app, "studio", "orca-conversation", page);
  await dark(page, true);
  await expect(finishedTurn).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await screenshot(app, "studio", "orca-conversation-dark", page);

  await page.getByTestId("scope-all").click();
  await expect(page.getByTestId("task-card").first()).toBeVisible();
  await screenshot(app, "studio", "orca-board-dark", page);
  await dark(page, false);

  await page.getByTestId("open-settings").click();
  await expect(page.getByRole("dialog").first()).toBeVisible();
  await screenshot(app, "studio", "orca-settings", page);
  await page.keyboard.press("Escape");
});
