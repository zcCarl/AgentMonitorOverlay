export interface GitWorktree {
  path: string;
  branch: string | null;
  head: string | null;
  main: boolean;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
}

export interface WorkbenchGitRepository {
  root: string;
  branch: string | null;
  head: string | null;
  branches: { ref: string; name: string; remote: boolean }[];
  remotes: { name: string; fetchUrl: string; pushUrl: string }[];
  worktrees: GitWorktree[];
  merging: boolean;
}

export type WorkbenchGitAction =
  | { kind: "createWorktree"; path: string; branch: string; base: string }
  | { kind: "addWorktree"; path: string; branch: string }
  | { kind: "removeWorktree"; path: string }
  | { kind: "stage" | "unstage"; paths: string[] }
  | { kind: "commit"; message: string }
  | { kind: "fetch"; remote: string }
  | { kind: "pull" | "push"; remote: string; branch: string }
  | { kind: "merge"; ref: string }
  | { kind: "abortMerge" }
  | { kind: "switchBranch"; branch: string };

export type WorkbenchGitOutcome = { performed: boolean; worktreePath?: string };
export type WorkbenchGitResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface WorkbenchGitBridge {
  read(workspaceId: string): Promise<WorkbenchGitResult<WorkbenchGitRepository>>;
  execute(workspaceId: string, action: WorkbenchGitAction): Promise<WorkbenchGitResult<WorkbenchGitOutcome>>;
}
