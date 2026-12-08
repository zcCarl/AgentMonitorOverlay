import { issueTaskId, TASK_DESCRIPTION_MAX, TASK_FIRST_MESSAGE_MAX, type Task, type TaskIssueSource } from "@amo-studio/protocol";
import type { IssueImportResult, SourceIssue, SourcesStatus } from "./contracts.js";
import { GitHubIssues } from "./github.js";
import { LinearIssues } from "./linear.js";
import { pageCursor, parseImport, parseQuery } from "./validation.js";

export interface IssuesHost {
  tasks(): Promise<readonly Task[]>;
  createTask(input: { title: string; workspaceId: string; description: string; firstMessage: string; issueSource: TaskIssueSource }): Promise<IssueImportResult>;
}

export interface SourceCredentials {
  read(): Promise<string | null>;
  save(key: string): Promise<void>;
  clear(): Promise<void>;
}

interface Options {
  credentials: SourceCredentials;
  host: IssuesHost;
  github: GitHubIssues;
  linear: LinearIssues;
}

function shorten(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
}

export class WorkbenchSources {
  private credentialsTail = Promise.resolve();

  constructor(private readonly options: Options) {}

  private async withCredentials<T>(run: () => Promise<T>): Promise<T> {
    const result = this.credentialsTail.then(run);
    this.credentialsTail = result.then(() => undefined, () => undefined);
    return result;
  }

  async status(): Promise<SourcesStatus> {
    try { return { linearConnected: await this.options.credentials.read() !== null }; }
    catch { return { linearConnected: false, linearError: "本机保存的 Linear 密钥无法读取，请重新连接或移除。" }; }
  }

  async connectLinear(value: unknown): Promise<SourcesStatus> {
    if (typeof value !== "string") throw new Error("请填写 Linear API 密钥。");
    const key = value.trim();
    if (!key || key.length > 1024 || /[\u0000-\u0020\u007f-\uffff]/.test(key)) throw new Error("Linear API 密钥格式无效。");
    return this.withCredentials(async () => {
      await this.options.linear.check(key);
      await this.options.credentials.save(key);
      return { linearConnected: true };
    });
  }

  async disconnectLinear(): Promise<SourcesStatus> {
    return this.withCredentials(async () => {
      await this.options.credentials.clear();
      return { linearConnected: false };
    });
  }

  private async linearKey(): Promise<string> {
    const key = await this.options.credentials.read();
    if (!key) throw new Error("请先连接 Linear。");
    return key;
  }

  async teams(cursor: unknown) {
    return this.options.linear.teams(await this.linearKey(), pageCursor(cursor));
  }

  async list(input: unknown) {
    const query = parseQuery(input);
    const page = query.provider === "github" ? await this.options.github.list(query) : await this.options.linear.list(await this.linearKey(), query);
    const tasks = new Map((await this.options.host.tasks()).map((task) => [task.id, task]));
    return {
      ...page,
      items: page.items.map((item): SourceIssue => {
        const id = issueTaskId({ provider: query.provider, id: item.id });
        // A provider record is still browsable without an imported task; its link points at the original.
        const task = id ? tasks.get(id) : undefined;
        return task ? { ...item, imported: { taskId: task.id, workspaceId: task.workspaceId, archived: !!task.archivedAt } } : item;
      }),
    };
  }

  async importIssue(input: unknown): Promise<IssueImportResult> {
    const request = parseImport(input);
    // Re-read the original issue under the chosen provider scope. The renderer never supplies an arbitrary URL or task body.
    const issue = request.provider === "github" ? await this.options.github.issue(request.scope, request.id)
      : await this.options.linear.issue(await this.linearKey(), request.scope, request.id);
    const source = request.provider === "github" ? "GitHub" : "Linear";
    const provenance = "来源：" + source + " " + issue.reference + "\n" + issue.url;
    const summary = provenance + (issue.body ? "\n\n" + issue.body : "");
    return this.options.host.createTask({
      title: issue.title, workspaceId: request.workspaceId, issueSource: { provider: request.provider, id: issue.id },
      description: shorten(summary, TASK_DESCRIPTION_MAX),
      firstMessage: shorten(provenance + (issue.body ? "\n\n原事项描述：\n" + issue.body : ""), TASK_FIRST_MESSAGE_MAX),
    });
  }
}
