import { expect, test } from "@playwright/test";
import { launchStudio } from "../support/studio.js";

test("小队加载失败可以重试，直接建队分开类型、模板和小队名称", async () => {
  const studio = await launchStudio();
  try {
    await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
    await studio.api("POST", "/api/desk/setup");
    let fail = true;
    await studio.page.route("**/api/desk/squads", route => fail ? route.fulfill({ status: 503, json: { error: "offline", message: "测试暂时断开" } }) : route.continue());
    await studio.page.reload();
    await studio.page.getByTestId("nav-squad-new").click();
    await expect(studio.page.getByTestId("squads-load-error")).toBeVisible();
    fail = false;
    await studio.page.getByTestId("squads-retry").click();
    await expect(studio.page.getByTestId("squad-start-name")).toBeVisible();
    await studio.page.getByTestId("squad-start-name").fill("新的队名");
    await studio.page.getByRole("button", { name: "建任务", exact: true }).click();
    await studio.page.getByTestId("draft-squad-pick").click();
    await expect(studio.page.getByTestId("squad-start-name")).toHaveValue("新的队名");
    await studio.page.getByLabel("领队会话名", { exact: true }).fill("独立领队名称");
    await studio.page.getByTestId("draft-side-desk").click();
    await expect(studio.page.getByLabel("任务名", { exact: true })).toBeVisible();
    await expect(studio.page.getByTestId("squad-fields")).toHaveCount(0);
    await studio.page.getByRole("button", { name: "在这台电脑上", exact: true }).click();
    await expect(studio.page.getByLabel("领队会话名", { exact: true })).toHaveValue("独立领队名称");
    await studio.page.getByLabel("第一句话", { exact: true }).fill("验证完整创建结果");
    const before = await studio.api<any>("GET", "/api/state");
    await studio.page.getByTestId("draft-start").click();
    await expect(studio.page.getByTestId("squad-page")).toBeVisible();
    const squads = await studio.api<any>("GET", "/api/desk/squads");
    const state = await studio.api<any>("GET", "/api/state");
    expect(state.tasks.length).toBe(before.tasks.length);
    expect(squads.squads[0].name).toBe("新的队名");
    expect(state.sessions.find((s: any) => s.id === squads.squads[0].lead.sessionId)).toMatchObject({ title: "独立领队名称", taskId: null, topicId: null });
    await studio.page.getByTestId("squad-tools").click();
    const tools = studio.page.getByTestId("squad-grants-dialog");
    const grant = tools.getByTestId("desk-squad-grant-message");
    const previous = await grant.isChecked();
    await studio.page.route("**/api/desk/squads/*", route => route.request().method() === "PATCH" ? route.fulfill({ status: 503, json: { message: "保存暂时失败", error: "offline" } }) : route.continue());
    await grant.click();
    await expect(tools.getByRole("alert")).toBeVisible();
    expect(await grant.isChecked()).toBe(previous);
  } finally { await studio.close(); }
});

test("没有模板、模板全部损坏、模型不可用都不能启动小队", async () => {
  const studio = await launchStudio();
  try {
    await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
    await studio.api("POST", "/api/desk/setup");
    let state: "empty" | "broken" | "model" = "empty";
    await studio.page.route("**/api/desk/squads", async route => {
      const response = await route.fetch();
      const value = await response.json();
      if (state === "empty") value.templates = [];
      if (state === "broken") value.templates = value.templates.map((t: any) => ({ ...t, error: "测试模板格式错误" }));
      await route.fulfill({ json: value });
    });
    await studio.page.route("**/api/state", async route => {
      const response = await route.fetch();
      const value = await response.json();
      if (state === "model") value.profiles = value.profiles.map((p: any) => ({ ...p, unavailable: "测试模型不可用" }));
      await route.fulfill({ json: value });
    });
    await studio.page.getByTestId("nav-squad-new").click();
    await expect(studio.page.getByTestId("squad-start-none")).toBeVisible();
    await expect(studio.page.getByTestId("draft-start")).toBeDisabled();
    state = "broken";
    await studio.page.reload();
    await studio.page.getByTestId("squad-template-picker").click();
    await expect(studio.page.getByText("测试模板格式错误").first()).toBeVisible();
    await studio.page.keyboard.press("Escape");
    await expect(studio.page.getByTestId("draft-start")).toBeDisabled();
    state = "model";
    await studio.page.reload();
    await studio.page.getByLabel("第一句话", { exact: true }).fill("等待可用模型");
    await expect(studio.page.getByTestId("draft-start")).toBeDisabled();
  } finally { await studio.close(); }
});

