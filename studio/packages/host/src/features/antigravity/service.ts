import { antigravityProfileId, type AntigravityAccount, type AntigravityAccountInput, type AntigravityLogin, type AntigravityStatus, type ModelProfile } from "@amo-studio/protocol";
import { Feature } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import type { AntigravitySetup } from "../../runtime/antigravity/setup.js";
import type { AntigravityRuntime } from "../../runtime/antigravity/antigravity-runtime.js";
import type { AntigravityUsage } from "../../runtime/antigravity/usage.js";

export interface AntigravityServices {
  setup: AntigravitySetup;
  runtime: AntigravityRuntime;
  usage: AntigravityUsage;
}

export function antigravityProfiles(accounts: readonly AntigravityAccount[]): ModelProfile[] {
  return accounts.map((account) => ({
    id: antigravityProfileId(account.id),
    label: `Antigravity · ${account.label}`,
    runtime: "antigravity", provider: "antigravity", model: null,
    credentialId: account.id, custom: true,
    ...(!account.enabled ? { hidden: true, unavailable: "这个 Antigravity 账号已停用" }
      : !account.signedIn ? { unavailable: "请先在设置中连接这个 Antigravity 账号" }
      : account.runtime?.error ? { unavailable: account.runtime.error } : {}),
  }));
}

export class AntigravityFeature extends Feature {
  private readonly changing = new Set<string>();
  private installation?: Promise<unknown> | undefined;

  private get provider(): AntigravityServices {
    if (!this.options.antigravity) throw new HostError("read_only", "这个 Host 没有 Antigravity 运行时");
    return this.options.antigravity;
  }

  status(refresh = false): Promise<AntigravityStatus> {
    return this.wrap(async () => {
      const status = await this.provider.setup.status(refresh);
      this.publishProfiles();
      return status;
    });
  }

  async install(): Promise<AntigravityStatus> {
    const { setup } = this.provider;
    if (!this.installation) {
      this.installation = setup.install().catch((error: unknown) => {
        this.log(`Antigravity 安装未完成：${error instanceof Error ? error.message : "运行时无法安装"}`);
      }).finally(() => {
        this.installation = undefined;
        void this.status().catch(() => undefined);
      });
    }
    return this.status();
  }

  async cancelInstall(): Promise<AntigravityStatus> {
    await this.wrap(async () => this.provider.setup.cancelInstall());
    return this.status();
  }

  async remove(): Promise<AntigravityStatus> {
    await this.wrap(() => this.provider.setup.remove(), "conflict");
    return this.status();
  }

  async save(input: AntigravityAccountInput): Promise<AntigravityStatus> {
    const { setup, runtime, usage } = this.provider;
    await this.change(input.id ?? "new", async () => {
      const before = setup.listAccounts().find((account) => account.id === input.id);
      const after = await setup.save(input);
      if (!before) return;
      const connectionChanged = before.method !== after.method || before.enabled !== after.enabled || before.binaryPath !== after.binaryPath || before.project !== after.project || before.location !== after.location || input.apiKey !== undefined;
      if (connectionChanged) await runtime.closeAccount(after.id);
      usage.clear(after.id);
    });
    return this.status();
  }

  async delete(id: string): Promise<AntigravityStatus> {
    const { setup, runtime, usage } = this.provider;
    await this.change(id, async () => {
      await runtime.closeAccount(id);
      await setup.delete(id);
      usage.clear(id);
    });
    return this.status();
  }

  startLogin(accountId: string): Promise<AntigravityLogin> {
    return this.change(accountId, () => this.provider.setup.startLogin({ accountId }));
  }

  async finishLogin(accountId: string, id: string, code: string): Promise<AntigravityStatus> {
    const { setup, usage } = this.provider;
    await this.wrap(() => setup.finishLogin({ accountId, id, code }), "bad_request");
    usage.clear(accountId);
    return this.status();
  }

  async cancelLogin(accountId: string, id: string): Promise<AntigravityStatus> {
    await this.wrap(() => this.provider.setup.cancelLogin({ accountId, id }), "bad_request");
    return this.status();
  }

  async signOut(accountId: string): Promise<AntigravityStatus> {
    const { setup, runtime, usage } = this.provider;
    await this.change(accountId, async () => {
      await runtime.closeAccount(accountId);
      await setup.signOut({ accountId });
      usage.clear(accountId);
    });
    return this.status();
  }

  async refresh(accountId: string): Promise<AntigravityStatus> {
    const { setup, runtime, usage } = this.provider;
    this.assertLaunch(accountId);
    if (!setup.listAccounts().some((account) => account.id === accountId)) throw new HostError("not_found", "找不到这个 Antigravity 账号");
    await this.wrap(async () => {
      await runtime.refreshChoices(antigravityProfileId(accountId));
      usage.clear(accountId);
      await usage.get(accountId, true);
    }, "bad_request");
    this.publishProfiles(true);
    return this.status();
  }

  /** Stops launches during a destructive account change, including launches from remote sessions. */
  assertLaunch(accountId: string): void {
    if (this.changing.has(accountId)) throw new HostError("conflict", "这个 Antigravity 账号正在更新，请稍后再试");
  }

  private async change<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    this.assertLaunch(accountId);
    this.changing.add(accountId);
    try {
      return await this.wrap(fn, "bad_request");
    } finally {
      this.changing.delete(accountId);
    }
  }

  private publishProfiles(force = false): void {
    const before = JSON.stringify(this.profiles);
    this.options.channels?.refresh();
    if (force || JSON.stringify(this.profiles) !== before) this.publish({ type: "profiles.updated", profiles: this.host.allProfiles() });
  }
}
