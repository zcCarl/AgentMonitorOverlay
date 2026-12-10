import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bashEnvironment, findBash } from "./environment.js";
import { accessMode, restrictedEnvironment, restrictedPreparer, scopedDirectory } from "./permission.js";

const bash = findBash(process.env);
let root: string;
let dir: string;
let outside: string;
beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "amo-fast-permissions-")));
  dir = join(root, "folder space");
  execFileSync("git", ["init", "-q", dir], { windowsHide: true });
  writeFileSync(join(dir, "source.txt"), "hello", "utf8");
  outside = join(root, "outside");
  git(root, "init", "-q", outside);
  writeFileSync(join(outside, "secret.txt"), "TOP-SECRET\n", "utf8");
  git(outside, "add", ".");
  git(outside, "commit", "-qm", "outside");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const slash = (path: string) => path.replaceAll("\\", "/");
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, windowsHide: true, encoding: "utf8" });
}

/** A committed repository beside `outside`, with a junction (a symlink elsewhere) to it. */
function workspace(name: string): string {
  const ws = join(root, name);
  git(root, "init", "-q", ws);
  writeFileSync(join(ws, "a.txt"), "a\n", "utf8");
  git(ws, "add", ".");
  git(ws, "commit", "-qm", "inside");
  symlinkSync(outside, join(ws, "link"), "junction");
  return ws;
}

/** Prepares as the restricted pool does and runs it in that pool's environment; null when sent to the native tool. */
async function attempt(ws: string, cmd: string): Promise<string | null> {
  let script: string;
  try {
    script = await restrictedPreparer(ws, ws, bash!)(cmd);
  } catch (error) {
    expect(String(error)).toMatch(/原生命令/);
    return null;
  }
  const run = spawnSync(bash!, ["-c", script], { cwd: ws, env: bashEnvironment(bash!, restrictedEnvironment(process.env, ws), {}), encoding: "utf8", windowsHide: true });
  return run.stdout + run.stderr;
}

