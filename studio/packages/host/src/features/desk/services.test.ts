import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeskService, HostEvent, ModelProfile } from "@amo-studio/protocol";
import { listenInStudioRange, removeTempDir, standInPort } from "@amo-studio/testkit";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";
import { SERVICE_TIMING } from "./services.js";

// 工作台服务 (R3-21 C, plans/done/desk-components.md): a temporary 工作台 and a service of a few lines, run for real by node.

const PROFILES: ModelProfile[] = [{ id: "p-ds", label: "DS", runtime: "codex", provider: "amo-ds", model: "ds-model" }];
const NODE = `"${process.execPath}"`;
const SERVER = `
import { createServer } from "node:http";
import { existsSync, writeFileSync } from "node:fs";
writeFileSync("connect.json", JSON.stringify({ pid: process.pid, port: process.env.AMO_SERVICE_PORT, token: process.env.AMO_SERVICE_TOKEN, host: process.env.AMO_STUDIO_DESK_DIR ?? null }));
console.log("服务起来了");
createServer((req, res) => { res.statusCode = existsSync("../../sick") ? 500 : 200; res.end("ok"); }).listen(Number(process.env.AMO_SERVICE_PORT), "127.0.0.1");
`;

// Real processes, started and stopped: about 3 s each alone, over the usual 5 s on a busy machine.
vi.setConfig({ testTimeout: 40_000, hookTimeout: 30_000 });

let root: string;
let store: Store;
let servers: FakeServers;
let service: HostService;
let events: DeskService[][];

const open = () => {
  store = new Store(join(root, "data", "studio.db"));
  servers = new FakeServers(PROFILES);
  service = new HostService(store, new CodexRuntime({ store, servers, profiles: PROFILES }), PROFILES, { commonDir: join(root, "common") });
  service.desk.services.timing = { ...SERVICE_TIMING, healthMs: 100, startingMs: 50, backoffMs: [50], portMs: 300 };
  events = [];
  service.on("event", (e: HostEvent) => void (e.type === "desk.services" && events.push(e.services)));
};
const shut = async () => {
  await service.desk.services.pause();
  service.desk.close();
  await servers.close();
  store.close();
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "amo-studio-test-desksvc-"));
  mkdirSync(join(root, "data"));
  process.env.AMO_STUDIO_DESK_DIR = join(root, "desk");
  open();
  service.config.updateSettings({ experimentalFeatures: ["desk"] });
  await service.desk.setup();
});

afterEach(async () => {
  await shut();
  delete process.env.AMO_STUDIO_DESK_DIR;
  removeTempDir(root);
});

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  const s = createServer();
  const port = await listenInStudioRange(s);
  await new Promise((r) => s.close(r));
  return port;
}
const dir = (name: string) => join(service.desk.folder(), "服务", name);
/** Writes 服务/<name>/ and has it read (as the folder's watcher does). */
function put(name: string, def: Record<string, unknown>, folder = dir(name)): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "server.mjs"), SERVER);
  writeFileSync(join(folder, "service.json"), JSON.stringify({ name, command: `${NODE} server.mjs`, ...def }));
  service.desk.services.reload([`服务/${name}/service.json`]);
}
const get = (name: string) => service.desk.services.list().find((s) => s.name === name)!;
const until = async (pred: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; !pred() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 25));
  expect(pred()).toBe(true);
};
const running = (name: string) => until(() => get(name).state === "running");
const inspect = (name: string) => service.desk.services.inspect(name);
const approve = (name: string) => service.desk.services.approve(name, inspect(name).approval!.revision);
const linkKind = process.platform === "win32" ? "junction" : "dir";
const gone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};
const connectOf = (name: string) => JSON.parse(readFileSync(join(dir(name), "connect.json"), "utf8")) as { pid: number; port: string; token: string; host: string | null };

