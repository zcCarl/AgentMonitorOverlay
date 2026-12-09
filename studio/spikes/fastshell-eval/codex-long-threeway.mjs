import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { constants, homedir, setPriority, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startHost } from "../../packages/host/dist/host-process.js";
import { StaticCredentialReader } from "../../packages/host/dist/runtime/credentials.js";
import { countTurn } from "../lib.mjs";
import { chapters, makeProject, makeSnapshot, model, taskText, validateReport } from "./long-audit.mjs";

const tools = {
  native: { name: "shell", instruction: "执行工具为 Codex 自带的原生命令工具。每组用一次并行工具编排发出三次原生命令调用。" },
  amo: { name: "amo.shell_batch", instruction: "执行工具为 AMO 快速命令。每组调用一次 amo 的 shell_batch，把原样三条命令放入 cmds。" },
  fastsh: { name: "fastsh.run_batch", instruction: "执行工具为原版 fastsh。每组调用一次 fastsh 的 run_batch，把原样三条命令放入 cmds，并指定当前项目 cwd。" },
};
const modes = Object.keys(tools);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const releaseSha = "fa9edce7f6946e05301cb5daba04a4f16d31af7731a56f40cb0cf60e3a2b52ac";
const studio = fileURLToPath(new URL("../../", import.meta.url));
const dryRun = process.argv[2] === "--check";
const fastsh = dryRun ? null : resolve(process.argv[2] ?? "");
if (fastsh) assert.equal(sha256(readFileSync(fastsh)), releaseSha, "expected upstream fastsh v1.4.0 Windows x64 release");
const sourceAuth = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "auth.json");
if (!dryRun) assert.ok(existsSync(sourceAuth), "Codex account file was not found");
if (process.platform === "win32") setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
const sandbox = join(tmpdir(), "amo-studio-sandbox");
mkdirSync(sandbox, { recursive: true });
const root = mkdtempSync(join(sandbox, "fastshell-threeway-"));
const snapshot = makeSnapshot(join(studio, ".."), root, process.argv[3]);
const task = chapters.map((groups, index) => ({ groups, text: taskText(index), sha256: sha256(taskText(index)) }));
const projects = Object.fromEntries(modes.map((id) => [id, makeProject(root, snapshot.snapshot, id)]));
assert.equal(new Set(Object.values(projects).map(({ tree }) => tree)).size, 1, "workspace trees must be identical");
assert.ok(task.every(({ groups }) => groups.length === 14 && new Set(groups.flatMap(({ commands }) => commands)).size === 42));
const report = {
  fixture: "fixed-host-audit", model, effort: "high", commit: snapshot.commit, fastshSha256: releaseSha,
  tree: projects.native.tree, expected: projects.native.expected, task,
  arms: Object.fromEntries(modes.map((id) => [id, { chapters: [] }])),
};

if (dryRun) {
  console.log(JSON.stringify({ commit: report.commit, tree: report.tree, modules: Object.keys(report.expected).length, commands: 126, taskHashes: task.map(({ sha256 }) => sha256) }));
  rmSync(root, { recursive: true, force: true });
} else {
  const output = join(studio, "out", "fastshell-eval");
  mkdirSync(output, { recursive: true });
  const file = join(output, "codex-threeway-" + new Date().toISOString().replaceAll(/[:.]/g, "-") + ".json");
  const save = () => writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
  const prepared = await Promise.allSettled(modes.map((id) => prepareArm(id, projects[id])));
  const ready = prepared.flatMap((row) => row.status === "fulfilled" ? [row.value] : []);
  try {
    if (ready.length !== modes.length) throw new Error(prepared.filter((row) => row.status === "rejected").map((row) => row.reason.message).join("; "));
    save();
    console.log("saved " + file);
    const outcomes = await Promise.allSettled(ready.map((bench) => run(bench, save)));
    for (const [index, outcome] of outcomes.entries()) {
      if (outcome.status === "rejected") report.arms[ready[index].id].failure = outcome.reason.message;
    }
    save();
    if (outcomes.some((outcome) => outcome.status === "rejected")) process.exitCode = 1;
  } finally {
    await Promise.allSettled(ready.map((bench) => cleanup(bench.host, bench.auth)));
  }
}

