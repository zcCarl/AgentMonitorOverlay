import { execFile } from "node:child_process";
import { join, parse } from "node:path";
import { promisify } from "node:util";
import type { AntigravityAccount, UsageWindow } from "@amo-studio/protocol";
import { cleanAntigravityEnvironment, writeSetupJson, type ResolvedAntigravity } from "./setup-install.js";
import { workDir } from "./setup-profile.js";

export interface AntigravityQuota {
  windows: UsageWindow[];
  note: string | null;
}

const run = promisify(execFile);
const update = "请将 Antigravity CLI 更新到 1.5.22 或更新版本后查看额度";
const signIn = "请在设置中重新连接 Google 账号，再查看额度";
const unavailable = "暂时无法读取 Google 额度，请稍后刷新";
const fields = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
const label = (value: unknown) => typeof value === "string" ? value.trim() : "";

export function parseUsageOutput(stdout: string): UsageWindow[] {
  let output: unknown;
  try { output = JSON.parse(stdout.trim()); } catch { return []; }
  const { status, command } = fields(output);
  if (status !== "SUCCESS" || fields(command).name !== "usage") return [];
  const windows = new Map<string, UsageWindow>();
  for (const group of list(fields(fields(command).data).groups).map(fields)) {
    for (const bucket of list(group.buckets).map(fields)) {
      const id = label(bucket.id);
      const fraction = bucket.remaining_fraction;
      if (!id || typeof fraction !== "number" || !Number.isFinite(fraction) || bucket.disabled === true) continue;
      const family = id.startsWith("gemini-carbon-") ? label(group.name) || "Gemini Carbon"
        : id.startsWith("gemini-argon-") ? label(group.name) || "Gemini Argon"
        : id.startsWith("gemini-") ? "Gemini"
        : id.startsWith("3p-") ? "Claude / GPT 共用" : label(group.name) || "Antigravity";
      const period = bucket.window === "5h" ? "5 小时" : bucket.window === "weekly" ? "每周" : label(bucket.name) || "额度";
      const reset = Date.parse(label(bucket.reset_time));
      // Some unused windows have no reset yet and return the Unix epoch.
      windows.set(id, {
        label: `${family} · ${period}`,
        usedPercent: Math.round(10_000 * (1 - Math.max(0, Math.min(1, fraction)))) / 100,
        resetsAt: reset > 0 ? new Date(reset).toISOString() : null,
      });
    }
  }
  return [...windows.values()];
}

export async function probeAntigravityUsage(input: {
  binary: ResolvedAntigravity;
  account: AntigravityAccount;
  credential: unknown;
  scratch: string;
  baseEnv: NodeJS.ProcessEnv;
  signal: AbortSignal;
}): Promise<AntigravityQuota> {
  const { binary, account, credential, scratch, baseEnv, signal } = input;
  const [major = 0, minor = 0, patch = 0] = binary.version.split(".").map(Number);
  if (major === 1 && (minor < 5 || (minor === 5 && patch < 22))) return { windows: [], note: update };
  if (!credential) return { windows: [], note: signIn };
  signal.throwIfAborted();
  const work = workDir(scratch);
  try {
    // `agy usage` reads the standalone CLI home even when ACP uses an isolated GEMINI_HOME.
    const cliHome = join(work.path, ".gemini", "antigravity-cli");
    writeSetupJson(join(cliHome, "antigravity-oauth-token"), credential);
    if (account.method === "oauth-business") {
      writeSetupJson(join(cliHome, "settings.json"), { auth: { type: account.method }, gcp: { project: account.project, location: account.location } });
    }
    const env = Object.fromEntries(Object.entries(cleanAntigravityEnvironment(baseEnv)).filter(([key]) => !/^(?:HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|GEMINI_DIR)$/i.test(key)));
    const drive = parse(work.path).root.slice(0, 2);
    const { stdout } = await run(binary.path, ["usage", "--json"], {
      cwd: work.path,
      env: {
        ...env, HOME: work.path, USERPROFILE: work.path, HOMEDRIVE: drive, HOMEPATH: work.path.slice(drive.length),
        TEMP: work.path, TMP: work.path, TMPDIR: work.path,
        SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0", AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "1",
      },
      signal, timeout: 30_000, windowsHide: true, maxBuffer: 256 * 1024,
    });
    const windows = parseUsageOutput(stdout);
    return { windows, note: windows.length ? null : "Google 没有返回可显示的订阅额度" };
  } catch (error) {
    signal.throwIfAborted();
    const { stdout, stderr } = error as { stdout?: string; stderr?: string };
    const output = `${stderr ?? ""}\n${stdout ?? ""}`;
    const note = /please sign in/i.test(output) ? signIn : /unexpected argument ["']usage["']/i.test(output) ? update : unavailable;
    return { windows: [], note };
  } finally {
    await work.cleanup();
  }
}
