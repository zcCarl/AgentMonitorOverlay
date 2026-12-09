import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { constants, setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { mockCodexProvider, startMockModel } from "../../packages/testkit/dist/index.js";
import { startHost } from "../../packages/host/dist/host-process.js";
import { StaticCredentialReader } from "../../packages/host/dist/runtime/credentials.js";
import { findBash } from "../../packages/host/dist/features/fastshell/environment.js";

// Real Codex app-server and AMO Host, with scripted local Responses replies instead of a paid model.
if (process.platform === "win32") setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
const sandbox = join(tmpdir(), "amo-studio-sandbox");
mkdirSync(sandbox, { recursive: true });
const root = mkdtempSync(join(sandbox, "fastshell-codex-"));
const bash = findBash(process.env);
assert.ok(bash, "Git Bash is required");
const mock = await startMockModel();
assert.match(mock.baseUrl, /^http:\/\/127\.0\.0\.1:479\d{2}\/v1$/);
const profile = { id: "codex-mock", label: "Codex local mock", runtime: "codex", provider: "amo-mock", model: "mock-model", credentialId: "mock" };
const started = [];
const rows = [];
const short = (label) => "AMO_SHORT_" + label;

try {
  for (const fast of [false, true]) {
    const bench = await createHost(fast);
    const arm = fast ? "fast" : "native";
    for (let trial = 0; trial <= 5; trial++) {
      const marker = short(trial);
      const text = fast ? mcp("shell_run", { cmd: "printf " + marker }) : "[[shell: Write-Output " + marker + "]]";
      rows.push(await turn(bench, arm, trial === 0 ? "warmup" : "short", trial, text, [marker]));
    }
    for (let trial = 1; trial <= 3; trial++) {
      const marker = "AMO_BG_" + trial;
      const script = "export PATH=/usr/bin:$PATH; (sleep 2; printf alive > " + marker + ".flag) & printf " + marker;
      const native = "& '" + bash.replaceAll("'", "''").replaceAll("\\", "/") + "' --noprofile --norc -c '" + script + "'";
      const text = fast ? mcp("shell_run", { cmd: script }) : "[[shell: " + native + "]]";
      rows.push(await turn(bench, arm, "background", trial, text, [marker]));
    }
    const flags = rows.filter((row) => row.arm === arm && row.kind === "background");
    const flagPath = (row) => join(bench.cwd, "AMO_BG_" + row.trial + ".flag");
    const deadline = Date.now() + 3200;
    while (flags.some((row) => !existsSync(flagPath(row))) && Date.now() < deadline) await delay(50);
    for (const row of flags) row.backgroundSurvived = existsSync(flagPath(row)) && readFileSync(flagPath(row), "utf8") === "alive";
    if (fast) assert.ok(flags.every((row) => row.backgroundSurvived), "quick shell did not leave background jobs running");
    if (fast) {
      const markers = ["AMO_BATCH_LEFT", "AMO_BATCH_RIGHT"];
      const text = mcp("shell_batch", { cmds: markers.map((marker) => "printf " + marker) });
      rows.push(await turn(bench, arm, "batch", 1, text, markers));
    }
    await bench.api("POST", "/api/sessions/" + bench.session.id + "/archive");
  }
  const report = { model: "scripted local Responses", rows };
  const output = new URL("../../out/fastshell-eval/", import.meta.url);
  mkdirSync(output, { recursive: true });
  const file = new URL("codex-cli-" + new Date().toISOString().replaceAll(/[:.]/g, "-") + ".json", output);
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
  console.log("saved", file.pathname);
} finally {
  await Promise.allSettled(started.map((host) => host.shutdown()));
  await mock.close();
}

function mcp(tool, args) {
  return "[[mcp: " + tool + " " + JSON.stringify(args) + "]]";
}

async function createHost(fast) {
  const arm = fast ? "fast" : "native";
  const codexHome = join(root, arm + "-codex");
  const cwd = join(root, arm + "-project");
  mkdirSync(codexHome);
  mkdirSync(cwd);
  writeFileSync(join(codexHome, "config.toml"), "[features]\nplugins = false\n", "utf8");
  const host = await startHost({
    dataDir: join(root, arm + "-host"), port: 0,
    profiles: [profile], providers: { "amo-mock": mockCodexProvider(mock.baseUrl) },
    credentials: new StaticCredentialReader({ mock: "mock-key" }),
    codexEnv: { CODEX_HOME: codexHome },
    claudeAccountsDir: join(root, arm + "-claude-accounts"),
    claudeConfigFile: join(root, arm + "-claude.json"),
  });
  started.push(host);
  const telemetry = [];
  host.service.on("log", (line) => {
    const prefix = "fastshell ";
    if (line.startsWith(prefix)) telemetry.push(JSON.parse(line.slice(prefix.length)));
  });
  async function api(method, path, body) {
    const response = await fetch(host.info.url + path, {
      method, signal: AbortSignal.timeout(20_000),
      headers: { authorization: "Bearer " + host.token, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.ok(response.ok, method + " " + path + " returned " + response.status);
    return response.json();
  }
  await api("PUT", "/api/settings", { experimentalFeatures: fast ? ["fastshell"] : [] });
  const workspace = await api("POST", "/api/workspaces", { path: cwd });
  const { session } = await api("POST", "/api/tasks", {
    title: "Codex fastshell " + arm,
    workspaceId: workspace.id,
    firstSession: { profileId: profile.id, options: { permission: "full-auto" } },
  });
  return { api, cwd, telemetry, session };
}

async function turn(bench, arm, kind, trial, text, markers) {
  const id = bench.session.id;
  const path = "/api/sessions/" + id;
  const previous = (await bench.api("GET", path + "/items")).length;
  const before = mock.requests.length;
  const commandStart = performance.now();
  await bench.api("POST", path + "/messages", { text });
  let latest;
  let fresh = [];
  do {
    fresh = (await bench.api("GET", path + "/items")).slice(previous);
    latest = fresh.find((item) => item.type === "turn");
    if (latest?.endedAt) break;
    await delay(50);
  } while (performance.now() - commandStart < 25_000);
  assert.equal(latest?.state, "completed", JSON.stringify(fresh.map((item) => [item.type, item.name, item.status, item.message, item.markdown?.slice(0, 180)])));
  const requests = mock.requests.slice(before);
  const visible = requests[0]?.tools.filter((name) => /(?:\.|__)shell_(?:run|batch)$/.test(name)) ?? [];
  assert.equal(visible.length, arm === "fast" ? 2 : 0, `AMO tool visibility: ${JSON.stringify(requests[0]?.tools)}`);
  const tools = fresh.filter((item) => item.type === "tool");
  const tool = tools.find((item) => arm === "fast" ? /\.shell_(?:run|batch)$/.test(item.name) : item.name === "shell");
  assert.ok(tool, "target tool did not run: " + tools.map((item) => item.name).join(", "));
  assert.equal(tool.status, "completed", tool.detail);
  const result = requests.findLast((request) => request.lastTool)?.lastTool?.output ?? tool.detail ?? "";
  for (const marker of markers) assert.ok(result.includes(marker), "missing expected output " + marker);
  const recent = bench.telemetry.splice(0);
  if (arm === "fast") {
    assert.equal(recent.length, markers.length);
    assert.ok(recent.every((row) => row.sessionId === id && row.exitCode === 0 && !row.timedOut));
  }
  return {
    arm, kind, trial, tool: tool.name, modelRequests: requests.length,
    toolMs: tool.durationMs ?? null, observedTurnMs: Math.round(performance.now() - commandStart),
    nativePending: /process running|session ID/i.test(result),
    executionMs: recent.map((row) => row.executionMs), elapsedMs: recent.map((row) => row.durationMs),
  };
}
