import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isHeld, renamePatiently } from "@amo-studio/account";
import { DESK_FILE_MAX, DESK_PAGE, DESK_SEED_PAGE, DESK_SERVICE_DIR, DESK_SERVICE_FILE, DESK_SNAPSHOT_DIR, experimentalEnabled, inTurn, type DeskData, type DeskEntry, type DeskFile, type DeskInfo, type DeskMove, type DeskService, type Id, type Session, type Task } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";
import { Feature } from "../../core/feature.js";
import { agentsMd, CLAUDE_MD, GITIGNORE, README_MD } from "./seed.js";
import { deskSnapshot } from "./snapshot.js";
import { isDesk, moveFolder, realFs, targetProblem, within, type MoveFs } from "./move.js";
import { SquadKeeper } from "./squads.js";
import { SEED_TEMPLATES } from "./templates.js";
import { ServiceKeeper } from "./services.js";
import { STUDIO } from "../../runtime/runtime.js";

/** Where the person put the folder (absent: the default). */
export const DESK_FOLDER_KEY = "desk:folder";
/** The 工作台主控 task. groups.ts reads it too: that task's sessions get the desk tools. */
export const DESK_TASK_KEY = "desk:task";

/** Waits after a change of AMO before _amo/ is written again, and after a file change before it is said and committed. */
const SNAPSHOT_DELAY = 1500;
/** How long a save waits for a file another program has open (R4-37), and how often one of _amo/ is tried again by itself. */
const HELD_MS = 1000;
const HELD_TRIES = 20;
/** A temp file not needed any more; it may be the one held, and what went wrong before is what to say. */
const discard = (tmp: string) => {
  try {
    rmSync(tmp, { force: true });
  } catch {
    // Left: the next save of the file writes over it, and the page does not list it (WRITING).
  }
};
const FILES_DELAY = 400;
const COMMIT_DELAY = 5000;
/** What the page cannot reach: git's own files. */
const HIDDEN = /^\.git(\/|$)/;
/**
 * A file being written: ours (`x.<pid>.tmp`) and the agents' (Claude writes `x.tmp.<pid>.<hash>` and renames it, seen in
 * the 12-02 real-model run, where they showed up in the commit message; DSH: `.x.<pid>.<uuid>.tmpdir/`). Not said, not
 * listed, not named in a commit.
 */
const WRITING = /\.tmp(dir)?(\.[\w.-]*)?(\/|$)/;

const posix = (p: string) => p.split(sep).join("/");

/** The persisted workspace, page files, snapshots, and their watcher. */
export class DeskFiles extends Feature<"config" | "projects" | "sessions" | "tasks" | "canvases"> {
  protected watcher: FSWatcher | null = null;
  private watching = "";
  private snapshotTimer: NodeJS.Timeout | null = null;
  private filesTimer: NodeJS.Timeout | null = null;
  private commitTimer: NodeJS.Timeout | null = null;
  private changed = new Set<string>();
  private committing: Promise<void> = Promise.resolve();

  /** 小队 (R3-4 第一批, 2026-12-03, plans/desk-squads.md): templates, records, reports, _amo/squads.json. */
  readonly squads = new SquadKeeper({
    store: () => this.store,
    folder: () => this.folder(),
    ready: () => this.enabled() && this.info().ready,
    changed: () => this.scheduleSnapshot(),
    log: (line) => this.log(line),
  });

  /** 工作台服务 (R3-21 C, plans/done/desk-components.md): 服务/<name>/service.json, run by the Host. */
  readonly services = new ServiceKeeper({
    store: () => this.store,
    folder: () => this.folder(),
    ready: () => this.enabled() && this.info().ready,
    logDir: () => join(this.store.path === ":memory:" ? tmpdir() : dirname(this.store.path), "logs", "desk-services"),
    publish: (services) => this.publish({ type: "desk.services", services }),
    log: (line) => this.log(line),
  });

  /** For the routes: refused while 工作台 is off. */
  serviceKeeper(): ServiceKeeper {
    this.requireEnabled();
    return this.services;
  }

  enabled(): boolean {
    return experimentalEnabled(this.f.config.experimentalFeatures(), "desk");
  }

