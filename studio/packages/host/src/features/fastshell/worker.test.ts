import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bashEnvironment, findBash } from "./environment.js";
import { ShellPool } from "./pool.js";

const bash = findBash(process.env);
const roots: string[] = [];
const pools: ShellPool[] = [];
const path = () => {
  const dir = mkdtempSync(join(tmpdir(), "amo-fast-shell-test-"));
  roots.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const pool = new ShellPool(bash!, bashEnvironment(bash!, process.env, {}));
  pools.push(pool);
  const cwd = path();
  const run = async (cmd: string, timeout = 5000, limit = 8800, dir = cwd) => (await pool.runMany(dir, [cmd], timeout, limit))[0]!.result;
  return { pool, cwd, run };
}

it.skipIf(process.platform !== "win32")("finds Git Bash when PATH from Git Bash puts mingw64/bin/git.exe first", () => {
  const git = join(path(), "Git");
  for (const dir of [join(git, "mingw64", "bin"), join(git, "usr", "bin")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(git, "mingw64", "bin", "git.exe"), "");
  writeFileSync(join(git, "usr", "bin", "bash.exe"), "");
  expect(findBash({ PATH: join(git, "mingw64", "bin") })).toBe(join(git, "usr", "bin", "bash.exe"));
});

describe.skipIf(!bash)("resident Git Bash", () => {
  it("frames output without adding a newline, preserves shell syntax, exit code and cwd", async () => {
    const { cwd, run } = setup();
    writeFileSync(join(cwd, "hello.txt"), "original", "utf8");
    expect(await run("cat <<'EOF'\n中 $HOME\nEOF\nprintf ':'; printf 'err' >&2; exit 7")).toMatchObject({ output: "中 $HOME\n:err", exitCode: 7 });
    await run("cd /; export TEST_FASTSHELL=unexpected; set -e");
    expect(await run("printf '%s:' \"${TEST_FASTSHELL-clean}\"; cat hello.txt")).toMatchObject({ output: "clean:original", exitCode: 0 });
    expect(await run("printf '\\036AMO_other:2\\037'; printf '\\n' ")).toMatchObject({ output: "\x1eAMO_other:2\x1f\n", exitCode: 0 });
  });

  it("returns before a background process closes stdout, and isolates its later output", async () => {
    const { run } = setup();
    expect(await run("(sleep 1; printf stale; sleep 22) & printf ready", 4000)).toMatchObject({ output: "ready", timedOut: false });
    expect(await run("sleep 2; printf current")).toMatchObject({ output: "current", exitCode: 0 });
  });

  it("executes independent calls in parallel and kills their process tree on timeout", async () => {
    const { run, cwd } = setup();
    const done = await Promise.all([run("touch first; for i in {1..30}; do [[ -f second ]] && exit 0; sleep .05; done; exit 7"), run("touch second")]);
    expect(done.map((result) => result.exitCode)).toEqual([0, 0]);
    await run("true");
    const failure = await run("(sleep 2; touch survivor) & printf waiting; wait", 650);
    expect(failure).toMatchObject({ output: "waiting", timedOut: true });
    expect(await run("sleep 2; test ! -e survivor", 6000, 8800, cwd)).toMatchObject({ exitCode: 0 });
  }, 12000);

  it("uses UTF-8 byte caps and keeps the complete cut output", async () => {
    const { run } = setup();
    const result = await run("printf '中文abc'", 5000, 4);
    expect(result).toMatchObject({ output: "中", truncated: true, exitCode: 0 });
    expect(readFileSync(result.outputFile!, "utf8")).toBe("中文abc");
  });

  it("redistributes the batch's unused output budget", async () => {
    const { pool, cwd } = setup();
    const frames = await pool.runMany(cwd, ["printf abcdefghi", "printf x", "printf 123456789"], 5000, 10);
    expect(frames.map(({ result }) => result.output)).toEqual(["abcd", "x", "12345"]);
    expect(frames.map(({ result }) => result.truncated)).toEqual([true, false, true]);
  });

  it("cancels the active commands and leaves queued commands unstarted", async () => {
    const { pool, cwd } = setup();
    const controller = new AbortController();
    const foreground = ["touch ready; sleep 20", "sleep 20", "sleep 20", "sleep 20"];
    const execution = pool.runMany(cwd, [...foreground, "touch queued"], 8000, 20, controller.signal);
    try {
      await expect.poll(() => existsSync(join(cwd, "ready")), { timeout: 4000 }).toBe(true);
    } finally {
      controller.abort();
    }
    const frames = await execution;
    expect(frames).toHaveLength(5);
    expect(frames[0]!.executionMs).toBeDefined();
    expect(frames[4]!.executionMs).toBeUndefined();
    expect(existsSync(join(cwd, "queued"))).toBe(false);
  }, 12000);

  it("kills a background child left by a completed command when the session ends", async () => {
    const { pool, cwd, run } = setup();
    expect(await run("(sleep 2; touch orphan) & printf ready")).toMatchObject({ output: "ready", exitCode: 0 });
    await pool.close();
    await new Promise((resolve) => setTimeout(resolve, 2300));
    expect(() => readFileSync(join(cwd, "orphan"))).toThrow(/ENOENT/);
  });
});
