import { describe, expect, it } from "vitest";
import { reportPreview } from "./reports.js";
describe("handoff notification", () => {
  it("bounds automatic reports, keeping pending issues and a full-report reference", () => {
    const r = reportPreview("完成。".repeat(4000),{ outcome:"完成部分",files:[],verification:[],pending:["权限回归失败"],references:[] },"note:123");
    expect(r.text.length).toBeLessThanOrEqual(6000);
    expect(r.text).toContain("权限回归失败");
    expect(r.text).toContain("note:123");
    expect(r.truncated).toBe(true);
  });
  it("keeps a short report unchanged", () => { expect(reportPreview("已验证，无遗留",undefined,"note:1").text).toBe("已验证，无遗留"); });
});
