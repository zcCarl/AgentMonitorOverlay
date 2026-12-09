import { execFile, spawn } from "node:child_process";
import { get } from "node:http";
import { randomUUID } from "node:crypto";
import type { AntigravityAuthMethod, AntigravityLogin } from "@amo-studio/protocol";
import { AcpConnection, AcpError, type AcpSpawn } from "../dsh/acp.js";
import { lowerAgentPriority } from "../priority.js";
import { AUTH_URL_PREFIX, BROWSER_MARKER } from "./setup-profile.js";

const LOGIN_TIMEOUT = 5 * 60_000;
const REQUEST_TIMEOUT = 90_000;
const MAX_URL = 16_384;
const CODE_REDIRECT = "https://antigravity.google/oauth-callback";
const GOOGLE = "https://accounts.google.com";

interface OAuthRequest { authorizationUrl: string; redirectUri: string; state: string; codeFlow: boolean }

export function authorizationRequest(value: string, codeFlow: boolean): OAuthRequest | undefined {
  if (value.length > MAX_URL || /\s/.test(value)) return undefined;
  const url = URL.parse(value);
  if (!url || url.origin !== GOOGLE || url.username || url.password || url.hash) return undefined;
  if (url.pathname !== (codeFlow ? "/o/oauth2/auth" : "/o/oauth2/v2/auth")) return undefined;
  const query = url.searchParams;
  const state = query.get("state");
  const redirectUri = query.get("redirect_uri");
  if (!state || state.length > 512 || /\s/.test(state) || !redirectUri || query.get("response_type") !== "code") return undefined;
  if (["state", "redirect_uri", "response_type"].some((key) => query.getAll(key).length !== 1)) return undefined;
  if (codeFlow ? redirectUri !== CODE_REDIRECT : !/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/$/.test(redirectUri) || !URL.canParse(redirectUri) || Number(new URL(redirectUri).port) < 1024) return undefined;
  return { authorizationUrl: value, redirectUri, state, codeFlow };
}

export function codeResponse(request: OAuthRequest, input: string): string {
  const value = input.trim();
  if (request.codeFlow && /^[\w./~-]{1,2048}$/.test(value)) return value;
  const invalid = () => new SetupLoginError(request.codeFlow ? "请粘贴本次登录的验证码或完整回调地址。" : "请粘贴本次登录的完整回调地址。");
  if (value.length > MAX_URL || /\s/.test(value)) throw invalid();
  const url = URL.parse(value);
  if (!url || `${url.origin}${url.pathname}` !== request.redirectUri || url.username || url.password || url.hash) throw invalid();
  const query = url.searchParams;
  const code = query.getAll("code");
  const errors = query.getAll("error");
  const issuer = query.getAll("iss");
  if (query.getAll("state").length !== 1 || query.get("state") !== request.state || issuer.length > 1 || (issuer[0] && issuer[0] !== GOOGLE)) throw invalid();
  if (!(code.length === 1 && code[0] && !errors.length) && !(!request.codeFlow && errors.length === 1 && errors[0] && !code.length)) throw invalid();
  return value;
}

function forwardCallback(url: string, flowSignal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.any([flowSignal, AbortSignal.timeout(10_000)]);
    const failed = () => new SetupLoginError("无法将回调送到 Antigravity，请重新登录。");
    const request = get(url, { signal, agent: false }, (response) => {
      response.resume();
      response.once("error", () => reject(failed()));
      response.once("end", () => response.statusCode && response.statusCode >= 200 && response.statusCode < 300 ? resolve() : reject(failed()));
    });
    request.once("error", () => reject(failed()));
  });
}

export class SetupLoginError extends Error {}

interface Initialize {
  protocolVersion?: number;
  agentInfo?: { name?: string; version?: string };
  authMethods?: { id: string }[];
  agentCapabilities?: { loadSession?: boolean; sessionCapabilities?: { resume?: object }; auth?: { logout?: boolean } };
}

function initialize(connection: AcpConnection): Promise<Initialize> {
  return connection.request("initialize", {
    protocolVersion: 1,
    clientInfo: { name: "amo-studio", title: "AMO Studio", version: "1.0.0" },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  }, REQUEST_TIMEOUT);
}

