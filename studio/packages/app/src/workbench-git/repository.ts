import type { WorkbenchGitOutcome, WorkbenchGitRepository } from "./contracts.js";
import { parseGitAction, prepareGitAction, type GitWorkspace } from "./actions.js";
import { git, openRepository, pathKey, readRepository } from "./git.js";

type AuditEvent = { time: string; workspaceId: string; action: string; result: "cancelled" | "done" | "failed" };

interface WorkbenchGitOptions {
  workspaces: () => Promise<readonly GitWorkspace[]>;
  confirm: (detail: string, label: string) => Promise<boolean>;
  audit?: (event: AuditEvent) => Promise<void>;
}

export class WorkbenchGit {
  private readonly busy = new Set<string>();

  constructor(private readonly options: WorkbenchGitOptions) {}

  private async workspace(id: unknown) {
    const workspaces = await this.options.workspaces();
    const workspace = workspaces.find((entry) => entry.id === id && !entry.archivedAt && !entry.builtin);
    if (!workspace) throw new Error("找不到此 AMO 项目，或项目已经归档。");
    return { workspace, workspaces, repo: await openRepository(workspace.path) };
  }

  async read(id: unknown): Promise<WorkbenchGitRepository> {
    return readRepository((await this.workspace(id)).repo);
  }

  async execute(id: unknown, input: unknown): Promise<WorkbenchGitOutcome> {
    const action = parseGitAction(input);
    const before = await this.workspace(id);
    const key = pathKey(before.repo.commonDir);
    if (this.busy.has(key)) throw new Error("这个仓库已有一个 Git 操作正在确认或执行。");
    this.busy.add(key);
    const audit = async (result: AuditEvent["result"]) => {
      // Git has already told us whether it wrote successfully. Logging cannot turn that result into a failed action.
      try { await this.options.audit?.({ time: new Date().toISOString(), workspaceId: before.workspace.id, action: action.kind, result }); }
      catch (error) { console.error("[workbench Git] audit log:", error); }
    };
    try {
      const info = await readRepository(before.repo);
      const planned = await prepareGitAction(before.repo, info, action, before.workspaces);
      const detail = [
        "项目：" + before.workspace.name,
        "仓库：" + info.root,
        "分支：" + (info.branch ?? "分离的 HEAD"),
        "",
        planned.detail,
      ].join("\n");
      if (!await this.options.confirm(detail, planned.label)) {
        await audit("cancelled");
        return { performed: false };
      }
      const after = await this.workspace(id);
      const current = await readRepository(after.repo);
      if (key !== pathKey(after.repo.commonDir) || pathKey(before.repo.cwd) !== pathKey(after.repo.cwd)
        || info.head !== current.head || info.branch !== current.branch || info.merging !== current.merging) {
        throw new Error("仓库或分支在确认期间已变化，请刷新后重新操作。");
      }
      const ready = await prepareGitAction(after.repo, current, action, after.workspaces);
      if (ready.evidence !== planned.evidence || JSON.stringify(ready.args) !== JSON.stringify(planned.args)) {
        throw new Error("确认的 Git 操作条件已变化，请刷新后重试。");
      }
      // Stage operations are relative to the selected project's folder. All other operations concern the displayed repository.
      const cwd = action.kind === "stage" || action.kind === "unstage" ? after.repo.cwd : current.root;
      await git(cwd, ready.args, true);
      await audit("done");
      return { performed: true, ...(ready.worktreePath ? { worktreePath: ready.worktreePath } : {}) };
    } catch (error) {
      await audit("failed");
      throw error;
    } finally {
      this.busy.delete(key);
    }
  }
}
