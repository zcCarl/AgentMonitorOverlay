import { execFile } from "node:child_process";
import type { IssueQuery, SourceIssue, SourcesPage } from "./contracts.js";
import { array, githubRepo, issuerText, POSITIVE_ID, record } from "./validation.js";

const PAGE_SIZE = 25;
type GitHubRequest = (endpoint: string, params: Record<string, string>) => Promise<unknown>;

function requestGitHub(endpoint: string, params: Record<string, string>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const args = ["api", "--hostname", "github.com", "--method", "GET", "-H", "Accept: application/vnd.github+json", endpoint,
      ...Object.entries(params).flatMap(([key, value]) => ["-f", key + "=" + value])];
    // Use the login already saved by gh. An unrelated token in the Studio launch environment must not replace it.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)$/i.test(name)));
    execFile("gh", args, {
      env: { ...env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_NO_EXTENSION_UPDATE_NOTIFIER: "1" },
      windowsHide: true, encoding: "utf8", timeout: 25_000, maxBuffer: 6 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error) {
        if (error.code === "ENOENT") return reject(new Error("未找到 GitHub CLI（gh）。安装并登录后重试。"));
        if (error.killed) return reject(new Error("GitHub 请求超时，请稍后重试。"));
        if (/not logged in|gh auth login|authentication|HTTP (401|403)/i.test(stderr)) return reject(new Error("GitHub CLI 未登录、额度已用完，或没有此仓库权限。请检查 gh 登录和仓库访问。"));
        if (/HTTP 404/i.test(stderr)) return reject(new Error("找不到 GitHub 仓库或事项，或当前账号无权查看。"));
        return reject(new Error("读取 GitHub 事项失败。请确认网络和 GitHub CLI 登录状态。"));
      }
      try { resolve(JSON.parse(stdout) as unknown); }
      catch { reject(new Error("GitHub 返回的事项数据无法读取。")); }
    });
  });
}

function normalize(value: unknown, repo: string): SourceIssue | null {
  const data = record(value);
  if ("pull_request" in data || typeof data.number !== "number" || !Number.isSafeInteger(data.number) || data.number <= 0
      || typeof data.id !== "number" || !Number.isSafeInteger(data.id) || data.id <= 0) return null;
  const id = String(data.number);
  const url = "https://github.com/" + repo + "/issues/" + id;
  // GitHub search may return another repository. A renamed repo must be selected by its current name.
  if (typeof data.html_url !== "string" || data.html_url.toLowerCase() !== url.toLowerCase()) return null;
  const title = issuerText(data.title, 500);
  return title ? {
    id: String(data.id), sourceId: id, reference: "#" + id, title, body: issuerText(data.body, 30_000),
    url, state: data.state === "closed" ? "已关闭" : "打开", updatedAt: issuerText(data.updated_at, 40),
  } : null;
}

export class GitHubIssues {
  constructor(private readonly request: GitHubRequest = requestGitHub) {}

  async list(query: IssueQuery): Promise<SourcesPage<SourceIssue>> {
    const repo = githubRepo(query.scope);
    const page = query.cursor ? Number(query.cursor) : 1;
    if (!Number.isSafeInteger(page) || page < 1 || (query.cursor && String(page) !== query.cursor)) throw new Error("GitHub 页码无效，请重新搜索。");
    const text = query.query?.trim();
    const state = query.state ?? "open";
    const params = { sort: "updated", page: String(page), per_page: String(PAGE_SIZE) };
    const result = text ? record(await this.request("search/issues", {
      ...params, order: "desc", q: ["repo:" + repo, "is:issue", state !== "all" ? "is:" + state : "", JSON.stringify(text)].filter(Boolean).join(" "),
    })) : null;
    const items = result ? array(result.items) : array(await this.request("repos/" + repo + "/issues", { ...params, state, direction: "desc" }));
    const total = result && typeof result.total_count === "number" ? result.total_count : Infinity;
    const more = result ? page * PAGE_SIZE < Math.min(total, 1000) && items.length > 0 : items.length === PAGE_SIZE;
    return {
      items: items.flatMap((value) => normalize(value, repo) ?? []),
      nextCursor: more ? String(page + 1) : null,
      ...(result && (total > 1000 || result.incomplete_results === true) ? { partial: true } : {}),
    };
  }

  async issue(scope: string, id: string): Promise<SourceIssue> {
    const repo = githubRepo(scope);
    if (!POSITIVE_ID.test(id)) throw new Error("无效的 GitHub 事项编号。");
    const item = normalize(await this.request("repos/" + repo + "/issues/" + id, {}), repo);
    if (!item || item.sourceId !== id) throw new Error("这个记录不是所选仓库的 GitHub 事项。");
    return item;
  }
}
