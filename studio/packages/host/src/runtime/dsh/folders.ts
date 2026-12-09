import type { FolderAccessStatus, Id } from "@amo-studio/protocol";
import type { RuntimeCore } from "../runtime.js";
import type { FolderAccess, FolderAccessState } from "./folder-access.js";
import type { DshPermissionMode } from "./install.js";

/** The folder-access notice's words for each step of setting a folder up (`extra`: what the step adds). */
function folderAccessMessage(state: "offered" | "running" | "done" | "failed", path: string, extra = ""): string {
  switch (state) {
    case "offered":
      return extra === "full-control"
        ? `DSH 的「工作区可写」沙箱在「${path}」上设不起来：Windows 里你对这个文件夹没有可继承的「完全控制」权限（一般只有「修改」），沙箱要给它设的权限设不上，于是命令会一条条来要你批准，或者写不进里面已有的文件夹。「设置权限」会给你自己加上这个文件夹及其子文件夹的完全控制（原来的权限先备份），并处理好里面的 exe；沙箱的防护不变。不想管这些，把权限换成「完全访问」即可。`
        : `「${path}」还没为 DSH 的「工作区可写」沙箱设置过：沙箱会把整个项目标成低完整性，之后从项目里启动的 exe（工具、编译出来的程序）都会降级运行，写不了项目外。「设置权限」会把项目里的 exe 设回正常，之后构建出新的 exe 再扫一次即可。不想管这些，把权限换成「完全访问」即可。`;
    case "running":
      return `正在设置「${path}」的权限…文件多的项目要几分钟。`;
    case "done":
      return `「${path}」的权限已设置好，DSH 的「工作区可写」沙箱可以用了${extra}；刚才没跑成的命令让它再跑一次即可。`;
    case "failed":
      return `设置「${path}」的权限没成功：${extra}`;
  }
}

/** Studio's record of a folder it set up for DSH's write sandbox (kv `dsh-folder:<path, lower case>`). */
interface FolderRecord {
  setupAt: string;
  scannedAt: string;
  exes: number;
  backup?: string;
}

/** A set-up folder is scanned for new .exe files after a write session's turn, at most this often. */
const AUTO_SCAN_MS = 10 * 60_000;

/** DSH's Windows workspace access, its setup jobs and the notices that follow them. */
export class DshFolders {
  /** Each session's folder-access notice in this run, and each folder's permissions as last read. */
  private readonly folderNotices = new Map<Id, Id>();
  private readonly folderChecks = new Map<string, Promise<FolderAccessState | null>>();
  /** The setup or scan on each folder (by lower-cased path) in this run: running, or how the last one went. */
  private readonly folderJobs = new Map<string, { job: "setup" | "scan" | "revert"; state: "running" | "done" | "failed"; error?: string }>();

  constructor(
    private readonly core: RuntimeCore,
    private readonly folderAccess: FolderAccess | null,
    private readonly scanEveryMs: number | undefined,
    private readonly turnRef: (id: Id) => { turnId?: Id },
  ) {}

  // ---- the folder's permissions for DSH's write sandbox (folder-access.ts, 2026-10-23) ----------------------------

  private folderOf(sessionId: Id): string | undefined {
    const session = this.core.store.getSession(sessionId);
    return session ? this.core.store.getWorkspace(session.workspaceId)?.path : undefined;
  }

  async checkFolder(sessionId: Id): Promise<void> {
    const path = this.folderOf(sessionId);
    if (!this.folderAccess || !path || this.folderNotices.has(sessionId)) return;
    let check = this.folderChecks.get(path);
    if (!check) this.folderChecks.set(path, (check = this.folderAccess.check(path)));
    const state = await check;
    if (state && (!state.ok || !this.folderRecord(path))) this.offerFolderFix(sessionId, path, state.ok ? "label" : "full-control");
  }

