import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, unlinkSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { dpapi, type Protector } from "@amo-studio/account";
import type { AntigravityAccount, AntigravityAccountInput, AntigravityAuthMethod, AntigravityBinary, AntigravityLogin, AntigravityStatus } from "@amo-studio/protocol";
import type { AcpSpawn } from "../dsh/acp.js";
import type { AntigravityMcpConfig } from "../mcp-launch.js";
import { AntigravityInstallation, readSetupJson, writeSetupJson } from "./setup-install.js";
import { AntigravityLoginFlow, SetupLoginError, verifyManagedBinary } from "./setup-login.js";
import { cliToken, cliTokenPath, enterpriseCredentialId, legacyTokenPath, oauthCredentialFiles, setupSpawn, windowsEnterpriseToken, workDir } from "./setup-profile.js";
import { probeAntigravityUsage, type AntigravityQuota } from "./usage-cli.js";

interface SavedAccount extends Omit<AntigravityAccount, "keySaved" | "runtime" | "login" | "error"> {
  protectedKey?: string;
  enterpriseKeyId?: string;
}
interface AccountFile { accounts: SavedAccount[] }
interface LegacyCredential { refresh_token?: string }

export interface AntigravitySetupOptions {
  protector?: Protector;
  baseEnv?: NodeJS.ProcessEnv;
}

const METHODS = new Set<AntigravityAuthMethod>(["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"]);
const ACCOUNT_ID = /^[a-f0-9-]{36}$/;
const isOAuth = (method: AntigravityAuthMethod) => method === "oauth-personal" || method === "oauth-business";

function normalizedText(value: unknown, length: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > length || /[\u0000-\u001f]/.test(value)) throw new Error("Antigravity 账号设置中有无效字段。");
  return value.trim() || null;
}

function containsCredential(profile: string): boolean {
  return !!cliToken(profile) || !!readSetupJson<LegacyCredential>(legacyTokenPath(profile))?.refresh_token;
}

