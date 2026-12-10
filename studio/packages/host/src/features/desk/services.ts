import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, renameSync, statSync } from "node:fs";
import { get } from "node:http";
import { connect, createServer } from "node:net";
import { join, resolve } from "node:path";
import { approvalDetails, readServiceDef, removeConnectFile, serviceFolderKey, serviceNames, type Def, type ServiceIdentity } from "./service-definition.js";
import { DESK_SERVICE_DIR, DESK_SERVICE_FILE, type DeskService, type DeskServiceLog, type DeskServiceState } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";
import { withoutHostEnv } from "../../runtime/agent-env.js";
import { lowerAgentPriority } from "../../runtime/priority.js";
import type { Store } from "../../store/store.js";

// 工作台服务 (R3-21 C, 2026-12-07, plans/done/desk-components.md「第 3 步」): the small local servers the 调度 writes for its page,
// each a folder 服务/<name>/ of the 工作台 with a service.json. The Host runs them: they stay when Studio's window closes,
// stop with the Host, and approved autostart services start again with it. Approval binds the effective launch settings and the code — kept
// in the Host's kv, not in the folder the 调度 writes, and given only by POST …/approve, which neither a page's bridge nor
// an MCP tool has. A process AMO did not start is never stopped: a port already taken is said, and that is all.

// The service configuration and code snapshot are local, bound to the workbench folder.
const okKey = (name: string) => `desk:service-approval:${name}`;
const autoKey = (name: string) => `desk:service-autostart:${name}`;

interface ApprovalRecord { folder: string; identity: ServiceIdentity }
interface AutostartPreference { folder: string; declared: boolean; enabled: boolean }

function jsonRecord<T>(value: string | undefined): T | undefined {
  if (!value) return undefined;
  try { return JSON.parse(value) as T; } catch { return undefined; }
}
/** What runs now ({ name: { pid, at } }), for the Host after one that was killed and left them running. */
const RUNNING_KEY = "desk:services-running";

const LOG_MAX = 2 * 1024 * 1024;
const LOG_TAIL_BYTES = 256 * 1024;

/** Tests make these short. */
export interface ServiceTiming {
  /** Between health checks, and between those of a service still starting (given up after `startMs`). */
  healthMs: number;
  startingMs: number;
  startMs: number;
  /** Before a restart: after the 1st, 2nd… crash within `windowMs`; `crashes` of them stop it. */
  backoffMs: number[];
  windowMs: number;
  crashes: number;
  /** How long a port just left may stay taken before it counts as someone else's. */
  portMs: number;
}
export const SERVICE_TIMING: ServiceTiming = { healthMs: 10_000, startingMs: 500, startMs: 30_000, backoffMs: [1_000, 5_000, 30_000, 300_000], windowMs: 600_000, crashes: 5, portMs: 2_000 };

interface Run {
  child: ChildProcess;
  def: Def;
  token: string;
  at: number;
  state: "starting" | "running" | "unhealthy";
  error: string | null;
  fails: number;
  /** Being stopped by the person, the page or the Host: its exit is no crash. */
  stopping: boolean;
  /** Killed for its health: what to say of the exit. */
  failed: string | null;
  timer: NodeJS.Timeout | null;
  exited: Promise<void>;
}

interface Entry {
  def: Def;
  run: Run | null;
  /** How it is without a process: stopped, crashed, or blocked by a taken port. */
  idle: { state: DeskServiceState; error: string | null };
  crashes: number[];
  retry: NodeJS.Timeout | null;
  starting: Promise<void> | null;
  /** A start asked for before this changed is called off (a stop during the port check). */
  asked: number;
}

export interface ServiceKeeperDeps {
  store(): Store;
  folder(): string;
  ready(): boolean;
  logDir(): string;
  publish(services: DeskService[]): void;
  log(line: string): void;
}

const stopped = { state: "stopped" as const, error: null };

export class ServiceKeeper {
  timing: ServiceTiming = SERVICE_TIMING;
  /** The folder whose services are kept; null while 工作台 is off, not set up, or moving. */
  private active: string | null = null;
  private entries = new Map<string, Entry>();
  private leftovers: Promise<void> | null = null;
  private said = "[]";

  constructor(private readonly deps: ServiceKeeperDeps) {}

  // ---- which services there are

