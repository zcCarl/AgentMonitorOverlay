import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchStudio, screenshot, type Studio } from "../support/studio.js";

async function setup(s: Studio) {
  await s.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
  await s.api("POST", "/api/desk/setup");
}

test("复审：队名、领队名、模板与工具刷新恢复，失败保留成功清理", async () => {
  const s = await launchStudio();
  try {
    await setup(s);
    await s.page.getByTestId("nav-squad-new").click();
    await s.page.getByTestId("draft-squad-none").click();
    await s.page.getByLabel("任务名", { exact: true }).fill("任务独立名称");
    await s.page.getByTestId("draft-squad-pick").click();
    await s.page.getByTestId("squad-start-name").fill("保留队名");
    await s.page.getByLabel("领队会话名", { exact: true }).fill("保留领队名");
    await s.page.getByLabel("第一句话", { exact: true }).fill("保留交代");
    await s.page.getByTestId("squad-template-picker").click();
    await s.page.locator('[data-testid="draft-squad-template"][data-name="AMO 维护"]').click();
    await s.page.getByTestId("draft-squad-grant-message").uncheck();
    await s.page.reload();
    await expect(s.page.getByTestId("squad-start-name")).toHaveValue("保留队名");
    await expect(s.page.getByLabel("领队会话名", { exact: true })).toHaveValue("保留领队名");
    await expect(s.page.getByTestId("squad-template-picker")).toContainText("AMO 维护");
    await expect(s.page.getByTestId("draft-squad-grant-message")).not.toBeChecked();
    await screenshot(s.app, "studio/squad-review", "draft-reloaded", s.page);
    await s.page.getByTestId("draft-squad-none").click();
    await expect(s.page.getByLabel("任务名", { exact: true })).toHaveValue("任务独立名称");
    await s.page.getByTestId("draft-squad-pick").click();
    await s.page.route("**/api/desk/squads", route => route.request().method() === "POST" ? route.fulfill({ status: 503, json: { error: "offline", message: "测试启动失败" } }) : route.continue());
    await s.page.getByTestId("draft-start").click();
    await expect(s.page.getByTestId("draft-start")).toBeEnabled();
    await s.page.reload();
    await expect(s.page.getByTestId("squad-start-name")).toHaveValue("保留队名");
    await s.page.unroute("**/api/desk/squads");
    await s.page.getByTestId("draft-start").click();
    await expect(s.page.getByTestId("squad-page")).toBeVisible();
    await s.page.getByTestId("nav-squad-new").click();
    await expect(s.page.getByTestId("squad-start-name")).toHaveValue("");
    await expect(s.page.getByLabel("领队会话名", { exact: true })).toHaveValue("");
    await s.page.getByTestId("draft-squad-none").click();
    await expect(s.page.getByLabel("任务名", { exact: true })).toHaveValue("任务独立名称");
  } finally { await s.close(); }
});

async function memberQuestion(s: Studio) {
  await setup(s);
  const made = await s.api<any>("POST", "/api/desk/squads", { template: "通用小队", session: { profileId: "codex-mock", text: "检查" } });
  const idle = (id: string) => expect.poll(async () => (await s.api<any>("GET", "/api/state")).sessions.find((x: any) => x.id === id)?.status).toBe("idle");
  await idle(made.session.id);
  await s.api("POST", `/api/sessions/${made.session.id}/messages`, { text: '[[mcp: desk_session_start {"text":"检查","item":"复审事项","title":"队员"}]]' });
  await expect.poll(async () => (await s.api<any>("GET", "/api/desk/squads")).squads[0].sessions.some((x: any) => x.role === "member")).toBe(true);
  const member = (await s.api<any>("GET", "/api/desk/squads")).squads[0].sessions.find((x: any) => x.role === "member").sessionId;
  await idle(member);
  for (const question of ["必须读到的摘要正文？", "这是一个必须保留可见摘要的长问题。".repeat(12)]) {
    await s.api("POST", `/api/sessions/${member}/messages`, { text: `[[mcp: decision_request ${JSON.stringify({ question, item: question.length > 30 ? "长文摘要" : "短文摘要", options: ["同意", "不同意"] })}]]` });
    await expect.poll(async () => (await s.api<any[]>("GET", "/api/decisions?state=open")).some(d => d.sessionId === member && d.question === question)).toBe(true);
    await idle(member);
  }
  await s.page.getByTestId("nav-squad").first().click();
  await s.page.locator(`[data-testid="squad-row"][data-session="${member}"]`).click();
  return member;
}

async function exactWidth(s: Studio, width: number) {
  await s.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes("#"))!; w.setMinimumSize(400, 400); w.setSize(680, 720); });
  const actual = await s.page.getByTestId("squad-page").evaluate(el => el.getBoundingClientRect().width);
  await s.app.evaluate(({ BrowserWindow }, delta) => { const w = BrowserWindow.getAllWindows().find(w => !w.webContents.getURL().includes("#"))!; const [x = 680, y = 720] = w.getSize(); w.setSize(x + delta, y); }, Math.round(width - actual));
  await expect.poll(() => s.page.getByTestId("squad-page").evaluate(el => el.getBoundingClientRect().width)).toBe(width);
}

