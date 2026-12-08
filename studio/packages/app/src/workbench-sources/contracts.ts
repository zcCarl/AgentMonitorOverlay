import type { Task, TaskIssueSource } from "@amo-studio/protocol";

export type IssueProvider = TaskIssueSource["provider"];
export type IssueFilter = "open" | "closed" | "all";

export interface IssueQuery {
  provider: IssueProvider;
  scope: string;
  query?: string;
  state?: IssueFilter;
  cursor?: string;
}

export interface SourceIssue {
  /** Stable provider identity. GitHub's repository issue number is separate. */
  id: string;
  sourceId: string;
  reference: string;
  title: string;
  body: string;
  url: string;
  state: string;
  updatedAt: string;
  imported?: { taskId: string; workspaceId: string; archived: boolean };
}

export interface IssueImport {
  provider: IssueProvider;
  scope: string;
  id: string;
  workspaceId: string;
}

export interface LinearIssueTeam { id: string; key: string; name: string; }
export interface SourcesPage<T> { items: T[]; nextCursor: string | null; partial?: boolean; }
export interface SourcesStatus { linearConnected: boolean; linearError?: string; }
export interface IssueImportResult { task: Task; created: boolean; }
export type SourcesResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface WorkbenchSourcesBridge {
  status(): Promise<SourcesResult<SourcesStatus>>;
  connectLinear(key: string): Promise<SourcesResult<SourcesStatus>>;
  disconnectLinear(): Promise<SourcesResult<SourcesStatus>>;
  teams(cursor?: string): Promise<SourcesResult<SourcesPage<LinearIssueTeam>>>;
  list(query: IssueQuery): Promise<SourcesResult<SourcesPage<SourceIssue>>>;
  importIssue(input: IssueImport): Promise<SourcesResult<IssueImportResult>>;
}
