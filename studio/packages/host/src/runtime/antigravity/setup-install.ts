import { execFile } from "node:child_process";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, rename, rm, statfs } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { AntigravityBinary, AntigravityStatus } from "@amo-studio/protocol";
import { withoutHostEnv } from "../agent-env.js";

type Runtime = AntigravityStatus["runtime"];
export interface AntigravityRelease { version: string; url: string; sha512: string }
interface ActiveRelease { version: string; sha512: string; releaseId: string }
export interface ResolvedAntigravity { path: string; version: string }

const RELEASE_URL = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const EXE = "agy.exe";
const MIN_VERSION = "1.5.0";
const MAX_DOWNLOAD = 512 * 1024 * 1024;
const MIN_SPACE = Math.ceil(1.25 * 1024 * 1024 * 1024);
const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const RELEASE_ID_RE = /^[a-f0-9]{16}-[a-f0-9]{8}$/;
const run = promisify(execFile);
const REMOVED_ENV = /^(?:GEMINI_(?:API_KEY|HOME|CLI_HOME)|GOOGLE_(?:API_KEY|APPLICATION_CREDENTIALS|CLOUD_PROJECT|CLOUD_LOCATION|CLOUD_QUOTA_PROJECT|GENAI_USE_VERTEXAI)|GCLOUD_PROJECT|CLOUDSDK_CORE_PROJECT|AGY_.*|SSH_CONNECTION|BROWSER|DISPLAY|WAYLAND_DISPLAY|PYTHONUNBUFFERED|CHROME_CRASHPAD_PIPE_NAME|TEMP|TMP|TMPDIR)$/i;

export function cleanAntigravityEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(withoutHostEnv(environment)).filter(([key]) => !REMOVED_ENV.test(key)));
}

export function writeSetupJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const staging = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(staging, `${JSON.stringify(value)}\n`, { flag: "wx", mode: 0o600 });
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
}

export function readSetupJson<T>(path: string): T | undefined {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > 1024 * 1024) return undefined;
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function message(error: unknown): string {
  return error instanceof SetupInstallationError ? error.message : "Antigravity CLI 操作失败，请重试。";
}

class SetupInstallationError extends Error {}

