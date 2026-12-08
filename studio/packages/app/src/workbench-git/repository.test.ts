import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkbenchGit } from "./repository.js";
import type { WorkbenchGitAction } from "./contracts.js";

let scratch: string;
let root: string;

function run(...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=AMO Test", "-c", "user.email=amo@example.invalid", "-c", "commit.gpgsign=false", ...args],
    { cwd: root, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "amo-workbench-git-"));
  root = await realpath(await mkdir(join(scratch, "repo"), { recursive: true }) ?? join(scratch, "repo"));
  run("init", "-b", "main");
  run("config", "user.name", "AMO Test");
  run("config", "user.email", "amo@example.invalid");
  run("config", "commit.gpgsign", "false");
  run("config", "core.autocrlf", "false");
  await writeFile(join(root, "notes.txt"), "original\n");
  run("add", "--", "notes.txt");
  run("commit", "-m", "Initial commit");
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

function adapter(overrides: { confirm?: (detail: string, label: string) => Promise<boolean>; registered?: string[] } = {}) {
  return new WorkbenchGit({
    workspaces: async () => [{ id: "ws", path: root, name: "测试仓库" }, ...(overrides.registered ?? []).map((path, index) => ({ id: "other-" + index, path, name: "另一个项目" }))],
    confirm: overrides.confirm ?? (async () => true),
  });
}

