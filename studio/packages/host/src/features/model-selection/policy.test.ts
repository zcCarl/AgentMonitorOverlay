import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { selectionFixture } from "./selection.test-support.js";

describe("experimental agent selection settings", () => {
  let f: Awaited<ReturnType<typeof selectionFixture>>;
  beforeEach(async () => { f = await selectionFixture(); });
  afterEach(async () => { await f.close(); });
  it("keeps legacy installations off while preparing high-effort automatic selection", () => {
    expect(f.service.config.settings().experimentalFeatures).not.toContain("agent-governance");
    expect(f.service.config.settings()).toHaveProperty("agentSelection", { mode: "agent", defaultEffort: "high", warningPercent: 80, criticalPercent: 95, compactTokens: 120000 });
  });
  it("preserves the user's configuration through disable and re-enable", () => {
    f.service.config.updateSettings({ experimentalFeatures: ["agent-governance"], agentSelection: { mode: "agent", defaultEffort: "high", warningPercent: 75, criticalPercent: 90, compactTokens: 100000 } } as never);
    f.service.config.updateSettings({ experimentalFeatures: [] });
    f.service.config.updateSettings({ experimentalFeatures: ["agent-governance"] });
    expect(f.service.config.settings()).toHaveProperty("agentSelection.warningPercent", 75);
  });
  it("rejects inverted thresholds and unsupported default effort", () => {
    expect(() => f.service.config.updateSettings({ agentSelection: { mode: "agent", defaultEffort: "high", warningPercent: 95, criticalPercent: 80, compactTokens: 120000 } } as never)).toThrow();
    expect(() => f.service.config.updateSettings({ agentSelection: { mode: "agent", defaultEffort: "low", warningPercent: 80, criticalPercent: 95, compactTokens: 120000 } } as never)).toThrow();
  });
});
