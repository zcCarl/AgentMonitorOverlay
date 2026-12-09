import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { constants, homedir, setPriority, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { strict as assert } from "node:assert";
import { command, createFixture, evaluate, fixtures, prepareSnapshot, runReference } from "./fixtures.mjs";
import { checkModel, claudeRequests, formatSummary, summarizeItems, summarizeTrials } from "./metrics.mjs";

const studio = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const portsModule = join(studio, "packages", "testkit", "dist", "ports.js");
const artifactRoot = join(studio, "out", "fastshell-eval");
const sandboxRoot = join(tmpdir(), "amo-studio-sandbox");
const claudeHome = join(homedir(), ".claude");
const args = parseArgs({
  options: {
    "self-check": { type: "boolean" },
    smoke: { type: "boolean" },
    quota: { type: "boolean" },
    run: { type: "boolean" },
    model: { type: "string" },
    rates: { type: "string" },
    repeats: { type: "string", default: "3" },
  },
}).values;
const modes = ["self-check", "smoke", "quota", "run"].filter((mode) => args[mode]);
if (modes.length !== 1) throw new Error("pick --self-check, --smoke, --quota, or --run --model <exact Claude model ID> --rates <json>");
const mode = modes[0];
class TrialTimeout extends Error {}

if (process.platform === "win32") setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
if (mode === "quota") {
  await quota(true);
} else if (mode === "run") {
  await runBenchmark();
} else {
  const root = newSandbox();
  if (mode === "self-check") await checkFixtures(root);
  else await smoke(root);
}

function newSandbox() {
  mkdirSync(sandboxRoot, { recursive: true });
  return mkdtempSync(join(sandboxRoot, "fastshell-eval-"));
}

async function quota(show) {
  const { fetchClaudeUsage, localAccessToken } = await import("../../packages/host/dist/runtime/claude/claude-usage.js");
  const token = localAccessToken(claudeHome);
  if (!token) throw new Error("Claude Code local login unavailable");
  const windows = await fetchClaudeUsage("https://api.anthropic.com", token, 12_000);
  if (show) console.log(JSON.stringify(windows, null, 2));
  return windows;
}

function environment(overrides = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(AMO_|ELECTRON_RUN_AS_NODE$|ANTHROPIC_|CLAUDE|CODEX_HOME$)/i.test(key)));
  return { ...env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", ...overrides };
}

async function startBenchHost(root, fast, mockUrl) {
  if (mode === "smoke" && !/^http:\/\/127\.0\.0\.1:479\d{2}$/.test(mockUrl ?? "")) throw new Error("smoke requires a loopback mock URL in Studio's port range");
  const { startHost } = await import("../../packages/host/dist/host-process.js");
  const { StaticCredentialReader } = await import("../../packages/host/dist/runtime/credentials.js");
  const { RecordingTerminalLauncher } = await import("../../packages/host/dist/terminal/launcher.js");
  const home = join(root, "host-" + (fast ? "with-fast" : "native"));
  const model = mockUrl ? "mock-claude" : null;
  const runtimeProfile = mockUrl
    ? { id: "claude-mock", label: "Mock Claude", provider: "mock", model, credentialId: "mock" }
    : { id: "claude-subscription", label: "Claude", provider: "anthropic", model };
  const host = await startHost({
    dataDir: home,
    port: 0,
    version: "fastshell-eval",
    profiles: [{ ...runtimeProfile, runtime: "claude" }],
    credentials: new StaticCredentialReader(mockUrl ? { mock: "mock-key" } : {}),
    launcher: new RecordingTerminalLauncher(),
    claudeAccountsDir: join(home, "claude-accounts"),
    claudeConfigFile: join(home, "bench-claude.json"),
    claudeBaseEnv: environment({ DISABLE_AUTOUPDATER: "1" }),
    ...(mockUrl ? {
      localClaudeHome: join(home, "mock-claude"),
      claudeProviders: { mock: {
        baseUrl: mockUrl,
        models: [{ id: "mock-claude", label: "mock-claude", isDefault: true }],
        env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
      } },
    } : {}),
  });
  const telemetry = [];
  host.service.on("log", (line) => {
    const prefix = "fastshell ";
    if (line.startsWith(prefix)) telemetry.push(JSON.parse(line.slice(prefix.length)));
  });
  const api = async (method, path, body) => {
    const resp = await fetch(host.info.url + path, {
      method,
      headers: { authorization: "Bearer " + host.token, "content-type": "application/json" },
      signal: AbortSignal.timeout(15_000),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!resp.ok) throw new Error(method + " " + path + " HTTP " + resp.status + ": " + (await resp.text()).slice(0, 240));
    return resp.json();
  };
  try {
    const settings = await api("PUT", "/api/settings", { experimentalFeatures: fast ? ["fastshell"] : [] });
    assert.equal(settings.experimentalFeatures.includes("fastshell"), fast);
    return { host, api, telemetry, profileId: runtimeProfile.id };
  } catch (error) {
    await host.shutdown();
    throw error;
  }
}

async function createSession(bench, cwd, title, model) {
  const workspace = await bench.api("POST", "/api/workspaces", { path: cwd });
  const { session } = await bench.api("POST", "/api/tasks", {
    title, workspaceId: workspace.id,
    firstSession: { title, profileId: bench.profileId, options: { model, permission: "bypassPermissions" } },
  });
  return session;
}

async function waitForTurn(bench, id, timeoutMs = 180_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const items = await bench.api("GET", "/api/sessions/" + id + "/items");
    const turns = items.filter((item) => item.type === "turn");
    if (turns.length && turns.every((turn) => turn.endedAt && turn.state !== "running")) return items;
    await delay(350);
  }
  await bench.api("POST", "/api/sessions/" + id + "/interrupt").catch(() => {});
  throw new TrialTimeout("试验会话在限定时间内没有结束");
}

