import { AccountError, amoHome, clearAccount, fetchProfile, login, logout, programsFile, readAccount, readJsonFile, register, serverInfo, updateProfile, type Account, type Env, type Protector } from "@amo-studio/account";
import { existsSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { PlatformClient } from "./client.js";
import { entryOldFiles, entryVersion, refreshEntry, type EntryRefresh } from "./entry.js";
import type { EnvTaskView } from "./environment-view.js";
import { type UpdatePlan, type UpdateRun } from "./environment.js";
import { Installer, type ProgramsFile } from "./installer.js";
import type { LaunchSpec } from "./launch.js";
import type { PackedFile } from "./log-pack.js";
import { channelVersion, compareVersions, PlatformError, type Channels, type ManifestSummary } from "./manifest.js";
import { rootDrive, rootWritable, type RootDrive } from "./root-check.js";
import { inFolder, isStranger, Launched, ownRunningFile, pidAlive, readOwnRunning, type RunningRecord } from "./running.js";
import { entryExe, SELF, selfPlace, type SelfPlace } from "./self-update.js";
import { channelFromArgs, readSettings, updateSettings } from "./settings.js";
import { hostNotSeen, StudioHostWatch, type StudioHostOptions } from "./studio-host.js";
import { exePaths, foldersInUse, runningProcesses, studioRestart, type ProcessInfo, type StudioHealth, type StudioStop } from "./system.js";
import type { InstallRunner } from "./tool-mirror.js";
import type { Channel, PlatformView, ProfilePatch, ProfileSaveResult, RegisterForm, RegisterResult, RootView, SelfView, ServerCheck, StudioHostView, TaskView, ToolView } from "./view.js";

// AMO 平台's state and actions, without Electron (main.ts wires it to the window, the tray and the dialogs; the tests
// drive it directly). One account (the team server's), the channel's tools, and what is installed here.

/** The tools the platform knows by id; others a server lists are shown under their manifest's name. */
const KNOWN: Record<string, { name: string; desc: string }> = {
  studio: { name: "AMO Studio", desc: "工作台：看板、任务、和模型的会话。自带 AMO 便签和 Reviewer。" },
  reviewer: { name: "AMO Reviewer（独立版）", desc: "Git Review 和查看器，可以单独用。" },
  notes: { name: "AMO 便签（独立版）", desc: "随手记，托盘常驻，可以单独用。" },
  // Since 2026-10-28 (the user): its desktop program comes from here too; what it shows still updates from the service.
  relay: { name: "AMO 中转", desc: "策划的 AI 把要确认的事发给程序，人和人聊天。界面由服务器更新，桌面程序在这里更新。" },
};
/** Studio first; AMO 中转 next, a tool of its own, before the two that Studio already carries. */
const ORDER = ["studio", "relay", "reviewer", "notes"];
/** Listed by the server but not a tool to install from here: the platform updates itself (设置 → 平台更新, self-update.ts). */
const HIDDEN = new Set([SELF]);

export interface PlatformShell {
  pickFolder(title: string, start: string | null): Promise<string | null>;
  openPath(path: string): Promise<void>;
  /** `exe`: the program to register (self-update.ts's loginItemExe); null in development (electron with this package). */
  setOpenAtLogin(on: boolean, exe: string | null): void;
  /** The 环境 page's 去下载 (the system browser) and 复制; absent where nothing should open (unit tests). */
  openExternal?(url: string): Promise<void>;
  copyText?(text: string): void;
  /** 打包日志: where to, starting from the desktop; and the file (or host.log) selected in Explorer. */
  pickSaveFile?(title: string, name: string): Promise<string | null>;
  showItem?(path: string): void;
  /** This program's Crashpad folder. */
  crashDumps?: string;
}

export interface PlatformOptions {
  env: Env;
  argv: readonly string[];
  version: string;
  testMode: boolean;
  shell: PlatformShell;
  protector?: Protector;
  fetch?: typeof fetch;
  /** Exe paths of running processes (tests hand in their own). */
  runningPaths?: () => Promise<string[]>;
  /** The running processes with their pids (tests hand in their own; with only `runningPaths`, no pid is known). */
  processes?: () => Promise<ProcessInfo[]>;
  /** 后台's times and what it asks Windows (tests). */
  hostWatch?: StudioHostOptions;
  /** 用完整包's download: Electron's net.fetch in the app (another network stack than the update's); tests: `fetch`. */
  packageFetch?: typeof fetch;
  /** 用完整包's unpacking (default: Windows' tar). */
  unpack?: (zip: string, dir: string) => Promise<void>;
  /** Starts a tool; the pid of what it started, when known (running.ts's layer 2). */
  launch?: (spec: LaunchSpec) => Promise<number | void>;
  /** 环境's 更新 (tests stand in for npm and claude update). */
  runUpdate?: (plan: UpdatePlan, env: Record<string, string>) => Promise<UpdateRun>;
  /** 环境's Claude Code 安装 / 更新: what runs `<exe> install <version>` (tests stand in for it). */
  claudeRun?: InstallRunner;
  /** 环境's Codex 安装 / 更新: what runs npm (`cache add`, `install -g`; tests stand in for it). */
  npmRun?: InstallRunner;
  /** The running platform's program; null or absent when it runs from the sources (development: no self-updates). */
  selfExe?: string | null;
  /** 重启平台: starts `spec` and ends this process (main.ts; tests record it). */
  restart?: (spec: LaunchSpec) => Promise<void>;
  pid?: number;
  /** Whether the platform's folder takes files, and the drive it is on (root-check.ts; tests hand in their own). */
  rootWritable?: (root: string) => boolean;
  rootDrive?: (root: string) => Promise<RootDrive>;
  /** 重启 Studio: asks the running Studio's Host to stop (system.ts's stopStudio; tests hand in their own). */
  stopStudio?: (dataDir: string) => Promise<StudioStop>;
  /** 重启 Studio: waits for the old processes to end, returns those still running (system.ts's waitForExit). */
  waitForExit?: (pids: readonly number[], timeoutMs: number) => Promise<number[]>;
  /** 重启 Studio: ends an old shell that hangs after its Host stopped (system.ts's killProcess). */
  killProcess?: (pid: number) => void;
}

/** Coming forward asks the server again only after this long (what runs on the machine is asked every time). */
export const FOCUS_RECHECK_MS = 60_000;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Shared platform state, account lifecycle and refreshes for the operations that act on them. */
export abstract class PlatformState {
  protected abstract envTask: EnvTaskView | null;
  protected abstract selfView(channel: Channel): SelfView;
  protected abstract loginExe(): string | null;
  protected abstract lookAtStudio(again?: boolean): Promise<void>;
  readonly installer: Installer;
  protected account: Account | null = null;
  protected client: PlatformClient | null = null;
  protected channels: Channels | null = null;
  /** What is shown of each version offered: its summary, not the whole manifest (2026-11-03). */
  protected readonly manifests = new Map<string, ManifestSummary>();
  protected connection: PlatformView["connection"] = { state: "idle", message: null };
  /** When the server last answered the channels (0: not since the login or the start). */
  private lastServerCheck = 0;
  protected running: Record<string, boolean> = {};
  protected studio: StudioHealth = { hostUp: false, sessions: null, version: null };
  protected readonly hostWatch: StudioHostWatch;
  protected host: StudioHostView;
  /** 打包日志's files as they were listed, until saved. */
  protected logPack: PackedFile[] | null = null;
  /** 重启 Studio is under way. */
  protected studioRestarting = false;
  protected readonly tasks = new Map<string, TaskView>();
  protected readonly results = new Map<string, ToolView["result"]>();
  /** What the platform started (running.ts's layer 2). */
  protected readonly launched: Launched;
  /** Records (pid and exe) whose pid Windows said is another program's (running.ts). */
  protected readonly strangers = new Set<string>();
  private loginError: string | null = null;
  private loggingIn = false;
  private profile: PlatformView["profile"] = { state: "idle", data: null, message: null };
  private readonly listeners = new Set<(v: PlatformView) => void>();
  private readonly argChannel: Channel | null;
  readonly place: SelfPlace;
  protected selfTask: TaskView | null = null;
  protected selfResult: SelfView["result"] = null;
  /** This run installed the platform version `current` points at (so 重启平台, not 打开那个). */
  protected selfInstalledThisRun = false;
  /** The platform's folder: writable until init has looked (so nothing is greyed out for a moment), the drive unknown. */
  private readonly rootView: RootView;
  /** Run from apps\platform: how bringing the entry to this version went (entry.ts), for 设置 and the tests. */
  lastEntryRefresh: EntryRefresh | null = null;
  protected entryState: SelfView["entryState"] = null;

  constructor(protected readonly options: PlatformOptions) {
    this.argChannel = channelFromArgs(options.argv);
    // Everything in the platform's own folder (self-update.ts's root, 2026-10-28), not in AppData.
    this.place = selfPlace(options.selfExe ?? null, options.env);
    this.rootView = { path: this.place.root, writable: true, drive: "unknown" };
    this.launched = new Launched(options.env);
    const ms = options.testMode ? Number(options.env.AMO_PLATFORM_TEST_SILENT_MS) : 0;
    this.hostWatch = new StudioHostWatch({ ...(ms ? { silentMs: ms, startStallMs: ms } : {}), ...options.hostWatch });
    const dataDir = readSettings(options.env).studioDataDir;
    this.host = hostNotSeen(dataDir);
    this.installer = new Installer({
      appsDir: join(this.place.root, "apps"),
      programsFile: programsFile(options.env),
      isRunning: async (tool) => (await this.checkRunning([tool]))[tool] === true,
      runningPaths: () => this.runningPaths(),
    });
  }

  // ---- state

  onChange(cb: (v: PlatformView) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  protected changed(): void {
    const v = this.view();
    for (const cb of this.listeners) cb(v);
  }

  channel(): Channel {
    return this.argChannel ?? readSettings(this.options.env).channel;
  }

  protected programs(): ProgramsFile["tools"] {
    return readJsonFile<ProgramsFile>(programsFile(this.options.env))?.tools ?? {};
  }

  protected toolName(id: string): string {
    return KNOWN[id]?.name ?? [...this.manifests.values()].find((m) => m.tool === id)?.name ?? id;
  }

  /** The installed tools, for the tray's 打开 items. */
  installedTools(): Array<{ id: string; name: string }> {
    const programs = this.programs();
    return this.toolIds()
      .filter((id) => programs[id])
      .map((id) => ({ id, name: this.toolName(id).replace(/（独立版）$/, "") }));
  }

  protected toolIds(): string[] {
    const ids = new Set<string>([...Object.keys(this.channels?.stable ?? {}), ...Object.keys(this.channels?.test ?? {}), ...this.installer.tools()].filter((t) => !HIDDEN.has(t)));
    return [...ids].sort((a, b) => {
      const x = ORDER.indexOf(a);
      const y = ORDER.indexOf(b);
      return x !== y ? (x < 0 ? 99 : x) - (y < 0 ? 99 : y) : a.localeCompare(b);
    });
  }

  view(): PlatformView {
    const settings = readSettings(this.options.env);
    const channel = this.channel();
    const studioInstalled = this.installer.currentVersion("studio") !== null;
    const tools: ToolView[] = this.toolIds().map((id) => {
      const available = this.channels ? channelVersion(this.channels, channel, id) : null;
      const manifest = available ? this.manifests.get(`${id}@${available}`) : undefined;
      const installed = this.installer.currentVersion(id);
      const hint = id === "reviewer" && studioInstalled ? "Studio 里已经带了 Reviewer，单独用才需要装这一份。" : id === "notes" && studioInstalled ? "Studio 会顺带启动便签，单独用才需要装这一份。" : null;
      return {
        id,
        name: this.toolName(id),
        desc: KNOWN[id]?.desc ?? "",
        available,
        notes: manifest?.notes ?? null,
        installed,
        standing: !installed ? "not-installed" : !available ? "not-in-channel" : compareVersions(available, installed) > 0 ? "update" : compareVersions(available, installed) < 0 ? "ahead" : "latest",
        rollbackTo: installed ? (this.installer.rollbackTarget(id)?.version ?? null) : null,
        running: this.running[id] === true,
        hint,
        task: this.tasks.get(id) ?? null,
        result: this.results.get(id) ?? null,
        studio: id === "studio" ? { ...this.studio, restart: studioRestart(this.studio, installed), restarting: this.studioRestarting } : null,
      };
    });
    return {
      version: this.options.version,
      self: this.selfView(channel),
      testMode: this.options.testMode,
      host: { ...this.host },
      account: this.account ? { server: this.account.server, name: this.account.name } : null,
      profile: this.profile,
      loginError: this.loginError,
      loggingIn: this.loggingIn,
      servers: settings.recentServers,
      lastName: settings.lastName,
      channel,
      channelFromArgs: this.argChannel !== null,
      connection: this.connection,
      tools,
      root: { ...this.rootView },
      dirs: { root: this.place.root, apps: this.installer.appsDir, studioData: settings.studioDataDir, settings: amoHome(this.options.env) },
      openAtLogin: settings.openAtLogin,
      theme: settings.theme,
      envTask: this.envTask ? { ...this.envTask } : null,
    };
  }

  // ---- start, account

  /**
   * Looks at the platform's folder (can it take files, which drive), cleans up after any install that stopped half way,
   * brings the entry to this version when run from apps\platform, reads the saved login, and asks the server.
   */
  async init(): Promise<void> {
    const root = this.place.root;
    this.rootView.writable = (this.options.rootWritable ?? rootWritable)(root);
    const drive = (this.options.rootDrive ?? rootDrive)(root)
      .then((d) => {
        this.rootView.drive = d;
        this.changed();
      })
      .catch(() => undefined);
    if (this.rootView.writable) {
      try {
        this.installer.emptyTrash();
      } catch {
        // the next start
      }
      for (const tool of this.installer.tools()) {
        try {
          await this.installer.repair(tool);
        } catch {
          // a folder in use: left for the next time
        }
      }
      await this.refreshEntry();
    }
    // Only a record of where the platform's folder is, for other programs (programs.json has each tool's own path).
    if (readSettings(this.options.env).root !== root) {
      try {
        updateSettings({ root }, this.options.env);
      } catch {
        // %APPDATA%\AMO not writable: the platform works without the record
      }
    }
    this.account = await readAccount({ env: this.options.env, ...(this.options.protector ? { protector: this.options.protector } : {}) });
    this.client = this.account ? new PlatformClient(this.account.server, this.account.key, this.options.fetch) : null;
    if (this.account) {
      // Registered again on every start: it follows the folder (the entry, <root>\AMO Platform.exe), moved or not.
      const s = readSettings(this.options.env);
      if (s.openAtLogin) this.options.shell.setOpenAtLogin(true, this.loginExe());
    }
    this.changed();
    await this.refresh();
    await drive;
  }

  /**
   * Run from <root>\apps\platform\<version>: the entry's files (<root>\AMO Platform.exe and the rest the zip unpacked)
   * brought to this version (entry.ts), so the next double-click opens it without forwarding. Not when there is no
   * entry, nor when the entry is newer (unpacked again from a newer zip). A failure is tried again at the next start.
   */
  private async refreshEntry(): Promise<void> {
    if (this.place.kind !== "installed") return;
    const entry = entryExe(this.place)!;
    if (!existsSync(entry)) {
      this.entryState = "absent";
      return;
    }
    let versionDir: string;
    try {
      versionDir = realpathSync(this.place.dir);
    } catch {
      return;
    }
    const version = basename(versionDir);
    const versions = this.installer.versions(SELF);
    const record = versions.find((v) => v.version === version);
    if (!record) return;
    const told = entryVersion(this.place.root);
    if (told && compareVersions(told, version) > 0) return;
    const filesOf = (v: string) => versions.find((x) => x.version === v)?.manifest.files.map((f) => f.path) ?? null;
    this.lastEntryRefresh = await refreshEntry({ root: this.place.root, version, versionDir, files: record.manifest.files, oldFiles: entryOldFiles(this.place.root, filesOf) });
    this.entryState = this.lastEntryRefresh.error ? "failed" : "current";
  }

  /** Why nothing can be installed here, or null: the platform's folder takes no files. */
  protected readonlyText(): string | null {
    return this.rootView.writable ? null : `这个文件夹不能写入（${this.place.root}），装不了也更新不了。把整个文件夹移到能写的位置（比如 D:\\TOOLS）再打开。`;
  }

  private accountOptions() {
    return { env: this.options.env, ...(this.options.protector ? { protector: this.options.protector } : {}), ...(this.options.fetch ? { fetch: this.options.fetch } : {}) };
  }

  /** Logged in (by a login or a registration): the account's client, and the channels asked again for it. */
  private signedIn(account: Account): void {
    this.account = account;
    this.loginError = null;
    updateSettings({ lastName: account.name }, this.options.env);
    this.client = new PlatformClient(account.server, account.key, this.options.fetch);
    this.channels = null;
    this.manifests.clear();
  }

  async login(server: string, name: string, password: string): Promise<void> {
    if (this.loggingIn) return;
    this.loggingIn = true;
    this.loginError = null;
    this.changed();
    try {
      this.signedIn(await login({ server, name, password }, this.accountOptions()));
    } catch (err) {
      this.loginError = err instanceof AccountError ? err.message : `登录没成功：${message(err)}`;
    } finally {
      this.loggingIn = false;
      this.changed();
    }
    if (this.account) await this.refresh();
  }

  /**
   * The login page's 注册 (10-28: the platform is the only place to log in, so people without an account register here):
   * an account on the team server, then logged in with it as after a login. Errors go back to the form.
   */
  async register(form: RegisterForm): Promise<RegisterResult> {
    if (this.loggingIn) return { ok: false, code: "busy", message: "正在登录，稍等一下。" };
    this.loggingIn = true;
    this.changed();
    let result: RegisterResult;
    try {
      this.signedIn(await register({ server: form.server, name: form.name, password: form.password, role: form.role, ...(form.passphrase ? { passphrase: form.passphrase } : {}) }, this.accountOptions()));
      result = { ok: true };
    } catch (err) {
      result = err instanceof AccountError ? { ok: false, code: err.code, message: err.message } : { ok: false, code: "error", message: `注册没成功：${message(err)}` };
    } finally {
      this.loggingIn = false;
      this.changed();
    }
    if (result.ok) await this.refresh();
    return result;
  }

  async serverInfo(server: string): Promise<ServerCheck> {
    try {
      return { ok: true, ...(await serverInfo(server, this.accountOptions())) };
    } catch (err) {
      return { ok: false, message: message(err) };
    }
  }

  async logout(): Promise<void> {
    await logout(this.accountOptions());
    this.forget(null);
  }

  /** Back to the login page; `why` says what happened (a key the server no longer takes). */
  private forget(why: string | null): void {
    this.account = null;
    this.client = null;
    this.channels = null;
    this.manifests.clear();
    this.connection = { state: "idle", message: null };
    this.profile = { state: "idle", data: null, message: null };
    this.loginError = why;
    this.changed();
  }

  // ---- 账号 (2026-10-28, the user: the nickname, picture and 负责什么 are edited here, no longer in the relay client)

  /** The profile read from the team server into the view; a key it no longer takes logs out, as elsewhere. */
  private async readProfile(account: Account): Promise<void> {
    this.profile = { ...this.profile, state: "loading", message: null };
    try {
      const p = await fetchProfile(account, this.accountOptions());
      if (this.account !== account) return;
      this.profile = { state: "ready", data: { service: p.service, role: p.role, nick: p.nick, avatar: p.avatar }, message: null };
    } catch (err) {
      if (this.account !== account) return;
      const text = this.failed(err);
      // Logged out by it: the login page says why.
      if (this.account !== account) return;
      this.profile = { state: "error", data: this.profile.data, message: text };
    }
  }

  async loadProfile(): Promise<void> {
    if (!this.account) return;
    const read = this.readProfile(this.account);
    this.changed();
    await read;
    this.changed();
  }

  async saveProfile(patch: ProfilePatch): Promise<ProfileSaveResult> {
    const account = this.account;
    if (!account) return { ok: false, message: "还没登录" };
    try {
      await updateProfile(account, patch, this.accountOptions());
    } catch (err) {
      const text = this.failed(err);
      return { ok: false, message: err instanceof AccountError ? text : `没保存上：${text}` };
    }
    // What the server keeps (trimmed), read back.
    await this.loadProfile();
    return { ok: true };
  }

  protected failed(err: unknown): string {
    if ((err instanceof PlatformError || err instanceof AccountError) && err.code === "unauthorized") {
      clearAccount({ env: this.options.env });
      this.forget("登录已失效，请重新登录。");
    }
    return message(err);
  }

  // ---- server and machine

  /** Layer 3 (running.ts): every process's exe — also a helper left in the folder; what installing and removing go by. */
  protected async checkRunning(ids: string[], list?: readonly ProcessInfo[]): Promise<Record<string, boolean>> {
    const paths = exePaths(list ?? (await this.processes()));
    const inUse = foldersInUse(paths, ids.map((id) => this.installer.toolDir(id)));
    return Object.fromEntries(ids.map((id, i) => [id, inUse[i] === true]));
  }

  protected async processes(): Promise<ProcessInfo[]> {
    if (this.options.processes) return this.options.processes();
    if (this.options.runningPaths) return (await this.options.runningPaths()).map((path) => ({ pid: 0, name: basename(path), path, started: null }));
    return runningProcesses();
  }

  protected async runningPaths(): Promise<string[]> {
    return exePaths(await this.processes());
  }

  /** Layers 1 and 2 (running.ts): the processes known to be this tool, alive, run from its folder, not found a stranger. */
  protected knownProcesses(tool: string, folderOf = tool): RunningRecord[] {
    return this.records(tool, folderOf).filter((r) => !this.strangers.has(`${r.pid} ${r.exe}`));
  }

  private records(tool: string, folderOf = tool): RunningRecord[] {
    let dir: string;
    try {
      dir = this.installer.toolDir(folderOf);
    } catch {
      return [];
    }
    const own = readOwnRunning(ownRunningFile(tool, this.options.env, readSettings(this.options.env).studioDataDir));
    const all = [...(own ? [own] : []), ...this.launched.alive(tool)].filter((r) => inFolder(r.exe, dir) && pidAlive(r.pid));
    return all.filter((r, i) => all.findIndex((o) => o.pid === r.pid) === i);
  }

  /**
   * The cards' 正在运行: Windows asked each time, for the tools layers 1 and 2 do not know and to see that a record's pid
   * is still that program's. The records are read once Windows has answered: a tool opened or closed meanwhile counts.
   */
  protected async quickRunning(ids: string[]): Promise<Record<string, boolean>> {
    const list = await this.processes();
    // Not asked (no PowerShell): what was found out before stays.
    if (list.length) for (const id of ids) for (const r of this.records(id)) this.strangers[isStranger(r, list, this.installer.toolDir(id)) ? "add" : "delete"](`${r.pid} ${r.exe}`);
    const inUse = await this.checkRunning(ids, list);
    return Object.fromEntries(ids.map((id) => [id, inUse[id] === true || this.knownProcesses(id).length > 0]));
  }

  /**
   * Asks the server for the channels and their manifests, and the machine which tools run. 2026-10-30 (the user: every
   * time the window came forward it read 正在连接 and 更新到 went grey): with an answer already in hand it asks again in
   * the background — the page keeps the last answer, its buttons usable, until a new one comes or the server fails —
   * and `focus` (the window coming forward) asks the server only when the last answer is older than FOCUS_RECHECK_MS.
   */
  async refresh(opts: { focus?: boolean } = {}): Promise<void> {
    const local = async () => {
      const ids = this.toolIds();
      const [running] = await Promise.all([this.quickRunning(ids), this.lookAtStudio()]);
      this.running = running;
    };
    const client = this.client;
    if (!client) {
      await local();
      this.changed();
      return;
    }
    if (opts.focus === true && this.channels && this.connection.state === "online" && Date.now() - this.lastServerCheck < FOCUS_RECHECK_MS) {
      await local();
      this.changed();
      return;
    }
    // 正在连接 only while there is nothing to show yet (the first time, after a login, or after it failed).
    if (!this.channels || this.connection.state !== "online") this.connection = { state: "checking", message: null };
    // The profile (账号, and the face at the foot of the pages) alongside; its failure does not stop the tools.
    const profile = this.account ? this.readProfile(this.account) : null;
    this.changed();
    try {
      const channels = await client.channels();
      const channel = this.channel();
      for (const id of new Set([...Object.keys(channels.stable), ...Object.keys(channels.test)])) {
        const v = channelVersion(channels, channel, id);
        // The platform's own manifest too: its notes are shown under 平台更新.
        if (!v || this.manifests.has(`${id}@${v}`)) continue;
        try {
          this.manifests.set(`${id}@${v}`, await client.summary(id, v));
        } catch (err) {
          if (err instanceof PlatformError && err.code === "unauthorized") throw err;
          // One broken manifest does not hide the other tools; installing that one says what is wrong.
        }
      }
      if (this.client !== client) return;
      this.channels = channels;
      this.connection = { state: "online", message: null };
      this.lastServerCheck = Date.now();
    } catch (err) {
      if (this.client !== client) return;
      const text = this.failed(err);
      if (this.account) this.connection = { state: "offline", message: text };
    }
    await profile;
    await local();
    this.changed();
  }
}
