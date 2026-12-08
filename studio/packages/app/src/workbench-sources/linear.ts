import type { IssueQuery, LinearIssueTeam, SourceIssue, SourcesPage } from "./contracts.js";
import { array, issuerText, linearId, pageCursor, record, UUID } from "./validation.js";

type LinearQuery = (key: string, query: string, variables: Record<string, unknown>) => Promise<unknown>;
const LINEAR_URL = "https://api.linear.app/graphql";
const PAGE_SIZE = 25;
const ISSUE_FIELDS = "id identifier title description url updatedAt state { name type } team { id }";

async function requestLinear(key: string, query: string, variables: Record<string, unknown>): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(LINEAR_URL, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(22_000),
      headers: { authorization: key, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ query, variables }),
    });
  } catch {
    throw new Error("无法连接 Linear，请检查网络后重试。");
  }
  if (response.status === 401 || response.status === 403) throw new Error("Linear API 密钥无效，或没有查看所选团队的权限。");
  if (response.status === 429) throw new Error("Linear 访问频率已达上限，请稍后重试。");
  if (!response.ok) throw new Error("Linear 返回 HTTP " + response.status + "，请稍后重试。");
  let data: Record<string, unknown>;
  try { data = record(await response.json()); }
  catch { throw new Error("Linear 返回的事项数据无法读取。"); }
  const errors = array(data.errors);
  if (errors.length || !data.data) {
    const code = errors.map((error) => record(record(error).extensions).code);
    if (code.includes("RATELIMITED")) throw new Error("Linear 访问频率已达上限，请稍后重试。");
    // GraphQL errors can quote inputs and identity data. Use fixed messages instead of relaying those bodies.
    throw new Error("Linear 没有返回所请求的数据，请检查密钥和团队权限。");
  }
  return data.data;
}

function nextCursor(connection: Record<string, unknown>): string | null {
  const info = record(connection.pageInfo);
  return info.hasNextPage === true ? pageCursor(info.endCursor) ?? null : null;
}

function normalize(value: unknown, teamId: string): SourceIssue | null {
  const raw = record(value);
  const rawTeam = record(raw.team).id;
  if (typeof raw.id !== "string" || !UUID.test(raw.id) || typeof rawTeam !== "string" || rawTeam.toLowerCase() !== teamId) return null;
  const title = issuerText(raw.title, 500);
  const reference = issuerText(raw.identifier, 60);
  let url: URL;
  try { url = new URL(String(raw.url)); }
  catch { return null; }
  if (!title || !reference || url.protocol !== "https:" || url.hostname !== "linear.app" || !url.pathname.includes("/issue/") || url.username || url.password) return null;
  url.search = "";
  url.hash = "";
  return {
    id: raw.id.toLowerCase(), sourceId: raw.id.toLowerCase(), reference, title, body: issuerText(raw.description, 30_000),
    url: url.href, state: issuerText(record(raw.state).name, 80) || "未分类", updatedAt: issuerText(raw.updatedAt, 40),
  };
}

export class LinearIssues {
  constructor(private readonly query: LinearQuery = requestLinear) {}

  async check(key: string): Promise<void> {
    const data = record(await this.query(key, "query AmoLinearViewer { viewer { id } }", {}));
    if (typeof record(data.viewer).id !== "string") throw new Error("Linear API 密钥无效。");
  }

  async teams(key: string, cursor?: string): Promise<SourcesPage<LinearIssueTeam>> {
    const data = record(await this.query(key,
      "query AmoLinearTeams($first: Int!, $after: String) { teams(first: $first, after: $after) { nodes { id key name } pageInfo { endCursor hasNextPage } } }",
      { first: PAGE_SIZE, after: cursor ?? null }));
    const connection = record(data.teams);
    const items = array(connection.nodes).flatMap((item) => {
      const team = record(item);
      return typeof team.id === "string" && UUID.test(team.id) && typeof team.key === "string" && typeof team.name === "string"
        ? [{ id: team.id.toLowerCase(), key: team.key, name: team.name }] : [];
    });
    return { items, nextCursor: nextCursor(connection) };
  }

  async list(key: string, query: IssueQuery): Promise<SourcesPage<SourceIssue>> {
    const team = linearId(query.scope, "团队");
    const text = query.query?.trim();
    const closed = ["completed", "canceled", "duplicate"];
    const state = query.state ?? "open";
    const filter = {
      ...(state === "all" ? {} : { state: { type: state === "closed" ? { in: closed } : { nin: closed } } }),
      ...(text ? { or: [
        { title: { containsIgnoreCase: text } }, { description: { containsIgnoreCase: text } },
        // IssueFilter.id accepts both a UUID and the human-readable identifier.
        ...(/^[a-z0-9-]+-[0-9]+$/i.test(text) || UUID.test(text) ? [{ id: { eq: text } }] : []),
      ] } : {}),
    };
    const data = record(await this.query(key,
      "query AmoLinearIssues($team: String!, $first: Int!, $after: String, $filter: IssueFilter) { team(id: $team) { issues(first: $first, after: $after, filter: $filter, orderBy: updatedAt) { nodes { " + ISSUE_FIELDS + " } pageInfo { endCursor hasNextPage } } } }",
      { team, first: PAGE_SIZE, after: query.cursor ?? null, filter }));
    const connection = record(record(data.team).issues);
    if (!Array.isArray(connection.nodes)) throw new Error("找不到这个 Linear 团队，或当前密钥无权查看。");
    return { items: connection.nodes.flatMap((value) => normalize(value, team) ?? []), nextCursor: nextCursor(connection) };
  }

  async issue(key: string, scope: string, id: string): Promise<SourceIssue> {
    const team = linearId(scope, "团队");
    const issueId = linearId(id, "事项");
    const data = record(await this.query(key, "query AmoLinearIssue($id: String!) { issue(id: $id) { " + ISSUE_FIELDS + " } }", { id: issueId }));
    const issue = normalize(data.issue, team);
    if (!issue || issue.sourceId !== issueId) throw new Error("这个事项不属于所选 Linear 团队，或已无法查看。");
    return issue;
  }
}