  /** The Host started, or 工作台 was turned on or off, set up, or moved: what runs follows. */
  sync(): void {
    // What a killed Host left goes first, with 工作台 off too.
    this.leftovers ??= this.killLeftovers();
    const want = this.deps.ready() ? resolve(this.deps.folder()) : null;
    if (want === this.active) return;
    if (!want) return void this.pause();
    const before = this.active ? this.pause() : Promise.resolve();
    this.active = want;
    this.scan();
    this.say();
    void Promise.all([before, this.leftovers]).then(() => {
      if (this.active !== want) return;
      for (const e of this.entries.values()) if (this.autostarts(e.def) && !e.def.problem && this.approved(e.def)) void this.launch(e, true).catch(() => undefined);
    });
  }

  /** Refresh affected definitions and fingerprints. Running processes keep the version they started with. */
  reload(paths: string[]): void {
    if (!this.active) return;
    const changed = new Set(paths.filter((p) => p.startsWith(`${DESK_SERVICE_DIR}/`)).map((p) => p.split("/")[1]!));
    if (paths.includes(DESK_SERVICE_DIR)) this.scan();
    else if (changed.size) this.scan(changed);
    else return;
    this.say();
  }

  private scan(changed?: ReadonlySet<string>): void {
    const names = new Set(serviceNames(this.active!));
    for (const name of names) {
      if (changed && !changed.has(name)) continue;
      const def = this.refreshDef(name);
      const e = this.entries.get(name);
      if (e) e.def = def;
      else this.entries.set(name, { def, run: null, idle: stopped, crashes: [], retry: null, starting: null, asked: 0 });
    }
    for (const [name, e] of this.entries) {
      if (names.has(name)) continue;
      this.entries.delete(name);
      void this.halt(e);
    }
  }

  private approvalOf(def: Def) {
    if (!this.active || !def.identity || def.problem) return null;
    const saved = jsonRecord<ApprovalRecord>(this.deps.store().getKv(okKey(def.name))?.value);
    return approvalDetails(this.active, def.name, def.identity, saved?.folder === serviceFolderKey(this.active) ? saved.identity : undefined);
  }

  private approved(def: Def): boolean {
    const a = this.approvalOf(def);
    return !!a && !a.first && !a.codeChanged && !a.fieldsChanged.length;
  }

  private autoPreference(name: string) {
    return jsonRecord<AutostartPreference>(this.deps.store().getKv(autoKey(name))?.value);
  }

  private autostarts(def: Def): boolean {
    const pref = this.autoPreference(def.name);
    return pref && this.active && pref.folder === serviceFolderKey(this.active) && pref.declared === def.autostart ? pref.enabled : def.autostart;
  }

  /** The UI checkbox is a Host preference. It never rewrites an agent's service.json. */
  setAutostart(name: string, enabled: unknown): DeskService {
    if (typeof enabled !== "boolean") throw new HostError("bad_request", "自动启动设置无效");
    const e = this.entry(name);
    const def = this.checkedDef(e);
    const store = this.deps.store();
    if (enabled === def.autostart) store.deleteKv(autoKey(name));
    else store.setKv(autoKey(name), JSON.stringify({ folder: serviceFolderKey(this.active!), declared: def.autostart, enabled }));
    this.say();
    return this.view(e, true);
  }

  private refreshDef(name: string): Def {
    const root = this.active!;
    const def = readServiceDef(root, name);
    const pref = this.autoPreference(name);
    if (!def.problem && pref?.folder === serviceFolderKey(root) && pref.declared !== def.autostart)
      this.deps.store().deleteKv(autoKey(name));
    return def;
  }

  private checkedDef(e: Entry): Def {
    const def = e.def = this.refreshDef(e.def.name);
    if (def.problem) throw new HostError("conflict", `「${def.title}」起不来：${def.problem}`);
    return def;
  }

  private requireApproval(def: Def): void {
    if (!this.approved(def)) throw new HostError("conflict", `「${def.title}」的当前配置或代码还没有批准，请在 AMO 里确认`);
  }

