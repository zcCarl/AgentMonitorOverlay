import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { AntigravityAuthMethod } from "@amo-studio/protocol";
import type { AcpSpawn } from "../dsh/acp.js";
import type { AntigravityMcpConfig } from "../mcp-launch.js";
import { cleanAntigravityEnvironment, readSetupJson, writeSetupJson } from "./setup-install.js";

export const AUTH_URL_PREFIX = "Open the following link to authenticate the ACP server: ";
export const BROWSER_MARKER = "__AMO_AGY_BROWSER__";

export interface AntigravityProfileConfig {
  method: AntigravityAuthMethod;
  project: string | null;
  location: string | null;
  apiKey?: string | null;
}

interface CliToken { token?: { access_token?: string; refresh_token?: string; expiry?: string } }
type Token = NonNullable<CliToken["token"]>;

export function cliToken(profile: string): CliToken["token"] {
  const token = readSetupJson<CliToken>(cliTokenPath(profile))?.token;
  return typeof token?.access_token === "string" && token.access_token ? token : undefined;
}

export function cliTokenPath(profile: string): string {
  return join(profile, "antigravity-acp", "antigravity-oauth-token");
}

/** agy 1.5 writes Enterprise credentials to this one exact go-keyring target on Windows. */
export async function windowsEnterpriseToken(): Promise<Token | undefined> {
  if (process.platform !== "win32") return undefined;
  const definition = [
    "using System; using System.Runtime.InteropServices; public static class AmoAgyCred {",
    "[StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct Item { public int Flags, Type; public IntPtr TargetName, Comment; public long LastWritten; public int Size; public IntPtr Blob; }",
    "[DllImport(\"advapi32.dll\", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool CredReadW(string name,int type,int flags,out IntPtr result);",
    "[DllImport(\"advapi32.dll\")] public static extern void CredFree(IntPtr result);",
    "public static string Read() { IntPtr p; if (!CredReadW(\"gemini:antigravity\",1,0,out p)) { if(Marshal.GetLastWin32Error()==1168) return \"\"; throw new InvalidOperationException(); } try { var item = (Item)Marshal.PtrToStructure(p,typeof(Item)); if(item.Size<=0 || item.Size>65536) throw new InvalidOperationException(); var bytes=new byte[item.Size]; Marshal.Copy(item.Blob,bytes,0,bytes.Length); return Convert.ToBase64String(bytes); } finally { CredFree(p); } } }",
  ].join(" ");
  const script = `try { $ErrorActionPreference = 'Stop'; Add-Type -TypeDefinition '${definition}'; [Console]::Out.Write([AmoAgyCred]::Read()) } catch { exit 1 }\n`;
  const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((done, reject) => {
    const failed = () => new Error("无法确认 Windows 当前的 Gemini Enterprise 登录，请稍后重试。");
    const child = execFile(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"], { windowsHide: true, timeout: 10_000, maxBuffer: 100_000 }, (error, stdout) => {
      if (error) { reject(failed()); return; }
      if (!stdout.trim()) { done(undefined); return; }
      try {
        const result = JSON.parse(Buffer.from(stdout.trim(), "base64").toString("utf8")) as CliToken;
        const token = result.token;
        if (typeof token?.access_token !== "string" || !token.access_token || !enterpriseCredentialId(token)) throw failed();
        done(token);
      } catch { reject(failed()); }
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(script);
  });
}

export function enterpriseCredentialId(token: Token): string | undefined {
  return typeof token.refresh_token === "string" && token.refresh_token ? createHash("sha256").update(token.refresh_token).digest("hex") : undefined;
}

export function legacyTokenPath(profile: string): string {
  return join(profile, "antigravity-acp", "acp_token.json");
}

export function oauthCredentialFiles(profile: string): string[] {
  return [cliTokenPath(profile), legacyTokenPath(profile)];
}

function userGemini(env: NodeJS.ProcessEnv): string {
  const windows = process.platform === "win32";
  const home = windows ? env.USERPROFILE || (env.HOMEDRIVE && env.HOMEPATH ? env.HOMEDRIVE + env.HOMEPATH : undefined) : env.HOME;
  return resolve(home || homedir(), ".gemini");
}

const SHARED_RULES = ["AGENTS.md", "GEMINI.md", "config/skills.json"];

export function antigravityUserMcpFile(env: NodeJS.ProcessEnv = process.env): string {
  return join(userGemini(env), "config", "mcp_config.json");
}

function copyUserConfig(profile: string, user: string): void {
  const marker = join(profile, ".amo-rule-copies.json");
  const copies = readSetupJson<Record<string, string>>(marker) ?? {};
  const digest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
  const current: Record<string, string> = {};
  for (const file of SHARED_RULES) {
    const source = join(user, file);
    const target = join(profile, file);
    try {
      const owned = existsSync(target) && copies[file] === digest(target);
      if (!owned && existsSync(target)) continue;
      if (!existsSync(source)) {
        if (owned) unlinkSync(target);
        continue;
      }
      const hash = digest(source);
      mkdirSync(dirname(target), { recursive: true });
      if (!owned || copies[file] !== hash) copyFileSync(source, target);
      current[file] = hash;
    } catch { if (copies[file]) current[file] = copies[file]; }
  }
  writeSetupJson(marker, current);
}

function sessionGeminiHome(account: string, temp: string, mcp: AntigravityMcpConfig): string {
  const home = join(temp, "gemini-home");
  // ACP reads native MCP from GEMINI_HOME, but conversations, Google credentials and OAuth stay under the account app-data dir.
  writeSetupJson(join(home, "config", "mcp_config.json"), { mcpServers: mcp });
  symlinkSync(join(account, "antigravity-acp"), join(home, "antigravity-acp"), process.platform === "win32" ? "junction" : "dir");
  shareUserSkills(home, account);
  for (const file of SHARED_RULES) {
    const source = join(account, file);
    if (existsSync(source)) {
      try { copyFileSync(source, join(home, file)); } catch { /* A rule can disappear while another launch refreshes the profile. */ }
    }
  }
  return home;
}

function shareUserSkills(profile: string, user: string): void {
  for (const dir of ["config/skills", "antigravity-cli/skills"]) {
    const target = join(user, dir);
    const link = join(profile, dir);
    try {
      const present = existsSync(target);
      let existing: string | undefined;
      try { existing = readlinkSync(link); } catch { /* regular or missing */ }
      if (existing) {
        if (present && resolve(dirname(link), existing) === target) continue;
        unlinkSync(link);
      } else if (existsSync(link) && present) {
        // The CLI creates empty placeholders. If the user added anything, rmdir fails and keeps it.
        rmdirSync(link);
      }
      if (present) {
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
      }
    } catch { /* CLI remains usable when the user config cannot be shared. */ }
  }
}

export function workDir(root: string): { path: string; cleanup(): Promise<void> } {
  const parent = resolve(root);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!lstatSync(parent).isDirectory()) throw new Error("Antigravity 临时目录路径无效。");
  const path = mkdtempSync(join(parent, "a-"));
  return { path, cleanup: () => dirname(path) === parent ? rm(path, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined) : Promise.resolve() };
}