test("模板变坏后禁止启动并保留已写的队名和消息", async () => {
  const studio = await launchStudio();
  try {
    await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
    await studio.api("POST", "/api/desk/setup");
    await studio.page.getByTestId("nav-squad-new").click();
    await studio.page.getByTestId("squad-start-name").fill("不能丢的队名");
    await studio.page.getByLabel("第一句话", { exact: true }).fill("不能丢的交代");
    const data = await studio.api<any>("GET", "/api/desk/squads");
    const template = data.templates.find((t: any) => !t.error);
    await studio.api("PUT", "/api/desk/file", { path: template.file, text: "---\nname: 损坏模板\nmode: invalid\n---\n" });
    await expect(studio.page.getByTestId("squad-fields")).toContainText("mode");
    await expect(studio.page.getByTestId("draft-start")).toBeDisabled();
    await expect(studio.page.getByTestId("squad-start-name")).toHaveValue("不能丢的队名");
    await expect(studio.page.getByLabel("第一句话", { exact: true })).toHaveValue("不能丢的交代");
  } finally { await studio.close(); }
});

test("设为领队保留任务已有主控并拒绝重复领队", async () => {
  const studio = await launchStudio();
  try {
    await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
    await studio.api("POST", "/api/desk/setup");
    const made = await studio.api<any>("POST", "/api/tasks", { title: "已有主控", firstSession: { profileId: "codex-mock", text: "原来的主控" } });
    await studio.api("PATCH", `/api/tasks/${made.task.id}`, { leadSessionId: made.session.id });
    const other = await studio.api<any>("POST", `/api/tasks/${made.task.id}/sessions`, { profileId: "codex-mock", text: "准备成为领队" });
    await studio.page.getByTestId("task-card").filter({ hasText: "已有主控" }).click();
    await studio.page.getByTestId("session-row").filter({ hasText: "准备成为领队" }).click();
    await studio.page.getByTestId("session-more").click();
    await studio.page.getByTestId("session-make-lead").click();
    const dialog = studio.page.getByTestId("squad-lead-dialog");
    await expect(dialog).toContainText("任务已有主控时不替换");
    await dialog.getByTestId("squad-start-name").fill("独立的小队");
    await dialog.getByTestId("squad-lead-go").click();
    await expect(dialog).toHaveCount(0);
    const squad = { squad: (await studio.api<any>("GET", "/api/desk/squads")).squads[0] };
    const state = await studio.api<any>("GET", "/api/state");
    expect(state.tasks.find((t: any) => t.id === made.task.id).leadSessionId).toBe(made.session.id);
    expect(state.sessions.find((s: any) => s.id === other.id).taskId).toBe(made.task.id);
    expect(squad.squad.name).toBe("独立的小队");
    await expect(studio.api("POST", "/api/desk/squads", { template: "通用小队", sessionId: other.id })).rejects.toThrow();
  } finally { await studio.close(); }
});

test("小队附件上传失败时保留消息并阻止启动", async () => {
  const studio = await launchStudio();
  try {
    await studio.api("PUT", "/api/settings", { experimentalFeatures: ["desk"] });
    await studio.api("POST", "/api/desk/setup");
    await studio.page.getByTestId("nav-squad-new").click();
    await studio.page.getByLabel("第一句话", { exact: true }).fill("带附件的交代");
    await studio.page.route("**/api/attachments", route => route.fulfill({ status: 503, json: { error: "offline", message: "附件服务不可用" } }));
    await studio.page.getByTestId("draft-attach-input").setInputFiles({ name: "s1.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8WQAAAAASUVORK5CYII=", "base64") });
    await expect(studio.page.getByTestId("draft-start")).toBeDisabled();
    await expect(studio.page.getByLabel("第一句话", { exact: true })).toHaveValue("带附件的交代");
  } finally { await studio.close(); }
});
