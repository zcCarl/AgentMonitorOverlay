import { strict as assert } from "node:assert";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { constants, homedir, setPriority, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startHost } from "../../packages/host/dist/host-process.js";
import { StaticCredentialReader } from "../../packages/host/dist/runtime/credentials.js";
import { countTurn } from "../lib.mjs";
import { createFixture, evaluate, fixtures, prepareSnapshot } from "./fixtures.mjs";

const fixture = fixtures.find(({ id }) => id === (process.argv[2] ?? "inventory"));
assert.ok(fixture, "unknown fixture");
const model = process.argv[3] ?? "gpt-6.2-sol";
const repeats = Number(process.argv[4] ?? "1");
const first = Number(process.argv[5] ?? "0");
assert.ok(Number.isInteger(repeats) && repeats >= 1 && Number.isInteger(first) && first >= 0, "invalid trial range");
const upstream = process.argv[6] ? resolve(process.argv[6]) : null;
const upstreamSha256 = upstream ? createHash("sha256").update(readFileSync(upstream)).digest("hex") : null;
const arms = upstream ? ["D"] : ["A", "B", "C"];
const plan = Array.from({ length: repeats }, (_, i) => {
  const repeat = first + i;
  return arms.map((_, j) => ({ arm: arms[(j + repeat) % arms.length], repeat: repeat + 1 }));
}).flat();
const studio = fileURLToPath(new URL("../../", import.meta.url));
const sourceAuth = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "auth.json");
assert.ok(existsSync(sourceAuth), "Codex account file was not found");
if (process.platform === "win32") setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
const sandboxRoot = join(tmpdir(), "amo-studio-sandbox");
mkdirSync(sandboxRoot, { recursive: true });
const root = mkdtempSync(join(sandboxRoot, "fastshell-codex-live-"));
const codexHome = join(root, "codex");
const projects = join(root, "projects");
mkdirSync(codexHome);
mkdirSync(projects);
const auth = join(codexHome, "auth.json");
const profile = { id: "codex-default", label: "GPT", runtime: "codex", provider: null, model: null };
const rows = [];
let host;