async function withConnection<T>(spec: AcpSpawn, signal: AbortSignal, call: (connection: AcpConnection) => Promise<T>): Promise<T> {
  if (signal.aborted) {
    spec.release?.();
    signal.throwIfAborted();
  }
  let connection: AcpConnection;
  try {
    connection = new AcpConnection({ ...spec, onStderr: spec.onStderr ?? (() => undefined) }, async () => { throw new AcpError("登录验证无法执行会话工具。", -32601); });
  } catch (error) {
    spec.release?.();
    throw error;
  }
  const stop = () => connection.kill();
  signal.addEventListener("abort", stop, { once: true });
  try { return await call(connection); }
  finally {
    signal.removeEventListener("abort", stop);
    await connection.close(1_000);
  }
}

export async function verifyManagedBinary(spec: AcpSpawn, expected: string, signal: AbortSignal): Promise<void> {
  await withConnection(spec, signal, async (connection) => {
    const response = await initialize(connection);
    if (response.agentInfo?.name !== "Antigravity ACP Server" || response.agentInfo.version !== expected || ![1, 2].includes(response.protocolVersion ?? 0) || !response.agentCapabilities?.loadSession || !response.agentCapabilities.sessionCapabilities?.resume || !response.agentCapabilities.auth?.logout || !response.authMethods?.some(({ id }) => id === "oauth-personal")) throw new SetupLoginError("下载的文件未通过 Antigravity ACP 验证。");
  });
}

function readLines(feed: (line: string) => void): (text: string) => void {
  let pending = "";
  return (text) => {
    const lines = `${pending}${text}`.split(/\r?\n/);
    pending = lines.pop() ?? "";
    if (pending.length > MAX_URL + 512) pending = "";
    for (const line of lines) if (line.length <= MAX_URL + 512) feed(line.trim());
  };
}

/** A single, expiring operation. The client polls its public state while the ACP child runs. */
export class AntigravityLoginFlow {
  readonly id = randomUUID();
  readonly done: Promise<void>;
  private current: AntigravityLogin;
  private readonly controller = new AbortController();
  private pending?: OAuthRequest;
  private sendCode?: (code: string) => void;

  constructor(readonly accountId: string, method: AntigravityAuthMethod, spec: () => Promise<AcpSpawn>, authenticated: (signal: AbortSignal) => Promise<void>, private readonly reuseEnterprise = false) {
    this.current = { id: this.id, accountId, phase: "starting", needsCode: method === "oauth-personal", expiresAt: Date.now() + LOGIN_TIMEOUT };
    const timer = setTimeout(() => {
      this.fail("Antigravity 登录已过期，请重新登录。");
      this.controller.abort();
    }, LOGIN_TIMEOUT).unref();
    // The worker publishes failures to the setup status, so background operations never reject unhandled.
    this.done = this.run(method, spec, authenticated).catch((error: unknown) => {
      if (this.controller.signal.aborted) return;
      const detail = error instanceof SetupLoginError ? error.message : error instanceof AcpError && /SUBSCRIPTION_REQUIRED/.test(error.message)
        ? "当前 Google 账号不符合 Antigravity 的订阅要求。" : "Antigravity 未通过账号验证，请检查登录方式、配置或账号权限后重试。";
      this.fail(detail);
    }).finally(() => { clearTimeout(timer); this.pending = undefined; this.sendCode = undefined; });
  }

  state(): AntigravityLogin { return { ...this.current }; }
  get busy(): boolean { return ["starting", "waiting", "verifying"].includes(this.current.phase); }

  private transition(phase: AntigravityLogin["phase"], extra?: Partial<AntigravityLogin>): void {
    const expiresAt = ["starting", "waiting", "verifying"].includes(phase) ? this.current.expiresAt : undefined;
    this.current = { id: this.id, accountId: this.accountId, phase, needsCode: false, ...(expiresAt ? { expiresAt } : {}), ...extra };
  }

  private fail(error: string): void { this.transition("failed", { error }); }

  private recordUrl(value: string, code: boolean): void {
    if (this.current.phase !== "starting") return;
    const request = authorizationRequest(value, code);
    if (!request) return;
    if (this.reuseEnterprise) {
      this.fail("Windows 上已有 Gemini Enterprise 登录，且需要重新验证。请在 Google 官方 CLI 中处理该账号，再回到 AMO 连接。");
      this.controller.abort();
      return;
    }
    this.pending = request;
    this.transition("waiting", { url: request.authorizationUrl, needsCode: true });
  }