  private view(e: Entry, withToken: boolean): DeskService {
    const { def, run } = e;
    const approval = this.approvalOf(def);
    const approved = !!approval && !approval.first && !approval.codeChanged && !approval.fieldsChanged.length;
    const autostart = this.autostarts(def);
    const port = run ? run.def.port : def.port;
    let { state, error } = run ?? e.idle;
    if (!run && def.problem) [state, error] = ["blocked", def.problem];
    else if (!run && !approved && (autostart || (approval && !approval.first))) [state, error] = ["blocked", "等你批准"];
    return {
      name: def.name,
      title: def.title,
      brief: def.brief,
      state,
      error: error ?? def.problem,
      problem: def.problem,
      port,
      url: port ? `http://127.0.0.1:${port}` : null,
      where: "local",
      from: "",
      approved,
      autostart,
      approval,
      command: def.command,
      cwd: def.cwd,
      log: this.logFile(def.name),
      ...(withToken && run ? { token: run.token } : {}),
    };
  }

  /** With the tokens of what runs: for AMO's own UI, which gives them to the pages that may have them (C3). */
  list(): DeskService[] {
    return this.all(true);
  }

  private all(withToken: boolean): DeskService[] {
    return [...this.entries.values()].map((e) => this.view(e, withToken)).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The event is kept in the database and reaches every window: no tokens in it. */
  private say(): void {
    try {
      const now = this.all(false);
      const s = JSON.stringify(now);
      if (s === this.said) return;
      this.said = s;
      this.deps.publish(now);
    } catch (err) {
      // From a process's exit after the Host closed its store.
      this.deps.log(`desk: services not said: ${String(err)}`);
    }
  }

  private entry(name: string): Entry {
    const e = this.entries.get(name);
    if (!e) throw new HostError("not_found", `没有服务 ${name}（${DESK_SERVICE_DIR}/${name}/${DESK_SERVICE_FILE}）`);
    return e;
  }

  // ---- approving, starting, stopping

  /** Read fresh before displaying an approval, even if the watcher has not fired. */
  inspect(name: string): DeskService {
    const e = this.entry(name);
    e.def = this.refreshDef(name);
    this.say();
    return this.view(e, true);
  }

  /** The person's 「允许」, in AMO's own UI. */
  approve(name: string, revision: unknown): DeskService {
    const e = this.entry(name);
    try {
      const def = this.checkedDef(e);
      if (this.approvalOf(def)?.revision !== revision || typeof revision !== "string")
        throw new HostError("conflict", "服务配置或代码已改，请查看当前版本后再批准");
      this.deps.store().setKv(okKey(name), JSON.stringify({ folder: serviceFolderKey(this.active!), identity: def.identity }));
    } finally {
      this.say();
    }
    this.deps.log(`desk: service ${name} approved: ${e.def.command} in ${e.def.cwd}`);
    return this.view(e, true);
  }

  async start(name: string): Promise<DeskService> {
    const e = this.entry(name);
    if (!e.run) {
      e.crashes = [];
      await this.launch(e);
    }
    return this.view(e, true);
  }

  async stop(name: string): Promise<DeskService> {
    const e = this.entry(name);
    await this.halt(e);
    this.say();
    return this.view(e, true);
  }

  async restart(name: string): Promise<DeskService> {
    this.requireApproval(this.checkedDef(this.entry(name)));
    await this.stop(name);
    return this.start(name);
  }

  /** Everything stops: the Host is leaving, 工作台 was turned off, or its folder moves (a process in it holds it on Windows). */
  async pause(): Promise<void> {
    if (!this.active) return;
    const all = [...this.entries.values()];
    this.active = null;
    this.entries.clear();
    this.say();
    await Promise.all(all.map((e) => this.halt(e).catch((err: unknown) => this.deps.log(`desk: ${String(err)}`))));
  }

  /** The 工作台 moved (the same one, elsewhere): what was approved in it stays approved. */
  repath(from: string, to: string): void {
    const store = this.deps.store();
    for (const name of serviceNames(to)) {
      const def = readServiceDef(to, name);
      const saved = jsonRecord<ApprovalRecord>(store.getKv(okKey(name))?.value);
      if (saved?.folder === serviceFolderKey(from)) {
        // Keep history for the change explanation even if the moved code needs approval again.
        store.setKv(okKey(name), JSON.stringify({ ...saved, folder: serviceFolderKey(to) }));
      }
      const pref = this.autoPreference(name);
      if (!def.problem && pref?.folder === serviceFolderKey(from) && pref.declared === def.autostart)
        store.setKv(autoKey(name), JSON.stringify({ ...pref, folder: serviceFolderKey(to) }));
    }
  }

  private launch(e: Entry, autostart = false): Promise<void> {
    e.starting ??= this.open(e, autostart).finally(() => {
      if (e.idle.state === "starting") e.idle = stopped;
      e.starting = null;
      this.say();
    });
    return e.starting;
  }

  private async open(e: Entry, autostart: boolean): Promise<void> {
    if (e.retry) clearTimeout(e.retry);
    e.retry = null;
    if (e.run) return;
    const asked = e.asked;
    let def = this.checkedDef(e);
    this.requireApproval(def);
    e.idle = { state: "starting", error: null };
    this.say();
    await this.leftovers;
    if (def.port && !(await this.portFree(def.port))) {
      if (asked !== e.asked) return;
      e.idle = { state: "blocked", error: `端口 ${def.port} 被占着：已经有一份在跑（可能是手动起的），或者是别的程序。先停掉它再起` };
      throw new HostError("conflict", e.idle.error!);
    }
    if (asked !== e.asked) throw new HostError("conflict", `「${def.title}」在启动时被停掉了`);
    // Port checks yield to the event loop. Re-read before spawning even if the watcher has not fired yet.
    const current = this.checkedDef(e);
    if (current.port !== def.port) throw new HostError("conflict", "服务端口在启动期间改了，请重新确认后启动");
    this.requireApproval(current);
    if (autostart && !this.autostarts(current)) return;
    def = current;
    const token = randomBytes(24).toString("hex");
    const env = { ...withoutHostEnv(process.env), AMO_SERVICE_TOKEN: token, ...(def.port ? { AMO_SERVICE_PORT: String(def.port) } : {}) };
    const write = this.logger(def.name);
    write(`[AMO ${new Date().toLocaleString("zh-CN")}] 启动：${def.command}\n`);
    const child = spawn(def.command, { cwd: def.cwd, shell: true, windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"] });
    lowerAgentPriority(child.pid);
    child.stdout!.on("data", write);
    child.stderr!.on("data", write);
    let gone = () => undefined as void;
    const run: Run = { child, def, token, at: Date.now(), state: def.health ? "starting" : "running", error: null, fails: 0, stopping: false, failed: null, timer: null, exited: new Promise((done) => (gone = () => done())) };
    e.run = run;
    this.noteRunning(def.name, child.pid ? { pid: child.pid, at: run.at } : null);
    let over = false;
    const exit = (why: string, ok: boolean) => {
      if (over) return;
      over = true;
      write(`[AMO ${new Date().toLocaleString("zh-CN")}] ${run.stopping ? "停了" : why}\n`);
      this.ended(e, run, why, ok);
      gone();
    };
    child.on("error", (err) => exit(`运行不了：${err.message}`, false));
    child.on("exit", (code, signal) => exit(run.failed ?? (code === null ? `被停掉了（${signal ?? "?"}）` : `退出了，退出码 ${code}`), code === 0 && !run.failed));
    if (def.health) this.checkLater(e, run);
  }

  private ended(e: Entry, run: Run, why: string, ok: boolean): void {
    if (run.timer) clearTimeout(run.timer);
    this.noteRunning(run.def.name, null);
    // Killed with /F, a service cannot take its connect file away itself.
    try {
      removeConnectFile(run.def);
    } catch {
      // None there.
    }
    if (e.run !== run) return;
    e.run = null;
    if (run.stopping || ok) e.idle = stopped;
    else {
      const now = Date.now();
      e.crashes = [...e.crashes.filter((t) => now - t < this.timing.windowMs), now];
      this.deps.log(`desk: service ${run.def.name}: ${why}`);
      if (run.def.restart === "never") e.idle = { state: "crashed", error: why };
      else if (e.crashes.length >= this.timing.crashes) e.idle = { state: "crashed", error: `挂得太多，停了（最后一次：${why}）` };
      else {
        const wait = this.timing.backoffMs[Math.min(e.crashes.length, this.timing.backoffMs.length) - 1]!;
        e.idle = { state: "crashed", error: `${why}，${wait >= 60_000 ? `${Math.round(wait / 60_000)} 分钟` : `${Math.round(wait / 1000)} 秒`}后再起` };
        e.retry = setTimeout(() => {
          e.retry = null;
          // Read again inside launch, including edits that have not reached the watcher.
          e.idle = { state: "crashed", error: why };
          void this.launch(e).catch(() => undefined);
        }, wait);
        e.retry.unref?.();
      }
    }
    this.say();
  }

  /** Its process tree ends, and no restart waits. */
  private async halt(e: Entry): Promise<void> {
    e.asked++;
    if (e.retry) clearTimeout(e.retry);
    e.retry = null;
    // Still looking at its port: called off by `asked`, before anything is started again.
    if (e.starting) await e.starting.catch(() => undefined);
    const run = e.run;
    if (!run) {
      e.idle = stopped;
      return;
    }
    run.stopping = true;
    if (run.timer) clearTimeout(run.timer);
    killTree(run.child.pid);
    const late = Symbol();
    const out = await Promise.race([run.exited, new Promise((r) => setTimeout(() => r(late), 8_000).unref?.())]);
    if (out !== late) return;
    // Still there: it stays listed as it is.
    run.stopping = false;
    run.error = `停不下来（进程 ${run.child.pid}）`;
    this.say();
    throw new HostError("conflict", `「${run.def.title}」${run.error}`);
  }

  // ---- health

  private checkLater(e: Entry, run: Run): void {
    run.timer = setTimeout(() => void this.check(e, run), run.state === "starting" ? this.timing.startingMs : this.timing.healthMs);
    run.timer.unref?.();
  }

  private async check(e: Entry, run: Run): Promise<void> {
    const ok = await alive(`http://127.0.0.1:${run.def.port}${run.def.health}`);
    if (e.run !== run || run.stopping || run.failed) return;
    if (ok) {
      run.fails = 0;
      run.state = "running";
      run.error = null;
    } else if (run.state === "starting") {
      if (Date.now() - run.at >= this.timing.startMs) return this.giveUp(run, `启动 ${Math.round(this.timing.startMs / 1000)} 秒还没通过健康检查（${run.def.health}）`);
    } else {
      run.fails++;
      run.state = "unhealthy";
      run.error = `健康检查没通过（连着 ${run.fails} 次）`;
      if (run.fails >= 3 && run.def.restart !== "never") return this.giveUp(run, "健康检查连着 3 次没通过");
    }
    this.say();
    this.checkLater(e, run);
  }

  private giveUp(run: Run, why: string): void {
    run.failed = why;
    run.error = why;
    run.state = "unhealthy";
    this.say();
    killTree(run.child.pid);
  }

  private async portFree(port: number): Promise<boolean> {
    const until = Date.now() + this.timing.portMs;
    for (;;) {
      if (await portFreeNow(port)) return true;
      if (Date.now() >= until) return false;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  // ---- a Host that was killed

  private noteRunning(name: string, at: { pid: number; at: number } | null): void {
    try {
      const store = this.deps.store();
      const all = JSON.parse(store.getKv(RUNNING_KEY)?.value ?? "{}") as Record<string, unknown>;
      if (at) all[name] = at;
      else delete all[name];
      if (Object.keys(all).length) store.setKv(RUNNING_KEY, JSON.stringify(all));
      else store.deleteKv(RUNNING_KEY);
    } catch {
      // The store is closed: the Host is gone, and what it noted is looked at by the next one.
    }
  }

  /**
   * The Host before this one ended without stopping its services (killed, a crash): they hold their ports. Stopped only
   * when the process with that number started when ours did — numbers are used again.
   */
  private async killLeftovers(): Promise<void> {
    const raw = this.deps.store().getKv(RUNNING_KEY)?.value;
    if (!raw) return;
    let all: Record<string, { pid: number; at: number }> = {};
    try {
      all = JSON.parse(raw) as typeof all;
    } catch {
      // Not ours to read: forgotten below.
    }
    for (const [name, { pid, at }] of Object.entries(all)) {
      const started = await startedAt(pid);
      if (started === null || Math.abs(started - at) > 3_000) continue;
      this.deps.log(`desk: service ${name} was left running by the Host before (process ${pid}): stopped`);
      await new Promise<void>((done) => killTree(pid, done));
    }
    try {
      this.deps.store().deleteKv(RUNNING_KEY);
    } catch {
      // The Host is gone meanwhile: the next one looks again.
    }
  }

  // ---- logs

  private logFile(name: string): string {
    return join(this.deps.logDir(), `${name}.log`);
  }

  /** Writes a service's output: gathered for a moment, so a talkative one does not write the disk line by line. */
  private logger(name: string): (chunk: Buffer | string) => void {
    const file = this.logFile(name);
    let held: Buffer[] = [];
    let timer: NodeJS.Timeout | null = null;
    const flush = () => {
      timer = null;
      const out = Buffer.concat(held);
      held = [];
      try {
        mkdirSync(this.deps.logDir(), { recursive: true });
        if (existsSync(file) && statSync(file).size + out.length > LOG_MAX) renameSync(file, file.replace(/\.log$/, ".old.log"));
        appendFileSync(file, out.length > LOG_MAX ? out.subarray(-LOG_MAX) : out);
      } catch (err) {
        this.deps.log(`desk: log of service ${name}: ${String(err)}`);
      }
    };
    return (chunk) => {
      held.push(Buffer.from(chunk as Buffer));
      timer ??= setTimeout(flush, 200);
    };
  }

  /** The last lines, for AMO's status panel (C4). */
  logTail(name: string, tail: unknown): DeskServiceLog {
    const e = this.entry(name);
    const n = Math.min(1000, Math.max(1, Math.floor(Number(tail)) || 200));
    const file = this.logFile(e.def.name);
    let lines = lastLines(file);
    if (lines.length < n) lines = [...lastLines(file.replace(/\.log$/, ".old.log")), ...lines];
    return { path: file, lines: lines.slice(-n) };
  }
}

function lastLines(file: string): string[] {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return [];
  }
  try {
    const size = fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, LOG_TAIL_BYTES));
    const read = readSync(fd, buf, 0, buf.length, size - buf.length);
    const lines: string[] = [];
    let from = 0;
    for (let i = 0; i <= read; i++) {
      if (i < read && buf[i] !== 10) continue;
      if (i > from) lines.push(decode(buf.subarray(from, i)));
      from = i + 1;
    }
    // Cut in the middle of its first line.
    return size > buf.length ? lines.slice(1) : lines;
  } finally {
    closeSync(fd);
  }
}

/** A line as UTF-8; cmd's own words (「不是内部或外部命令」) come in the system's code page, GBK here. */
function decode(line: Buffer): string {
  const strip = (s: string) => s.replace(/\r$/, "");
  try {
    return strip(new TextDecoder("utf-8", { fatal: true }).decode(line));
  } catch {
    try {
      return strip(new TextDecoder("gbk").decode(line));
    } catch {
      return strip(line.toString("utf8"));
    }
  }
}

function killTree(pid: number | undefined, done: () => void = () => undefined): void {
  if (pid === undefined) return done();
  if (process.platform === "win32") execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => done());
  else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Gone already.
    }
    done();
  }
}

