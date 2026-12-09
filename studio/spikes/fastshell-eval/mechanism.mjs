import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { constants, setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { strict as assert } from "node:assert";
import { bashEnvironment, findBash } from "../../packages/host/dist/features/fastshell/environment.js";
import { ShellPool } from "../../packages/host/dist/features/fastshell/pool.js";
import { WindowsJobs } from "../../packages/host/dist/features/fastshell/windows-jobs.js";

if (process.platform === "win32") setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
const sandbox = join(tmpdir(), "amo-studio-sandbox");
mkdirSync(sandbox, { recursive: true });
const cwd = mkdtempSync(join(sandbox, "fastshell-mechanism-"));
const bash = findBash(process.env);
assert(bash, "Git Bash is available");
const env = bashEnvironment(bash, process.env, {});
const args = ["--noprofile", "--norc", "-c"];
const jobs = process.platform === "win32" ? new WindowsJobs() : undefined;
const warm = new ShellPool(bash, env, jobs);
const options = { cwd, env, windowsHide: true };

function native(command) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    execFile(bash, [...args, command], { ...options, timeout: 5_000, encoding: "utf8" }, (error, stdout) => {
      if (error) reject(error);
      else {
        assert.equal(stdout, "ok");
        resolve(performance.now() - start);
      }
    });
  });
}

function nativePipe() {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const child = spawn(bash, [...args, "sleep 1 & printf ok"], { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let exitMs;
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.resume();
    child.once("error", reject);
    child.once("exit", () => { exitMs = performance.now() - start; });
    child.once("close", (code) => {
      assert.equal(code, 0);
      assert.equal(stdout, "ok");
      resolve({ exitMs, closeMs: performance.now() - start });
    });
  });
}

async function fast(pool, command) {
  return fastBatch(pool, [command]);
}

function assertOk(result) {
  assert.deepEqual({ code: result.exitCode, output: result.output, timeout: result.timedOut }, { code: 0, output: "ok", timeout: false });
}

async function fastBatch(pool, commands) {
  const start = performance.now();
  const results = await pool.runMany(cwd, commands, 12_000, 8_800);
  assert.equal(results.length, commands.length);
  results.forEach(({ result }) => assertOk(result));
  return performance.now() - start;
}

function summary(raw) {
  const data = raw.toSorted((a, b) => a - b).map(Math.round);
  return { n: data.length, medianMs: data[Math.floor(data.length / 2)], lowMs: data[0], highMs: data.at(-1) };
}

try {
  const firstPoolCommandMs = await fast(warm, "printf ok");
  const startup = { native: [], newWorker: [], warmWorker: [] };
  for (let n = 0; n < 7; n++) {
    const sample = {
      native: () => native("printf ok"),
      newWorker: async () => {
        const pool = new ShellPool(bash, env, jobs);
        try { return await fast(pool, "printf ok"); } finally { await pool.close(); }
      },
      warmWorker: () => fast(warm, "printf ok"),
    };
    const order = Object.keys(sample);
    const first = n % order.length;
    for (const key of order.slice(first).concat(order.slice(0, first))) startup[key].push(await sample[key]());
  }
  const pipe = { nativeExit: [], nativeClose: [], warmWorker: [] };
  for (let n = 0; n < 3; n++) {
    const sample = await nativePipe();
    pipe.nativeExit.push(sample.exitMs);
    pipe.nativeClose.push(sample.closeMs);
    pipe.warmWorker.push(await fast(warm, "sleep 1 & printf ok"));
  }
  const pairs = { sequential: [], parallel: [] };
  await fastBatch(warm, ["printf ok", "printf ok"]);
  for (let n = 0; n < 3; n++) {
    const command = "sleep .2; printf ok";
    let start = performance.now();
    await fast(warm, command);
    await fast(warm, command);
    pairs.sequential.push(performance.now() - start);
    pairs.parallel.push(await fastBatch(warm, [command, command]));
  }
  const summarize = (group) => Object.fromEntries(Object.entries(group).map(([key, list]) => [key, summary(list)]));
  console.log(JSON.stringify({
    firstPoolCommandMs: Math.round(firstPoolCommandMs),
    startup: summarize(startup),
    pipe: summarize(pipe),
    pairs: summarize(pairs),
  }, null, 2));
} finally {
  await warm.close();
  jobs?.close();
}
