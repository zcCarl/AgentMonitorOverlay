import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve } from "node:path";
import type { WorkbenchGitAction, WorkbenchGitRepository } from "./contracts.js";
import { canonicalProspective, git, gitValue, insidePath, pathKey, rawRemote, safeGitText, type Repository } from "./git.js";

export interface GitWorkspace {
  id: string;
  path: string;
  name: string;
  archivedAt?: string;
  builtin?: string;
}

export interface PreparedGitAction {
  args: string[];
  label: string;
  detail: string;
  evidence?: string;
  worktreePath?: string;
}

function actionText(value: unknown, label: string, max = 4096, multiline = false): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || (multiline ? value.includes("\0") : /[\x00-\x1f\x7f]/.test(value))) {
    throw new Error(label + "无效。");
  }
  return value;
}

export function parseGitAction(value: unknown): WorkbenchGitAction {
  if (!value || typeof value !== "object") throw new Error("Git 操作无效。");
  const input = value as Record<string, unknown>;
  switch (input.kind) {
    case "createWorktree": return { kind: input.kind, path: actionText(input.path, "目标路径"), branch: actionText(input.branch, "分支", 255), base: actionText(input.base, "起点", 300) };
    case "addWorktree": return { kind: input.kind, path: actionText(input.path, "目标路径"), branch: actionText(input.branch, "分支", 255) };
    case "removeWorktree": return { kind: input.kind, path: actionText(input.path, "工作树路径") };
    case "stage":
    case "unstage":
      if (!Array.isArray(input.paths) || input.paths.length === 0 || input.paths.length > 100) throw new Error("请一次选择最多 100 个文件。");
      return { kind: input.kind, paths: [...new Set(input.paths.map((item) => actionText(item, "文件路径", 4096, true)))] };
    case "commit": return { kind: input.kind, message: actionText(input.message, "提交说明", 4000, true).trim() };
    case "fetch": return { kind: input.kind, remote: actionText(input.remote, "远程仓库", 240) };
    case "pull":
    case "push": return { kind: input.kind, remote: actionText(input.remote, "远程仓库", 240), branch: actionText(input.branch, "分支", 255) };
    case "merge": return { kind: input.kind, ref: actionText(input.ref, "分支", 300) };
    case "abortMerge": return { kind: input.kind };
    case "switchBranch": return { kind: input.kind, branch: actionText(input.branch, "分支", 255) };
    default: throw new Error("不支持这个 Git 操作。");
  }
}

async function assertBranch(root: string, branch: string): Promise<void> {
  if (branch.startsWith("-") || /\s|@[{]/.test(branch) || !await gitValue(root, ["check-ref-format", "--normalize", "refs/heads/" + branch]).then((ref) => ref === "refs/heads/" + branch)) {
    throw new Error("分支名称无效。");
  }
}

function getLocalBranch(info: WorkbenchGitRepository, branch: string): string {
  const ref = "refs/heads/" + branch;
  if (branch.startsWith("-") || !info.branches.some((candidate) => candidate.ref === ref)) throw new Error("该本地分支不存在。");
  return ref;
}

async function refOid(info: WorkbenchGitRepository, ref: string): Promise<string> {
  if (ref !== "HEAD" && !info.branches.some((candidate) => candidate.ref === ref)) throw new Error("选择的分支或起点已经不存在。");
  const oid = await gitValue(info.root, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]);
  if (!oid || !/^[0-9a-f]{40,64}$/i.test(oid)) throw new Error("找不到分支指向的提交。");
  return oid;
}

async function creationTarget(repo: Repository, path: string): Promise<string> {
  if (!isAbsolute(path) || basename(path).toLowerCase() === ".git") throw new Error("请输入工作树的绝对路径。");
  const target = await canonicalProspective(resolve(path));
  if (pathKey(target) === pathKey(repo.commonDir) || insidePath(repo.commonDir, target)) throw new Error("工作树目录不能放在 Git 数据目录里。");
  const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing && (!existing.isDirectory() || existing.isSymbolicLink() || (await readdir(target)).length > 0)) {
    throw new Error("请选择空目录，或输入一个尚未创建的目录。");
  }
  return target;
}

function samplePaths(paths: readonly string[]): string {
  const top = paths.slice(0, 10).join("\n");
  return paths.length > 10 ? top + "\n及另外 " + (paths.length - 10) + " 个文件" : top;
}

