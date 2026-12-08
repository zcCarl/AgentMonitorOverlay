import type { SourcesResult, WorkbenchSourcesBridge } from "../../../../app/src/workbench-sources/contracts.js";
export type { IssueProvider, IssueQuery, IssueFilter, SourceIssue, LinearIssueTeam, SourcesPage, SourcesStatus, WorkbenchSourcesBridge } from "../../../../app/src/workbench-sources/contracts.js";

export function getWorkbenchSources(): WorkbenchSourcesBridge | undefined {
  return (window.amo as (typeof window.amo & { workbenchSources?: WorkbenchSourcesBridge }))?.workbenchSources;
}

export function unwrap<T>(value: SourcesResult<T>): T {
  if (!value.ok) throw new Error(value.error);
  return value.value;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "事项来源暂时不可用。";
}
