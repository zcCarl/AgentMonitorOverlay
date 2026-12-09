import { expect, test } from "@playwright/test";
import { MODEL_ICON_IDS, type ModelChannel, type Session, type Task, type Workspace } from "@amo-studio/protocol";
import { launchStudio, screenshot } from "../support/studio.js";

test("第三方渠道可以搜索并选择模型图标，已开的会话也会跟着更新", async () => {
  const studio = await launchStudio();
  const { page, app } = studio;
  try {
    const workspace = await studio.api<Workspace>("POST", "/api/workspaces", { path: studio.workspace("alpha") });
    const settings = page.getByRole("dialog", { name: "设置" });
    const form = page.getByTestId("channel-dialog");
    const picker = form.getByRole("button", { name: "图标", exact: true });
    const iconMenu = page.getByRole("dialog", { name: "选择模型图标", exact: true });
    const search = iconMenu.getByRole("combobox", { name: "搜索模型图标" });
    const modelIcon = (icon: string) => page.locator(`[data-model-icon="${icon}"]`);
    const settingsModels = async () => {
      await page.getByTestId("open-settings").click();
      await settings.getByRole("tab", { name: "模型" }).click();
    };
    const chooseIcon = async (query: string, label: string) => {
      await picker.click();
      await search.fill(query);
      await iconMenu.getByRole("option", { name: label, exact: true }).click();
    };

    await settingsModels();
    await settings.getByTestId("channel-add-codex").click();
    await form.getByTestId("channel-label").fill("GPT 中转");
    await form.getByTestId("channel-url").fill(studio.mock!.baseUrl);
    await form.getByTestId("channel-key").fill("mock-channel-key");
    await form.getByTestId("channel-model").fill("gpt-5.6-sol");
    await expect(picker).toContainText("自动");
    await expect(picker.locator(modelIcon("openai"))).toBeVisible();
    await picker.click();
    const options = iconMenu.getByRole("option");
    await expect(options).toHaveCount(MODEL_ICON_IDS.length + 1);
    await expect.poll(() => options.evaluateAll((rows) => rows.every((row) => {
      const mark = row.querySelector("[data-model-icon]");
      if (!mark || mark.getAttribute("data-model-icon") === "letter") return !!mark;
      const img = mark.querySelector("img");
      const mask = mark.firstElementChild;
      return img ? img.naturalWidth > 0 : !!mask && getComputedStyle(mask).maskImage !== "none";
    }))).toBe(true);
    await screenshot(app, "studio", "tmp-channel-icons", page);
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
      document.documentElement.classList.remove("light");
      document.documentElement.classList.add("dark");
    });
    await screenshot(app, "studio", "tmp-channel-icons-dark", page);
    await page.keyboard.press("Escape");
    await expect(picker).toBeFocused();
    await chooseIcon("z-ai/glm-5.3[1m]", "GLM · 智谱");
    await form.getByTestId("channel-save").click();
    await expect(form).toHaveCount(0);
    const [channel] = await studio.api<ModelChannel[]>("GET", "/api/channels");
    expect(channel?.icon).toBe("glm");
    const card = settings.getByTestId("channel-page");
    await expect(card.locator(modelIcon("glm"))).toBeVisible();
    await settings.getByRole("button", { name: "关闭设置" }).click();

    await studio.api<{ task: Task; session: Session }>("POST", "/api/tasks", { title: "图标检查", workspaceId: workspace.id, firstSession: { profileId: channel!.id, text: "hello" } });
    await page.getByTestId("task-card").filter({ hasText: "图标检查" }).click();
    const sessionModel = page.getByTestId("switch-model");
    await expect(sessionModel.locator(modelIcon("glm"))).toBeVisible();

    await settingsModels();
    await settings.locator(`[data-testid="channel-nav"][data-id="${channel!.id}"]`).click();
    await card.getByTestId("channel-edit").click();
    await expect(picker).toContainText("GLM · 智谱");
    await chooseIcon("Anthropic", "Claude");
    await form.getByTestId("channel-save").click();
    await expect(form).toHaveCount(0);
    await expect(card.locator(modelIcon("claude"))).toBeVisible();
    await settings.getByRole("button", { name: "关闭设置" }).click();
    await expect(sessionModel.locator(modelIcon("claude"))).toBeVisible();
    await settingsModels();
    await settings.locator(`[data-testid="channel-nav"][data-id="${channel!.id}"]`).click();
    await card.getByTestId("channel-edit").click();
    await chooseIcon("自动", "自动");
    await form.getByTestId("channel-save").click();
    await expect(form).toHaveCount(0);
    await expect(card.locator(modelIcon("openai"))).toBeVisible();
    await settings.getByRole("button", { name: "关闭设置" }).click();
    await expect(sessionModel.locator(modelIcon("openai"))).toBeVisible();
  } finally {
    await studio.close();
  }
});