describe("工作台服务: service.json", () => {
  it("only 服务/<name>/service.json is read; what is wrong with one is said, and it does not start", async () => {
    put("good", {});
    put("elsewhere", {}, join(service.desk.folder(), "别处", "elsewhere"));
    mkdirSync(join(service.desk.folder(), "服务", "只有说明"));
    put("other-name", { name: "x" });
    put("Upper", {});
    put("out", { cwd: "../.." });
    put("connects-out", { connect: "../../AGENTS.md" });
    put("newer", { schema: 2 });
    put("no-command", { command: "" });
    put("no-port", { health: "/health" });
    put("later", { schema: 1, version: "1.0", source: "x", remote: {}, ops: [] });
    writeFileSync(join(dir("no-command"), "service.json"), "{ not json");
    service.desk.services.reload(["服务/no-command/service.json"]);
    const all = Object.fromEntries(service.desk.services.list().map((s) => [s.name, s.error]));
    expect(Object.keys(all).sort()).toEqual(["Upper", "connects-out", "good", "later", "newer", "no-command", "no-port", "other-name", "out"]);
    expect(all).toMatchObject({ good: null, later: null, newer: "说明文件的格式太新，更新 AMO" });
    expect(all.out).toContain("cwd 只能在这个服务的文件夹里");
    expect(all["other-name"]).toContain("要和文件夹名 other-name 一样");
    expect(all.Upper).toContain("小写字母");
    expect(all["connects-out"]).toContain("connect");
    expect(all["no-command"]).toContain("读不了");
    expect(all["no-port"]).toContain("port");
    expect(get("out").state).toBe("blocked");
    await expect(service.desk.services.start("out")).rejects.toThrow(/cwd/);
    expect(() => service.desk.services.approve("out", "x")).toThrow(/cwd/);
    await expect(service.desk.services.start("elsewhere")).rejects.toThrow(/没有服务/);
  });

  it("keeps the local autostart preference separate from concurrent edits to service.json", async () => {
    put("data", { autostart: false });
    const path = "服务/data/service.json";
    const edited = { name: "data", command: `${NODE} server.mjs --updated`, brief: "刚改的", version: "2", autostart: false };
    const writing = service.desk.writeFile({ path, text: JSON.stringify(edited) });
    service.desk.services.setAutostart("data", true);
    await writing;
    expect(service.desk.readFile(path).text).toBe(JSON.stringify(edited));
    expect(inspect("data")).toMatchObject({ command: edited.command, autostart: true });
    await shut();
    open();
    expect(inspect("data").autostart).toBe(true);

    await service.desk.writeFile({ path, text: JSON.stringify({ ...edited, autostart: true }) });
    expect(inspect("data").autostart).toBe(true);
    await service.desk.writeFile({ path, text: JSON.stringify(edited) });
    expect(inspect("data").autostart).toBe(false);
  });

  it.each([["换行", "\n", "000A"], ["双向", "\u202e", "202E"], ["零宽", "\u200b", "200B"]])("rejects invisible command controls: %s", (_label, char, code) => {
    put("data", { command: `node ${char}server.mjs` });
    expect(get("data")).toMatchObject({ approved: false, approval: null });
    expect(get("data").problem).toContain(`U+${code}`);
  });

  it("rejects a linked connect path and any linked directory in the code", () => {
    put("data", { connect: "link/connection.json" });
    const fixture = join(root, "fixture");
    mkdirSync(fixture);
    symlinkSync(fixture, join(dir("data"), "link"), linkKind);
    expect(inspect("data").problem).toMatch(/connect.+联接|connect.+链接/);
    put("data", {});
    expect(inspect("data").problem).toMatch(/服务文件夹有符号链接或目录联接/);
  });

  it("the folder's watcher has a new service.json read", async () => {
    mkdirSync(dir("seen"), { recursive: true });
    writeFileSync(join(dir("seen"), "service.json"), JSON.stringify({ name: "seen", command: "x" }));
    await until(() => !!get("seen"));
  });
});