async function readModelEvidence(bench, id, model, rates) {
  const state = await bench.api("GET", "/api/state");
  const runtimeRef = state.sessions.find((session) => session.id === id)?.runtimeRef;
  let usage = claudeRequests(claudeHome, runtimeRef, rates);
  let modelCheck = checkModel(usage.modelIds, model, usage.responsesWithoutModel);
  for (let n = 0; modelCheck === "missing" && n < 5; n++) {
    await delay(150);
    usage = claudeRequests(claudeHome, runtimeRef, rates);
    modelCheck = checkModel(usage.modelIds, model, usage.responsesWithoutModel);
  }
  return { ...usage, modelCheck };
}

function plan(repeats) {
  const trials = [];
  for (let index = 0; index < repeats; index++) {
    const rotated = fixtures.slice(index % fixtures.length).concat(fixtures.slice(0, index % fixtures.length));
    for (const [position, fixture] of rotated.entries()) {
      const arms = ["A", "B", "C"];
      const offset = (index + position) % arms.length;
      for (const arm of arms.slice(offset).concat(arms.slice(0, offset))) trials.push({ trial: index + 1, fixture, arm });
    }
  }
  return trials;
}

function prompt(fixture, arm) {
  const a = "执行命令使用 Claude 原生 Bash 工具。";
  const instruction = {
    A: a,
    B: a + "互不依赖的命令放在同一条消息里并行调用。",
    C: "执行命令优先用 AMO 的 shell_run，互不依赖的命令用 shell_batch，遇到工具错误可用原生 Bash 继续。编辑文件可用文件编辑工具。",
  }[arm];
  return [
    "只在当前项目目录操作。用本地文件和命令完成任务，不访问互联网，不开子会话，不提交。",
    fixture.brief,
    instruction,
    "完成后只需输出一行 AMO_RESULT，后接空格和含所要求字段的单行 JSON。遇到错误也结束本轮，保留真实结果。",
  ].join("\n");
}