async function prepareWorktree(repo: Repository, info: WorkbenchGitRepository, action: Extract<WorkbenchGitAction, { kind: "createWorktree" | "addWorktree" | "removeWorktree" }>, workspaces: readonly GitWorkspace[]): Promise<PreparedGitAction> {
  if (action.kind === "removeWorktree") {
    if (!isAbsolute(action.path)) throw new Error("请选择此仓库里的工作树。");
    const path = await realpath(action.path).catch(() => null);
    const entry = path && info.worktrees.find((tree) => pathKey(tree.path) === pathKey(path));
    if (!path || !entry) throw new Error("这不是此仓库里可移除的工作树。");
    if (entry.main || pathKey(path) === pathKey(repo.root)) throw new Error("不能移除当前或主工作树。");
    if (entry.locked || entry.prunable || entry.bare) throw new Error("这个工作树已锁定、路径失效或不可移除。");
    const open = await Promise.all(workspaces.filter((workspace) => !workspace.archivedAt).map(async (workspace) => {
      const dir = await canonicalProspective(workspace.path);
      return pathKey(dir) === pathKey(path) || insidePath(path, dir);
    }));
    if (open.some(Boolean)) throw new Error("此工作树仍被 AMO 项目使用。先归档相关项目。");
    const dirty = await git(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching"]);
    if (dirty) throw new Error("工作树有改动、未跟踪或忽略的文件。先保留这些文件再移除。");
    return { args: ["worktree", "remove", "--", path], label: "移除工作树", detail: path + "\n分支：" + (entry.branch ?? "分离的 HEAD") + "\n将移除目录，保留分支和提交。", evidence: entry.head ?? "" };
  }

  const target = await creationTarget(repo, action.path);
  if (info.worktrees.some((entry) => pathKey(entry.path) === pathKey(target))) throw new Error("此位置已经有工作树。");
  if (action.kind === "addWorktree") {
    const ref = getLocalBranch(info, action.branch);
    if (info.worktrees.some((entry) => entry.branch === action.branch)) throw new Error("此分支已经在另一个工作树打开。");
    const oid = await refOid(info, ref);
    return { args: ["worktree", "add", "--", target, action.branch], label: "打开分支到工作树", detail: "分支：" + action.branch + "\n位置：" + target, evidence: oid, worktreePath: target };
  }

  await assertBranch(repo.root, action.branch);
  if (info.branches.some((candidate) => candidate.ref === "refs/heads/" + action.branch)) throw new Error("此本地分支已存在，可改用「打开分支到工作树」。");
  const base = await refOid(info, action.base);
  return { args: ["worktree", "add", "-b", action.branch, "--", target, base], label: "创建工作树", detail: "新分支：" + action.branch + "\n基于：" + action.base + "（" + base.slice(0, 12) + "）\n位置：" + target, worktreePath: target };
}

async function prepareRemote(repo: Repository, info: WorkbenchGitRepository, action: Extract<WorkbenchGitAction, { kind: "fetch" | "pull" | "push" }>): Promise<PreparedGitAction> {
  if (!info.remotes.some((remote) => remote.name === action.remote)) throw new Error("选择的远程仓库已经不存在。");
  const remote = await rawRemote(repo.root, action.remote);
  const destination = "远程：" + action.remote + "\n" + safeGitText(action.kind === "push" ? remote.push : remote.fetch);
  if (action.kind === "fetch") return {
    args: ["fetch", "--no-recurse-submodules", "--", action.remote],
    label: "获取远程改动", detail: destination, evidence: remote.fetch,
  };
  if (!info.branch || !info.head) throw new Error("请先切到已有提交的本地分支。");
  await assertBranch(repo.root, action.branch);
  const ref = "refs/heads/" + action.branch;
  if (action.kind === "push") return {
    args: ["push", "--porcelain", "--recurse-submodules=no", "--", action.remote, "refs/heads/" + info.branch + ":" + ref],
    label: "推送分支", detail: "本地 " + info.branch + " → 远程 " + action.branch + "\n" + destination, evidence: remote.push,
  };
  return {
    args: ["pull", "--ff-only", "--no-rebase", "--no-recurse-submodules", "--", action.remote, ref],
    label: "拉取分支", detail: "远程 " + action.branch + " → 本地 " + info.branch + "\n只接受快进。\n" + destination, evidence: remote.fetch,
  };
}

export async function prepareGitAction(repo: Repository, info: WorkbenchGitRepository, action: WorkbenchGitAction, workspaces: readonly GitWorkspace[]): Promise<PreparedGitAction> {
  switch (action.kind) {
    case "createWorktree":
    case "addWorktree":
    case "removeWorktree": return prepareWorktree(repo, info, action, workspaces);
    case "fetch":
    case "pull":
    case "push": return prepareRemote(repo, info, action);
    case "stage":
    case "unstage": {
      const paths = action.paths.map((path) => {
        const full = resolve(repo.cwd, path);
        if (isAbsolute(path) || !insidePath(repo.cwd, full)) throw new Error("所选文件路径不在项目内。");
        return relative(repo.cwd, full);
      });
      const cmd = action.kind === "stage" ? ["add"] : info.head ? ["restore", "--staged"] : ["update-index", "--force-remove"];
      return { args: [...cmd, "--", ...paths], label: action.kind === "stage" ? "暂存文件" : "取消暂存", detail: samplePaths(paths) };
    }
    case "commit": {
      const names = await git(repo.root, ["diff", "--cached", "--name-only", "-z"]);
      if (!names && !info.merging) throw new Error("暂存区没有可提交的改动。");
      const staged = await git(repo.root, ["diff", "--cached", "--raw", "--abbrev=64", "-z"]);
      return {
        args: ["commit", "-m", action.message], label: "提交暂存改动",
        detail: "提交说明：\n" + action.message + "\n\n暂存文件：\n" + (samplePaths(names.split("\0").filter(Boolean)) || "记录当前合并"),
        evidence: staged,
      };
    }
    case "switchBranch": {
      const ref = getLocalBranch(info, action.branch);
      const oid = await refOid(info, ref);
      if (info.merging) throw new Error("请先完成或取消当前合并。");
      return { args: ["switch", "--no-guess", "--", action.branch], label: "切换分支", detail: "切换到 " + action.branch, evidence: oid };
    }
    case "merge": {
      if (!info.branch || info.merging) throw new Error("请切到本地分支，并先完成或取消当前合并。");
      const oid = await refOid(info, action.ref);
      return {
        args: ["merge", "--no-edit", "--", oid], label: "合并分支",
        detail: action.ref.replace(/^refs\/(?:heads|remotes)\//, "") + "（" + oid.slice(0, 12) + "） → " + info.branch,
      };
    }
    case "abortMerge": {
      if (!info.merging) throw new Error("当前没有进行中的合并。");
      const evidence = await git(repo.root, ["rev-parse", "--verify", "MERGE_HEAD"]);
      return { args: ["merge", "--abort"], label: "取消合并", detail: "Git 会尝试恢复合并前的工作区状态。", evidence };
    }
  }
}