describe("工作台服务: approved once, then run", () => {
  it("not started before the person approved it, autostart neither; its port and token reach it; stopped, its connect file is gone", async () => {
    const port = await freePort();
    put("data", { port, health: "/health", connect: "connect.json", autostart: true });
    expect(get("data")).toMatchObject({ state: "blocked", error: "等你批准", approved: false, url: `http://127.0.0.1:${port}`, where: "local", from: "" });
    await expect(service.desk.services.start("data")).rejects.toThrow(/还没有批准/);

    approve("data");
    expect(get("data")).toMatchObject({ state: "stopped", approved: true, error: null });
    await service.desk.services.start("data");
    await running("data");
    const c = connectOf("data");
    expect(c).toMatchObject({ port: String(port), token: get("data").token, host: null });
    expect(c.token).toMatch(/^[0-9a-f]{48}$/);
    // The event is stored and goes to every window: never with a token.
    expect(events.some((list) => list[0]?.state === "starting")).toBe(true);
    expect(events.at(-1)![0]).toMatchObject({ name: "data", state: "running" });
    expect(JSON.stringify(events)).not.toContain(c.token);
    expect(JSON.stringify(store.listEvents(0))).not.toContain(c.token);

    await service.desk.services.stop("data");
    expect(get("data")).toMatchObject({ state: "stopped", error: null });
    expect(get("data").token).toBeUndefined();
    expect(existsSync(join(dir("data"), "connect.json"))).toBe(false);
    await until(() => gone(c.pid));

    // Its log is in the data folder, not the 工作台's.
    await until(() => service.desk.services.logTail("data", 50).lines.some((l) => l.includes("停了")));
    const log = service.desk.services.logTail("data", 50);
    expect(log.path).toBe(join(dirname(store.path), "logs", "desk-services", "data.log"));
    expect(log.lines).toContain("服务起来了");
    expect(service.desk.services.logTail("data", 1).lines).toHaveLength(1);
  });

  it("requires approval of the displayed command again after a change", async () => {
    put("one", {});
    const before = inspect("one").approval!.revision;
    store.setKv("desk:service-ok:one", service.desk.folder());
    expect(get("one").approved).toBe(false);
    service.desk.services.approve("one", before);
    const command = `${NODE} -e "setInterval(() => {}, 1000)"`;
    // Write without reloading the watcher: approval and start must verify the file themselves.
    writeFileSync(join(dir("one"), "service.json"), JSON.stringify({ name: "one", command }));
    expect(() => service.desk.services.approve("one", before)).toThrow(/配置或代码已改/);
    await expect(service.desk.services.start("one")).rejects.toThrow(/还没有批准/);
    expect(inspect("one").approval).toMatchObject({ fieldsChanged: ["command"], codeChanged: false });
    approve("one");
    await service.desk.services.start("one");
    expect(get("one")).toMatchObject({ state: "running", approved: true });
    await service.desk.services.stop("one");
    // Windows lets go of a stopped process's working folder a few ms after its exit (move.ts, HELD_MS).
    await vi.waitFor(() => renameSync(dir("one"), dir("two")), { timeout: 5_000, interval: 25 });
    put("two", {});
    expect(service.desk.services.list().map((s) => [s.name, s.approved])).toEqual([["two", false]]);
  });

  it.each([["cwd", "sub"], ["connect", "connection.json"]] as const)("requires approval when only %s changes", async (field, value) => {
    put("data", {});
    mkdirSync(join(dir("data"), "sub"));
    approve("data");
    put("data", { [field]: value });
    expect(get("data").approval).toMatchObject({ fieldsChanged: [field], codeChanged: false });
    await expect(service.desk.services.start("data")).rejects.toThrow(/还没有批准/);
  });

  it("does not accept a confirmation for another service with identical code and settings", () => {
    put("one", {});
    put("two", {});
    const first = inspect("one").approval!;
    expect(inspect("two").approval?.fingerprint).toBe(first.fingerprint);
    expect(() => service.desk.services.approve("two", first.revision)).toThrow(/配置或代码已改/);
    expect(get("two").approved).toBe(false);
  });

  it("requires approval of a script-only change and refuses a stale confirmation", async () => {
    put("data", {});
    const before = approve("data").approval!;
    writeFileSync(join(dir("data"), "server.mjs"), "// revised fixture");
    expect(() => service.desk.services.approve("data", before.revision)).toThrow(/配置或代码已改/);
    expect(inspect("data").approval).toMatchObject({ fieldsChanged: [], codeChanged: true });
    await expect(service.desk.services.start("data")).rejects.toThrow(/还没有批准/);
  });

  it("keeps approval for health, restart, autostart and the configured connect output", async () => {
    const port = await freePort();
    const def = { port, connect: "runtime.json", command: ` ${NODE}   server.mjs ` };
    put("data", def);
    const before = approve("data");
    expect(before.command).toBe(def.command);
    put("data", { ...def, health: "/health", restart: "never", autostart: true });
    writeFileSync(join(dir("data"), def.connect), "{}");
    const after = inspect("data");
    expect(after).toMatchObject({ approved: true, approval: { fingerprint: before.approval!.fingerprint, revision: before.approval!.revision } });
  });

  it("rejects a changed port during launch", async () => {
    const port = await freePort();
    put("data", { port });
    approve("data");
    const starting = service.desk.services.start("data");
    put("data", { port: standInPort(port) });
    await expect(starting).rejects.toThrow(/端口在启动期间改了/);
    expect(get("data")).toMatchObject({ approved: false, approval: { fieldsChanged: ["port"] } });
  });

  it("checks the real connect path again when cleaning up", async () => {
    put("data", { connect: "output/connection.json", command: `${NODE} -e "setInterval(() => {}, 1000)"` });
    const fixture = join(root, "fixture");
    mkdirSync(fixture);
    const protectedFile = join(fixture, "connection.json");
    writeFileSync(protectedFile, "fixture");
    approve("data");
    await service.desk.services.start("data");
    symlinkSync(fixture, join(dir("data"), "output"), linkKind);
    await service.desk.services.stop("data");
    expect(readFileSync(protectedFile, "utf8")).toBe("fixture");
  });

  it("a port someone has: not started, said, and theirs left alone", async () => {
    const other: Server = createServer((_q, r) => r.end("theirs"));
    const port = await listenInStudioRange(other);
    try {
      put("data", { port, health: "/" });
      approve("data");
      await expect(service.desk.services.start("data")).rejects.toThrow(/被占着/);
      expect(get("data")).toMatchObject({ state: "blocked" });
      expect(get("data").error).toContain("可能是手动起的");
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("theirs");
    } finally {
      await new Promise((r) => other.close(r));
    }
  });

  it("stopped while it starts: called off", async () => {
    const other = createServer();
    const port = await listenInStudioRange(other);
    put("data", { port });
    approve("data");
    const starting = service.desk.services.start("data").catch(() => undefined);
    await service.desk.services.stop("data");
    await starting;
    expect(get("data")).toMatchObject({ state: "stopped", error: null });
    await new Promise((r) => other.close(r));
  });
});

