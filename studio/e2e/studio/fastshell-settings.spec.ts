import { expect, test } from "@playwright/test";
import type { StudioSettings } from "@amo-studio/protocol";
import { launchStudio, screenshot } from "../support/studio.js";

test("快速命令 starts off and follows the experimental settings switch", async () => {
  const studio = await launchStudio();
  try {
    const { page, app } = studio;
    await page.getByRole("button", { name: "设置" }).click();
    const dialog = page.getByRole("dialog", { name: "设置" });
    await dialog.getByRole("tab", { name: "测试功能" }).click();
    const toggle = dialog.getByTestId("experimental-fastshell");
    const features = async () => (await studio.api<StudioSettings>("GET", "/api/settings")).experimentalFeatures;
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect.poll(features).toContain("fastshell");
    await screenshot(app, "studio", "fastshell-settings", page);
    await toggle.uncheck();
    await expect.poll(features).not.toContain("fastshell");
  } finally {
    await studio.close();
  }
});