/** This helper captures the URL from the CLI; opening the browser stays with the Studio client. */
function browserCommand(): string {
  const executable = process.platform === "win32" ? process.execPath.replaceAll("\\", "/") : process.execPath;
  const source = `process.stderr.on('error',()=>process.exit(0)).write('${BROWSER_MARKER}'+JSON.stringify(process.argv[1])+'\\n',()=>process.exit(0))`;
  return [executable, "-e", source, "--", "%s"].map((arg) => `'${arg.replaceAll("'", `'"'"'`)}'`).join(" ");
}

export function setupSpawn(input: {
  binary: string; cwd: string; profile: string; temp: string; config: AntigravityProfileConfig; baseEnv?: NodeJS.ProcessEnv; shareSkills?: boolean; nativeMcp?: AntigravityMcpConfig;
}): AcpSpawn & { profileHome: string } {
  const { binary, cwd, profile, temp, config } = input;
  const environment = input.baseEnv ?? process.env;
  const env = cleanAntigravityEnvironment(environment);
  const appDir = join(profile, "antigravity-acp");
  const settings = { auth: { type: config.method }, ...(config.project || config.location ? { gcp: { project: config.project || undefined, location: config.location || undefined } } : {}) };
  writeSetupJson(join(appDir, "settings.json"), settings);
  if (input.shareSkills) {
    const user = userGemini(environment);
    shareUserSkills(profile, user);
    copyUserConfig(profile, user);
  }
  const geminiHome = input.nativeMcp ? sessionGeminiHome(profile, temp, input.nativeMcp) : profile;
  // agy 1.5.x uses the OS credential entry for ordinary personal desktop sign-in. Only its code/SSH
  // flow stores the token inside the selected profile, so each personal account stays independent.
  if (config.method === "oauth-personal") env.SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";
  if (config.method === "gemini-api-key" && config.apiKey) env.GEMINI_API_KEY = config.apiKey;
  if (config.method === "agent-platform") {
    if (config.apiKey) env.GOOGLE_API_KEY = config.apiKey;
    else {
      env.AGY_ADC_AUTH = "true";
      // ADC is opt-in to this account. It may use the host's existing application-default file.
      const adc = Object.entries(environment).find(([key]) => key.toUpperCase() === "GOOGLE_APPLICATION_CREDENTIALS")?.[1];
      if (adc) env.GOOGLE_APPLICATION_CREDENTIALS = adc;
    }
  }
  return {
    command: binary, args: ["acp", "--gemini-dir", geminiHome, "--app-data-dir", "antigravity-acp",
      ...(input.nativeMcp && Object.keys(input.nativeMcp).length ? ["--log-file", join(temp, "agy-mcp.log")] : [])],
    cwd, label: "Antigravity", profileHome: profile,
    env: {
      ...env, GEMINI_HOME: geminiHome, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "1",
      BROWSER: browserCommand(), PYTHONUNBUFFERED: "1", ELECTRON_RUN_AS_NODE: "1", TEMP: temp, TMP: temp,
    },
  };
}
