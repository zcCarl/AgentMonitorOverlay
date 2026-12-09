import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findBash } from "./environment.js";
import { accessMode, restrictedPreparer, scopedDirectory } from "./permission.js";

const bash = findBash(process.env);
let root: string;
let dir: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "amo-fast-permissions-"));
  dir = join(root, "folder space");
  execFileSync("git", ["init", "-q", dir], { windowsHide: true });
  writeFileSync(join(dir, "source.txt"), "hello", "utf8");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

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
});