function execute(service: WorkbenchGit, action: WorkbenchGitAction) {
  return service.execute("ws", action);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("Workbench Git", () => {
  it("reads real worktree, branch, remote and operation state of a registered repository", async () => {
    run("remote", "add", "upstream", "https://user:password@example.invalid/amo.git");
    const info = await adapter().read("ws");
    expect(info).toMatchObject({
      root,
      branch: "main",
      head: run("rev-parse", "HEAD"),
      branches: [{ ref: "refs/heads/main", name: "main", remote: false }],
      remotes: [{ name: "upstream", fetchUrl: "https://example.invalid/amo.git", pushUrl: "https://example.invalid/amo.git" }],
      worktrees: [{ path: root, branch: "main", main: true, detached: false }],
    });
    await expect(adapter().read("foreign")).rejects.toThrow(/项目/);
  });

  it("does not change a repository when its native confirmation is declined", async () => {
    const detail: string[] = [];
    const service = adapter({ confirm: async (text) => { detail.push(text); return false; } });
    await writeFile(join(root, "new.txt"), "some work\n");
    await expect(execute(service, { kind: "stage", paths: ["new.txt"] })).resolves.toMatchObject({ performed: false });
    expect(detail[0]).toContain("new.txt");
    expect(run("diff", "--cached", "--name-only")).toBe("");
  });

  it("creates and cleans a linked worktree only after confirmation, retaining its branch", async () => {
    const service = adapter();
    const path = join(scratch, "topic checkout");
    await expect(execute(service, { kind: "createWorktree", path, branch: "topic/checkout", base: "HEAD" })).resolves.toMatchObject({ performed: true, worktreePath: path });
    const created = (await service.read("ws")).worktrees.find((tree) => tree.branch === "topic/checkout");
    expect(created).toMatchObject({ path, main: false, detached: false });
    await expect(execute(adapter({ registered: [path] }), { kind: "removeWorktree", path })).rejects.toThrow(/项目/);
    await writeFile(join(path, "new.txt"), "preserve me");
    await expect(execute(service, { kind: "removeWorktree", path })).rejects.toThrow(/改动|未跟踪/);
    await rm(join(path, "new.txt"));
    await expect(execute(service, { kind: "removeWorktree", path })).resolves.toMatchObject({ performed: true });
    expect((await service.read("ws")).worktrees).toHaveLength(1);
    expect(run("branch", "--list", "topic/checkout")).toContain("topic/checkout");
  });

  it("stages literal filenames, unstages without changing the file, and commits staged changes", async () => {
    const service = adapter();
    await writeFile(join(root, "[draft].txt"), "literal\n");
    await writeFile(join(root, "d.txt"), "separate file\n");
    await execute(service, { kind: "stage", paths: ["[draft].txt"] });
    expect(run("diff", "--cached", "--name-only")).toBe("[draft].txt");
    await execute(service, { kind: "unstage", paths: ["[draft].txt"] });
    expect(run("diff", "--cached", "--name-only")).toBe("");
    expect(run("status", "--short")).toContain("?? [draft].txt");
    await execute(service, { kind: "stage", paths: ["[draft].txt"] });
    await execute(service, { kind: "commit", message: "Add the draft" });
    expect(run("log", "-1", "--format=%s")).toBe("Add the draft");
    expect(run("status", "--short")).toBe("?? d.txt");
  });

  it("rejects escaped paths, unexpected refs and approval-time changes", async () => {
    const service = adapter();
    await expect(execute(service, { kind: "stage", paths: ["../outside.txt"] })).rejects.toThrow(/路径/);
    await expect(execute(service, { kind: "switchBranch", branch: "--detach" })).rejects.toThrow(/分支/);
    await expect(execute(service, { kind: "removeWorktree", path: root })).rejects.toThrow(/当前|主工作树/);
    run("branch", "other");
    const changesBranch = adapter({ confirm: async () => {
      run("switch", "other");
      return true;
    } });
    await expect(execute(changesBranch, { kind: "stage", paths: ["notes.txt"] })).rejects.toThrow(/已变化/);
  });

  it("blocks duplicate confirmations on the same repository while its first confirmation is pending", async () => {
    const confirm = deferred<boolean>();
    const shown = deferred<void>();
    const service = adapter({ confirm: async () => {
      shown.resolve();
      return confirm.promise;
    } });
    const first = execute(service, { kind: "stage", paths: ["notes.txt"] });
    await shown.promise;
    await expect(execute(service, { kind: "stage", paths: ["notes.txt"] })).rejects.toThrow(/正在/);
    confirm.resolve(false);
    await expect(first).resolves.toMatchObject({ performed: false });
  });

  it("switches, opens an existing branch in a worktree and merges it", async () => {
    const git = adapter();
    run("branch", "topic");
    await execute(git, { kind: "switchBranch", branch: "topic" });
    await writeFile(join(root, "topic.txt"), "topic change\n");
    await execute(git, { kind: "stage", paths: ["topic.txt"] });
    await execute(git, { kind: "commit", message: "Add from topic" });
    await execute(git, { kind: "switchBranch", branch: "main" });
    const path = join(scratch, "existing topic");
    await execute(git, { kind: "addWorktree", path, branch: "topic" });
    expect((await git.read("ws")).worktrees).toContainEqual(expect.objectContaining({ path, branch: "topic" }));
    await execute(git, { kind: "merge", ref: "refs/heads/topic" });
    expect(run("log", "-1", "--format=%s")).toBe("Add from topic");
  });

  it("pushes only the selected branch on a local remote", async () => {
    const git = adapter();
    const remote = join(scratch, "local.git");
    run("init", "--bare", "-b", "main", remote);
    run("remote", "add", "local", remote);
    run("switch", "-c", "advance");
    await writeFile(join(root, "upstream.txt"), "update\n");
    run("add", "--", "upstream.txt");
    run("commit", "-m", "Advance remote branch");
    await execute(git, { kind: "push", remote: "local", branch: "main" });
    expect(run("ls-remote", "--heads", "local").split("\n")).toEqual([run("rev-parse", "HEAD") + "\trefs/heads/main"]);
  });

  it("fetches and fast-forwards from a local remote", async () => {
    const git = adapter();
    const remote = join(scratch, "local.git");
    run("init", "--bare", "-b", "main", remote);
    run("remote", "add", "local", remote);
    run("switch", "-c", "advance");
    await writeFile(join(root, "upstream.txt"), "update\n");
    run("add", "--", "upstream.txt");
    run("commit", "-m", "Advance remote branch");
    run("push", "local", "HEAD:refs/heads/main");
    run("switch", "main");
    await execute(git, { kind: "fetch", remote: "local" });
    expect(run("log", "-1", "--format=%s", "refs/remotes/local/main")).toBe("Advance remote branch");
    expect(run("log", "-1", "--format=%s")).toBe("Initial commit");
    await execute(git, { kind: "pull", remote: "local", branch: "main" });
    expect(run("log", "-1", "--format=%s")).toBe("Advance remote branch");
  });
});