test("复审：单行与长文待处理摘要均有可见正文", async () => {
  const s = await launchStudio({ taskSidebar: false });
  try {
    await memberQuestion(s);
    await exactWidth(s, 420);
    await s.page.getByTestId("squad-to-list").click();
    const rows = s.page.getByTestId("squad-needs").getByTestId("squad-need");
    await expect(rows).toHaveCount(2);
    const measured = [];
    for (const row of await rows.all()) {
      const sizes = await row.evaluate(el => ({ height: el.getBoundingClientRect().height, text: el.querySelector("span")!.getBoundingClientRect().height, align: getComputedStyle(el).alignItems, overflow: el.scrollWidth > el.clientWidth }));
      expect(sizes.text).toBeGreaterThanOrEqual(16);
      expect(sizes.height).toBeGreaterThan(32);
      expect(sizes.align).toBe("flex-start");
      expect(sizes.overflow).toBe(false);
      measured.push(sizes);
    }
    await screenshot(s.app, "studio/squad-review", "summary-420", s.page);
    writeFileSync(join("screenshots/studio/squad-review", "summary-measurements.json"), JSON.stringify({ width: await s.page.getByTestId("squad-page").evaluate(el => el.getBoundingClientRect().width), rows: measured }, null, 2));
  } finally { await s.close(); }
});

test("复审：运行Claude的紧凑终端条目禁用", async () => {
  const s = await launchStudio({ taskSidebar: false });
  try {
    await setup(s);
    const profile = (await s.api<any>("GET", "/api/state")).profiles.find((p: any) => p.runtime === "claude");
    const made = await s.api<any>("POST", "/api/desk/squads", { template: "通用小队", session: { profileId: profile.id, text: "[[slow]]" } });
    await expect.poll(async () => (await s.api<any>("GET", "/api/state")).sessions.find((x: any) => x.id === made.session.id)?.status).toBe("running");
    await s.page.getByTestId("nav-squad").first().click();
    await s.page.getByTestId("session-more").click();
    expect((await s.api<any>("GET", "/api/state")).sessions.find((x: any) => x.id === made.session.id)?.status).toBe("running");
    await expect(s.page.getByTestId("session-terminal")).toHaveAttribute("aria-disabled", "true");
    expect((await s.api<any>("GET", "/api/state")).sessions.find((x: any) => x.id === made.session.id)?.status).toBe("running");
    await screenshot(s.app, "studio/squad-review", "terminal-disabled", s.page);
  } finally { await s.close(); }
});

test("复审：420px检查器覆盖聊天而不压缩，Esc还焦点并保留草稿", async () => {
  const s = await launchStudio({ taskSidebar: false });
  try {
    const member = await memberQuestion(s);
    await exactWidth(s, 420);
    await s.page.getByTestId("squad-details-toggle").click();
    const reply = (await s.api<any[]>("GET", `/api/sessions/${member}/items`)).find(i => i.type === "agent");
    await s.api("POST", `/api/sessions/${member}/annotations`, { itemId: reply.id, start: 0, end: 4, quote: reply.markdown.slice(0, 4), note: "复核检查器里的实际批注" });
    const composer = s.page.locator(".chat-input textarea").last();
    await composer.fill("关闭检查器后继续写");
    const before = await s.page.locator(".pop-main > .thread-col").evaluate(el => el.getBoundingClientRect().height);
    await s.page.getByTestId("sidebar-toggle").click();
    const inspector = s.page.getByRole("dialog", { name: "会话批注" });
    await expect(inspector).toBeVisible();
    await expect(inspector.getByTestId("annotation")).toContainText("复核检查器里的实际批注");
    const after = await s.page.locator(".pop-main > .thread-col").evaluate(el => el.getBoundingClientRect().height);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
    await screenshot(s.app, "studio/squad-review", "inspector-420", s.page);
    await s.page.evaluate(() => { document.documentElement.dataset.theme = "dark"; document.documentElement.classList.add("dark"); });
    await expect.poll(() => s.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--background").trim())).toBe("#0a0a0a");
    await screenshot(s.app, "studio/squad-review", "inspector-420-dark", s.page);
    await s.page.evaluate(() => { document.documentElement.dataset.theme = "light"; document.documentElement.classList.remove("dark"); });
    await s.page.keyboard.press("Escape");
    await expect(inspector).toHaveCount(0);
    await expect(s.page.getByTestId("sidebar-toggle")).toBeFocused();
    await expect(composer).toHaveValue("关闭检查器后继续写");
    await expect(s.page.getByTestId("question-card")).toBeVisible();
    await screenshot(s.app, "studio/squad-review", "inspector-closed-420", s.page);
    mkdirSync("screenshots/studio/squad-review", { recursive: true });
    const containerWidth = await s.page.getByTestId("squad-page").evaluate(el => el.getBoundingClientRect().width);
    writeFileSync(join("screenshots/studio/squad-review", "measurements.json"), JSON.stringify({ containerWidth, threadHeightBefore: before, threadHeightWithInspector: after }, null, 2));
  } finally { await s.close(); }
});