  protected requireEnabled(): void {
    if (!this.enabled()) throw new HostError("bad_request", "工作台没有打开：在 设置 → 测试功能 里打开「工作台」");
  }

  /**
   * `desk` in Studio's data folder (R3-1, the user 12-02: 工作台功能正式开启时，默认用 amo 的 data 文件夹，但是可以设置成别的) —
   * beside the database, not the data folder itself (the database and host-token are there); an ASCII name. Before, it
   * was 文档\AMO 工作台, joined onto the home folder, which missed a 文档 the system had moved (D:\MyDoc\Doc). Tests and
   * e2e get their own place.
   */
  defaultFolder(): string {
    if (process.env.AMO_STUDIO_DESK_DIR) return process.env.AMO_STUDIO_DESK_DIR;
    if (this.store.path === ":memory:") return join(tmpdir(), `amo-studio-test-desk-${process.pid}`);
    return join(dirname(this.store.path), "desk");
  }

  /**
   * A 工作台 made before the default moved (R3-1) stays where it is: its folder — the project its 主控 task runs in, else
   * the old default when that one is set up — is kept as the person's choice. Once, at the Host's start.
   */
  protected keepOldFolder(): void {
    if (this.store.getKv(DESK_FOLDER_KEY)?.value) return;
    const id = this.store.getKv(DESK_TASK_KEY)?.value;
    const task = id ? this.store.getTask(id) : undefined;
    let old = task ? this.store.getWorkspace(task.workspaceId)?.path : undefined;
    const legacy = join(homedir(), "Documents", "AMO 工作台");
    if (!old && !process.env.AMO_STUDIO_DESK_DIR && process.env.AMO_STUDIO_TEST !== "1" && isDesk(legacy)) old = legacy;
    if (old && resolve(old).toLowerCase() !== resolve(this.defaultFolder()).toLowerCase()) {
      this.store.setKv(DESK_FOLDER_KEY, old);
      this.log(`desk: kept the 工作台 where it is: ${old} (the default is ${this.defaultFolder()} now)`);
    }
  }

  folder(): string {
    return this.store.getKv(DESK_FOLDER_KEY)?.value || this.defaultFolder();
  }

  taskId(): Id | null {
    const id = this.store.getKv(DESK_TASK_KEY)?.value;
    const task = id ? this.store.getTask(id) : undefined;
    return task && !task.archivedAt ? task.id : null;
  }

  protected workspaceId(): Id | null {
    const want = resolve(this.folder()).toLowerCase();
    return this.store.listWorkspaces().find((w) => !w.archivedAt && resolve(w.path).toLowerCase() === want)?.id ?? null;
  }

  info(): DeskInfo {
    const folder = this.folder();
    return { folder, defaultFolder: this.defaultFolder(), ready: existsSync(join(folder, ".git")) && existsSync(join(folder, "AGENTS.md")), workspaceId: this.workspaceId(), taskId: this.taskId() };
  }

  /** Tests: the file operations a move uses (failures put in). */
  moveFs: MoveFs = realFs;

