import { describe, expect, it, vi } from "vitest";
import { issueTaskId, type Task } from "@amo-studio/protocol";
import { GitHubIssues } from "./github.js";
import { LinearIssues } from "./linear.js";
import { WorkbenchSources, type IssuesHost } from "./service.js";

const TEAM = "a1a1a1a1-0000-4000-8000-a1a1a1a1a1a1";
const LINEAR_ISSUE = "b2b2b2b2-0000-4000-8000-b2b2b2b2b2b2";
const otherTeam = "c3c3c3c3-0000-4000-8000-c3c3c3c3c3c3";

function githubIssue(number = 15, repo = "team/amo") {
  return {
    id: 31000 + number, number, title: "Fix search", body: "Original description",
    html_url: "https://github.com/" + repo + "/issues/" + number,
    state: "open", updated_at: "2026-12-08T08:20:01Z",
  };
}

function linearIssue(team = TEAM) {
  return {
    id: LINEAR_ISSUE, identifier: "ENG-15", title: "Fix search", description: "Original description",
    url: "https://linear.app/team/issue/ENG-15/fix-search", state: { name: "In Progress", type: "started" }, team: { id: team },
    updatedAt: "2026-12-08T08:20:01Z",
  };
}

describe("external workbench issues", () => {
  it("scopes GitHub GET requests, filters pull requests and rejects results from another repository", async () => {
    const request = vi.fn(async () => ({ total_count: 35, items: [
      githubIssue(), githubIssue(16, "other/project"), { ...githubIssue(17), pull_request: {} },
    ] }));
    const github = new GitHubIssues(request);
    const page = await github.list({ provider: "github", scope: "team/amo", query: "search issue", state: "open" });
    expect(request).toHaveBeenCalledWith("search/issues", expect.objectContaining({ q: 'repo:team/amo is:issue is:open "search issue"' }));
    expect(page).toMatchObject({ items: [{ id: "31015", reference: "#15", title: "Fix search" }], nextCursor: "2" });
    await expect(github.list({ provider: "github", scope: "team/amo?token=ignored" })).rejects.toThrow(/仓库/);
  });

  it("uses Linear GraphQL pagination and validates the selected team's issue on import", async () => {
    const query = vi.fn(async () => ({ team: { issues: { nodes: [linearIssue(), linearIssue(otherTeam)], pageInfo: { endCursor: "NEXT", hasNextPage: true } } }, issue: linearIssue(otherTeam) }));
    const linear = new LinearIssues(query);
    const page = await linear.list("local-test-key", { provider: "linear", scope: TEAM, cursor: "PREVIOUS", query: "Search", state: "open" });
    expect(query).toHaveBeenCalledWith("local-test-key", expect.stringContaining("team(id: $team)"),
      expect.objectContaining({ team: TEAM, after: "PREVIOUS", filter: expect.objectContaining({ or: expect.any(Array) }) }));
    expect(page).toMatchObject({ items: [{ id: LINEAR_ISSUE, reference: "ENG-15", body: "Original description" }], nextCursor: "NEXT" });
    await expect(linear.issue("local-test-key", TEAM, LINEAR_ISSUE)).rejects.toThrow(/团队/);
  });

  it("keeps provider identity, source URL and issue text with a real local-task request", async () => {
    const github = new GitHubIssues(async () => githubIssue());
    const host: IssuesHost = {
      tasks: async () => [],
      createTask: vi.fn(async (input) => ({
        task: { id: issueTaskId(input.issueSource), title: input.title, workspaceId: input.workspaceId } as Task,
        created: true,
      })),
    };
    const service = new WorkbenchSources({
      host, github, linear: new LinearIssues(), credentials: { read: async () => null, save: async () => undefined, clear: async () => undefined },
    });
    const result = await service.importIssue({ provider: "github", scope: "team/amo", id: "15", workspaceId: "ws-one" });
    expect(host.createTask).toHaveBeenCalledWith({
      title: "Fix search", workspaceId: "ws-one", issueSource: { provider: "github", id: "31015" },
      firstMessage: expect.stringContaining("Original description"),
      description: expect.stringContaining("https://github.com/team/amo/issues/15"),
    });
    expect(result).toMatchObject({ task: { id: "task-github-31015" }, created: true });
  });

  it("saves the Linear key only after successful authentication and never returns it to the renderer", async () => {
    const credentials = { read: vi.fn(async (): Promise<string | null> => "local-test-key"), save: vi.fn(async () => undefined), clear: vi.fn(async () => undefined) };
    const query = vi.fn(async (key: string) => {
      if (key === "broken") throw new Error("Authentication failed");
      return { viewer: { id: "id" } };
    });
    const service = new WorkbenchSources({ linear: new LinearIssues(query), github: new GitHubIssues(),
      credentials, host: { tasks: async () => [], createTask: vi.fn() } });
    await expect(service.connectLinear("broken")).rejects.toThrow(/Authentication failed/);
    expect(credentials.save).not.toHaveBeenCalled();
    await expect(service.connectLinear("local-test-key")).resolves.toEqual({ linearConnected: true });
    expect(credentials.save).toHaveBeenCalledWith("local-test-key");
    await expect(service.status()).resolves.toEqual({ linearConnected: true });
    await service.disconnectLinear();
    expect(credentials.clear).toHaveBeenCalledOnce();
  });
});