function clearOAuth(profile: string): void {
  for (const file of oauthCredentialFiles(profile)) {
    try { unlinkSync(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("无法清除 Antigravity 已保存的登录，请重试。"); }
  }
}

/** Settings and login state are local to this Host. No credential is part of the public account record. */
export class AntigravitySetup {
  private readonly root: string;
  private readonly file: string;
  private readonly scratch: string;
  private readonly installation: AntigravityInstallation;
  private readonly protector: Protector;
  private readonly env: NodeJS.ProcessEnv;
  private readonly logins = new Map<string, AntigravityLoginFlow>();
  private readonly runtimeInfo = new Map<string, { path: string | null; binary: AntigravityBinary }>();
  private readonly changes = new Set<string>();
  private enterpriseLogin: string | undefined;
  private closing = false;

  constructor(dataDir: string, options: AntigravitySetupOptions = {}) {
    this.root = resolve(dataDir, "antigravity");
    this.file = join(this.root, "accounts.json");
    this.scratch = resolve(dataDir, "agy-tmp");
    this.protector = options.protector ?? dpapi;
    this.env = options.baseEnv ?? process.env;
    this.installation = new AntigravityInstallation(this.root, this.env);
  }

  private read(forWrite = false): SavedAccount[] {
    const value = readSetupJson<AccountFile>(this.file);
    if (forWrite && existsSync(this.file) && !Array.isArray(value?.accounts)) throw new Error("无法读取 Antigravity 账号设置，请检查本地设置文件。");
    return Array.isArray(value?.accounts) ? value.accounts.filter((account) => account && typeof account.id === "string" && ACCOUNT_ID.test(account.id) && METHODS.has(account.method)) : [];
  }

  private get(id: string): SavedAccount {
    const account = ACCOUNT_ID.test(id) ? this.read().find((entry) => entry.id === id) : undefined;
    if (!account) throw new Error("找不到该 Antigravity 账号。");
    return account;
  }

  private persist(account: SavedAccount): void {
    const accounts = this.read(true);
    const index = accounts.findIndex(({ id }) => id === account.id);
    if (index < 0) accounts.push(account);
    else accounts[index] = account;
    writeSetupJson(this.file, { accounts });
  }

  private view(account: SavedAccount): AntigravityAccount {
    const { protectedKey, enterpriseKeyId: _enterpriseKeyId, ...publicAccount } = account;
    const signedIn = account.signedIn && (account.method !== "oauth-personal" || containsCredential(this.profilePath(account.id)));
    const login = this.logins.get(account.id)?.state();
    const status = this.runtimeInfo.get(account.id);
    return { ...publicAccount, signedIn, keySaved: !!protectedKey, ...(login ? { login } : {}), ...(signedIn ? {} : { email: undefined }), ...(status && status.path === account.binaryPath ? { runtime: status.binary } : {}) };
  }

  listAccounts(): AntigravityAccount[] { return this.read().map((account) => this.view(account)); }

  profilePath(accountId: string): string {
    if (!ACCOUNT_ID.test(accountId)) throw new Error("Antigravity 账号 ID 无效。");
    return join(this.root, "profiles", accountId);
  }

  private protectedPaths(): string[] {
    return this.read().flatMap(({ binaryPath }) => binaryPath ? [binaryPath] : []);
  }

  async status(refresh = false): Promise<AntigravityStatus> {
    const runtime = this.installation.status(refresh);
    const probes = new Map<string | null, Promise<AntigravityBinary>>();
    await Promise.all(this.read().map(async ({ id, binaryPath }) => {
      const probe = probes.get(binaryPath) ?? this.installation.describe(binaryPath, refresh && !!binaryPath);
      probes.set(binaryPath, probe);
      this.runtimeInfo.set(id, { path: binaryPath, binary: await probe });
    }));
    return { runtime: await runtime, accounts: this.listAccounts() };
  }

  async install(): Promise<void> {
    this.ensureOpen();
    await this.installation.install(async (binary, version, signal) => {
      const work = workDir(this.scratch);
      try {
        const spec = setupSpawn({ binary, cwd: work.path, temp: work.path, profile: join(work.path, "g"), config: { method: "oauth-personal", project: null, location: null }, baseEnv: this.env });
        await verifyManagedBinary(spec, version, signal);
      } finally { await work.cleanup(); }
    }, () => this.protectedPaths());
  }

  cancelInstall(): void { this.installation.cancel(); }

  async remove(): Promise<void> { this.ensureOpen(); await this.installation.remove(this.protectedPaths()); }

  private ensureOpen(): void {
    if (this.closing) throw new Error("AMO Studio 正在关闭。");
  }

  private async change<T>(id: string, work: () => Promise<T>): Promise<T> {
    this.ensureOpen();
    if (this.changes.has(id)) throw new Error("该 Antigravity 账号正在操作，请稍后重试。");
    this.changes.add(id);
    try { return await work(); } finally { this.changes.delete(id); }
  }

  async save(input: AntigravityAccountInput): Promise<AntigravityAccount> {
    if (!input || !METHODS.has(input.method) || (input.enabled !== undefined && typeof input.enabled !== "boolean")) throw new Error("Antigravity 登录方式无效。");
    const id = input.id ?? randomUUID();
    return this.change(id, async () => {
      const previous = input.id === undefined ? undefined : this.get(id);
      const label = normalizedText(input.label, 100);
      if (!label) throw new Error("请填写 Antigravity 账号名称。");
      const binaryPath = input.binaryPath === undefined ? previous?.binaryPath ?? null : normalizedText(input.binaryPath, 8192);
      if (binaryPath && (!isAbsolute(binaryPath) || !binaryPath.toLowerCase().endsWith(".exe"))) throw new Error("请输入 agy.exe 的完整 Windows 路径。");
      const project = input.project === undefined ? previous?.project ?? null : normalizedText(input.project, 300);
      const location = input.location === undefined ? previous?.location ?? null : normalizedText(input.location, 100);
      const key = normalizedText(input.apiKey, 4096);
      if (key && isOAuth(input.method)) throw new Error("Google 浏览器登录无需 API Key。");
      const replacingKey = input.apiKey !== undefined;
      const changedAuth = !!previous && (input.method !== previous.method || project !== previous.project || location !== previous.location || (replacingKey && (key || previous.protectedKey)));
      if (previous && changedAuth && isOAuth(previous.method) && this.view(previous).signedIn) throw new Error("请先退出当前 Google 登录，再更改认证方式或项目。");
      if (previous && (changedAuth || binaryPath !== previous.binaryPath || input.enabled === false)) await this.stopLogin(id);
      let protectedKey: string | undefined;
      if (key) {
        try { protectedKey = await this.protector.protect(key); }
        catch { throw new Error("无法保存 Antigravity API Key，请检查 Windows 账号的密钥存储权限。"); }
      } else if (!replacingKey && previous?.method === input.method) protectedKey = previous.protectedKey;
      const updated: SavedAccount = {
        id, label, method: input.method, binaryPath, project, location, enabled: input.enabled ?? previous?.enabled ?? true,
        signedIn: !changedAuth && previous?.signedIn === true,
        ...(!changedAuth && previous?.email ? { email: previous.email } : {}),
        ...(!changedAuth && previous?.enterpriseKeyId ? { enterpriseKeyId: previous.enterpriseKeyId } : {}),
        ...(protectedKey ? { protectedKey } : {}),
      };
      if (changedAuth) clearOAuth(this.profilePath(id));
      this.persist(updated);
      return this.view(updated);
    });
  }

  async delete(id: string): Promise<void> {
    await this.change(id, async () => {
      this.get(id);
      await this.signOutAccount(id);
      writeSetupJson(this.file, { accounts: this.read(true).filter((account) => account.id !== id) });
      this.runtimeInfo.delete(id);
    });
  }

  async startLogin({ accountId }: { accountId: string }): Promise<AntigravityLogin> {
    return this.change(accountId, async () => {
      const account = this.get(accountId);
      if (this.logins.get(accountId)?.busy) throw new Error("该 Antigravity 账号正在登录。");
      await this.logins.get(accountId)?.done;
      if (isOAuth(account.method) && this.view(account).signedIn) throw new Error("该账号已登录，需要换账号时请先退出。");
      this.checkSettings(account);
      const enterprise = account.method === "oauth-business";
      if (enterprise && this.enterpriseLogin) throw new Error("另一个 Gemini Enterprise 账号正在登录，请稍后再试。");
      if (enterprise) this.enterpriseLogin = accountId;
      try {
        const profile = this.profilePath(accountId);
        if (account.method === "oauth-personal") clearOAuth(profile);
        const existing = enterprise ? await windowsEnterpriseToken() : undefined;
        const expectedKey = existing && enterpriseCredentialId(existing);
        const flow = new AntigravityLoginFlow(accountId, account.method, () => this.makeSpec(accountId), async (signal) => {
          const local = cliToken(profile);
          if (account.method === "oauth-personal" && !containsCredential(profile)) throw new SetupLoginError("Antigravity 没有保存该账号的登录。");
          const shared = enterprise && !containsCredential(profile) ? await windowsEnterpriseToken() : undefined;
          const enterpriseKeyId = shared && enterpriseCredentialId(shared);
          if (enterprise && expectedKey && enterpriseKeyId !== expectedKey) throw new SetupLoginError("Windows 保存的 Gemini Enterprise 登录已变化，请重新连接。");
          if (enterprise && !containsCredential(profile) && !enterpriseKeyId) throw new SetupLoginError("Windows 未保存可识别的 Gemini Enterprise 登录。");
          const token = local?.access_token ?? shared?.access_token;
          const email = token ? await this.googleEmail(token, signal) : undefined;
          signal.throwIfAborted();
          this.persist({ ...this.get(accountId), signedIn: true, email, enterpriseKeyId });
        }, !!expectedKey);
        this.logins.set(accountId, flow);
        void flow.done.then(() => {
          if (this.enterpriseLogin === accountId) this.enterpriseLogin = undefined;
          if (account.method === "oauth-personal" && flow.state().phase !== "succeeded" && this.logins.get(accountId) === flow) clearOAuth(profile);
        }).catch(() => undefined);
        return flow.state();
      } catch (error) {
        if (this.enterpriseLogin === accountId) this.enterpriseLogin = undefined;
        throw error;
      }
    });
  }

  private flow(accountId: string, id: string): AntigravityLoginFlow {
    const flow = this.logins.get(accountId);
    if (!flow || id !== flow.id) throw new Error("找不到该 Antigravity 登录，请重新开始。");
    return flow;
  }

  async finishLogin({ accountId, id, code }: { accountId: string; id: string; code: string }): Promise<AntigravityAccount> {
    if (typeof code !== "string") throw new Error("请输入 Antigravity 登录验证码或回调地址。");
    await this.flow(accountId, id).submit(code);
    return this.view(this.get(accountId));
  }

  async cancelLogin({ accountId, id }: { accountId: string; id: string }): Promise<void> {
    await this.change(accountId, async () => {
      const flow = this.flow(accountId, id);
      await flow.cancel();
      await flow.done;
      const account = this.get(accountId);
      if (account.method === "oauth-personal" && !account.signedIn) clearOAuth(this.profilePath(accountId));
    });
  }

  private async stopLogin(id: string): Promise<void> {
    const flow = this.logins.get(id);
    if (flow) {
      await flow.cancel();
      await flow.done;
      this.logins.delete(id);
    }
  }

  async signOut({ accountId }: { accountId: string }): Promise<AntigravityAccount> {
    return this.change(accountId, () => this.signOutAccount(accountId));
  }

  private async signOutAccount(id: string): Promise<AntigravityAccount> {
    const account = this.get(id);
    await this.stopLogin(id);
    const profile = this.profilePath(id);
    // The Windows slot can also belong to a running CLI or T3 Code. Disconnecting AMO clears only its binding.
    clearOAuth(profile);
    const updated = { ...account, signedIn: false, protectedKey: undefined, email: undefined, enterpriseKeyId: undefined };
    this.persist(updated);
    return this.view(updated);
  }

  private checkSettings(account: SavedAccount): void {
    if (account.method === "oauth-business" && (!account.project || !account.location)) throw new Error("Gemini Enterprise 需要填写 Google Cloud 项目和区域。");
    if (account.method === "gemini-api-key" && !account.protectedKey) throw new Error("请先保存 Gemini API Key。");
    if (account.method === "agent-platform" && !account.protectedKey && (!account.project || !account.location)) throw new Error("Agent Platform 需要 API Key，或 Google Cloud 项目、区域和应用默认凭据。");
  }

  async spawnSpec(accountId: string, cwd: string, nativeMcp?: AntigravityMcpConfig): Promise<AcpSpawn> {
    this.ensureOpen();
    const account = this.get(accountId);
    if (this.changes.has(accountId) || this.logins.get(accountId)?.busy) throw new Error("该 Antigravity 账号正在设置，请稍后再试。");
    if (!account.enabled) throw new Error("该 Antigravity 账号已停用。");
    if (!this.view(account).signedIn) throw new Error("请先在设置里连接该 Antigravity 账号。");
    if (account.method === "oauth-business" && !containsCredential(this.profilePath(account.id)) && !await this.boundEnterpriseToken(account)) throw new Error("Windows 保存的 Gemini Enterprise 登录已变化。请先退出该账号，再重新登录。");
    return this.makeSpec(accountId, cwd, nativeMcp);
  }

  private async makeSpec(id: string, cwd?: string, nativeMcp?: AntigravityMcpConfig): Promise<AcpSpawn> {
    this.ensureOpen();
    const account = this.get(id);
    this.checkSettings(account);
    let apiKey: string | undefined;
    if (account.protectedKey) {
      try { apiKey = await this.protector.unprotect(account.protectedKey); }
      catch { throw new Error("无法读取 Antigravity API Key，请在设置里重新保存。"); }
    }
    const { path: binary } = await this.installation.resolve(account.binaryPath);
    const release = this.installation.hold(binary);
    let work: ReturnType<typeof workDir> | undefined;
    try {
      work = workDir(this.scratch);
      const temp = work;
      const profile = this.profilePath(id);
      for (const dir of [this.root, join(this.root, "profiles"), profile, join(profile, "antigravity-acp")]) {
        if (existsSync(dir) && !lstatSync(dir).isDirectory()) throw new Error("该 Antigravity 账号的数据路径无效。");
      }
      const spec = setupSpawn({ binary, cwd: cwd ?? temp.path, profile, temp: temp.path, config: { ...account, apiKey }, baseEnv: this.env, shareSkills: !!cwd, ...(nativeMcp ? { nativeMcp } : {}) });
      return { ...spec, release: () => { release(); void temp.cleanup(); } };
    } catch (error) {
      release();
      await work?.cleanup();
      throw error;
    }
  }

  async readUsage(accountId: string, signal: AbortSignal): Promise<AntigravityQuota> {
    this.ensureOpen();
    const account = this.get(accountId);
    if (!account.enabled || !isOAuth(account.method) || !account.signedIn || this.changes.has(accountId) || this.logins.get(accountId)?.busy) {
      return { windows: [], note: "Google 账号尚未连接，或正在更新登录" };
    }
    const binary = await this.installation.resolve(account.binaryPath);
    const release = this.installation.hold(binary.path);
    try {
      signal.throwIfAborted();
      const savedCredential = readSetupJson<unknown>(cliTokenPath(this.profilePath(accountId)));
      const enterpriseToken = !savedCredential && account.method === "oauth-business" ? await this.boundEnterpriseToken(account) : undefined;
      const credential = savedCredential ?? (enterpriseToken ? { token: enterpriseToken } : undefined);
      return await probeAntigravityUsage({ binary, account: this.view(account), credential, scratch: this.scratch, baseEnv: this.env, signal });
    } finally { release(); }
  }

  private async boundEnterpriseToken(account: SavedAccount): ReturnType<typeof windowsEnterpriseToken> {
    if (!account.enterpriseKeyId) return undefined;
    const current = await windowsEnterpriseToken();
    return current && enterpriseCredentialId(current) === account.enterpriseKeyId ? current : undefined;
  }

  private async googleEmail(token: string, signal: AbortSignal): Promise<string | undefined> {
    try {
      const response = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
        headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
      });
      if (!response.ok) return undefined;
      const result = await response.json() as { email?: unknown };
      return typeof result.email === "string" && result.email.length <= 320 ? result.email : undefined;
    } catch { return undefined; }
  }

  async close(): Promise<void> {
    this.closing = true;
    this.installation.cancel();
    await Promise.all([this.installation.wait(), ...Array.from(this.logins.values(), (flow) => flow.cancel())]);
  }
}