  /**
   * 设置 → 工作台文件夹 (R3-1, 2026-12-02): where the 工作台 is. Not set up yet: only remembered. Set up: moved there whole
   * (move.ts: its .git with it; nothing lost when it fails), or — when the place is a 工作台 already — that one is used
   * and neither is touched. Its project follows, AGENTS.md's path too. The sessions working in it ran in the old folder
   * (Claude keeps a conversation by the folder it ran in, Codex and DSH keep the folder in the thread): they are archived
   * first — which also closes their processes, which hold the folder on Windows — and the 主控 task goes on in a new
   * session on the model of its latest one, told where it is now. Refused while one of them is in a turn.
   */
  async setFolder(input: { folder?: unknown }): Promise<DeskInfo> {
    this.requireEnabled();
    const raw = input.folder;
    if (raw !== null && raw !== undefined && raw !== "" && (typeof raw !== "string" || !isAbsolute(raw.trim()))) throw new HostError("bad_request", "folder 要写完整路径，比如 D:\\AMO-Desk");
    const chosen = typeof raw === "string" && raw.trim() ? resolve(raw.trim()) : "";
    const from = resolve(this.folder());
    const to = resolve(chosen || this.defaultFolder());
    const remember = () => {
      if (chosen && chosen.toLowerCase() !== resolve(this.defaultFolder()).toLowerCase()) this.store.setKv(DESK_FOLDER_KEY, chosen);
      else this.store.deleteKv(DESK_FOLDER_KEY);
    };
    if (from.toLowerCase() === to.toLowerCase() || !isDesk(from)) {
      remember();
      this.publish({ type: "desk.changed", paths: [] });
      return this.info();
    }
    if (within(to, from) || within(from, to)) throw new HostError("bad_request", `新位置不能在现在的工作台文件夹里面，也不能是它的上一级：${to}`);
    const adopt = isDesk(to);
    const problem = adopt ? null : targetProblem(to);
    if (problem) throw new HostError("conflict", problem);
    const wsId = this.workspaceId();
    const taken = this.store.listWorkspaces().find((w) => !w.archivedAt && w.id !== wsId && resolve(w.path).toLowerCase() === to.toLowerCase());
    if (taken) throw new HostError("conflict", `${to} 已经是项目「${taken.name}」了：换一个文件夹`);
    const working = wsId ? this.store.listSessions().filter((x) => x.workspaceId === wsId && !x.archivedAt) : [];
    const moving = working.find((x) => inTurn(x.status));
    if (moving) throw new HostError("conflict", `主控的会话「${moving.title || moving.id}」还在跑：等这一轮做完，或者在对话里停下，再搬`);

    // The 主控 task's session to go on from: its latest main one.
    const taskId = this.taskId();
    const last = working.filter((x) => x.taskId === taskId && x.kind !== "sub").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    // Quiet: what is pending goes into the history first; no save, watcher, timer or git holds the folder.
    await Promise.allSettled(this.saving.values());
    if (this.commitTimer) {
      clearTimeout(this.commitTimer);
      this.commitTimer = null;
      await this.commit("工作台：搬家前");
    }
    await this.committing;
    this.close();
    // Archived first: their processes close (on Windows a process's working folder cannot be renamed).
    const archived: Session[] = [];
    for (const x of working.filter((w) => w.kind !== "sub")) {
      if (this.store.getSession(x.id)?.archivedAt) continue;
      await this.f.sessions.archive(x.id);
      archived.push(x);
    }
    // Its services too: they run in the folder. The autostart ones start again where it is then (startWatching).
    await this.services.pause();
    let leftover: string | null = null;
    try {
      if (!adopt) leftover = (await moveFolder(from, to, this.moveFs)).leftover;
    } catch (err) {
      for (const x of archived) await this.f.sessions.unarchive(x.id).catch(() => undefined);
      this.startWatching();
      throw err;
    }
    if (wsId) this.publish({ type: "workspace.upserted", workspace: this.store.setWorkspacePath(wsId, to) });
    remember();
    if (!adopt) {
      // AGENTS.md names its folder (the first files were written with it): the new one now.
      const rules = join(to, "AGENTS.md");
      const text = readFileSync(rules, "utf8");
      if (text.includes(from)) writeFileSync(rules, text.split(from).join(to));
    }
    this.squads.repath();
    if (!adopt) this.services.repath(from, to);
    // The folder is at its new place for good: where it is must not be lost with the power (R4-18).
    this.store.flush();
    this.lastSnapshot.clear();
    this.writeSnapshot();
    this.startWatching();
    if (!adopt) await this.commit(`工作台：从 ${from} 搬到这里`);
    let sessionId: Id | null = null;
    if (taskId && last) {
      const { mcp: _mcp, ...options } = last.options ?? {};
      const said = [
        `【工作台搬家】工作台文件夹${adopt ? "换成了" : "从"} ${adopt ? to : `${from} 搬到了 ${to}`}${adopt ? `（原来在 ${from}）` : ""}。`,
        `之前的主控会话是在旧位置里开的，换了位置接不上，已经归档（在任务页还能看）：${archived.filter((x) => x.taskId === taskId).map((x) => `「${x.title || x.id}」`).join("、")}。`,
        "先读这个文件夹里的 AGENTS.md 和 README.md，看看各区域的记录，接着做；做完告诉人你接上了哪些事。",
      ].join("\n");
      const started = await this.f.tasks.addSession(taskId, { profileId: last.profileId, options, ...(last.title ? { title: last.title } : {}), text: said }, STUDIO);
      sessionId = started.id;
    }
    this.publish({ type: "desk.changed", paths: [] });
    const moved: DeskMove = { from, to, adopted: adopt, archived: archived.map((x) => x.id), sessionId, leftover };
    this.log(`desk: moved ${from} -> ${to}${adopt ? " (a 工作台 was there: used as it is)" : ""}; archived ${archived.length}; new session ${sessionId ?? "-"}${leftover ? `; left ${leftover}` : ""}`);
    return { ...this.info(), moved };
  }

