import { describe, expect, it, vi } from "vitest";
import type { AntigravityAccount } from "@amo-studio/protocol";
import { parseUsageOutput } from "./usage-cli.js";
import { AntigravityUsage } from "./usage.js";

const account: AntigravityAccount = {
  id: "10000000-0000-4000-8000-000000000001", label: "个人", method: "oauth-personal",
  enabled: true, signedIn: true, binaryPath: null, project: null, location: null, keySaved: false,
};
const response = (groups: unknown[]) => JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } });

describe("Antigravity CLI usage", () => {
  it("keeps a failed account separate from a successful account and caches each independently", async () => {
    const other = { ...account, id: "20000000-0000-4000-8000-000000000002", label: "个人2" };
    const probe = vi.fn(async (id: string) => id === account.id
      ? { windows: [{ label: "Gemini · 每周", usedPercent: 20, resetsAt: null }], note: null }
      : { windows: [], note: "Google 要求验证此账号" });
    const usage = new AntigravityUsage(() => [account, other], probe);
    const [one, two] = await Promise.all([usage.get(account.id, true), usage.get(other.id, true)]);
    expect(one?.windows[0]?.usedPercent).toBe(20);
    expect(two?.windows).toEqual([]);
    expect(two?.note).toContain("验证");
    expect(one?.profileId).not.toBe(two?.profileId);
    expect(await usage.get(account.id, false)).toEqual(one);
    expect(await usage.get(other.id, false)).toEqual(two);
    expect(probe).toHaveBeenCalledTimes(2);
    usage.clear(other.id);
    await usage.get(other.id, true);
    expect(await usage.get(account.id, false)).toEqual(one);
    expect(probe).toHaveBeenCalledTimes(3);
  });
  it("maps both families' quota windows and only shows real reset times", () => {
    expect(parseUsageOutput(response([
      { name: "Gemini Models", buckets: [
        { id: "gemini-weekly", name: "Weekly", window: "weekly", remaining_fraction: 0, reset_time: "2026-12-16T02:00:00Z" },
        { id: "gemini-5h", name: "5-Hour", window: "5h", remaining_fraction: 0.75, reset_time: "2026-12-09T07:00:00Z" },
      ] },
      { name: "Claude and GPT Models", buckets: [
        { id: "3p-weekly", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
        { id: "3p-5h", window: "5h", remaining_fraction: 0.98 },
        { id: "unknown", window: "weekly" },
      ] },
    ]))).toEqual([
      { label: "Gemini · 每周", usedPercent: 100, resetsAt: "2026-12-16T02:00:00.000Z" },
      { label: "Gemini · 5 小时", usedPercent: 25, resetsAt: "2026-12-09T07:00:00.000Z" },
      { label: "Claude / GPT 共用 · 每周", usedPercent: 0, resetsAt: null },
      { label: "Claude / GPT 共用 · 5 小时", usedPercent: 2, resetsAt: null },
    ]);
  });

  it("preserves distinct Gemini pools and rejects unusable output", () => {
    expect(parseUsageOutput(response([{ name: "Gemini Carbon", buckets: [
      { id: "gemini-carbon-weekly", window: "weekly", remaining_fraction: 0.8 },
    ] }]))).toEqual([{ label: "Gemini Carbon · 每周", usedPercent: 20, resetsAt: null }]);
    expect(parseUsageOutput('{"status":"ERROR"}')).toEqual([]);
    expect(parseUsageOutput("not a JSON document")).toEqual([]);
  });

  it("shares concurrent reads and discards a result when the account changes", async () => {
    const probe = vi.fn(async (_id: string, signal: AbortSignal) => {
      await new Promise<void>((done) => queueMicrotask(done));
      expect(signal.aborted).toBe(true);
      return { windows: [{ label: "Gemini", usedPercent: 60, resetsAt: null }], note: null };
    });
    const usage = new AntigravityUsage(() => [account], probe);
    const first = usage.get(account.id, false);
    expect(usage.get(account.id, true)).toBe(first);
    usage.clear(account.id);
    await expect(first).resolves.toBeNull();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls[0]?.[1].aborted).toBe(true);
    expect(usage.cached(account.id)).toBeNull();
  });

  it("does not issue a subscription probe for an API key or a signed-out Google account", async () => {
    const other = { ...account, id: "10000000-0000-4000-8000-000000000002", method: "gemini-api-key" as const };
    const probe = vi.fn();
    const usage = new AntigravityUsage(() => [{ ...account, signedIn: false }, other], probe);
    await expect(usage.get(account.id, false)).resolves.toMatchObject({ windows: [], note: "登录 Google 后可查看额度" });
    await expect(usage.get(other.id, false)).resolves.toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });
});
