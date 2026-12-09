import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AntigravityInstallation, parseAntigravityRelease, writeSetupJson } from "./setup-install.js";
import { AntigravityLoginFlow, authorizationRequest, codeResponse } from "./setup-login.js";
import { AUTH_URL_PREFIX, setupSpawn, workDir } from "./setup-profile.js";
import * as profile from "./setup-profile.js";
import { AntigravitySetup } from "./setup.js";

const sha512 = "ab".repeat(64);
const asset = { version: "1.5.27", url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-123/windows-x64/cli_windows_x64.exe", sha512 };

it("stages each session's native MCP map while both processes keep the same account data", async () => {
  const account = workDir(tmpdir());
  const first = workDir(tmpdir());
  const second = workDir(tmpdir());
  try {
    const app = join(account.path, "antigravity-acp");
    const accountConfig = join(account.path, "config", "mcp_config.json");
    writeSetupJson(accountConfig, { mcpServers: { private: { command: "do-not-start" } } });
    writeSetupJson(join(app, "fixture.json"), { token: "account-only" });
    const base = { binary: "fixture", cwd: account.path, profile: account.path, config: { method: "oauth-personal" as const, project: null, location: null } };
    const selected = { search: { command: "fixture", enabledTools: ["search_only"], env: { FIXTURE_KEY: "test-secret" } } };
    const a = setupSpawn({ ...base, temp: first.path, nativeMcp: selected });
    const b = setupSpawn({ ...base, temp: second.path, nativeMcp: {} });
    const aHome = a.env?.GEMINI_HOME!;
    const bHome = b.env?.GEMINI_HOME!;
    const getConfig = (home: string) => JSON.parse(readFileSync(join(home, "config", "mcp_config.json"), "utf8"));
    expect(aHome).not.toBe(bHome);
    expect(getConfig(aHome)).toEqual({ mcpServers: selected });
    expect(getConfig(bHome)).toEqual({ mcpServers: {} });
    expect(getConfig(account.path)).toEqual({ mcpServers: { private: { command: "do-not-start" } } });
    expect(realpathSync(join(aHome, "antigravity-acp"))).toBe(realpathSync(app));
    expect(realpathSync(join(bHome, "antigravity-acp"))).toBe(realpathSync(app));
    await first.cleanup();
    expect(existsSync(join(app, "fixture.json"))).toBe(true);
  } finally {
    await Promise.all([first.cleanup(), second.cleanup()]);
    await account.cleanup();
  }
});

describe("managed Antigravity release", () => {
  it("accepts the matching Windows artifact only", () => {
    expect(parseAntigravityRelease(asset, "x64")).toEqual(asset);
    expect(() => parseAntigravityRelease(asset, "arm64")).toThrow();
    expect(() => parseAntigravityRelease({ ...asset, url: `${asset.url}?alt=media` }, "x64")).toThrow();
    expect(() => parseAntigravityRelease({ ...asset, url: asset.url.replace("storage.googleapis.com", "storage.googleapis.com.example") }, "x64")).toThrow();
    expect(() => parseAntigravityRelease({ ...asset, sha512: sha512.slice(0, -1) }, "x64")).toThrow();
  });

  it.skipIf(process.platform !== "win32")("keeps the active release and login profiles through a bad or cancelled update", async () => {
    const work = workDir(tmpdir());
    const fixture = Buffer.from("Antigravity CLI fixture");
    const payload = createHash("sha512").update(fixture).digest("hex");
    const versioned = (version: string) => ({ ...asset, version, url: asset.url.replace("1.5.27", version), sha512: payload });
    let next = versioned("1.5.27");
    let body = fixture;
    const network = vi.fn(async (url: string) => url.endsWith(".json") ? Response.json(next) : new Response(body));
    vi.stubGlobal("fetch", network);
    const installer = new AntigravityInstallation(work.path, {});
    try {
      const credentials = join(work.path, "profiles", "example", "login.json");
      writeSetupJson(credentials, { signedIn: true });
      await installer.install(async (file) => expect(readFileSync(file)).toEqual(fixture), () => []);
      const first = await installer.resolve();
      const release = installer.hold(first.path);
      await expect(installer.remove([])).rejects.toThrow("正在使用");
      release();

      next = { ...versioned("1.5.28"), sha512 };
      body = Buffer.from("tampered executable");
      const validate = vi.fn(async () => undefined);
      await installer.install(validate, () => []);
      expect(validate).not.toHaveBeenCalled();
      expect(await installer.resolve()).toEqual(first);
      expect(await installer.status()).toMatchObject({ phase: "failed", error: expect.stringContaining("校验失败") });

      next = versioned("1.5.28");
      next.sha512 = createHash("sha512").update(body).digest("hex");
      await installer.install(async () => { installer.cancel(); }, () => []);
      expect(await installer.resolve()).toEqual(first);
      expect(await installer.status()).toMatchObject({ phase: "idle" });
      await installer.remove([]);
      expect(existsSync(first.path)).toBe(false);
      expect(existsSync(credentials)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      await work.cleanup();
    }
  });
});

describe("Antigravity OAuth responses", () => {
  it("accepts a plain code or only the matching Google callback", () => {
    const redirect = "https://antigravity.google/oauth-callback";
    const auth = authorizationRequest(`https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=${encodeURIComponent(redirect)}&state=test-1`, true)!;
    expect(auth.redirectUri).toBe(redirect);
    expect(codeResponse(auth, "4/authorised_code")).toBe("4/authorised_code");
    expect(codeResponse(auth, `${redirect}?code=abc&state=test-1`)).toBe(`${redirect}?code=abc&state=test-1`);
    expect(() => codeResponse(auth, `${redirect}?code=abc&state=test-2`)).toThrow();
    expect(() => codeResponse(auth, `${redirect}?code=abc&code=other&state=test-1`)).toThrow();
    expect(() => codeResponse(auth, "abc\ndef")).toThrow();
  });

  it("accepts only the advertised loopback origin for Enterprise", () => {
    const redirect = "http://127.0.0.1:47901/";
    const auth = authorizationRequest(`https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=${encodeURIComponent(redirect)}&state=test-1`, false)!;
    expect(codeResponse(auth, `${redirect}?code=abc&state=test-1`)).toBe(`${redirect}?code=abc&state=test-1`);
    expect(() => codeResponse(auth, `${redirect}?code=abc&state=test-1#fragment`)).toThrow();
    expect(() => codeResponse(auth, "4/authorised_code")).toThrow();
    expect(authorizationRequest(`https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=${encodeURIComponent("http://192.168.0.5:8000/")}&state=test-1`, false)).toBeUndefined();
  });

  it("cancels a pending personal login and discards its URL", async () => {
    const work = workDir(tmpdir());
    const release = vi.fn();
    const url = `https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=${encodeURIComponent("https://antigravity.google/oauth-callback")}&state=fixture`;
    const fixture = `console.log(${JSON.stringify(url)}); process.stdin.resume()`;
    const login = new AntigravityLoginFlow("fixture", "oauth-personal", async () => ({ command: process.execPath, args: ["-e", fixture, "--"], cwd: work.path, env: process.env, release }), vi.fn());
    try {
      await vi.waitFor(() => expect(login.state()).toMatchObject({ phase: "waiting", needsCode: true, url }));
      await login.cancel();
      expect(login.state()).toMatchObject({ phase: "cancelled", needsCode: false });
      expect(login.state().url).toBeUndefined();
      expect(release).toHaveBeenCalledOnce();
    } finally { await login.cancel(); await work.cleanup(); }
  });

  it("does not offer a replacement browser sign-in for a shared Enterprise login", async () => {
    const work = workDir(tmpdir());
    const authenticate = vi.fn();
    const url = `https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=${encodeURIComponent("http://127.0.0.1:47901/")}&state=fixture`;
    const script = `require('node:readline').createInterface({input:process.stdin}).on('line', (line) => {
      const call = JSON.parse(line);
      if (call.method === 'initialize') console.log(JSON.stringify({jsonrpc:'2.0', id:call.id, result:{protocolVersion:1}}));
      if (call.method === 'authenticate') console.log(${JSON.stringify(`${AUTH_URL_PREFIX}${url}`)});
    });`;
    const login = new AntigravityLoginFlow("fixture", "oauth-business", async () => ({ command: process.execPath, args: ["-e", script], cwd: work.path, env: process.env }), authenticate, true);
    try {
      await login.done;
      expect(login.state()).toMatchObject({ phase: "failed", error: expect.stringContaining("已有 Gemini Enterprise 登录") });
      expect(login.state().url).toBeUndefined();
      expect(authenticate).not.toHaveBeenCalled();
    } finally { await login.cancel(); await work.cleanup(); }
  });
});

describe("Antigravity account isolation", () => {
  it("disconnects Enterprise from AMO without running logout on the shared Windows credential", async () => {
    const work = workDir(tmpdir());
    const windows = vi.spyOn(profile, "windowsEnterpriseToken").mockResolvedValue({ access_token: "test-access", refresh_token: "test-refresh" });
    const setup = new AntigravitySetup(work.path);
    try {
      const account = await setup.save({ label: "企业", method: "oauth-business", project: "project", location: "global", binaryPath: join(work.path, "missing-agy.exe") });
      writeSetupJson(join(work.path, "antigravity", "accounts.json"), { accounts: [{ ...account, signedIn: true, enterpriseKeyId: createHash("sha256").update("test-refresh").digest("hex") }] });
      expect(await setup.signOut({ accountId: account.id })).toMatchObject({ signedIn: false, id: account.id });
      expect(windows).not.toHaveBeenCalled();
    } finally {
      windows.mockRestore();
      await setup.close();
      await work.cleanup();
    }
  });

  it("persists protected API keys, never exposes them to clients and passes only the selected key to agy", async () => {
    const work = workDir(tmpdir());
    const protect = vi.fn(async () => "encrypted-fixture");
    const setup = new AntigravitySetup(work.path, { protector: { protect, unprotect: vi.fn() } });
    try {
      const first = await setup.save({ label: "Account A", method: "gemini-api-key", apiKey: "fixture-only-key" });
      const second = await setup.save({ label: "Account B", method: "oauth-personal" });
      expect(first.keySaved).toBe(true);
      expect(second.keySaved).toBe(false);
      expect(protect).toHaveBeenCalledWith("fixture-only-key");
      expect(JSON.stringify(setup.listAccounts())).not.toContain("encrypted-fixture");
      expect(readFileSync(join(work.path, "antigravity", "accounts.json"), "utf8")).not.toContain("fixture-only-key");
      const config = { project: null, location: null };
      const baseEnv = { gemini_api_key: "ambient-1", GOOGLE_API_KEY: "ambient-2", AGY_ACP_ENABLE_OAUTH: "1", AMO_STUDIO_DATA_DIR: "ambient-3", BROWSER: "ambient-4" };
      const one = setupSpawn({ binary: "fixture", cwd: work.path, profile: setup.profilePath(first.id), temp: work.path, config: { ...config, method: first.method, apiKey: "fixture-only-key" }, baseEnv });
      const two = setupSpawn({ binary: "fixture", cwd: work.path, profile: setup.profilePath(second.id), temp: work.path, config: { ...config, method: second.method }, baseEnv });
      expect(one.env.GEMINI_HOME).not.toBe(two.env.GEMINI_HOME);
      expect(one.env.GEMINI_API_KEY).toBe("fixture-only-key");
      expect(JSON.stringify(two.env)).not.toContain("fixture-only-key");
      expect(JSON.stringify(one.env)).not.toContain("ambient-");
      expect(JSON.stringify(two.env)).not.toContain("ambient-");
      expect(two.env.SSH_CONNECTION).toBeTruthy();
      await setup.signOut({ accountId: first.id });
      expect(setup.listAccounts().find((account) => account.id === first.id)?.keySaved).toBe(false);
    } finally { await setup.close(); await work.cleanup(); }
  });
});