  /**
   * Makes the folder ready: the folder, its git, the first files where there are none (never over the person's),
   * _amo/, and the project 工作台 the 主控's sessions run in.
   */
  async setup(): Promise<DeskInfo> {
    this.requireEnabled();
    const folder = this.folder();
    mkdirSync(folder, { recursive: true });
    const seed: Array<[string, string]> = [
      ["AGENTS.md", agentsMd(folder)],
      ["CLAUDE.md", CLAUDE_MD],
      ["README.md", README_MD],
      [DESK_PAGE, DESK_SEED_PAGE],
      [".gitignore", GITIGNORE],
    ];
    for (const [name, text] of seed) if (!existsSync(join(folder, name))) writeFileSync(join(folder, name), text);
    if (!existsSync(join(folder, ".git"))) {
      // The two 小队模板 a new 工作台 starts with (R3-4); one set up before gets them when the 小队 panel first opens.
      mkdirSync(join(folder, "小队模板"), { recursive: true });
      for (const [name, text] of SEED_TEMPLATES) if (!existsSync(join(folder, "小队模板", name))) writeFileSync(join(folder, "小队模板", name), text);
    }
    this.writeSnapshot();
    if (!existsSync(join(folder, ".git"))) {
      await this.git(["init", "-q"]);
      await this.commit("工作台：开始");
    }
    const { workspace, added } = this.f.projects.ensureWorkspace({ path: folder, name: "工作台", description: "AMO 工作台的文件夹（设置 → 测试功能 「工作台」）：工作台主控在这里工作，规则在 AGENTS.md。" });
    if (added) this.publish({ type: "workspace.upserted", workspace });
    this.startWatching();
    this.publish({ type: "desk.changed", paths: [] });
    return this.info();
  }

  /** The task just made in the 工作台 project becomes the 工作台主控: remembered, and pinned at the top of the list. */
  markTask(input: { taskId?: unknown }): DeskInfo {
    this.requireEnabled();
    if (typeof input.taskId !== "string") throw new HostError("bad_request", "taskId is required");
    const task = this.requireTask(input.taskId);
    if (task.workspaceId !== this.workspaceId()) throw new HostError("bad_request", "工作台主控的任务要建在项目「工作台」（工作台文件夹）里");
    this.store.transaction(() => this.saveLeadTask(task.id));
    this.publish({ type: "desk.changed", paths: [] });
    return this.info();
  }

  /** Validate and register the task before its first session is started, as one database operation. */
  createLeadTask(workspaceId: Id, create: () => Task): Task {
    this.requireEnabled();
    if (workspaceId !== this.workspaceId()) throw new HostError("bad_request", "工作台主控的任务要建在项目「工作台」（工作台文件夹）里");
    if (this.taskId()) throw new HostError("conflict", "工作台已经有主控，请打开现有主控");
    const task = this.store.transaction(() => {
      const created = create();
      this.saveLeadTask(created.id);
      return created;
    });
    this.publish({ type: "desk.changed", paths: [] });
    return task;
  }

  private saveLeadTask(id: Id): void {
    this.store.setKv(DESK_TASK_KEY, id);
    const pinned = this.f.config.settings().pinnedTasks ?? [];
    if (!pinned.includes(id)) this.f.config.updateSettings({ pinnedTasks: [id, ...pinned] });
  }

  // ---- the page's bridge

