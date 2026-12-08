import { join } from "node:path";
import { issueTaskId, type StateSnapshot, type Task } from "@amo-studio/protocol";
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { readHostJson, type HostConnection } from "../host-link.js";
import type { SourcesResult } from "./contracts.js";
import { sourceCredentials } from "./credentials.js";
import { GitHubIssues } from "./github.js";
import { LinearIssues } from "./linear.js";
import { WorkbenchSources, type IssuesHost } from "./service.js";

interface Options {
  mainWindow: () => BrowserWindow | null;
  currentHost: () => HostConnection | null;
  dataDir: string;
}

function issuesHost(currentHost: Options["currentHost"]): IssuesHost {
  function host() {
    const connection = currentHost();
    if (!connection) throw new Error("AMO Host 未连接。");
    return connection;
  }
  return {
    async tasks() {
      const state = await readHostJson<Pick<StateSnapshot, "tasks">>(host(), "/api/state", 5000);
      if (!state) throw new Error("读取 AMO 任务失败，请重新连接后重试。");
      return state.tasks;
    },
    async createTask(input) {
      const connection = host();
      let response: Response;
      try {
        response = await fetch(connection.url + "/api/tasks", {
          method: "POST", signal: AbortSignal.timeout(5000),
          headers: { authorization: "Bearer " + connection.token, "content-type": "application/json" },
          body: JSON.stringify(input),
        });
      } catch {
        throw new Error("导入时连接断开，请重试。同一事项只会创建一个任务。");
      }
      const result: { task?: Task; created?: boolean } | undefined = await response.json().catch(() => undefined);
      if (!response.ok) throw new Error("无法导入到这个 AMO 项目，请确认项目仍可用。");
      if (!result?.task || typeof result.created !== "boolean" || result.task.id !== issueTaskId(input.issueSource)) {
        throw new Error("当前 AMO Host 无法确认事项导入，请在任务看板检查结果。");
      }
      return { task: result.task, created: result.created };
    },
  };
}

export function installWorkbenchSources({ mainWindow, currentHost, dataDir }: Options) {
  const service = new WorkbenchSources({
    credentials: sourceCredentials(join(dataDir, "workbench-sources", "linear.key")),
    github: new GitHubIssues(), linear: new LinearIssues(), host: issuesHost(currentHost),
  });
  const bind = <T>(channel: string, run: (value: unknown) => Promise<T>) => {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, value?: unknown): Promise<SourcesResult<T>> => {
      const owner = mainWindow();
      if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) {
        return { ok: false, error: "只能从 AMO Studio 主窗口访问事项。" };
      }
      try { return { ok: true, value: await run(value) }; }
      catch (error) { return { ok: false, error: error instanceof Error ? error.message : "读取事项来源失败。" }; }
    });
  };
  bind("amo:workbench-sources-status", () => service.status());
  bind("amo:workbench-sources-linear-connect", (key) => service.connectLinear(key));
  bind("amo:workbench-sources-linear-disconnect", () => service.disconnectLinear());
  bind("amo:workbench-sources-teams", (cursor) => service.teams(cursor));
  bind("amo:workbench-sources-list", (query) => service.list(query));
  bind("amo:workbench-sources-import", (input) => service.importIssue(input));
}
