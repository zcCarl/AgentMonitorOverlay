import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { GitReviewComment, Session, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

test("reviews a real worktree diff inline, sends feedback and opens another working copy", async () => {
  studio = await launchStudio();
  const { app, page } = studio;
  const repo = studio.workspace("构建组件");
  const copy = join(studio.root, "review-copy");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=AMO Test", "-c", "user.email=amo@example.invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd: repo, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-b", "main");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "palette.ts"), "export const palette = { primary: '#6a7894', contrast: 3.4 };\n");
  git("add", "--", "src/palette.ts");
  git("commit", "-m", "Add initial palette");
  git("worktree", "add", "-b", "review/new-theme", "--", copy);
  writeFileSync(join(repo, "src", "palette.ts"), "export const palette = { primary: '#2c507e', contrast: 6.1 };\n");
  writeFileSync(join(repo, "src", "preview.ts"), "export const showPreview = true;\n");
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: repo, name: "构建组件" });
  const { session } = await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", {
    title: "处理配色审阅", workspaceId: workspace.id, firstSession: { profileId: "codex-mock", text: "处理配色审阅" },
  });

  await page.getByRole("button", { name: "切换到工作台布局" }).click();
  await page.getByRole("complementary", { name: "工作台导航" }).locator(".wb-tree-title").filter({ hasText: "处理配色审阅" }).click();
  // Tools open from a pane's ＋, as Orca opens a terminal or a browser (2026-12-08).
  await page.getByTestId("workbench-pane").last().getByRole("button", { name: "新建标签" }).click();
  await page.getByRole("group", { name: "新标签类型" }).getByRole("button", { name: "Git", exact: true }).click();
  const pane = page.locator(".wbg-pane");
  await expect(pane.getByRole("list", { name: "改动文件" })).toContainText("src/preview.ts");
  await pane.getByRole("button", { name: /src\/palette\.ts/ }).first().click();
  const added = pane.getByTestId("diff-line").filter({ hasText: "#2c507e" });
  await expect(added).toBeVisible();
  await added.hover();
  await added.getByTestId("add-comment").click();
  const comment = pane.getByTestId("comment-draft");
  await comment.getByRole("textbox").fill("请保留新的对比度，并覆盖预览场景。");
  await comment.getByRole("button", { name: "保存" }).click();
  await expect(pane.getByTestId("review-comment")).toContainText("请保留新的对比度");
  await screenshot(app, "studio", "orca-workbench-git", page);

  await pane.getByRole("button", { name: "发给当前会话" }).click();
  await expect.poll(async () => (await studio!.api<GitReviewComment[]>("GET", "/api/workspaces/" + workspace.id + "/review-comments"))
    .map((item) => ({ state: item.state, sessionId: item.sessionId }))).toEqual([{ state: "sent", sessionId: session.id }]);
  await pane.getByRole("button", { name: "分支与历史" }).click();
  await pane.getByRole("button", { name: /Add initial palette/ }).click();
  await expect(pane.getByRole("region", { name: "提交改动" })).toContainText("#6a7894");
  await pane.getByRole("button", { name: "工作树", exact: true }).click();
  await expect(pane.getByRole("region", { name: "Git 工作树" })).toContainText("review/new-theme");
  await pane.getByRole("button", { name: "登记为项目" }).click();
  await expect.poll(async () => (await studio!.api<{ workspaces: Workspace[] }>("GET", "/api/state")).workspaces
    .some((item) => item.path === copy)).toBe(true);
});