  /** A path of the folder from the page or an agent: inside it, not git's own files. */
  private inside(path: unknown): { abs: string; rel: string } {
    if (typeof path !== "string") throw new HostError("bad_request", "path is required");
    const root = resolve(this.folder());
    const abs = resolve(root, path.replace(/^[\\/]+/, ""));
    const rel = posix(relative(root, abs));
    if (rel.startsWith("..") || isAbsolute(rel) || HIDDEN.test(rel)) throw new HostError("bad_request", `${path} 不在工作台文件夹里`);
    return { abs, rel };
  }

  readFile(path: unknown): DeskFile {
    this.requireEnabled();
    const { abs, rel } = this.inside(path);
    if (!existsSync(abs) || !statSync(abs).isFile()) throw new HostError("not_found", `工作台里没有 ${rel}`);
    const st = statSync(abs);
    if (st.size > DESK_FILE_MAX) throw new HostError("bad_request", `${rel} 太大（${st.size} 字节）`);
    return { path: rel, text: readFileSync(abs, "utf8"), mtime: st.mtimeMs };
  }

  /** Saves on their way, by file (Windows: any case). */
  private saving = new Map<string, Promise<DeskFile | void>>();

  /**
   * The text goes beside the file and is renamed over it. Windows refuses that while any program has the file open (git
   * committing, an antivirus, an editor): tried again for a second (R4-37, 2026-12-09: the page got a bare 500). One
   * save of a file at a time, as they came, so an earlier one that waited does not go in over a later one.
   */
  async writeFile(input: { path?: unknown; text?: unknown }): Promise<DeskFile> {
    this.requireEnabled();
    const { abs, rel } = this.inside(input.path);
    if (rel === "" || rel.startsWith(`${DESK_SNAPSHOT_DIR}/`) || rel === DESK_SNAPSHOT_DIR) throw new HostError("bad_request", `${DESK_SNAPSHOT_DIR}/ 是 Studio 写的，只读`);
    if (typeof input.text !== "string") throw new HostError("bad_request", "text is required");
    if (Buffer.byteLength(input.text) > DESK_FILE_MAX) throw new HostError("bad_request", "text is too long");
    if (existsSync(abs) && statSync(abs).isDirectory()) throw new HostError("bad_request", `${rel} 是文件夹，不能当文件存`);
    const text = input.text;
    return this.saveInOrder(rel, () => this.replaceFile(rel, text));
  }

  async setServiceAutostart(name: string, autostart: unknown): Promise<DeskService> {
    const keeper = this.serviceKeeper();
    if (!/^[a-z0-9-]+$/.test(name) || typeof autostart !== "boolean")
      throw new HostError("bad_request", "服务名或自动启动设置无效");
    const path = `${DESK_SERVICE_DIR}/${name}/${DESK_SERVICE_FILE}`;
    await this.saveInOrder(path, async () => {
      keeper.reload([path]);
      const current = keeper.list().find((s) => s.name === name);
      if (!current) throw new HostError("not_found", `没有服务 ${name}`);
      if (current.problem) throw new HostError("conflict", current.problem);
      const previous = this.readFile(path).text;
      const raw = JSON.parse(previous.replace(/^\uFEFF/, "")) as Record<string, unknown>;
      if (raw.autostart !== autostart) await this.replaceFile(path, `${JSON.stringify({ ...raw, autostart }, null, 2)}\n`, previous);
    });
    keeper.reload([path]);
    const current = keeper.list().find((s) => s.name === name);
    if (!current) throw new HostError("not_found", `没有服务 ${name}`);
    return current;
  }

  private async saveInOrder<T extends DeskFile | void>(rel: string, save: () => Promise<T>): Promise<T> {
    const key = rel.toLowerCase();
    const before = this.saving.get(key);
    const mine = before ? before.then(save, save) : save();
    this.saving.set(key, mine);
    try {
      return await mine;
    } finally {
      if (this.saving.get(key) === mine) this.saving.delete(key);
    }
  }