async function prepareArm(id, project) {
  const armDir = join(root, id);
  const codexHome = join(armDir, "codex");
  mkdirSync(codexHome, { recursive: true });
  const auth = join(codexHome, "auth.json");
  const profile = { id: "codex-default", label: "GPT", runtime: "codex", provider: null, model: null };
  let host;
  try {
    copyFileSync(sourceAuth, auth);
    const config = ['cli_auth_credentials_store = "file"', "[features]", "plugins = false"];
    if (id === "fastsh") {
      const path = (value) => JSON.stringify(value.replaceAll("\\", "/"));
      const fastshHome = join(armDir, "fastsh-local");
      mkdirSync(fastshHome);
      config.push("[mcp_servers.fastsh]", "command = " + path(fastsh), 'args = ["mcp", "--root", ' + path(project.cwd) + "]", "required = true",
        "[mcp_servers.fastsh.env]", 'FASTSH_NO_METRICS = "1"', "LOCALAPPDATA = " + path(fastshHome));
    }
    writeFileSync(join(codexHome, "config.toml"), config.join("\n") + "\n", "utf8");
    host = await startHost({
      dataDir: join(armDir, "host"), port: 0, profiles: [profile], credentials: new StaticCredentialReader({}),
      codexEnv: { CODEX_HOME: codexHome }, claudeAccountsDir: join(armDir, "claude-accounts"), claudeConfigFile: join(armDir, "claude.json"),
    });
    const api = (method, path, body) => request(host, method, path, body);
    const telemetry = [];
    host.service.on("log", (line) => {
      if (line.startsWith("fastshell ")) telemetry.push(JSON.parse(line.slice("fastshell ".length)));
    });
    await api("PUT", "/api/settings", { experimentalFeatures: id === "amo" ? ["fastshell"] : [] });
    const workspace = await api("POST", "/api/workspaces", { path: project.cwd });
    const { session } = await api("POST", "/api/tasks", {
      title: "AMO Host 维护审计", workspaceId: workspace.id,
      firstSession: { profileId: profile.id, options: { model, effort: "high", permission: "full-auto" } },
    });
    return { id, project, host, auth, api, session, codexHome, telemetry };
  } catch (error) {
    await cleanup(host, auth);
    throw new Error(`${id}: ${error.message}`, { cause: error });
  }
}

async function cleanup(host, auth) {
  try { await host?.shutdown(); }
  finally { rmSync(auth, { force: true, maxRetries: 5, retryDelay: 50 }); }
}