/** When a process started (ms since 1970); null when there is none, or off Windows. */
function startedAt(pid: number): Promise<number | null> {
  if (process.platform !== "win32" || !Number.isInteger(pid) || pid <= 0) return Promise.resolve(null);
  return new Promise((done) => {
    // On stdin, not as an encoded command (10-28, see runtime/priority.ts).
    const child = execFile("powershell", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"], { windowsHide: true, timeout: 15_000 }, (_err, out) => {
      const ms = Number(String(out).trim());
      done(ms > 0 ? ms : null);
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(`$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() }\n`);
  });
}

function alive(url: string): Promise<boolean> {
  return new Promise((done) => {
    const req = get(url, { timeout: 5_000, agent: false }, (res) => {
      res.resume();
      done(!!res.statusCode && res.statusCode >= 200 && res.statusCode < 300);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => done(false));
  });
}

/** Nobody answers on it (a server on 0.0.0.0 leaves 127.0.0.1 free to listen on in Windows), and it can be listened on. */
async function portFreeNow(port: number): Promise<boolean> {
  const answered = await new Promise<boolean>((done) => {
    const s = connect({ port, host: "127.0.0.1" });
    const end = (v: boolean) => {
      s.destroy();
      done(v);
    };
    s.once("connect", () => end(true));
    s.once("error", () => end(false));
    s.setTimeout(500, () => end(false));
  });
  if (answered) return false;
  return new Promise((done) => {
    const s = createServer();
    s.once("error", () => done(false));
    s.listen({ port, host: "127.0.0.1", exclusive: true }, () => s.close(() => done(true)));
  });
}