export function parseAntigravityRelease(input: unknown, arch: string): AntigravityRelease {
  const invalid = () => new SetupInstallationError("Google 返回的 Antigravity CLI 发布信息无效。");
  if (!input || typeof input !== "object" || !["x64", "arm64"].includes(arch)) throw invalid();
  const { version, url, sha512 } = input as Partial<AntigravityRelease>;
  if (typeof version !== "string" || !VERSION_RE.test(version) || typeof sha512 !== "string" || !/^[a-f0-9]{128}$/i.test(sha512) || typeof url !== "string") throw invalid();
  const target = arch === "x64" ? "windows-x64/cli_windows_x64.exe" : "windows-arm/cli_windows_arm64.exe";
  const prefix = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}-`;
  const rest = url.startsWith(prefix) ? url.slice(prefix.length) : "";
  const build = /^\d+\//.exec(rest);
  if (!build || rest.slice(build[0].length) !== target) throw invalid();
  return { version, url, sha512: sha512.toLowerCase() };
}

function supportedVersion(version: string): boolean {
  const [major, minor] = version.split(".").map(Number);
  return VERSION_RE.test(version) && (major! > 1 || (major === 1 && minor! >= 5));
}

function filePath(path: string): string | undefined {
  try {
    const canonical = realpathSync(path);
    return lstatSync(canonical).isFile() && canonical.toLowerCase().endsWith(".exe") ? canonical : undefined;
  } catch {
    return undefined;
  }
}

function pathBinary(env: NodeJS.ProcessEnv): string | undefined {
  const path = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";
  const candidates = path.split(delimiter).map((part) => part.replace(/^"|"$/g, "")).filter(isAbsolute).map((part) => join(part, EXE));
  if (env.LOCALAPPDATA) candidates.push(join(env.LOCALAPPDATA, "agy", "bin", EXE));
  for (const candidate of candidates) {
    const binary = filePath(candidate);
    if (binary) return binary;
  }
}

function inside(root: string, target: string): boolean {
  const child = relative(root, target);
  return !!child && child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

async function removeTree(parent: string, target: string): Promise<void> {
  if (!isAbsolute(parent) || !isAbsolute(target) || !inside(parent, target)) throw new SetupInstallationError("Antigravity 目录路径无效。");
  await rm(target, { recursive: true, force: true, maxRetries: 3 });
}

/** One installation for all accounts. A release is immutable while any ACP process holds it. */
export class AntigravityInstallation {
  private readonly root: string;
  private readonly versions: string;
  private readonly marker: string;
  private readonly leases = new Map<string, number>();
  private readonly probes = new Map<string, { fingerprint: string; result: Promise<string> }>();
  private latest?: AntigravityRelease;
  private checkedAt = 0;
  private checking?: Promise<AntigravityRelease>;
  private checkError?: string;
  private phase: NonNullable<Runtime["phase"]> = "idle";
  private error?: string;
  private operation?: { controller: AbortController; done: Promise<void> };
  private removing = false;

  constructor(private readonly base: string, private readonly env: NodeJS.ProcessEnv = process.env) {
    this.root = resolve(base, "cli");
    this.versions = join(this.root, "releases");
    this.marker = join(this.root, "active.json");
  }

  private active(): ActiveRelease | undefined {
    const file = readSetupJson<ActiveRelease>(this.marker);
    if (!file || typeof file.version !== "string" || !supportedVersion(file.version) || typeof file.sha512 !== "string" || !/^[a-f0-9]{128}$/.test(file.sha512) || typeof file.releaseId !== "string" || !RELEASE_ID_RE.test(file.releaseId)) return undefined;
    return file;
  }

  private managed(): ResolvedAntigravity | undefined {
    const active = this.active();
    if (!active) return undefined;
    const directory = join(this.versions, active.releaseId);
    const binary = filePath(join(directory, EXE));
    if (binary && inside(directory, binary)) return { path: binary, version: active.version };
  }

  private async inspect(path: string, refresh = false): Promise<string> {
    const info = lstatSync(path);
    const fingerprint = `${info.size}:${info.mtimeMs}`;
    const cached = this.probes.get(path);
    if (!refresh && cached?.fingerprint === fingerprint) return cached.result;
    const env = cleanAntigravityEnvironment(this.env);
    for (const [key, value] of Object.entries(this.env)) if (/^(?:TEMP|TMP|TMPDIR)$/i.test(key)) env[key] = value;
    const result = run(path, ["--version"], { env, windowsHide: true, timeout: 90_000, maxBuffer: 16_384 })
      .then(({ stdout, stderr }) => {
        const version = /^(?:Antigravity(?: CLI)?\s+)?v?(\d{1,3}\.\d{1,3}\.\d{1,3})$/im.exec(`${stdout.trim()}\n${stderr.trim()}`)?.[1];
        if (!version) throw new SetupInstallationError("无法识别 Antigravity CLI 的版本。");
        return version;
      }, () => { throw new SetupInstallationError("无法运行所选 Antigravity CLI，请检查可执行文件。"); });
    this.probes.set(path, { fingerprint, result });
    void result.catch(() => { if (this.probes.get(path)?.result === result) this.probes.delete(path); });
    return result;
  }

  async resolve(custom?: string | null): Promise<ResolvedAntigravity> {
    if (this.removing) throw new SetupInstallationError("正在移除托管 Antigravity CLI。");
    const info = await this.describe(custom);
    if (info.error || !info.path || !info.version) throw new SetupInstallationError(info.error ?? "先安装 Antigravity CLI，或在设置里填写 agy.exe 路径。");
    return { path: info.path, version: info.version };
  }

  async describe(custom?: string | null, refresh = false): Promise<AntigravityBinary> {
    const managed = !custom ? this.managed() : undefined;
    if (managed) return managed;
    const path = custom ? filePath(custom) : pathBinary(this.env);
    if (!path) return { path: custom ?? null, version: null, error: custom ? "找不到指定的 Antigravity CLI。" : "先安装 Antigravity CLI，或在设置里填写 agy.exe 路径。" };
    try {
      const version = await this.inspect(path, refresh);
      const error = !supportedVersion(version) ? `Antigravity CLI ${version} 过旧，请更新到 ${MIN_VERSION} 或更新版本。` : undefined;
      return { path, version, ...(error ? { error } : {}) };
    } catch (error) { return { path, version: null, error: message(error) }; }
  }

  async status(refresh = false): Promise<Runtime> {
    const managed = this.managed();
    const versionPromise = this.describe(null, refresh);
    const releaseCheck = refresh && !this.operation ? this.check().catch(() => undefined) : undefined;
    const { path, version, error: probeError } = await versionPromise;
    await releaseCheck;
    const error = this.error ?? (path ? probeError : undefined) ?? this.checkError;
    return {
      path: path ?? null, version, source: managed ? "managed" : path ? "path" : null,
      managedVersion: managed?.version ?? null, latestVersion: this.latest?.version ?? null,
      installing: !!this.operation || this.removing, phase: this.phase,
      ...(error ? { error } : {}),
    };
  }

  private async fetchRelease(signal: AbortSignal): Promise<AntigravityRelease> {
    if (process.platform !== "win32" || !["x64", "arm64"].includes(process.arch)) throw new SetupInstallationError("托管安装支持 Windows x64 和 ARM64。");
    const target = process.arch === "x64" ? "windows_amd64" : "windows_arm64";
    const response = await fetch(`${RELEASE_URL}/${target}.json`, { signal, redirect: "error" });
    if (!response.ok || !response.body) throw new SetupInstallationError("无法读取 Google 的 Antigravity CLI 发布信息。");
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 16_384) throw new SetupInstallationError("Google 返回的 Antigravity CLI 发布信息过大。");
        parts.push(part.value);
      }
      const release = parseAntigravityRelease(JSON.parse(Buffer.concat(parts).toString("utf8")), process.arch);
      if (!supportedVersion(release.version)) throw new SetupInstallationError("Google 发布的 Antigravity CLI 版本过旧。");
      this.latest = release;
      this.checkedAt = Date.now();
      this.checkError = undefined;
      return release;
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }

  private check(): Promise<AntigravityRelease> {
    if (this.latest && Date.now() - this.checkedAt < 30_000) return Promise.resolve(this.latest);
    this.checking ??= this.fetchRelease(AbortSignal.timeout(20_000)).catch((error: unknown) => {
      this.checkError = error instanceof SetupInstallationError ? error.message : "无法连接 Google 获取 Antigravity CLI 更新。";
      throw error;
    }).finally(() => { this.checking = undefined; });
    return this.checking;
  }

  install(validate: (binary: string, version: string, signal: AbortSignal) => Promise<void>, protectedPaths: () => string[]): Promise<void> {
    if (this.operation || this.removing) throw new SetupInstallationError("Antigravity CLI 正在操作中。");
    const controller = new AbortController();
    this.error = undefined;
    this.phase = "checking";
    const done = this.stage(validate, protectedPaths, controller.signal).then(() => { this.phase = "idle"; }, (error: unknown) => {
      this.phase = controller.signal.aborted ? "idle" : "failed";
      this.error = controller.signal.aborted ? undefined : message(error);
    }).finally(() => { this.operation = undefined; });
    this.operation = { controller, done };
    return done;
  }

  cancel(): void {
    this.operation?.controller.abort();
  }

  async wait(): Promise<void> { await this.operation?.done; }

  private async stage(validate: (binary: string, version: string, signal: AbortSignal) => Promise<void>, protectedPaths: () => string[], signal: AbortSignal): Promise<void> {
    const release = await this.fetchRelease(AbortSignal.any([signal, AbortSignal.timeout(20_000)]));
    const rootCheck = [this.root, this.versions];
    for (const directory of rootCheck) {
      mkdirSync(directory, { recursive: true });
      if (!lstatSync(directory).isDirectory()) throw new SetupInstallationError("托管 Antigravity CLI 目录无效。");
    }
    const free = await statfs(this.versions);
    if (free.bavail * free.bsize < MIN_SPACE) throw new SetupInstallationError("安装 Antigravity CLI 需要至少 1.25 GiB 可用空间。");
    const stage = await mkdtemp(join(this.versions, "stage-"));
    const binary = join(stage, EXE);
    const releaseId = `${release.sha512.slice(0, 16)}-${randomUUID().slice(0, 8)}`;
    const target = join(this.versions, releaseId);
    let activated = false;
    let moved = false;
    try {
      this.phase = "downloading";
      await this.download(release, binary, signal);
      this.phase = "verifying";
      await validate(binary, release.version, signal);
      signal.throwIfAborted();
      this.phase = "installing";
      await rename(stage, target);
      moved = true;
      signal.throwIfAborted();
      writeSetupJson(this.marker, { version: release.version, sha512: release.sha512, releaseId });
      activated = true;
      await this.prune(protectedPaths());
    } finally {
      if (!activated) await removeTree(this.versions, moved ? target : stage).catch(() => undefined);
    }
  }

  private async download(release: AntigravityRelease, binary: string, installSignal: AbortSignal): Promise<void> {
    const signal = AbortSignal.any([installSignal, AbortSignal.timeout(10 * 60_000)]);
    const response = await fetch(release.url, { signal, redirect: "error" });
    if (!response.ok || !response.body) throw new SetupInstallationError("下载 Antigravity CLI 失败。");
    const length = Number(response.headers.get("content-length"));
    if (length > MAX_DOWNLOAD) {
      await response.body.cancel();
      throw new SetupInstallationError("Antigravity CLI 下载文件过大。");
    }
    const digest = createHash("sha512");
    let actual = 0;
    const hash = new Transform({ transform(chunk: Buffer, _, callback) {
      actual += chunk.byteLength;
      if (actual > MAX_DOWNLOAD) { callback(new SetupInstallationError("Antigravity CLI 下载文件过大。")); return; }
      digest.update(chunk);
      callback(null, chunk);
    } });
    await pipeline(Readable.from(response.body), hash, createWriteStream(binary, { flags: "wx" }), { signal });
    if ((length && length !== actual) || !timingSafeEqual(digest.digest(), Buffer.from(release.sha512, "hex"))) throw new SetupInstallationError("Antigravity CLI 下载校验失败，原版本可继续使用。");
  }

  private async prune(protectedPaths: string[]): Promise<void> {
    const active = this.active()?.releaseId;
    for (const name of await readdir(this.versions).catch(() => [])) {
      if (!RELEASE_ID_RE.test(name) || name === active) continue;
      const directory = join(this.versions, name);
      if ([...this.leases.keys(), ...protectedPaths].some((path) => inside(directory, path) || inside(directory, filePath(path) ?? path))) continue;
      await removeTree(this.versions, directory).catch(() => undefined);
    }
  }

  hold(path: string): () => void {
    if (!inside(this.root, path)) return () => undefined;
    if (this.removing || !existsSync(path)) throw new SetupInstallationError("托管 Antigravity CLI 已移除，请重新安装或选择可用的 CLI。");
    this.leases.set(path, (this.leases.get(path) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const count = this.leases.get(path) ?? 1;
      if (count > 1) this.leases.set(path, count - 1);
      else this.leases.delete(path);
    };
  }

  async remove(protectedPaths: string[]): Promise<void> {
    if (this.operation || this.removing) throw new SetupInstallationError("请先结束或取消 Antigravity CLI 安装。");
    if (this.leases.size) throw new SetupInstallationError("请先关闭正在使用托管 Antigravity CLI 的会话或登录。");
    if (protectedPaths.some((path) => inside(this.root, path) || inside(this.root, filePath(path) ?? path))) throw new SetupInstallationError("请先清除账号设置里指向托管目录的 CLI 路径。");
    if (!existsSync(this.root)) return;
    this.removing = true;
    try {
      if (!lstatSync(this.root).isDirectory()) throw new SetupInstallationError("托管 Antigravity CLI 目录无效。");
      const trash = join(this.base, `removed-cli-${randomUUID()}`);
      await rename(this.root, trash);
      await removeTree(this.base, trash);
      this.phase = "idle";
      this.error = undefined;
    } finally {
      this.removing = false;
    }
  }
}
