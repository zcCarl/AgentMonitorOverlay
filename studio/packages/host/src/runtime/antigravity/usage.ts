import { antigravityProfileId, type AccountUsage, type AntigravityAccount, type UsageWindow } from "@amo-studio/protocol";

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const label = (value: unknown) => typeof value === "string" ? value.trim() : "";
const periodMs = new Map([["5h", 18_000_000], ["weekly", 604_800_000]]);
const googleOrigins = ["https://daily-cloudcode-pa.googleapis.com", "https://cloudcode-pa.googleapis.com"] as const;

function windowValue(name: string, value: Fields, rollingReset?: number): UsageWindow | undefined {
  if (typeof value.remainingFraction !== "number" || !Number.isFinite(value.remainingFraction)) return undefined;
  const time = Date.parse(label(value.resetTime));
  const isRolling = rollingReset !== undefined && value.remainingFraction === 1 && !value.description && Math.abs(time - rollingReset) <= 60_000;
  return { label: name, usedPercent: 100 * (1 - Math.max(0, Math.min(1, value.remainingFraction))), resetsAt: Number.isFinite(time) && !isRolling ? new Date(time).toISOString() : null };
}

export function quotaSummary(value: unknown, now: number): Map<string, UsageWindow> {
  const summary = fields(value);
  const groups = list(summary.groups).map(fields);
  const windows = new Map<string, UsageWindow>();
  for (const group of groups.some((g) => list(g.buckets).length) ? groups : [summary]) {
    for (const raw of list(group.buckets)) {
      const bucket = fields(raw);
      const id = label(bucket.bucketId);
      if (!id || bucket.disabled === true) continue;
      const groupName = label(group.displayName);
      const family = id.startsWith("gemini-carbon-") ? groupName || "Gemini Carbon"
        : id.startsWith("gemini-argon-") ? groupName || "Gemini Argon"
        : id.startsWith("gemini-") ? "Gemini"
        : id.startsWith("3p-") ? "Claude / GPT 共用" : groupName || id;
      const period = label(bucket.window);
      const suffix = period === "5h" ? "5 小时" : period === "weekly" ? "每周" : label(bucket.displayName) || "额度";
      const ms = periodMs.get(period);
      const window = windowValue(`${family} · ${suffix}`, bucket, ms === undefined ? undefined : now + ms);
      if (window) windows.set(id, window);
    }
  }
  return windows;
}

export function modelQuotas(value: unknown): Map<string, UsageWindow> {
  const windows = new Map<string, UsageWindow>();
  for (const [id, raw] of Object.entries(fields(fields(value).models))) {
    const model = fields(raw);
    const family = model.modelProvider === "MODEL_PROVIDER_GOOGLE" || id.startsWith("gemini-") ? "Gemini"
      : model.modelProvider === "MODEL_PROVIDER_ANTHROPIC" || id.startsWith("claude-") ? "Claude"
      : model.modelProvider === "MODEL_PROVIDER_OPENAI" || id.startsWith("gpt-") ? "GPT" : "";
    if (!family) continue;
    for (const [key, title] of [["quotaInfo", "可用额度"], ["weeklyQuotaInfo", "每周"]] as const) {
      const window = windowValue(`${family} · ${title}`, fields(model[key]));
      if (!window) continue;
      const id = `${family}:${key}`;
      if (!windows.has(id) || window.usedPercent! > windows.get(id)!.usedPercent!) windows.set(id, window);
    }
  }
  return windows;
}

interface UsageCacheEntry {
  value?: AccountUsage;
  pending?: Promise<AccountUsage | null> | undefined;
}

export class AntigravityUsage {
  private readonly cache = new Map<string, UsageCacheEntry>();

  constructor(
    private readonly accounts: () => readonly AntigravityAccount[],
    private readonly oauthToken: (accountId: string) => Promise<string | null>,
  ) {}

  clear(accountId: string): void {
    this.cache.delete(accountId);
  }

  cached(accountId: string): AccountUsage | null {
    const value = this.cache.get(accountId)?.value;
    return value?.windows.length ? value : null;
  }

  get(accountId: string, refresh: boolean): Promise<AccountUsage | null> {
    const account = this.accounts().find((entry) => entry.id === accountId);
    if (!account?.enabled || !/^oauth-/.test(account.method)) return Promise.resolve(null);
    const entry = this.cache.get(accountId) ?? {};
    this.cache.set(accountId, entry);
    if (entry.pending) return entry.pending;
    if (entry.value?.updatedAt && Date.now() - Date.parse(entry.value.updatedAt) < (refresh ? 5_000 : 120_000)) return Promise.resolve(entry.value);
    entry.pending = this.read(account).then((value) => {
      // Sign-out, account replacement or disabling invalidates any outstanding request.
      if (this.cache.get(accountId) !== entry) return null;
      entry.value = value;
      return value;
    }).finally(() => { entry.pending = undefined; });
    return entry.pending;
  }

  private async read(account: AntigravityAccount): Promise<AccountUsage> {
    const result = (windows: UsageWindow[], note: string | null): AccountUsage => ({ profileId: antigravityProfileId(account.id), label: `Antigravity · ${account.label}`, windows, note, updatedAt: new Date().toISOString() });
    if (!account.signedIn) return result([], "登录 Google 后可查看额度");
    const token = await this.oauthToken(account.id).catch(() => null);
    if (!token) return result([], "暂时读不到 Google 授权，请先发一条消息，再刷新额度");
    const origins = account.method === "oauth-business" ? [...googleOrigins].reverse() : googleOrigins;
    const read = async (operation: string, parse: (value: unknown, at: number) => Map<string, UsageWindow>) => {
      const responses = await Promise.all(origins.map(async (origin) => {
        const at = Date.now();
        try {
          const response = await fetch(`${origin}/v1internal:${operation}`, {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(8_000),
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify(account.project ? { project: account.project } : {}),
          });
          return response.ok ? parse(await response.json(), at) : new Map<string, UsageWindow>();
        } catch {
          return new Map<string, UsageWindow>();
        }
      }));
      return [...new Map(responses.reverse().flatMap((response) => [...response])).values()];
    };
    const summary = await read("retrieveUserQuotaSummary", quotaSummary);
    const windows = summary.length ? summary : await read("fetchAvailableModels", modelQuotas);
    return result(windows, windows.length ? null : "Google 暂时没有返回可用的额度信息");
  }
}