  private async replaceFile(rel: string, text: string, previous?: string): Promise<DeskFile> {
    // Where the folder is now: it may have moved while this one waited.
    const { abs } = this.inside(rel);
    mkdirSync(dirname(abs), { recursive: true });
    const tmp = `${abs}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, text);
      if (previous !== undefined && readFileSync(abs, "utf8") !== previous) throw new HostError("conflict", `${rel} 已改，请再勾一次`);
      await renamePatiently(tmp, abs, HELD_MS, previous === undefined ? undefined : async (ms) => {
        await new Promise<void>((done) => setTimeout(done, ms));
        if (readFileSync(abs, "utf8") !== previous) throw new HostError("conflict", `${rel} 已改，请再勾一次`);
      });
    } catch (err) {
      discard(tmp);
      if (isHeld(err)) throw new HostError("conflict", `${rel} 没存进去：它正被别的程序占着（编辑器、杀毒软件…），或者是只读的。关掉占着它的程序，或者过一会儿再存。（${(err as NodeJS.ErrnoException).code}）`);
      throw err;
    }
    return { path: rel, text, mtime: statSync(abs).mtimeMs };
  }

  list(dir: unknown): DeskEntry[] {
    this.requireEnabled();
    const { abs, rel } = this.inside(typeof dir === "string" ? dir : "");
    if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new HostError("not_found", `工作台里没有文件夹 ${rel || "/"}`);
    return readdirSync(abs, { withFileTypes: true })
      .filter((e) => e.name !== ".git" && !WRITING.test(e.name))
      .map((e) => {
        const st = statSync(join(abs, e.name));
        return { name: e.name, path: rel ? `${rel}/${e.name}` : e.name, dir: e.isDirectory(), size: e.isDirectory() ? 0 : st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  }

  protected scheduleSnapshot(): void {
    if (this.snapshotTimer || !this.watcher) return;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.publishSnapshot();
    }, SNAPSHOT_DELAY);
    this.snapshotTimer.unref?.();
  }

  protected publishSnapshot(): void {
    try {
      // The page hears of it as a change of _amo/ (its amo.on("amo")) — only when what it says changed.
      const paths = this.writeSnapshot();
      if (paths.length) this.publish({ type: "desk.changed", paths });
    } catch (err) {
      this.log(`desk: _amo/ not written: ${String(err)}`);
    }
  }

  private lastSnapshot = new Map<string, string>();
  /** Times in a row one of _amo/ was held by another program. */
  private snapshotHeld = 0;

  /** The files of _amo/ as AMO is now, by name (snapshot.ts, squads.ts). */
  private snapshotFiles(): DeskData {
    return { ...deskSnapshot({ workspaces: this.store.listWorkspaces(), topics: this.store.listTopics(), tasks: this.store.listTasks(), sessions: this.store.listSessions(), profiles: this.profiles }), "squads.json": this.squads.snapshot() };
  }

  /** The same for a page's amo.data (R3-21 B), without the disk; `files` (names, with commas): only those. */
  snapshot(files?: string | null): DeskData {
    this.requireEnabled();
    const all = this.snapshotFiles();
    if (!files) return all;
    const names = files.split(",");
    return Object.fromEntries(Object.entries(all).filter(([name]) => names.includes(name)));
  }

  /**
   * _amo/: what AMO knows now. Answers the files whose content changed (generatedAt aside). One another program has open
   * (an agent reading it) is left as it was and written with the next snapshot, which then comes by itself (R4-37).
   */
  writeSnapshot(): string[] {
    const dir = join(this.folder(), DESK_SNAPSHOT_DIR);
    mkdirSync(dir, { recursive: true });
    const files = this.snapshotFiles();
    const changed: string[] = [];
    let held: unknown = null;
    for (const [name, value] of Object.entries(files)) {
      const { generatedAt: _at, ...rest } = value as { generatedAt?: string };
      const key = `${dir}|${name}`;
      const same = JSON.stringify(rest);
      if (this.lastSnapshot.get(key) === same && existsSync(join(dir, name))) continue;
      const tmp = join(dir, `${name}.${process.pid}.tmp`);
      try {
        writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`);
        renameSync(tmp, join(dir, name));
      } catch (err) {
        discard(tmp);
        if (!isHeld(err)) throw err;
        held = err;
        continue;
      }
      this.lastSnapshot.set(key, same);
      changed.push(`${DESK_SNAPSHOT_DIR}/${name}`);
    }
    this.snapshotHeld = held ? this.snapshotHeld + 1 : 0;
    if (this.snapshotHeld === HELD_TRIES) this.log(`desk: _amo/ still held by another program: ${String(held)}`);
    if (held && this.snapshotHeld < HELD_TRIES) this.scheduleSnapshot();
    return changed;
  }

  /** Watches the folder while 工作台 is on and the folder ready; stops otherwise (and when the folder moved). */
  protected startWatching(): void {
    this.services.sync();
    const folder = this.folder();
    const want = this.enabled() && existsSync(join(folder, ".git"));
    if (this.watcher && (!want || this.watching !== folder)) {
      this.watcher.close();
      this.watcher = null;
    }
    if (!want || this.watcher) return;
    try {
      this.watcher = watch(folder, { recursive: true }, (_kind, name) => {
        if (!name) return;
        const rel = posix(String(name));
        if (HIDDEN.test(rel) || WRITING.test(rel) || rel.startsWith(`${DESK_SNAPSHOT_DIR}/`) || rel === DESK_SNAPSHOT_DIR) return;
        this.changed.add(rel);
        this.scheduleFiles();
      });
      this.watcher.on("error", () => {
        this.watcher?.close();
        this.watcher = null;
      });
      this.watching = folder;
      this.scheduleSnapshot();
    } catch (err) {
      this.log(`desk: cannot watch ${folder}: ${String(err)}`);
    }
  }

  private scheduleFiles(): void {
    if (this.filesTimer) clearTimeout(this.filesTimer);
    this.filesTimer = setTimeout(() => {
      this.filesTimer = null;
      const paths = [...this.changed].sort();
      this.changed.clear();
      if (!paths.length) return;
      this.publish({ type: "desk.changed", paths });
      this.squads.reload(paths);
      this.services.reload(paths);
      this.scheduleCommit(paths);
    }, FILES_DELAY);
    this.filesTimer.unref?.();
  }

  private pendingCommit = new Set<string>();
  private scheduleCommit(paths: string[]): void {
    for (const p of paths) this.pendingCommit.add(p);
    if (this.commitTimer) clearTimeout(this.commitTimer);
    this.commitTimer = setTimeout(() => {
      this.commitTimer = null;
      // Named only what is still there (a file written and renamed away within the wait is gone).
      const done = [...this.pendingCommit].filter((p) => existsSync(join(this.folder(), p)));
      this.pendingCommit.clear();
      const names = done.slice(0, 5).join("、") + (done.length > 5 ? ` 等 ${done.length} 个` : "");
      void this.commit(`工作台：${names}`);
    }, COMMIT_DELAY);
    this.commitTimer.unref?.();
  }

  /** Everything changed, one commit; one at a time. Nothing to commit is fine. */
  private commit(message: string): Promise<void> {
    this.committing = this.committing.then(async () => {
      try {
        await this.git(["add", "-A"]);
        await this.git(["-c", "user.name=AMO 工作台", "-c", "user.email=desk@amo.local", "commit", "-q", "--no-verify", "-m", message]);
      } catch (err) {
        const text = String(err);
        if (!/nothing to commit|nothing added|no changes added/i.test(text)) this.log(`desk: commit failed: ${text.slice(0, 300)}`);
      }
    });
    return this.committing;
  }

  private git(args: string[]): Promise<string> {
    return new Promise((done, fail) => {
      execFile("git", args, { cwd: this.folder(), windowsHide: true, encoding: "utf8" }, (err, stdout, stderr) => (err ? fail(new Error(`${stderr || stdout || err.message}`)) : done(stdout)));
    });
  }

  /** Stops watching and the timers (tests; and before the folder moves). */
  close(): void {
    this.watcher?.close();
    this.watcher = null;
    for (const t of [this.snapshotTimer, this.filesTimer, this.commitTimer]) if (t) clearTimeout(t);
    this.snapshotTimer = this.filesTimer = this.commitTimer = null;
    this.changed.clear();
    this.pendingCommit.clear();
  }
}
