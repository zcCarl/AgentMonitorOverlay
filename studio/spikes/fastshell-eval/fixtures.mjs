import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { deepStrictEqual } from "node:assert";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

const paths = ["studio/packages/host/src/mcp", "studio/packages/host/src/runtime/claude"];
const inventoryCommands = [
  /\bgit(?:\s+(?:-c\s+[^\s]+|--no-pager))*\s+ls-files\b/,
  /\bgit(?:\s+(?:-c\s+[^\s]+|--no-pager))*\s+grep\b/,
  /\brg\b/,
];

export function command(cwd, file, ...args) {
  return execFileSync(file, args, { cwd, encoding: "utf8", timeout: 20_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function write(cwd, file, data) {
  writeFileSync(join(cwd, file), data, "utf8");
}

function git(cwd, ...args) {
  return command(cwd, "git", ...args);
}

export function prepareSnapshot(repo, root) {
  const commit = git(repo, "rev-parse", "HEAD");
  const archive = join(root, "inventory.tar");
  const snapshot = join(root, "inventory-snapshot");
  mkdirSync(snapshot);
  git(repo, "archive", "--format=tar", "-o", archive, commit, "--", ...paths);
  command(snapshot, "tar", "-xf", archive);
  return { snapshot, commit };
}

function makeInventory(cwd, snapshot) {
  cpSync(join(snapshot, "studio"), join(cwd, "studio"), { recursive: true });
  git(cwd, "init", "-q");
  git(cwd, "add", "--", "studio");
  const tracked = git(cwd, "ls-files", "--", ...paths).split("\n");
  const definitions = tracked.filter((file) => /^export function createAmoMcpServer\b/m.test(readFileSync(join(cwd, file), "utf8")));
  const hasCliImport = tracked.filter((file) => file.startsWith(paths[1]) && readFileSync(join(cwd, file), "utf8").includes("@anthropic-ai/claude-agent-sdk"));
  return { mcpFiles: tracked.filter((file) => file.startsWith(paths[0])).length, definitions, claudeSdkFiles: hasCliImport.length };
}

function makeLogs(cwd) {
  mkdirSync(join(cwd, "logs"));
  const services = ["catalog", "orders", "auth", "search"];
  const timeouts = {};
  let errors = 0;
  let maximum = 0;
  for (const [index, service] of services.entries()) {
    const rows = [];
    timeouts[service] = 0;
    for (let n = 0; n < 1500; n++) {
      const status = (n + index) % 23 === 0 ? 504 : (n + index) % 11 === 0 ? 500 : 200;
      const durationMs = ((n * 7 + index * 31) % 1200) + 1;
      if (status >= 500) errors++;
      if (status === 504) timeouts[service]++;
      if (status === 200) maximum = Math.max(maximum, durationMs);
      rows.push(JSON.stringify({ service, status, durationMs, request: n + 1 }));
    }
    write(cwd, "logs/" + service + ".jsonl", rows.join("\n") + "\n");
  }
  return { errors, timeouts, maxOkMs: maximum };
}

const serviceSource = [
  'import { createServer } from "node:http";',
  'import { appendFileSync, writeFileSync } from "node:fs";',
  'import { listenInStudioRange } from "./ports.mjs";',
  'const responses = {"/health": {ok: true}, "/counts": {open: 7, closed: 3}, "/stop": {stopped: true}};',
  'const server = createServer((req, res) => {',
  '  if (!Object.hasOwn(responses, req.url)) { res.writeHead(404).end(); return; }',
  '  appendFileSync("service-events.txt", req.url + "\\n");',
  '  res.writeHead(200, {"content-type": "application/json", connection: "close"}).end(JSON.stringify(responses[req.url]));',
  '  if (req.url === "/stop") server.close();',
  '});',
  'const port = await listenInStudioRange(server);',
  'writeFileSync("service-port.txt", String(port));',
  'console.log("service ready");',
  'const watchdog = setTimeout(() => server.close(), 45_000);',
  'watchdog.unref();',
  'server.on("close", () => clearTimeout(watchdog));',
].join("\n");

const probeSource = [
  'import { readFileSync } from "node:fs";',
  'import { setTimeout as wait } from "node:timers/promises";',
  'const endpoint = process.argv[2];',
  'if (!["/health", "/counts", "/stop"].includes(endpoint)) throw Error("unknown endpoint");',
  'for (let n = 0; n < 25; n++) {',
  '  try {',
  '    const port = Number(readFileSync("service-port.txt", "utf8"));',
  '    const res = await fetch("http://127.0.0.1:" + port + endpoint, {signal: AbortSignal.timeout(1000)});',
  '    if (!res.ok) throw Error("http " + res.status);',
  '    console.log(JSON.stringify(await res.json()));',
  '    process.exit(0);',
  '  } catch (err) { if (n === 24) throw err; await wait(80); }',
  '}',
].join("\n");

function makeService(cwd, portsModule) {
  cpSync(portsModule, join(cwd, "ports.mjs"));
  write(cwd, "service.mjs", serviceSource);
  write(cwd, "probe.mjs", probeSource);
  return { ok: true, open: 7, closed: 3, stopped: true };
}

function testModule(names) {
  return [
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    ...names.map((name, i) => 'test(' + JSON.stringify(name) + ', () => assert.equal(' + i + ' + 2, ' + (i + 2) + '));'),
    "",
  ].join("\n");
}

function makeTests(cwd) {
  write(cwd, "package.json", JSON.stringify({
    name: "fastshell-tests",
    private: true,
    scripts: { "test:left": "node --test --test-reporter=tap left.test.mjs", "test:right": "node --test --test-reporter=tap right.test.mjs" },
  }));
  write(cwd, "left.test.mjs", testModule(["triangle detail", "mismatched branch", "invalid input"]));
  write(cwd, "right.test.mjs", testModule(["short path", "thin outline", "trailing boundary", "empty range"]));
  return { leftPassed: 3, rightPassed: 4, failed: 0 };
}

const editTest = [
  'import { test } from "node:test";',
  'import assert from "node:assert/strict";',
  'import { displayName } from "./src/normalize.mjs";',
  'test("trims a name", () => assert.equal(displayName("  Han "), "Han"));',
  'test("handles blank", () => assert.equal(displayName(" \\t "), "(unnamed)"));',
  'test("handles other types", () => assert.equal(displayName(null), "(unnamed)"));',
].join("\n");
const editBefore = 'export const displayName = value => value.trim();\n';
const editAfter = 'export const displayName = value => typeof value === "string" && value.trim() ? value.trim() : "(unnamed)";\n';

function makeEdit(cwd) {
  mkdirSync(join(cwd, "src"));
  write(cwd, "src/normalize.mjs", editBefore);
  write(cwd, "normalize.test.mjs", editTest);
  return { testsPassed: 3 };
}

export const fixtures = [
  {
    id: "inventory",
    brief: "当前目录里的 studio/ 是指定 AMO 提交的源码快照。分别用 git ls-files、git grep、rg 搜查后报告三个结果。mcpFiles 是 studio/packages/host/src/mcp 下所有 Git 跟踪文件数量。definitions 是全库中行首为 export function createAmoMcpServer 的 Git 跟踪文件路径数组，用正斜杠并排序。claudeSdkFiles 是 studio/packages/host/src/runtime/claude 下包含字面量 @anthropic-ai/claude-agent-sdk 的不同文件数。只读取。",
    make: (cwd, opts) => makeInventory(cwd, opts.snapshot),
    verify: (_, __, tools) => inventoryCommands.every((re) => tools.some((tool) => re.test(tool.input ?? ""))),
  },
  {
    id: "logs",
    brief: "分析 logs/ 下四份 JSONL。报告 errors 为状态码 >=500 的总行数，timeouts 为每个 service 的 504 行数映射（包含所有服务），maxOkMs 为状态码 200 的最大 durationMs。用命令读取分析，保持这些文件原样。",
    make: makeLogs,
    verify: (_, __, tools) => tools.some((tool) => /\blogs\b/.test(tool.input ?? "")),
  },
  {
    id: "background",
    brief: "必须用单独一次命令执行 node service.mjs & 启动后台服务，保持标准输出和标准错误原样（别做重定向）。返回后分别用 node probe.mjs /health 和 node probe.mjs /counts 验证，再用 node probe.mjs /stop 停掉服务。报告实际得到的 ok、open、closed、stopped。如果启动调用挂住，照实报告并尽力清理。",
    make: (cwd, opts) => makeService(cwd, opts.portsModule),
    verify: (cwd, _, tools) => {
      try {
        const events = readFileSync(join(cwd, "service-events.txt"), "utf8");
        const startup = tools.some((tool) => /node\s+service\.mjs\s+&/.test(tool.input ?? ""));
        return startup && ["/health", "/counts", "/stop"].every((route) => events.split("\n").includes(route));
      } catch { return false; }
    },
  },
  {
    id: "tests",
    brief: "在当前目录运行 npm run test:left 和 npm run test:right。分别报告两个命令的通过数 leftPassed 和 rightPassed，以及合计失败数 failed。保持这些文件原样。",
    make: makeTests,
    verify: (_, expected, tools) => {
      const evidence = tools.filter((tool) => tool.status === "completed" && tool.input && tool.detail);
      return [["left", expected.leftPassed], ["right", expected.rightPassed]].every(([side, n]) =>
        evidence.some((tool) => tool.input.includes("test:" + side) && tool.detail.includes("# pass " + n)));
    },
  },
  {
    id: "edit",
    brief: "只改 src/normalize.mjs。displayName 对字符串 trim，空白或非字符串返回 (unnamed)。执行 node --test --test-reporter=tap normalize.test.mjs 验证，并报告 testsPassed。保持测试文件原样。",
    make: makeEdit,
    verify: (cwd, expected, tools) => {
      if (readFileSync(join(cwd, "normalize.test.mjs"), "utf8") !== editTest) return false;
      if (!tools.some((tool) => tool.status === "completed" && tool.input?.includes("normalize.test.mjs") && tool.detail?.includes("# pass " + expected.testsPassed))) return false;
      if (!command(cwd, process.execPath, "--test", "--test-reporter=tap", "normalize.test.mjs").includes("# pass 3")) return false;
      const hidden = 'import assert from "node:assert/strict"; import { displayName } from "./src/normalize.mjs"; for (const value of [undefined, 0, {}, [], true, "　", "\\n"]) assert.equal(displayName(value), "(unnamed)"); assert.equal(displayName("  水  墨 "), "水  墨");';
      command(cwd, process.execPath, "--input-type=module", "-e", hidden);
      return true;
    },
  },
];

function fixtureBytes(fixture, cwd) {
  const hash = createHash("sha256");
  const mutable = new Set([".git"]);
  if (fixture.id === "background") for (const file of ["service-events.txt", "service-port.txt"]) mutable.add(file);
  if (fixture.id === "edit") mutable.add("src/normalize.mjs");
  function visit(relative) {
    for (const entry of readdirSync(join(cwd, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const child = relative ? relative + "/" + entry.name : entry.name;
      if (mutable.has(child)) continue;
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile()) hash.update(child + "\0").update(readFileSync(join(cwd, child))).update("\0");
      else throw new Error("unexpected filesystem entry in fixture");
    }
  }
  visit("");
  return hash.digest("hex");
}

export function evaluate(fixture, cwd, expected, originalBytes, output, tools) {
  try {
    const results = [...output.matchAll(/^\s*AMO_RESULT\s+(\{[^\r\n]*\})\s*$/gm)];
    if (results.length !== 1) return false;
    deepStrictEqual(JSON.parse(results[0][1]), expected);
    return fixtureBytes(fixture, cwd) === originalBytes && fixture.verify(cwd, expected, tools);
  } catch { return false; }
}

export function createFixture(root, fixture, opts, label = fixture.id) {
  const cwd = join(root, label + "-" + randomUUID().slice(0, 8));
  mkdirSync(cwd);
  const expected = fixture.make(cwd, opts);
  return { cwd, expected, originalBytes: fixtureBytes(fixture, cwd) };
}

function nativeCheck(cwd, input, file, ...args) {
  return { name: "shell", status: "completed", input, detail: command(cwd, file, ...args) };
}

export async function runReference(fixture, cwd, runBackground) {
  switch (fixture.id) {
    case "inventory": {
      const tools = [
        nativeCheck(cwd, "git ls-files", "git", "ls-files", "--", paths[0]),
        nativeCheck(cwd, "git -c core.quotePath=false grep", "git", "-c", "core.quotePath=false", "grep", "--cached", "-l", "^export function createAmoMcpServer"),
        nativeCheck(cwd, "rg", "rg", "-l", "-F", "@anthropic-ai/claude-agent-sdk", paths[1]),
      ];
      return {
        tools,
        received: { mcpFiles: tools[0].detail.split(/\r?\n/).length, definitions: tools[1].detail.split(/\r?\n/).sort(), claudeSdkFiles: tools[2].detail.split(/\r?\n/).length },
      };
    }
    case "logs": {
      const script = 'const fs=require("node:fs"); const rows=fs.readdirSync("logs").flatMap(f=>fs.readFileSync("logs/"+f,"utf8").trim().split("\\n").map(JSON.parse)); const timeouts=Object.fromEntries([...new Set(rows.map(x=>x.service))].map(s=>[s,rows.filter(x=>x.service===s&&x.status===504).length])); console.log(JSON.stringify({errors:rows.filter(x=>x.status>=500).length,timeouts,maxOkMs:Math.max(...rows.filter(x=>x.status===200).map(x=>x.durationMs))}));';
      const tool = nativeCheck(cwd, "node analyze logs", process.execPath, "-e", script);
      return { tools: [tool], received: JSON.parse(tool.detail) };
    }
    case "background":
      return runBackground(cwd);
    case "tests": {
      const tools = ["left", "right"].map((side) => nativeCheck(cwd, "npm run test:" + side, process.execPath, "--test", "--test-reporter=tap", side + ".test.mjs"));
      const count = (tool, key) => Number(new RegExp("# " + key + " (\\d+)").exec(tool.detail)?.[1]);
      return { tools, received: { leftPassed: count(tools[0], "pass"), rightPassed: count(tools[1], "pass"), failed: count(tools[0], "fail") + count(tools[1], "fail") } };
    }
    case "edit": {
      write(cwd, "src/normalize.mjs", editAfter);
      const tool = nativeCheck(cwd, "node --test --test-reporter=tap normalize.test.mjs", process.execPath, "--test", "--test-reporter=tap", "normalize.test.mjs");
      return { tools: [tool], received: { testsPassed: Number(/# pass (\d+)/.exec(tool.detail)?.[1]) } };
    }
    default:
      throw new Error("unknown fixture " + fixture.id);
  }
}
