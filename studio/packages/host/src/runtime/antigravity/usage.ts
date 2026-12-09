import { antigravityProfileId, type AccountUsage, type AntigravityAccount } from "@amo-studio/protocol";
import type { AntigravityQuota } from "./usage-cli.js";

interface UsageCacheEntry {
  value?: AccountUsage;
  pending?: { controller: AbortController; result: Promise<AccountUsage | null> } | undefined;
}

export class AntigravityUsage {
  private readonly cache = new Map<string, UsageCacheEntry>();

  constructor(
    private readonly accounts: () => readonly AntigravityAccount[],
    private readonly probe: (accountId: string, signal: AbortSignal) => Promise<AntigravityQuota>,
  ) {}

  clear(accountId: string): void {
    const pending = this.cache.get(accountId)?.pending;
    this.cache.delete(accountId);
    pending?.controller.abort();
  }

  cached(accountId: string): AccountUsage | null {
    const value = this.cache.get(accountId)?.value;
    return value?.windows.length ? value : null;
  }

  get(accountId: string, refresh: boolean): Promise<AccountUsage | null> {
    const account = this.accounts().find((entry) => entry.id === accountId);
    if (!account?.enabled || !/^oauth-/.test(account.method)) return Promise.resolve(null);
    if (!account.signedIn) {
      this.clear(accountId);
      return Promise.resolve(this.result(account, { windows: [], note: "登录 Google 后可查看额度" }));
    }
    const entry = this.cache.get(accountId) ?? {};
    this.cache.set(accountId, entry);
    if (entry.pending) return entry.pending.result;
    const ageLimit = refresh ? 5_000 : entry.value?.windows.length ? 300_000 : 30_000;
    if (entry.value?.updatedAt && Date.now() - Date.parse(entry.value.updatedAt) < ageLimit) return Promise.resolve(entry.value);
    const controller = new AbortController();
    const result = this.probe(account.id, controller.signal)
      .catch((): AntigravityQuota => ({ windows: [], note: "暂时无法读取 Google 额度，请检查 Antigravity CLI 和登录状态后刷新" }))
      .then((quota) => {
        if (controller.signal.aborted) return null;
        entry.value = this.result(account, quota);
        return entry.value;
      })
      .finally(() => { entry.pending = undefined; });
    entry.pending = { controller, result };
    return result;
  }

  private result(account: AntigravityAccount, quota: AntigravityQuota): AccountUsage {
    return {
      profileId: antigravityProfileId(account.id), label: `Antigravity · ${account.label}`,
      ...quota, updatedAt: new Date().toISOString(),
    };
  }
}
