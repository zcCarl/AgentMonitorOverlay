import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, normalize, relative, resolve, sep } from "node:path";
import type { GitWorktree, WorkbenchGitRepository } from "./contracts.js";

function gitEnvironment(): NodeJS.ProcessEnv {
  // A CLI launched with GIT_DIR or GIT_INDEX_FILE must not repoint an operation in Studio.
  const keep = new Set(["GIT_ASKPASS", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_SSH_VARIANT", "GIT_SSL_CAINFO", "GIT_SSL_CAPATH"]);
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name) || keep.has(name.toUpperCase()))),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_EDITOR: "true",
    GIT_MERGE_AUTOEDIT: "no",
  };
}

/** A remote's credentials stay out of dialogs, renderer responses and errors. */
export function safeGitText(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/]+@/gi, "$1").replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]+)[?#][^\s]*/gi, "$1");
}

export function git(cwd: string, args: readonly string[], writing = false): Promise<string> {
  const options = ["--literal-pathspecs", "-c", "core.quotepath=off", "-c", "color.ui=never", "-c", "protocol.ext.allow=never", "-c", "core.editor=true"];
  return new Promise((done, fail) => {
    execFile("git", [...options, ...args], {
      cwd, env: gitEnvironment(), encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: writing ? 120_000 : 15_000,
    }, (error, stdout, stderr) => {
      if (!error) return done(stdout);
      if (error.code === "ENOENT") return fail(new Error("没有找到 Git。"));
      if (error.killed) return fail(new Error("Git 操作超时，请刷新仓库状态后重试。"));
      fail(new Error(safeGitText([stderr, stdout].filter((item) => item.trim()).join("\n").trim() || error.message).slice(0, 5000)));
    });
  });
}

export async function gitValue(cwd: string, args: readonly string[]): Promise<string | null> {
  try { return (await git(cwd, args)).trim() || null; } catch { return null; }
}

export function pathKey(path: string): string {
  const clean = normalize(path);
  return process.platform === "win32" ? clean.toLowerCase() : clean;
}

export function insidePath(root: string, path: string): boolean {
  const child = relative(pathKey(root), pathKey(path));
  return child !== "" && child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child);
}

export async function canonicalProspective(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const parent = dirname(path);
    if (parent === path) throw new Error("目标路径不存在。");
    return resolve(await canonicalProspective(parent), relative(parent, path));
  }
}

export async function openRepository(path: string) {
  const cwd = await realpath(path);
  const [top, common] = await Promise.all([
    gitValue(cwd, ["rev-parse", "--show-toplevel"]), gitValue(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  ]);
  if (!top || !common) throw new Error("所选项目不是 Git 工作区。");
  const [root, commonDir] = await Promise.all([realpath(top), realpath(common)]);
  return { cwd, root, commonDir };
}

export type Repository = Awaited<ReturnType<typeof openRepository>>;

export function parseWorktrees(output: string): GitWorktree[] {
  return output.split("\0\0").filter(Boolean).flatMap((record, index) => {
    const fields = new Map(record.split("\0").map((entry) => {
      const space = entry.indexOf(" ");
      return space < 0 ? [entry, ""] : [entry.slice(0, space), entry.slice(space + 1)];
    }));
    const path = fields.get("worktree");
    return path ? [{
      path: normalize(path), branch: fields.get("branch")?.replace(/^refs\/heads\//, "") ?? null,
      head: fields.get("HEAD") ?? null, main: index === 0, detached: fields.has("detached"),
      bare: fields.has("bare"), locked: fields.has("locked"), prunable: fields.has("prunable"),
    }] : [];
  });
}

export async function readRepository(repo: Repository): Promise<WorkbenchGitRepository> {
  const root = repo.root;
  const [branch, head, refs, remotes, worktrees, merge] = await Promise.all([
    gitValue(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
    gitValue(root, ["rev-parse", "--verify", "HEAD"]),
    git(root, ["for-each-ref", "--format=%(refname)%09%(symref)", "refs/heads", "refs/remotes"]),
    git(root, ["remote"]),
    git(root, ["worktree", "list", "--porcelain", "-z"]),
    gitValue(root, ["rev-parse", "--verify", "MERGE_HEAD"]),
  ]);
  const branches = refs.split(/\r?\n/).flatMap((line) => {
    const [ref, symbolic] = line.split("\t");
    return ref && !symbolic ? [{ ref, name: ref.replace(/^refs\/(?:heads|remotes)\//, ""), remote: ref.startsWith("refs/remotes/") }] : [];
  });
  return {
    root, branch, head, branches, worktrees: parseWorktrees(worktrees), merging: merge !== null,
    remotes: await Promise.all(remotes.split(/\r?\n/).filter(Boolean).map(async (name) => {
      const urls = await rawRemote(root, name);
      return { name, fetchUrl: safeGitText(urls.fetch), pushUrl: safeGitText(urls.push) };
    })),
  };
}

export async function rawRemote(root: string, name: string) {
  if (!name || /^-|[\u0000-\u0020\u007f]/.test(name)) throw new Error("远程仓库名称无效。");
  const [fetch, push] = await Promise.all([
    git(root, ["remote", "get-url", "--all", "--", name]),
    git(root, ["remote", "get-url", "--push", "--all", "--", name]),
  ]);
  return { fetch: fetch.trim(), push: push.trim() };
}
