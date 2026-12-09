import { describe, expect, it } from "vitest";
import { quotaSummary, modelQuotas } from "./usage.js";

describe("Antigravity quota windows", () => {
  it("keeps the independent Gemini, Carbon and shared Claude/GPT quotas", () => {
    const at = Date.parse("2026-12-09T02:00:00Z");
    const result = quotaSummary({ groups: [{ buckets: [
      { bucketId: "gemini-5h", window: "5h", remainingFraction: 1, resetTime: "2026-12-09T07:00:00Z" },
      { bucketId: "gemini-carbon-weekly", window: "weekly", remainingFraction: 0.75, resetTime: "2026-12-16T02:00:00Z" },
      { bucketId: "3p-weekly", window: "weekly", remainingFraction: 0 },
      { bucketId: "gemini-disabled", remainingFraction: 0.5, disabled: true },
    ] }] }, at);
    expect([...result.values()]).toEqual([
      { label: "Gemini · 5 小时", usedPercent: 0, resetsAt: null },
      { label: "Gemini Carbon · 每周", usedPercent: 25, resetsAt: "2026-12-16T02:00:00.000Z" },
      { label: "Claude / GPT 共用 · 每周", usedPercent: 100, resetsAt: null },
    ]);
  });

  it("uses the highest reported consumption in a model family without inventing a period", () => {
    const result = modelQuotas({ models: {
      "gemini-first": { quotaInfo: { remainingFraction: 0.75 } },
      "gemini-second": { quotaInfo: { remainingFraction: 0.25 }, weeklyQuotaInfo: { remainingFraction: 1 } },
    } });
    expect([...result.values()]).toEqual([
      { label: "Gemini · 可用额度", usedPercent: 75, resetsAt: null },
      { label: "Gemini · 每周", usedPercent: 0, resetsAt: null },
    ]);
  });
});
