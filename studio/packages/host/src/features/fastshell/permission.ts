import { execFile } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { firstOnPath } from "@amo-studio/locate";
import type { Session } from "@amo-studio/protocol";
import { claudePermissionMode, codexPermission, dshPermissionMode } from "../../runtime/choices.js";
import { HostError } from "../../core/shared.js";
import { quoteBash } from "./worker.js";

export type AccessMode = "write" | "full";
const exec = promisify(execFile);

export function accessMode(runtime: Session["runtime"], permission: string | undefined): AccessMode | null {
  switch (runtime) {
    case "claude": {
      const mode = claudePermissionMode(permission);
      return mode === "plan" ? null : mode === "bypassPermissions" ? "full" : "write";
    }
    case "codex": {
      const mode = codexPermission(permission);
      return mode.sandbox === "read-only" ? null : mode.approvalPolicy === "never" && mode.sandbox === "danger-full-access" ? "full" : "write";
    }
    case "dsh": {
      const mode = dshPermissionMode(permission);
      return mode === "read-only" ? null : mode === "danger-full-access" ? "full" : "write";
    }
    default: return null;
  }
}

const canonical = (path: string): string => realpathSync.native(path);
function beneath(root: string, target: string): boolean {
  const part = relative(root, target);
  return part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part);
}

export function scopedDirectory(workspace: string, cwd: string | undefined, mode: AccessMode): string {
  let dir: string;
  let root: string;
  try {
    root = canonical(workspace);
    dir = canonical(resolve(root, cwd ?? "."));
    if (!statSync(dir).isDirectory()) throw new Error();
  } catch {
    throw new HostError("bad_request", "快速命令的 cwd 必须是存在的目录。");
  }
  if (mode === "write" && !beneath(root, dir)) throw new HostError("read_only", "快速命令的 cwd 必须在当前工作区里。工作区之外请用原生命令走会话的审批。");
  return dir;
}

function useNative(): never {
  throw new HostError("read_only", "当前会话权限只允许快速命令执行白名单内的简单读取。请用原生命令工具执行其余命令，走会话原有的审批或沙箱。");
}