try {
  copyFileSync(sourceAuth, auth);
  writeFileSync(join(codexHome, "config.toml"), codexConfig(), "utf8");
  const snapshot = prepareSnapshot(join(studio, ".."), root);
  const opts = { ...snapshot, portsModule: join(studio, "packages", "testkit", "dist", "ports.js") };
  const output = new URL("../../out/fastshell-eval/", import.meta.url);
  mkdirSync(output, { recursive: true });
  const file = new URL("codex-live-" + new Date().toISOString().replaceAll(/[:.]/g, "-") + ".json", output);
  const save = () => writeFileSync(file, JSON.stringify({ model, fixture: fixture.id, commit: snapshot.commit, upstreamSha256, rows }, null, 2) + "\n");
  host = await startHost({
    dataDir: join(root, "host"), port: 0, profiles: [profile], credentials: new StaticCredentialReader({}),
    codexEnv: { CODEX_HOME: codexHome }, claudeAccountsDir: join(root, "claude-accounts"), claudeConfigFile: join(root, "claude.json"),
  });
  const telemetry = [];
  host.service.on("log", (line) => {
    if (line.startsWith("fastshell ")) telemetry.push(JSON.parse(line.slice("fastshell ".length)));
  });
  for (const { arm, repeat } of plan) {
    await api("PUT", "/api/settings", { experimentalFeatures: arm === "C" ? ["fastshell"] : [] });
    const { cwd, expected, originalBytes } = createFixture(projects, fixture, opts, fixture.id + "-" + arm);
    const project = await api("POST", "/api/workspaces", { path: cwd });
    const { session } = await api("POST", "/api/tasks", {
      title: "Codex 实测 " + arm, workspaceId: project.id,
      firstSession: { profileId: profile.id, options: { model, effort: "low", permission: "full-auto" } },
    });
    const base = "/api/sessions/" + session.id;
    const row = { arm, repeat, sessionId: session.id, correct: false };
    rows.push(row);
    console.log(arm + " started, repeat " + repeat);
    const begin = performance.now();
    try {
      countTurn("FastShell live Codex " + fixture.id + " " + arm + " #" + repeat, "gpt");
      await api("POST", base + "/messages", { text: prompt(arm) });
      const items = await waitForTurn(base, begin);
      const turn = items.findLast((item) => item.type === "turn");
      const tools = items.filter((item) => item.type === "tool");
      const answer = items.filter((item) => item.type === "agent").map((item) => item.markdown).join("\n");
      const timings = tools.flatMap((tool) => Number.isFinite(tool.durationMs) ? [tool.durationMs] : []);
      Object.assign(row, {
        state: turn.state, elapsedMs: Math.round(performance.now() - begin), usage: turn.usage ?? null,
        ...codexEvidence(session.runtimeRef), answer, expected,
        toolMs: timings.length ? timings.reduce((sum, ms) => sum + ms, 0) : null,
        toolNames: tools.map((tool) => tool.name), toolErrors: tools.filter((tool) => tool.status === "failed").length,
        commandInputs: tools.filter((tool) => tool.name === "shell" || tool.name.startsWith("amo.shell_") || tool.name.startsWith("fastsh."))
          .map((tool) => ({ name: tool.name, input: tool.input ?? "", ...(tool.name.startsWith("fastsh.") ? { detail: tool.detail ?? "" } : {}) })),
        fastCommands: telemetry.filter((command) => command.sessionId === session.id),
        correct: turn.state === "completed" && evaluate(fixture, cwd, expected, originalBytes, answer, tools),
      });
      if (turn.state !== "completed") {
        row.failure = [turn.error, ...items.filter((item) => item.type === "notice").map((item) => item.message)]
          .filter(Boolean).find((message) => /usage limit|rate.limit|credit|limit reached/i.test(message)) ?? ("turn state " + turn.state);
        throw new Error(row.failure.slice(0, 240));
      }
      console.log(JSON.stringify(row));
    } catch (error) {
      row.failure ??= String(error.message).slice(0, 300);
      console.log(JSON.stringify(row));
      throw error;
    } finally {
      await api("POST", base + "/archive").catch(() => undefined);
      save();
    }
  }
  console.log("saved", file.pathname);
} finally {
  try {
    await host?.shutdown();
  } finally {
    rmSync(auth, { force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function prompt(arm) {
  const mode = {
    A: "执行命令用 Codex 自带的原生命令工具。",
    B: "执行命令用 Codex 自带的原生命令工具。互不依赖的命令放在同一条消息里并行调用。",
    C: "执行命令优先用 AMO 的 shell_run，互不依赖的命令用 shell_batch，遇到工具错误可以回退到原生命令。",
    D: "执行命令优先用 fastsh 的 run，互不依赖的命令用 run_batch 并指定当前项目 cwd，遇到工具错误可以回退到原生命令。",
  }[arm];
  return [
    "只在当前项目目录操作。请在这一轮完成，不访问互联网，不开子会话，不提交。",
    fixture.brief,
    mode,
    "最终只输出一行 AMO_RESULT，后接空格和含所要求字段的单行 JSON。",
  ].join("\n");
}

function codexConfig() {
  const base = ['cli_auth_credentials_store = "file"', "[features]", "plugins = false"];
  if (upstream) {
    const path = (value) => JSON.stringify(value.replaceAll("\\", "/"));
    const fastshHome = join(root, "fastsh-local");
    mkdirSync(fastshHome);
    base.push(
      "[mcp_servers.fastsh]",
      "command = " + path(upstream),
      'args = ["mcp", "--root", ' + path(projects) + "]",
      "required = true",
      "[mcp_servers.fastsh.env]",
      'FASTSH_NO_METRICS = "1"',
      "LOCALAPPDATA = " + path(fastshHome),
    );
  }
  return base.join("\n") + "\n";
}

async function api(method, path, body) {
  const response = await fetch(host.info.url + path, {
    method, signal: AbortSignal.timeout(25_000),
    headers: { authorization: "Bearer " + host.token, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.ok(response.ok, method + " " + path + " returned " + response.status);
  return response.json();
}

async function waitForTurn(base, begin) {
  while (performance.now() - begin < 150_000) {
    const items = await api("GET", base + "/items");
    const turn = items.findLast((item) => item.type === "turn");
    if (turn?.endedAt && turn.state !== "running") return items;
    await delay(100);
  }
  await api("POST", base + "/interrupt").catch(() => undefined);
  throw new Error("Codex 实测本轮超过 150 秒");
}

function codexEvidence(ref) {
  const sessions = join(codexHome, "sessions");
  const empty = { actualModels: [], modelResponses: null, toolDiscoveryCalls: null };
  if (!ref || !existsSync(sessions)) return empty;
  const file = readdirSync(sessions, { recursive: true }).find((path) => path.endsWith(ref + ".jsonl"));
  if (!file) return empty;
  const models = new Set();
  const responseTotals = new Set();
  let toolDiscoveryCalls = 0;
  for (const line of readFileSync(join(sessions, file), "utf8").split("\n")) {
    try {
      const record = JSON.parse(line);
      if (record.type === "turn_context" && record.payload?.model) models.add(record.payload.model);
      const total = record.type === "event_msg" && record.payload?.type === "token_count"
        ? record.payload.info?.total_token_usage?.total_tokens : null;
      if (Number.isFinite(total) && total > 0) responseTotals.add(total);
      if (record.type === "response_item" && record.payload?.type === "custom_tool_call" && /\bALL_TOOLS\b/.test(record.payload.input ?? "")) toolDiscoveryCalls++;
    } catch { /* A line may still be written. */ }
  }
  return { actualModels: [...models], modelResponses: responseTotals.size || null, toolDiscoveryCalls };
}