  /** The notice with 「修复文件夹权限」, once per session (DSH's error repeats on every command). */
  offerFolderFix(sessionId: Id, failed: string, why: "full-control" | "label" = "full-control"): void {
    const path = this.folderOf(sessionId);
    // Only the session's own folder is fixed from here.
    if (!this.folderAccess || !path || path.toLowerCase() !== failed.toLowerCase()) return;
    const known = this.folderNotices.get(sessionId);
    const current = known ? this.core.store.getItem(known) : undefined;
    if (current?.type === "notice" && (current.action?.state === "offered" || current.action?.state === "running")) return;
    const body = { type: "notice" as const, level: "warning" as const, key: "folder-access", message: folderAccessMessage("offered", path, why), action: { kind: "folder-access" as const, path, state: "offered" as const } };
    if (current?.type === "notice") this.core.updateItem(current.id, (it) => (it.type === "notice" ? { ...it, ...body } : it));
    else this.folderNotices.set(sessionId, this.core.appendItem(sessionId, body, { method: "dsh/folder-access", ...this.turnRef(sessionId) }).id);
  }

  /** 「设置权限」 on a session's notice: sets the session's folder up (setupFolder). */
  async fixFolderAccess(sessionId: Id): Promise<void> {
    const path = this.folderOf(sessionId);
    const notice = [...this.core.store.listItems(sessionId)].reverse().find((i) => i.type === "notice" && i.action?.kind === "folder-access");
    if (!this.folderAccess || !path || notice?.type !== "notice" || notice.action?.path.toLowerCase() !== path.toLowerCase()) {
      throw Object.assign(new Error("这个会话没有要修的文件夹权限"), { code: "bad_request" });
    }
    if (notice.action.state === "running" || notice.action.state === "done") return;
    if (!this.folderNotices.has(sessionId)) this.folderNotices.set(sessionId, notice.id);
    this.setupFolder(path);
  }

  /** Whether folders can be read and set up here (Windows). */
  get foldersAvailable(): boolean {
    return this.folderAccess !== null;
  }

  private folderRecord(path: string): FolderRecord | null {
    const kv = this.core.store.getKv(`dsh-folder:${path.toLowerCase()}`);
    if (!kv) return null;
    try {
      return JSON.parse(kv.value) as FolderRecord;
    } catch {
      return null;
    }
  }

  /** A folder as DSH's write sandbox needs it, or the setup or scan running or failed on it (FolderAccessStatus). */
  async folderStatus(path: string): Promise<Omit<FolderAccessStatus, "workspaceId" | "name" | "path">> {
    const job = this.folderJobs.get(path.toLowerCase());
    const record = this.folderRecord(path);
    const last = record ? { exes: record.exes, scannedAt: record.scannedAt, ...(record.backup ? { backup: record.backup } : {}) } : {};
    if (job?.state === "running") return { state: "running", job: job.job, ...last };
    if (!this.folderAccess) return { state: "unknown", ...last };
    // Read anew each time it is asked: the person may have changed them by hand.
    const check = this.folderAccess.check(path);
    this.folderChecks.set(path, check);
    const state = await check;
    const read = state ? { fullControl: state.ok, labelled: state.labelled } : {};
    if (job?.state === "failed") return { state: "failed", job: job.job, ...(job.error ? { error: job.error } : {}), ...read, ...last };
    return { state: !state ? "unknown" : state.ok && record ? "ready" : "unprepared", ...read, ...last };
  }

  /** Runs a setup or a scan on a folder, once at a time; the sessions on it whose notice offers the setup follow it. */
  private folderJob(path: string, job: "setup" | "scan" | "revert", work: (fa: FolderAccess) => Promise<string>): void {
    const fa = this.folderAccess;
    if (!fa) throw Object.assign(new Error("这台机器上 Studio 不处理文件夹权限（只在 Windows 上）"), { code: "bad_request" });
    const key = path.toLowerCase();
    if (this.folderJobs.get(key)?.state === "running") return;
    this.folderJobs.set(key, { job, state: "running" });
    const show = (state: "running" | "done" | "failed", extra = "") => {
      for (const id of this.folderNotices.values()) {
        const it = this.core.store.getItem(id);
        if (it?.type !== "notice" || it.action?.path.toLowerCase() !== key || it.action.state === "done") continue;
        this.core.updateItem(id, (x) => (x.type === "notice" && x.action ? { ...x, level: state === "done" ? "info" : "warning", message: folderAccessMessage(state, path, extra), action: { ...x.action, state } } : x));
      }
    };
    if (job === "setup") show("running");
    void work(fa)
      .then((done) => {
        this.folderJobs.set(key, { job, state: "done" });
        if (job === "setup") show("done", done);
      })
      .catch((err: unknown) => {
        this.folderChecks.delete(path);
        const error = err instanceof Error ? err.message : String(err);
        this.folderJobs.set(key, { job, state: "failed", error });
        if (job === "setup") show("failed", error);
        else this.core.log(`dsh folder scan failed for ${path}: ${error}`);
      });
  }