function backgroundReference(cwd) {
  return new Promise((res, rej) => {
    const env = environment();
    const child = spawn(process.execPath, ["service.mjs"], { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    child.once("error", rej);
    child.once("exit", (code) => { if (code) rej(new Error("service fixture exited " + code)); });
    child.stdout.once("data", () => {
      try {
        const received = {};
        const tools = [{ input: "node service.mjs &", name: "shell", status: "completed" }];
        for (const route of ["/health", "/counts", "/stop"]) {
          const detail = command(cwd, process.execPath, "probe.mjs", route);
          Object.assign(received, JSON.parse(detail));
          tools.push({ input: "node probe.mjs " + route, detail, name: "shell", status: "completed" });
        }
        res({ received, tools });
      } catch (error) {
        child.kill();
        rej(error);
      }
    });
  });
}

async function checkFixtures(root) {
  const snapshot = prepareSnapshot(resolve(studio, ".."), root);
  for (const fixture of fixtures) {
    const { cwd, expected, originalBytes } = createFixture(root, fixture, { portsModule, ...snapshot });
    const { received, tools } = await runReference(fixture, cwd, backgroundReference);
    const response = "AMO_RESULT " + JSON.stringify(received);
    assert(evaluate(fixture, cwd, expected, originalBytes, response, tools), fixture.id);
    assert(!evaluate(fixture, cwd, expected, originalBytes, "AMO_RESULT {}", tools), "reject wrong answers for " + fixture.id);
    assert(!evaluate(fixture, cwd, expected, originalBytes, response, []), "reject missing evidence for " + fixture.id);
    writeFileSync(join(cwd, "unexpected-change"), "should fail grading");
    assert(!evaluate(fixture, cwd, expected, originalBytes, response, tools), "reject unintended workspace changes for " + fixture.id);
    console.log(fixture.id + ": grader accepted reference and rejected incorrect/missing evidence");
  }
  const planned = plan(3);
  assert.equal(planned.length, 45);
  for (const fixture of fixtures) for (const arm of ["A", "B", "C"]) {
    assert.equal(planned.filter((trial) => trial.fixture === fixture && trial.arm === arm).length, 3);
  }
  console.log("5 fixture graders, 45 trial slots, commit " + snapshot.commit);
}

async function smoke(root) {
  const { startMockAnthropic } = await import("../../packages/testkit/dist/mock-anthropic.js");
  const mock = await startMockAnthropic();
  try {
    for (const fast of [false, true]) {
      const bench = await startBenchHost(root, fast, mock.baseUrl);
      try {
        const cwd = join(root, "smoke-" + (fast ? "fast" : "native"));
        mkdirSync(cwd);
        const session = await createSession(bench, cwd, "Fast command mock smoke", "mock-claude");
        const message = fast
          ? '[[mcp: shell_batch {"cmds":["printf fast-left","printf fast-right"]}]]'
          : "[[shell: printf native-ok]]";
        await bench.api("POST", "/api/sessions/" + session.id + "/messages", { text: message });
        const items = await waitForTurn(bench, session.id, 45_000);
        const offers = mock.requests.find((req) => req.lastUserText === message && req.tools.length)?.tools;
        assert(offers, "the loopback mock must receive the test user message");
        assert.equal(offers.includes("mcp__amo__shell_run"), fast);
        assert.equal(offers.includes("mcp__amo__shell_batch"), fast);
        const metrics = summarizeItems(items, bench.telemetry.filter((row) => row.sessionId === session.id), fast ? "C" : "A");
        assert.equal(metrics.turnState, "completed");
        assert.equal(metrics.fastCalls, fast ? 1 : 0);
        assert.equal(metrics.telemetry.length, fast ? 2 : 0);
        if (fast) {
          const tool = items.find((item) => item.name === "mcp__amo__shell_batch");
          assert.match(tool.detail, /fast-left/);
          assert.match(tool.detail, /fast-right/);
          assert(metrics.telemetry.every((item) => item.exitCode === 0 && item.timedOut === false));
        } else {
          const tool = items.find((item) => item.type === "tool" && item.name === "shell");
          assert.equal(tool?.status, "completed");
          assert.match(tool.detail, /native-ok/);
        }
        console.log(JSON.stringify({ mode: fast ? "C" : "A", mock: true, ...metrics }));
      } finally {
        await bench.host.shutdown();
      }
    }
  } finally {
    await mock.close();
  }
}

async function runBenchmark() {
  const repeats = Number(args.repeats);
  const model = args.model;
  if (!Number.isSafeInteger(repeats) || repeats < 3) throw new Error("--repeats must be an integer of at least 3");
  if (!/^claude-[a-z0-9-]+$/.test(model ?? "")) throw new Error("--model needs an exact Claude model ID, not an alias such as sonnet");
  if (!args.rates) throw new Error("--rates needs the public API prices JSON path");
  const rates = JSON.parse(readFileSync(resolve(args.rates), "utf8"));
  if (!Object.hasOwn(rates, model)) throw new Error("--rates has no price for " + model);
  if (["input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"].some((field) => !Number.isFinite(rates[model]?.[field]) || rates[model][field] < 0)) {
    throw new Error("--rates entries must be nonnegative USD prices per million tokens");
  }
  const trials = plan(repeats);
  const windows = await quota(false);
  const applicable = windows.filter((window) => !window.model || model.toLowerCase().includes(window.model.toLowerCase()));
  if (!applicable.some((window) => Number.isFinite(window.usedPercent))) throw new Error("Could not confirm a current Claude quota window");
  const full = applicable.find((window) => window.usedPercent >= 100);
  if (full) throw new Error("Claude " + full.label + " is at 100%; reset " + full.resetsAt);
  const { readBudget } = await import("../../packages/testkit/dist/budget.js");
  const budget = readBudget().providers.claude;
  if (budget.limit - budget.used < trials.length) throw new Error("Claude budget.json has fewer than " + trials.length + " turns");
  const { countTurn } = await import("../lib.mjs");
  const root = newSandbox();
  const runId = new Date().toISOString().replace(/[:.]/g, "-") + "-" + model;
  const output = join(artifactRoot, runId);
  mkdirSync(output, { recursive: true });
  const snapshot = prepareSnapshot(resolve(studio, ".."), root);
  const results = [];
  const manifest = { commit: snapshot.commit, model, rates, planned: trials.length, repeats, startedAt: new Date().toISOString() };
  const save = () => {
    const summary = summarizeTrials(results);
    writeFileSync(join(output, "trials.json"), JSON.stringify({ ...manifest, results }, null, 2) + "\n");
    writeFileSync(join(output, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
    writeFileSync(join(output, "summary.md"), formatSummary(summary, manifest, results.length));
  };
  save();
  const native = await startBenchHost(root, false);
  let fast;
  try {
    fast = await startBenchHost(root, true);
    for (const { fixture, arm, trial } of trials) {
      const bench = arm === "C" ? fast : native;
      const { cwd, expected, originalBytes } = createFixture(root, fixture, { portsModule, ...snapshot }, fixture.id + "-" + arm + "-" + trial);
      const title = [fixture.id, arm, trial].join("/");
      const s = await createSession(bench, cwd, fixture.id, model);
      countTurn("fastshell eval " + runId + " " + title, "claude");
      const record = { fixture: fixture.id, arm, trial, sessionId: s.id, modelCheck: "unchecked", correct: false };
      results.push(record);
      const captured = (items) => summarizeItems(items, bench.telemetry.filter((row) => row.sessionId === s.id), arm);
      try {
        await bench.api("POST", "/api/sessions/" + s.id + "/messages", { text: prompt(fixture, arm) });
        const items = await waitForTurn(bench, s.id);
        Object.assign(record, captured(items));
        const response = items.filter((item) => item.type === "agent").map((item) => item.markdown).join("\n");
        record.quotaBlocked = items.some((item) => /hit your (?:weekly|session|usage) limit|rate limit exceeded/i.test(item.markdown ?? item.message ?? ""));
        Object.assign(record, await readModelEvidence(bench, s.id, model, rates));
        if (record.quotaBlocked) throw new Error("Claude rate-limited; partial trials are saved");
        if (record.modelCheck === "missing") throw new Error("Could not confirm Claude's actual model; partial trials are saved");
        if (record.modelCheck === "mismatch") throw new Error("Claude selected a different model; partial trials are saved");
        record.correct = record.turnState === "completed" && evaluate(fixture, cwd, expected, originalBytes, response, items.filter((item) => item.type === "tool"));
        console.log(title + " " + (record.correct ? "pass" : "fail") + " " + (record.totalMs ?? "unknown") + "ms");
      } catch (error) {
        record.driverError = String(error.message);
        if (!Object.hasOwn(record, "turnState")) {
          const items = await bench.api("GET", "/api/sessions/" + s.id + "/items").catch(() => []);
          Object.assign(record, captured(items));
        }
        if (!(error instanceof TrialTimeout)) throw error;
      } finally {
        if (fixture.id === "background" && existsSync(join(cwd, "service-port.txt"))) {
          try { command(cwd, process.execPath, "probe.mjs", "/stop"); } catch { /* service had already stopped */ }
        }
        await bench.api("POST", "/api/sessions/" + s.id + "/archive").catch(() => {});
        save();
      }
    }
  } finally {
    await Promise.allSettled([native.host.shutdown(), fast?.host.shutdown()]);
    console.log("Results: " + output);
  }
}