/** Only used to turn the restricted whitelist into literal arguments. Full access goes straight to Bash. */
function words(cmd: string): string[] {
  if (/[\r\n\0]/.test(cmd)) return useNative();
  const parts = cmd.trim().match(/(?:"[^"]*"|'[^']*'|[^\s'"\x60$()<>;|&\\*?]+)(?=\s|$)|\S+/g) ?? [];
  return parts.map((part) => {
    if (/^'[^']*'$/.test(part)) return part.slice(1, -1);
    if (/^"[^"\\$\x60]*"$/.test(part)) return part.slice(1, -1);
    if (/^[^\s'"\x60$()<>;|&\\*?~]+$/.test(part)) return part;
    return useNative();
  });
}

const reads: Record<string, RegExp> = {
  ls: /^-[aAblh1tSrFd]+$|^--(?:all|almost-all|human-readable|directory|reverse)$/,
  cat: /^-[AbEnsTuv]+$|^--(?:number|number-nonblank|show-all)$/,
  head: /^-\d+$|^--(?:lines|bytes)=-?\d+$/,
  wc: /^-[clmwL]+$|^--(?:bytes|chars|lines|words|max-line-length)$/,
};
const rgFlags = /^-[nNiIFSuwvcoxH]+$/;
const rgLong = new Set(["--files", "--hidden", "--no-ignore", "--no-heading", "--heading", "--line-number", "--column", "--fixed-strings", "--ignore-case", "--smart-case", "--count", "--count-matches", "--files-with-matches", "--files-without-match", "--invert-match", "--only-matching", "--word-regexp", "--line-regexp"]);
const fdFlags = new Set(["-H", "--hidden", "-I", "--no-ignore", "-s", "--case-sensitive", "-i", "--ignore-case", "-g", "--glob", "-F", "--fixed-strings", "-a", "--absolute-path", "--full-path"]);

function checkPath(root: string, cwd: string, path: string, allowDirectory: boolean): void {
  try {
    const segments = path.split("/");
    // Keep the spelling given to Git Bash and the path checked by Windows equivalent.
    if (!path || /^[-/]/.test(path) || /[:\\]/.test(path) || segments.some((part) => part === ".." || (part !== "." && /[. ]$/.test(part)))) return useNative();
    const file = canonical(resolve(cwd, path));
    if (!beneath(root, file)) return useNative();
    const stat = statSync(file);
    if (!stat.isFile() && !(allowDirectory && stat.isDirectory())) return useNative();
  } catch {
    useNative();
  }
}

function checkArgs(tool: string, args: string[], root: string, cwd: string): void {
  let options = true;
  let explicitPattern = false;
  let filesOnly = false;
  const operands: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (options && arg === "--") {
      options = false;
      continue;
    }
    if (options && arg.startsWith("-")) {
      if (tool === "head" && /^(-n|-c|--lines|--bytes)$/.test(arg) && /^-?\d+$/.test(args[i + 1] ?? "")) { i++; continue; }
      if (reads[tool]?.test(arg) || (tool === "fd" && fdFlags.has(arg))) continue;
      if (tool === "rg") {
        if (rgLong.has(arg) || rgFlags.test(arg) || /^--(?:after-context|before-context|context|max-count)=\d+$/.test(arg)) {
          if (arg === "--files") filesOnly = true;
          continue;
        }
        if (/^(-[mABC]|--max-count)$/.test(arg) && /^\d+$/.test(args[i + 1] ?? "")) { i++; continue; }
        if (/^(-g|--glob|-e|--regexp)$/.test(arg) && args[i + 1] !== undefined && !args[i + 1]!.startsWith("-")) {
          if (arg === "-e" || arg === "--regexp") explicitPattern = true;
          i++;
          continue;
        }
      }
      return useNative();
    }
    operands.push(arg);
  }
  if (tool === "fd" || (tool === "rg" && !filesOnly && !explicitPattern)) operands.shift();
  for (const operand of operands) checkPath(root, cwd, operand, tool === "ls" || tool === "rg" || tool === "fd");
}

const gitFlags: Record<string, RegExp> = {
  status: /^-(?:s|b|sb|bs|u(?:no|normal|all)?)$|^--(?:short|branch|porcelain(?:=v?[12])?|untracked-files(?:=no|=normal|=all)?)$/,
  diff: /^-(?:p|U\d+|w|b)$|^--(?:cached|staged|stat|shortstat|numstat|name-only|name-status|check|no-color|color=never|no-renames|summary|patch|no-patch|exit-code|quiet)$/,
  log: /^-(?:\d+|p|n\d+)$|^--(?:oneline|decorate|no-decorate|all|graph|stat|name-only|name-status|no-color|max-count=\d+|format=[a-z]+)$/,
  show: /^-(?:p|s|U\d+)$|^--(?:stat|oneline|no-patch|name-only|name-status|no-color|format=[a-z]+)$/,
};

function gitArgs(args: string[], root: string, cwd: string): string[] {
  const verb = args[0] ?? "";
  const allowed = Object.hasOwn(gitFlags, verb) ? gitFlags[verb] : undefined;
  if (!allowed) return useNative();
  let paths = verb === "status";
  for (const arg of args.slice(1)) {
    if (arg === "--") { paths = true; continue; }
    if (arg.startsWith("-")) { if (!allowed.test(arg)) return useNative(); }
    else if (paths) checkPath(root, cwd, arg, true);
    else if (!/^[\w./@^~:+-]+$/.test(arg) || isAbsolute(arg) || arg.startsWith(":") || arg.split("/").includes("..")) return useNative();
  }
  const safeguards = verb === "status" ? ["--ignore-submodules=all"]
    : ["--no-ext-diff", "--no-textconv", ...(verb === "diff" ? ["--ignore-submodules=all"] : ["--no-show-signature"])];
  // diff.submodule=diff|log in the local config makes log -p/show open the submodule's repository, whose .git file can
  // point anywhere (2026-12-10 review: it printed a repository outside the workspace). "short" only prints the commit ids.
  return ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "core.hooksPath=/dev/null", "-c", "diff.submodule=short", verb, ...safeguards, ...args.slice(1)];
}

