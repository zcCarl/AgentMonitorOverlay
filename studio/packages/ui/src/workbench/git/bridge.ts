import type { WorkbenchGitBridge, WorkbenchGitResult } from "../../../../app/src/workbench-git/contracts.js";

export type { WorkbenchGitAction, WorkbenchGitRepository, GitWorktree } from "../../../../app/src/workbench-git/contracts.js";

export function getWorkbenchGit(): WorkbenchGitBridge | undefined {
  return (window.amo as (typeof window.amo & { workbenchGit?: WorkbenchGitBridge }))?.workbenchGit;
}

export function gitResult<T>(result: WorkbenchGitResult<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}
