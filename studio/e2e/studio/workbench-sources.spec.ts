import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { StateSnapshot, Task, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

let studio: Studio | undefined;

test.afterEach(async () => {
  await studio?.close();
  studio = undefined;
});

const TEAM = "a1a1a1a1-0000-4000-8000-a1a1a1a1a1a1";
const ISSUE = "b2b2b2b2-0000-4000-8000-b2b2b2b2b2b2";
const URL = "https://linear.app/mock-team/issue/ENG-15/import-layout";
const KEY = "lin_test_fixture_nonsecret";

test("reads a mock Linear team and files exactly one real AMO task with its source", async () => {
  test.skip(process.platform !== "win32", "Verifies the Windows system store without opening any credential prompt.");
  studio = await launchStudio();
  const { app, page } = studio;
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("项目快照"), name: "项目快照" });
  await app.evaluate((_electron, data) => {
    const originalFetch = globalThis.fetch.bind(globalThis);
    const first = {
      id: data.issue, identifier: "ENG-15", title: "在工作区保留筛选条件",
      description: "切换项目后保留状态筛选，刷新时恢复上次选择。",
      url: data.url, state: { name: "In Progress", type: "started" }, team: { id: data.team }, updatedAt: "2026-12-08T12:00:00Z",
    };
    const next = { ...first, id: "c3c3c3c3-0000-4000-8000-c3c3c3c3c3c3", identifier: "ENG-16", title: "优化项目目录浏览",
      url: "https://linear.app/mock-team/issue/ENG-16/faster-folders", state: { name: "Todo", type: "unstarted" } };
    globalThis.fetch = async (input, options) => {
      if (String(input) !== "https://api.linear.app/graphql") return originalFetch(input, options);
      if (new Headers(options?.headers).get("authorization") !== data.key) return new Response("", { status: 401 });
      const body = JSON.parse(String(options?.body)) as { query: string; variables: { after?: string; team?: string; id?: string } };
      if (body.query.includes("AmoLinearViewer")) return Response.json({ data: { viewer: { id: "mock-viewer" } } });
      if (body.query.includes("AmoLinearTeams")) return Response.json({ data: { teams: { nodes: [{ id: data.team, key: "ENG", name: "工程团队" }], pageInfo: { hasNextPage: false, endCursor: null } } } });
      if (body.query.includes("AmoLinearIssues") && body.variables.team === data.team) {
        return Response.json({ data: { team: { issues: {
          nodes: body.variables.after ? [next] : [first], pageInfo: body.variables.after ? { hasNextPage: false, endCursor: null } : { hasNextPage: true, endCursor: "second-page" },
        } } } });
      }
      if (body.query.includes("AmoLinearIssue") && body.variables.id === data.issue) return Response.json({ data: { issue: first } });
      return new Response("", { status: 400 });
    };
  }, { team: TEAM, issue: ISSUE, url: URL, key: KEY });

  await page.getByRole("button", { name: "切换到工作台布局" }).click();
  await page.getByRole("complementary", { name: "工作台导航" }).getByRole("button", { name: "外部任务", exact: true }).click();
  const pane = page.getByRole("region", { name: "外部事项" });
  await pane.getByRole("button", { name: "Linear", exact: true }).click();
  await pane.getByLabel("Linear API 密钥").fill(KEY);
  await pane.getByRole("button", { name: "连接 Linear" }).click();
  await pane.getByLabel("Linear 团队").selectOption(TEAM);
  await pane.getByRole("button", { name: "读取事项" }).click();
  await expect(pane.getByRole("heading", { name: "在工作区保留筛选条件" })).toBeVisible();
  await pane.getByRole("button", { name: "加载更多" }).click();
  await expect(pane.getByRole("button", { name: /优化项目目录浏览/ })).toBeVisible();

  await pane.getByLabel("导入到项目").selectOption(workspace.id);
  await pane.getByRole("button", { name: "导入到 AMO 待办" }).click();
  await expect(pane.getByRole("button", { name: "打开 AMO 任务" })).toBeVisible();
  const created = (await studio.api<StateSnapshot>("GET", "/api/state")).tasks.find((task) => task.id === "task-linear-" + ISSUE);
  expect(created).toMatchObject({
    title: "在工作区保留筛选条件", workspaceId: workspace.id, column: "todo",
    description: expect.stringContaining(URL), firstMessage: expect.stringContaining("切换项目后保留状态筛选"),
  });
  const duplicate = await studio.api<{ task: Task; created: boolean }>("POST", "/api/tasks", {
    title: "不应重复写入", workspaceId: workspace.id, issueSource: { provider: "linear", id: ISSUE },
  });
  expect(duplicate).toMatchObject({ created: false, task: { id: created?.id } });
  expect(readFileSync(join(studio.dataDir, "workbench-sources", "linear.key")).includes(Buffer.from(KEY))).toBe(false);
  await screenshot(app, "studio", "orca-workbench-sources", page);

  await pane.getByRole("button", { name: "打开 AMO 任务" }).click();
  await expect(page.getByTestId("workbench-pane").getByText("在工作区保留筛选条件", { exact: true }).first()).toBeVisible();
  expect((await studio.api<StateSnapshot>("GET", "/api/state")).sessions).toHaveLength(0);
});