async function checkRepository(bin: string, root: string, cwd: string, signal?: AbortSignal): Promise<void> {
  const options = { cwd, env: restrictedEnvironment(process.env, root), timeout: 3000, windowsHide: true, maxBuffer: 64 * 1024, signal };
  try {
    const dirs = await exec(bin, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"], options);
    const paths = dirs.stdout.trimEnd().split(/\r?\n/);
    if (paths.length !== 3 || paths.some((path) => !beneath(root, canonical(path)))) return useNative();
    const keys = await exec(bin, ["config", "--name-only", "--null", "--list", "--includes"], options);
    // Local filters can run code in status/diff, and partial clones can reach a remote while reading objects. A local
    // gpg.* program runs whenever log/show verify a signed commit (%G? from a pretty.<name> alias or format.pretty;
    // 2026-12-10 review: an agent that can edit .git/config got its own program run through a restricted `git log`).
    if (keys.stdout.split("\0").some((key) => /^(?:(?:filter|include|includeif|gpg)\.|remote\..+\.promisor$|extensions\.partialclone$)/i.test(key))) return useNative();
    if (paths.slice(1).some((dir) => existsSync(join(dir, "objects", "info", "alternates")))) return useNative();
  } catch {
    return useNative();
  }
}

export function restrictedEnvironment(inherited: NodeJS.ProcessEnv, root: string): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(inherited).filter(([key]) => !/^(GIT_|RIPGREP_CONFIG_PATH$)/i.test(key)));
  const empty = process.platform === "win32" ? "NUL" : "/dev/null";
  return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_SYSTEM: empty, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_CEILING_DIRECTORIES: dirname(root) };
}

function executable(tool: string, bash: string): string | null {
  if (process.platform !== "win32") return [join("/usr/bin", tool), join("/bin", tool), join("/usr/local/bin", tool)].find(existsSync) ?? null;
  const filename = `${tool}.exe`;
  const gitDir = dirname(bash);
  if (tool === "git") {
    const installed = join(gitDir, "..", "..", "mingw64", "bin", filename);
    if (existsSync(installed)) return installed;
  }
  const bundled = join(gitDir, filename);
  if (existsSync(bundled)) return bundled;
  const found = firstOnPath([filename]);
  return found && isAbsolute(found) && basename(found).toLowerCase() === filename ? found : null;
}

export function restrictedPreparer(workspace: string, cwd: string, bash: string, signal?: AbortSignal): (cmd: string) => Promise<string> {
  const root = canonical(workspace);
  let repo: Promise<void> | undefined;
  return async (cmd) => {
    const [tool = "", ...args] = words(cmd);
    if (tool !== "git" && tool !== "rg" && tool !== "fd" && !Object.hasOwn(reads, tool)) return useNative();
    const bin = executable(tool, bash);
    if (!bin) throw new HostError("not_found", `快速命令找不到 ${tool}。请用原生命令工具。`);
    if (tool === "git") {
      args.splice(0, args.length, ...gitArgs(args, root, cwd));
      await (repo ??= checkRepository(bin, root, cwd, signal));
    } else {
      checkArgs(tool, args, root, cwd);
    }
    if (tool === "rg") args.unshift("--no-config");
    return [process.platform === "win32" ? bin.replaceAll("\\", "/") : bin, ...args].map(quoteBash).join(" ");
  };
}