  async submit(input: string): Promise<void> {
    if (this.current.phase === "succeeded") return;
    if (this.current.phase === "failed" || this.current.phase === "cancelled") throw new SetupLoginError(this.current.error ?? "本次登录已结束。");
    if (this.pending && this.current.phase === "waiting") {
      const response = codeResponse(this.pending, input);
      if (this.pending.codeFlow) {
        if (!this.sendCode) throw new SetupLoginError("Antigravity 还未准备好接收验证码。");
        this.sendCode(response);
        this.transition("verifying");
      } else {
        const pending = this.pending;
        this.transition("verifying");
        try { await forwardCallback(response, this.controller.signal); }
        catch (error) {
          if (this.busy && !this.controller.signal.aborted) this.transition("waiting", { url: pending.authorizationUrl, needsCode: true });
          throw error;
        }
      }
    } else if (input && this.current.phase !== "verifying") throw new SetupLoginError("Antigravity 还未准备好接收登录回调。");
    await this.done;
    const result = this.state();
    if (result.phase !== "succeeded") throw new SetupLoginError(result.error ?? "本次登录已结束。");
  }

  async cancel(): Promise<void> {
    if (!this.busy) return;
    this.transition("cancelled");
    this.controller.abort();
    await this.done;
  }

  private async run(method: AntigravityAuthMethod, makeSpec: () => Promise<AcpSpawn>, authenticated: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const signal = this.controller.signal;
    if (method === "oauth-personal") await this.personal(await makeSpec());
    signal.throwIfAborted();
    const spec = await makeSpec();
    const enterprise = method === "oauth-business";
    const onLine = (line: string): boolean => {
      if (line.startsWith(AUTH_URL_PREFIX)) {
        this.recordUrl(line.slice(AUTH_URL_PREFIX.length), false);
        return true;
      }
      if (line.startsWith(BROWSER_MARKER)) {
        try {
          const value: unknown = JSON.parse(line.slice(BROWSER_MARKER.length));
          if (typeof value === "string") this.recordUrl(value, false);
        } catch { /* Ignore invalid helper messages. */ }
        return true;
      }
      return false;
    };
    if (!enterprise) this.transition("verifying");
    await withConnection({ ...spec, onStdoutLine: onLine, onStderr: readLines(onLine) }, signal, async (connection) => {
      const initialized = await initialize(connection);
      if (![1, 2].includes(initialized.protocolVersion ?? 0)) throw new SetupLoginError("该 CLI 未提供兼容的 Antigravity ACP 服务。");
      await connection.request("authenticate", { methodId: method }, LOGIN_TIMEOUT);
      this.transition("verifying");
      const session = await connection.request<{ sessionId?: string }>("session/new", { cwd: spec.cwd, mcpServers: [] }, REQUEST_TIMEOUT);
      if (!session.sessionId) throw new SetupLoginError("Antigravity 未创建验证会话。");
      await connection.request("session/close", { sessionId: session.sessionId }, 5_000).catch(() => undefined);
    });
    signal.throwIfAborted();
    await authenticated(signal);
    if (!signal.aborted) this.transition("succeeded");
  }

  private async personal(spec: AcpSpawn): Promise<void> {
    const signal = this.controller.signal;
    try {
      signal.throwIfAborted();
      const child = spawn(spec.command, [...spec.args, "--login"], { env: spec.env, cwd: spec.cwd, windowsHide: true, stdio: "pipe" });
      lowerAgentPriority(child.pid);
      const stop = () => {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
        if (process.platform === "win32") execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, (error) => { if (error) child.kill(); });
        else child.kill("SIGKILL");
      };
      signal.addEventListener("abort", stop, { once: true });
      child.stdin.on("error", () => undefined);
      child.stdout.setEncoding("utf8").on("data", readLines((line) => { this.recordUrl(line, true); }));
      child.stderr.resume();
      this.sendCode = (code) => { child.stdin.end(`${code}\n`); this.sendCode = undefined; };
      try {
        const code = await new Promise<number | null>((resolve, reject) => {
          child.once("close", resolve);
          child.once("error", reject);
        });
        if (code !== 0) throw new SetupLoginError("Antigravity 无法完成 Google 登录，请重新开始。");
      } finally { signal.removeEventListener("abort", stop); }
    } finally { spec.release?.(); }
  }
}