describe("quick commands access", () => {
  it("maps each runtime's actual permission and denies plan/read-only or remote", () => {
    expect(accessMode("claude", "plan")).toBeNull();
    expect(accessMode("codex", "read-only")).toBeNull();
    expect(accessMode("dsh", "read-only")).toBeNull();
    expect(accessMode("remote", "full-access")).toBeNull();
    expect(accessMode("claude", "bypassPermissions")).toBe("full");
    expect(accessMode("dsh", "full-access")).toBe("full");
    expect(accessMode("codex", "full-auto")).toBe("full");
    expect(accessMode("dsh", undefined)).toBe("write");
  });

  it("canonicalizes a relative cwd inside the project", () => {
    expect(scopedDirectory(root, "folder space", "write")).toBe(dir);
    expect(() => scopedDirectory(dir, dirname(root), "write")).toThrow(/工作区/);
  });

  it.skipIf(!bash)("permits narrow reads and routes shell code and project scripts to native approval", async () => {
    const prepare = (cmd: string) => restrictedPreparer(dir, dir, bash!)(cmd);
    await expect(prepare("git status --short")).resolves.toContain("'--short'");
    await expect(prepare("cat source.txt")).resolves.toContain("'source.txt'");
    for (const cmd of ["cat source.txt; echo hi", "cat ../outside", "cat /etc/passwd", "npm test", "tsc", "git -c core.foo=bar status", "git diff --output=out", "rg --pre curl hello", "fd --exec sh", "cat \"$(whoami)\""]) {
      await expect(prepare(cmd)).rejects.toThrow(/原生命令/);
    }
    execFileSync("git", ["-C", dir, "config", "filter.sample.clean", "echo hello"], { windowsHide: true });
    await expect(prepare("git status")).rejects.toThrow(/原生命令/);
  });

  it.skipIf(!bash)("requires the repository and its metadata to live inside the session workspace", async () => {
    const child = join(dir, "nested");
    mkdirSync(child);
    await expect(restrictedPreparer(child, child, bash!)("git status")).rejects.toThrow(/原生命令/);
  });

  // 2026-12-10 review: each way a restricted git could reach a repository outside the workspace.
  it.skipIf(!bash)("keeps restricted git on the workspace's own repository", async () => {
    const ws = workspace("git-scope");
    for (const cmd of ["git -C ../outside log", "git --git-dir=../outside/.git log", "git --work-tree=../outside status", "git log --git-dir=../outside/.git",
      "git status --work-tree=../outside", "git status ../outside", "git diff -- ../outside/secret.txt", "git diff HEAD ../outside/secret.txt",
      `git diff --no-index a.txt ${slash(join(outside, "secret.txt"))}`, "git status link", "git diff -- link/secret.txt", "git log -- link"]) {
      expect(await attempt(ws, cmd), cmd).toBeNull();
    }
    // Revisions and paths git resolves inside its own tree run, and stay there.
    for (const cmd of ["git show HEAD:../outside/secret.txt", "git show HEAD:link/secret.txt", "git diff HEAD link/secret.txt"]) {
      expect(await attempt(ws, cmd), cmd).not.toContain("TOP-SECRET");
    }
    const previous = process.env.GIT_DIR;
    process.env.GIT_DIR = join(outside, ".git");
    try {
      const log = await attempt(ws, "git log --oneline");
      expect(log).toContain("inside");
      expect(log).not.toContain("outside");
    } finally {
      if (previous === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = previous;
    }
  });

  it.skipIf(!bash)("refuses a workspace whose repository metadata points outside it", async () => {
    const gitfile = join(root, "gitfile");
    mkdirSync(gitfile);
    writeFileSync(join(gitfile, ".git"), `gitdir: ${slash(join(outside, ".git"))}\n`, "utf8");
    expect(await attempt(gitfile, "git log")).toBeNull();
    const worktree = workspace("core-worktree");
    git(worktree, "config", "core.worktree", slash(outside));
    expect(await attempt(worktree, "git status")).toBeNull();
    const alternates = workspace("alternates");
    writeFileSync(join(alternates, ".git", "objects", "info", "alternates"), `${slash(join(outside, ".git", "objects"))}\n`, "utf8");
    expect(await attempt(alternates, "git log")).toBeNull();
  });

  it.skipIf(!bash)("does not open a submodule repository that lives outside the workspace", async () => {
    const ws = workspace("submodule");
    git(ws, "update-index", "--add", "--cacheinfo", `160000,${git(outside, "rev-parse", "HEAD").trim()},sub`);
    git(ws, "commit", "-qm", "add sub");
    mkdirSync(join(ws, "sub"));
    writeFileSync(join(ws, "sub", ".git"), `gitdir: ${slash(join(outside, ".git"))}\n`, "utf8");
    for (const format of ["diff", "log"]) {
      git(ws, "config", "diff.submodule", format);
      for (const cmd of ["git show", "git log -p -1", "git status"]) {
        const output = await attempt(ws, cmd);
        expect(output, `${format}: ${cmd}`).not.toContain("TOP-SECRET");
        expect(output, `${format}: ${cmd}`).not.toContain("secret.txt");
      }
    }
    expect(await attempt(ws, "git show")).toContain("Subproject commit");
  });

  it.skipIf(!bash)("does not run the repository's signature program from a log format", async () => {
    const ws = workspace("signature");
    const tree = git(ws, "rev-parse", "HEAD^{tree}").trim();
    const body = `tree ${tree}\nauthor t <t@t> 1700000000 +0000\ncommitter t <t@t> 1700000000 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\nsigned\n`;
    writeFileSync(join(root, "signed-commit"), body, "utf8");
    git(ws, "update-ref", "refs/heads/signed", git(ws, "hash-object", "-t", "commit", "-w", join(root, "signed-commit")).trim());
    const marker = join(root, "signature-ran");
    const program = join(root, "signature.sh");
    writeFileSync(program, `#!/bin/sh\necho ran > '${slash(marker)}'\nexit 1\n`, { encoding: "utf8", mode: 0o755 });
    git(ws, "config", "gpg.program", slash(program));
    git(ws, "config", "pretty.verify", "%h %G?");
    expect(await attempt(ws, "git log --all --format=verify")).toBeNull();
    git(ws, "config", "--unset", "pretty.verify");
    git(ws, "config", "format.pretty", "%h %G?");
    expect(await attempt(ws, "git log --all")).toBeNull();
    git(ws, "config", "--unset", "gpg.program");
    git(ws, "config", "gpg.ssh.program", slash(program));
    expect(await attempt(ws, "git show signed")).toBeNull();
    expect(existsSync(marker)).toBe(false);
  });

  // rg takes every positional as a path once -e/--regexp gives the pattern, wherever the option stands.
  it.skipIf(!bash || process.platform !== "win32")("path-checks rg's positionals whatever the order of its pattern options", async () => {
    const ws = workspace("rg-order");
    mkdirSync(join(ws, "src"));
    const bin = join(root, "rg-bin");
    mkdirSync(bin);
    // Only the checks are under test: the preparer looks rg up but does not run it.
    writeFileSync(join(bin, "rg.exe"), "");
    const previous = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${previous ?? ""}`;
    try {
      for (const cmd of ["rg ../outside -e secret", "rg a.txt link -e secret", "rg link -e secret", "rg -e secret link", "rg --regexp secret link", "rg link --regexp=secret",
        "rg -e secret -- link", "rg secret -- link", "rg secret link", "rg --files link", "rg link --files", "rg -e -x a.txt", "rg -- -e link", "rg -ne secret src", "rg -A link a.txt"]) {
        await expect(restrictedPreparer(ws, ws, bash!)(cmd), cmd).rejects.toThrow(/原生命令/);
      }
      await expect(restrictedPreparer(ws, ws, bash!)("rg a.txt -e secret")).resolves.toMatch(/'a\.txt' '-e' 'secret'$/);
      for (const cmd of ["rg secret src", "rg -e secret src", "rg -e secret", "rg -m 1 link a.txt", "rg -C 2 secret src"]) {
        await expect(restrictedPreparer(ws, ws, bash!)(cmd), cmd).resolves.toContain("'--no-config'");
      }
    } finally {
      process.env.PATH = previous;
    }
  });
});