describe("工作台服务: kept up", () => {
  it("restarted when its health fails 3 times, with a new token", async () => {
    put("data", { port: await freePort(), health: "/health", connect: "connect.json" });
    approve("data");
    await service.desk.services.start("data");
    await running("data");
    const first = connectOf("data");
    writeFileSync(join(service.desk.folder(), "sick"), "");
    await until(() => get("data").state === "crashed" || events.some((l) => l[0]?.state === "crashed"));
    rmSync(join(service.desk.folder(), "sick"));
    await running("data");
    expect(events.some((l) => l[0]?.state === "unhealthy")).toBe(true);
    const second = connectOf("data");
    expect(second.pid).not.toBe(first.pid);
    expect(second.token).not.toBe(first.token);
    await until(() => gone(first.pid));
  });

  it("reviews the current command before a crash retry, without waiting for the file watcher", async () => {
    put("data", { command: `${NODE} -e "process.exit(3)"` });
    service.desk.services.timing = { ...service.desk.services.timing, backoffMs: [150] };
    approve("data");
    const command = `${NODE} -e "process.exit(0)"`;
    const change = (event: HostEvent) => {
      if (event.type !== "desk.services" || !event.services.some((s) => s.name === "data" && s.state === "crashed")) return;
      service.off("event", change);
      writeFileSync(join(dir("data"), "service.json"), JSON.stringify({ name: "data", command }));
    };
    service.on("event", change);
    await service.desk.services.start("data");
    await until(() => get("data")?.approval?.fieldsChanged.includes("command") === true);
    expect(get("data")).toMatchObject({ state: "blocked", approved: false });
    expect(events.flat().filter((s) => s.name === "data" && s.state === "starting")).toHaveLength(1);
  });

  it("5 crashes stop it; 'never' stops at the first; code 0 is no crash", async () => {
    put("crash", { command: `${NODE} -e "console.error('坏了'); process.exit(3)"` });
    put("never", { command: `${NODE} -e "process.exit(4)"`, restart: "never" });
    put("done", { command: `${NODE} -e "process.exit(0)"` });
    for (const n of ["crash", "never", "done"]) {
      approve(n);
      await service.desk.services.start(n);
    }
    await until(() => !!get("crash").error?.includes("挂得太多，停了"), 20_000);
    expect(get("crash")).toMatchObject({ state: "crashed" });
    expect(get("crash").error).toContain("退出码 3");
    await until(() => get("never").state === "crashed" && get("done").state === "stopped");
    expect(get("never").error).toBe("退出了，退出码 4");
    // Written a moment after it was said.
    await until(() => service.desk.services.logTail("crash", 500).lines.filter((l) => l === "坏了").length === 5);
  });
});