async function request(host, method, path, body) {
  const response = await fetch(host.info.url + path, {
    method, signal: AbortSignal.timeout(25_000), headers: { authorization: "Bearer " + host.token, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.ok(response.ok, `${method} ${path} returned ${response.status}`);
  return response.json();
}

async function run(bench, save) {
  const { id, session, api, project, telemetry } = bench;
  const arm = report.arms[id];
  arm.sessionId = session.id;
  const base = "/api/sessions/" + session.id;
  const start = performance.now();
  try {
    for (const [i, phase] of task.entries()) {
      const previous = new Set((await api("GET", base + "/items")).map(({ id }) => id));
      const text = tools[id].instruction + "\n\n" + phase.text;
      const row = { chapter: i + 1, taskSha256: sha256(text.slice(tools[id].instruction.length + 2)) };
      arm.chapters.push(row);
      const begin = performance.now();
      countTurn(`FastShell fixed three-way ${id} chapter ${i + 1}`, "gpt");
      console.log(`${id} chapter ${i + 1} started`);
      await api("POST", base + "/messages", { text });
      const fresh = await waitForTurn(bench, base, previous, begin, i + 1);
      const turn = fresh.findLast((item) => item.type === "turn");
      const actions = fresh.filter((item) => item.type === "tool");
      const answer = fresh.filter((item) => item.type === "agent").map((item) => item.markdown).join("\n");
      const timed = actions.filter(({ durationMs }) => Number.isFinite(durationMs));
      Object.assign(row, {
        elapsedMs: Math.round(performance.now() - begin), state: turn.state, usage: turn.usage ?? null,
        score: validateReport(project, i, answer), execution: checkExecution(id, actions, phase.groups),
        toolCalls: actions.length, timedToolCalls: timed.length, toolMs: timed.reduce((sum, item) => sum + item.durationMs, 0),
        tools: actions.map(({ name, input, detail, status, exitCode, durationMs, cwd }) => ({ name, input, detail, status, exitCode, durationMs, cwd })),
        amoCommands: telemetry.splice(0), answer, runtime: codexEvidence(bench.codexHome, session.runtimeRef),
      });
      save();
      console.log(JSON.stringify({ id, chapter: row.chapter, elapsedMs: row.elapsedMs, score: row.score, execution: row.execution, state: row.state }));
      if (turn.state !== "completed") {
        const notices = fresh.filter(({ type }) => type === "notice").map(({ message }) => message ?? "").join(" ");
        throw new Error((turn.error ?? (notices || `Turn ${turn.state}`)).slice(0, 500));
      }
    }
  } finally {
    arm.totalElapsedMs = Math.round(performance.now() - start);
    await api("POST", base + "/archive").catch(() => undefined);
    save();
  }
}

async function waitForTurn(bench, base, previous, begin, chapter) {
  let next = 30_000;
  while (performance.now() - begin < 750_000) {
    const items = (await bench.api("GET", base + "/items")).filter(({ id }) => !previous.has(id));
    const turn = items.findLast((item) => item.type === "turn");
    if (turn?.endedAt && turn.state !== "running") return items;
    const elapsed = performance.now() - begin;
    if (elapsed >= next) {
      console.log(`${bench.id} chapter ${chapter}: ${Math.floor(elapsed / 1000)}s, ${items.filter((item) => item.type === "tool" && item.status === "completed").length} finished tool cards`);
      next += 30_000;
    }
    await delay(750);
  }
  await bench.api("POST", base + "/interrupt").catch(() => undefined);
  throw new Error("chapter exceeded 750 seconds");
}

function checkExecution(id, items, groups) {
  const expected = groups.flatMap(({ commands }) => commands);
  const observedBatches = [];
  const unexpectedTools = [];
  for (const { name, input } of items) {
    if (name !== tools[id].name) { unexpectedTools.push(name); continue; }
    if (id === "native") { observedBatches.push([input?.trim() ?? ""]); continue; }
    try { observedBatches.push(JSON.parse(input).cmds.map((cmd) => cmd.trim())); }
    catch { observedBatches.push(["unparseable tool input"]); }
  }
  const observed = observedBatches.flat();
  const missing = expected.filter((cmd) => !observed.includes(cmd));
  const unexpected = observed.filter((cmd) => !expected.includes(cmd));
  const duplicates = [...new Set(observed.filter((cmd, index) => observed.indexOf(cmd) < index))];
  const actualOrder = id === "native"
    ? Array.from({ length: Math.ceil(observed.length / 3) }, (_, n) => observed.slice(n * 3, n * 3 + 3)) : observedBatches;
  const batchOrder = actualOrder.length === groups.length && groups.every(({ commands }, i) =>
    commands.toSorted().join("\n") === actualOrder[i].toSorted().join("\n"));
  return { expectedCommands: expected.length, observedCommands: observed.length, batchOrder, missing, unexpected, duplicates, unexpectedTools, failedTools: items.filter(({ status }) => status === "failed").length };
}

function codexEvidence(home, ref) {
  const empty = { models: [], modelResponses: null, discoveryCalls: null };
  if (!ref) return empty;
  const dirs = [join(home, "sessions"), join(home, "archived_sessions")].filter(existsSync);
  const file = dirs.flatMap((dir) => readdirSync(dir, { recursive: true }).filter((path) => path.endsWith(ref + ".jsonl")).map((path) => join(dir, path)))[0];
  if (!file) return empty;
  const models = new Set();
  const totals = new Set();
  let discoveryCalls = 0;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row.type === "turn_context" && row.payload?.model) models.add(row.payload.model);
    const total = row.type === "event_msg" && row.payload?.type === "token_count" ? row.payload.info?.total_token_usage?.total_tokens : null;
    if (Number.isFinite(total) && total > 0) totals.add(total);
    if (row.type === "response_item" && row.payload?.type === "custom_tool_call" && /\bALL_TOOLS\b/.test(row.payload.input ?? "")) discoveryCalls++;
  }
  return { models: [...models], modelResponses: totals.size || null, discoveryCalls };
}
