import { expect, test, type WebSocketRoute } from "@playwright/test";
import type { Session, SessionItem, StateSnapshot, Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

let studio: Studio | undefined;
test.afterEach(async () => { await studio?.close(); studio = undefined; });

test("Antigravity child work can be inspected independently while the parent is idle", async () => {
  studio = await launchStudio();
  const { page, app } = studio;
  const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("原生子代理") });
  const { session } = await studio.api<{ session: Session }>("POST", "/api/tasks", {
    title: "反重力子代理批次", workspaceId: workspace.id, firstSession: { profileId: "codex-mock" },
  });
  const createdAt = new Date().toISOString();
  const item: Extract<SessionItem, { type: "tool" }> = { type: "tool", id: "native-launch", sessionId: session.id, seq: 2, createdAt,
    name: "Run invoke_subagent", summary: "两个并行子代理", kind: "subagent", status: "completed", nativeSubagents: {
      conversationId: "native-parent", children: [
        { key: "research-1", id: "child-a", role: "目录调查", prompt: "检查项目目录和入口，汇报你看到的结果。", state: "working", activity: [
          { kind: "tool", key: "read", title: "读取源码目录", input: "src/", status: "completed" },
          { kind: "reply", key: "first-reply", text: "已读取目录，入口位于 `src/main.ts`。" },
        ] },
        { key: "research-2", id: "child-b", role: "测试调查", prompt: "确认测试怎样运行。", state: "idle", steps: [
          { index: 3, type: "PLANNER_RESPONSE", status: "DONE", text: "测试入口在 package.json 中。" },
        ] },
      ],
    },
  };
  const turn: SessionItem = { type: "turn", id: "parent-turn", turnId: "parent-turn", sessionId: session.id, seq: 1, createdAt, state: "completed", startedAt: createdAt, endedAt: createdAt };
  const reply: SessionItem = { type: "agent", id: "parent-reply", sessionId: session.id, seq: 3, createdAt, markdown: "我已安排两项调查。", streaming: false };
  let events: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/api\/events\?/, (socket) => { events = socket; });
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const state = await response.json() as StateSnapshot;
    await route.fulfill({ response, json: { ...state, sessions: state.sessions.map((entry) => entry.id === session.id ? { ...session, runtime: "antigravity", status: "idle" } : entry) } });
  });
  await page.route((url) => url.pathname === `/api/sessions/${session.id}/items`, (route) => route.fulfill({ json: [turn, item, reply] }));
  await page.reload();
  await page.getByTestId("task-card").filter({ hasText: "反重力子代理批次" }).click();
  await page.getByTestId("process-group").getByRole("button").first().click();
  await page.getByTestId("native-subagent-work").click();
  const dialog = page.getByTestId("native-subagent-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("native-subagent-detail")).toContainText("入口位于");
  await dialog.getByRole("button", { name: "测试调查" }).click();
  await expect(dialog.getByTestId("native-subagent-detail")).toContainText("测试入口在 package.json");
  await dialog.getByRole("button", { name: "目录调查" }).click();
  await expect.poll(() => !!events).toBe(true);
  const [first, second] = item.nativeSubagents!.children;
  events!.send(JSON.stringify({ seq: 1_000_000, at: createdAt, type: "item.updated", item: { ...item, nativeSubagents: { ...item.nativeSubagents, children: [
    { ...first, activity: [...first!.activity!, { key: "second-reply", kind: "reply", text: "入口及依赖均已记录。" }] }, second,
  ] } } }));
  await expect(dialog.getByTestId("native-subagent-detail")).toContainText("入口及依赖均已记录。");
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await screenshot(app, "studio", "antigravity-subagent-work", page);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByText("我已安排两项调查。")).toBeVisible();
});