describe("工作台服务: with the Host and the 工作台", () => {
  const forever = { command: `${NODE} -e "require('fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000)"`, autostart: true, connect: "pid" };
  const pidOf = async (name: string) => {
    await until(() => existsSync(join(dir(name), "pid")) && readFileSync(join(dir(name), "pid"), "utf8") !== "");
    const pid = Number(readFileSync(join(dir(name), "pid"), "utf8"));
    rmSync(join(dir(name), "pid"));
    return pid;
  };

  it("the Host leaving and 工作台 turned off stop them; the autostart ones come back, the others not", async () => {
    put("auto", forever);
    put("hand", { ...forever, autostart: false });
    for (const n of ["auto", "hand"]) {
      approve(n);
      await service.desk.services.start(n);
    }
    const pids = [await pidOf("auto"), await pidOf("hand")];
    await shut();
    await until(() => pids.every(gone));
    open();
    const again = await pidOf("auto");
    expect(get("auto").state).toBe("running");
    expect(get("hand").state).toBe("stopped");
    service.config.updateSettings({ experimentalFeatures: [] });
    await until(() => gone(again));
    expect(service.desk.services.list()).toEqual([]);
    service.config.updateSettings({ experimentalFeatures: ["desk"] });
    await until(() => get("auto")?.state === "running");
    await pidOf("auto");
  });

  it("does not autostart an edited command when the Host restarts", async () => {
    put("auto", forever);
    approve("auto");
    const config = join(dir("auto"), "service.json");
    await shut();
    writeFileSync(config, JSON.stringify({ name: "auto", ...forever, command: `${NODE} -e "process.exit(0)"` }));
    open();
    await until(() => !!get("auto"));
    await new Promise((done) => setTimeout(done, 200));
    expect(get("auto")).toMatchObject({ approved: false, state: "blocked", approval: { fieldsChanged: ["command"] } });
    expect(events.flat().some((s) => s.state === "starting")).toBe(false);
  });

  it("leaves autostart blocked if the command changes during a move", async () => {
    put("auto", forever);
    approve("auto");
    const from = service.desk.folder();
    const to = join(root, "moved");
    const moveFs = service.desk.moveFs;
    service.desk.moveFs = { ...moveFs, rename: (old, next) => {
      moveFs.rename(old, next);
      if (old === `${from}.amo-moving` && next === to) writeFileSync(join(to, "服务", "auto", "service.json"), JSON.stringify({ name: "auto", ...forever, command: `${NODE} -e "process.exit(0)"` }));
    } };
    await service.desk.setFolder({ folder: to });
    expect(get("auto")).toMatchObject({ approved: false, state: "blocked", approval: { fieldsChanged: ["command"] } });
  });

  it("a service's folder deleted: it stops", async () => {
    put("auto", forever);
    approve("auto");
    await service.desk.services.start("auto");
    const pid = await pidOf("auto");
    rmSync(join(dir("auto"), "service.json"));
    service.desk.services.reload(["服务/auto/service.json"]);
    await until(() => gone(pid));
    expect(service.desk.services.list()).toEqual([]);
  });

  it("moved with the 工作台 it stays approved and runs there; in another 工作台 taken up, the same name is asked about", async () => {
    put("auto", forever);
    approve("auto");
    await service.desk.services.start("auto");
    const pid = await pidOf("auto");
    const to = join(root, "moved");
    await service.desk.setFolder({ folder: to });
    expect(gone(pid)).toBe(true);
    await until(() => get("auto").state === "running");
    expect(get("auto")).toMatchObject({ approved: true, cwd: resolve(to, "服务", "auto") });
    await pidOf("auto");

    // Another 工作台: someone else's service of that name.
    const other = join(root, "other");
    mkdirSync(join(other, ".git"), { recursive: true });
    writeFileSync(join(other, "AGENTS.md"), "x");
    put("auto", forever, join(other, "服务", "auto"));
    await service.desk.setFolder({ folder: other });
    expect(get("auto")).toMatchObject({ approved: false, state: "blocked", error: "等你批准" });
    await service.desk.setFolder({ folder: to });
    await until(() => get("auto").state === "running");
  });

  it.runIf(process.platform === "win32")("what a killed Host left running is stopped at the next start; another process with that number is not", async () => {
    await shut();
    const left = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true });
    const at = Date.now();
    const theirs = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true });
    try {
      const s = new Store(join(root, "data", "studio.db"));
      s.setKv("desk:services-running", JSON.stringify({ data: { pid: left.pid, at }, other: { pid: theirs.pid, at: at - 60_000 } }));
      s.close();
      open();
      await until(() => gone(left.pid!), 20_000);
      await until(() => !store.getKv("desk:services-running"), 20_000);
      expect(gone(theirs.pid!)).toBe(false);
    } finally {
      left.kill();
      theirs.kill();
    }
  });
});