  /**
   * Sets a folder up for DSH's write sandbox (folder-access.ts): the person's inherited full control (old permissions
   * saved first) when missing, DSH's Low label passed on, and every .exe back to Medium.
   */
  setupFolder(path: string): void {
    this.folderJob(path, "setup", async (fa) => {
      const before = await fa.check(path);
      if (!before) throw new Error(`读不到「${path}」的权限`);
      const backup = before.ok ? undefined : await fa.grant(path);
      // Just granted, the label DSH may have set on the folder alone can now reach what is in it.
      if (backup || !before.labelled) await fa.label(path);
      const exes = await fa.exes(path);
      const after = await fa.check(path);
      this.folderChecks.set(path, Promise.resolve(after));
      if (!after?.ok) throw new Error(`改过之后读回来，你对这个文件夹仍然没有可继承的完全控制${backup ? `（原来的权限备份在 ${backup}）` : ""}`);
      const at = new Date().toISOString();
      const old = this.folderRecord(path);
      const keep = backup ?? old?.backup;
      this.core.store.setKv(`dsh-folder:${path.toLowerCase()}`, JSON.stringify({ setupAt: at, scannedAt: at, exes, ...(keep ? { backup: keep } : {}) } satisfies FolderRecord));
      return `${exes ? `，项目里的 ${exes} 个 exe 已设回正常` : ""}${backup ? `。原来的权限备份在 ${backup}（在上一级文件夹里用 icacls /restore 可以放回去）` : ""}`;
    });
  }

  /**
   * 恢复原来的权限 (2026-10-26): undoes the setup (FolderAccess.revert) — DSH's sandbox entries and the Low label go,
   * and the full control Studio granted (when its backup says it did). The folder is no longer set up. A 工作区可写
   * session in it later sets DSH's own entry and label again.
   */
  revertFolder(path: string): void {
    const record = this.folderRecord(path);
    this.folderJob(path, "revert", async (fa) => {
      const backup = await fa.revert(path, !!record?.backup);
      this.core.store.setKv(`dsh-folder:${path.toLowerCase()}`, "");
      return backup;
    });
  }

  /** Scans a set-up folder for .exe files again (new ones from a build or a pull) and sets them back to Medium. */
  scanFolder(path: string): void {
    const record = this.folderRecord(path);
    if (!record) throw Object.assign(new Error("这个项目还没设置过权限，先「设置权限」"), { code: "bad_request" });
    this.folderJob(path, "scan", async (fa) => {
      const exes = await fa.exes(path);
      this.core.store.setKv(`dsh-folder:${path.toLowerCase()}`, JSON.stringify({ ...(this.folderRecord(path) ?? record), scannedAt: new Date().toISOString(), exes } satisfies FolderRecord));
      return "";
    });
  }

  /** After a write session's turn: a set-up folder not scanned for a while is scanned again (new .exe files). */
  autoScan(sessionId: Id, permission: DshPermissionMode): void {
    const path = this.folderOf(sessionId);
    if (!this.folderAccess || !path || permission !== "workspace-write") return;
    const record = this.folderRecord(path);
    if (!record || Date.now() - Date.parse(record.scannedAt) < (this.scanEveryMs ?? AUTO_SCAN_MS)) return;
    try {
      this.scanFolder(path);
    } catch {
      // Not set up after all: nothing to scan.
    }
  }
}
