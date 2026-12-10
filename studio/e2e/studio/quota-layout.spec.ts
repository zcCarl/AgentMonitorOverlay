import { expect, test } from "@playwright/test";
import { launchStudio, screenshot } from "../support/studio.js";

test("额度完整名称和长错误在窄弹层内换行", async () => {
  const studio = await launchStudio();
  try {
    const { page, app } = studio;
    await page.route("**/api/state", async route => {
      const response = await route.fetch();
      const state = await response.json();
      state.profiles.push({ id: "quota-fixture", label: "格瑞拉API用于测试的完整渠道名称", runtime: "codex", provider: null, model: null, balance: { template: "general" } });
      await route.fulfill({ json: state });
    });
    await page.route("**/api/profiles/quota-fixture/balance**", route => route.fulfill({ json: { profileId: "quota-fixture", ok: false, message: "网络失败：" + "longunbrokenmessage".repeat(15), remaining: null, used: null, total: null, unit: "USD", planName: null, checkedAt: new Date().toISOString() } }));
    await page.route("**/api/usage**", route => route.fulfill({ json: [
      { profileId: "antigravity-personal", label: "Antigravity · 个人账号用于开发与测试", windows: [{ label: "Gemini · 每周", usedPercent: 29.26, resetsAt: new Date(Date.now() + 3600_000).toISOString() }] },
      { profileId: "antigravity-personal2", label: "Antigravity · 个人账号用于开发与测试2", windows: [], note: "Google 要求验证此账号。请在 Google 网页完成账号验证，然后刷新额度。" },
      { profileId: "deepseek", label: "DeepSeek", windows: [], note: "DSH 桌面版还没有登录 DeepSeek 账号：打开 DeepSeek Harness 桌面版登录后再查询。" },
    ] }));
    await page.reload();
    await page.getByTestId("host-status").click();
    const list = page.getByTestId("usage-list");
    await expect(list).toContainText("个人账号用于开发与测试2");
    await expect(list.getByTestId("usage-balance")).toContainText("格瑞拉API用于测试的完整渠道名称");
    for (const width of [480, 300]) {
      await list.evaluate((el, width) => { el.style.width = `${width}px`; }, width);
      expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(list.getByRole("button", { name: "查询", exact: true })).toBeVisible();
      for (const name of await list.locator(".usage-acct-name").all()) {
        expect(await name.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      await screenshot(app, "quota", `quota-${width}`, page);
    }
  } finally { await studio.close(); }
});
