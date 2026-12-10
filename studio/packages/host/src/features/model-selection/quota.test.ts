import { describe, expect, it } from "vitest";
import { DEFAULT_AGENT_SELECTION, type AccountUsage } from "@amo-studio/protocol";
import { assessQuota } from "./quota.js";
const now = Date.parse("2026-12-10T08:00:00Z");
const usage = (percent: number, reset = "2026-12-10T09:00:00Z", model?: string): AccountUsage => ({ profileId: "p", label: "P", windows: [{ label: "5h", usedPercent: percent, resetsAt: reset, model }], note: null, updatedAt: new Date(now).toISOString() });
describe("quota preflight", () => {
  it.each([[79,"ok"],[80,"warning"],[94,"warning"],[95,"critical"],[100,"blocked"]])("classifies %s without manufacturing quota from local tokens", (percent,state) => {
    expect(assessQuota(usage(percent as number), "claude-opus-5-5", now, DEFAULT_AGENT_SELECTION).state).toBe(state);
  });
  it("does not block a different model or treat expired/unknown readings as infinite", () => {
    expect(assessQuota(usage(100, undefined, "Opus"), "claude-sonnet-5", now, DEFAULT_AGENT_SELECTION).state).toBe("unknown");
    expect(assessQuota(usage(100, "2026-12-10T07:00:00Z"), "opus", now, DEFAULT_AGENT_SELECTION).state).toBe("unknown");
    expect(assessQuota(null, "opus", now, DEFAULT_AGENT_SELECTION).state).toBe("unknown");
    const stale=usage(100);stale.updatedAt=new Date(now-600000).toISOString();stale.windows[0]!.resetsAt=null;
    expect(assessQuota(stale,"opus",now,DEFAULT_AGENT_SELECTION).state).toBe("unknown");
  });
});
