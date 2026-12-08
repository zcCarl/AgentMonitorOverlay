import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { StateSnapshot } from "@amo-studio/protocol";
import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import type { WorkbenchGitResult } from "./contracts.js";
import { WorkbenchGit } from "./repository.js";

interface WorkbenchGitIpcOptions {
  mainWindow: () => BrowserWindow | null;
  readState: () => Promise<Pick<StateSnapshot, "workspaces"> | null>;
  auditPath?: string;
}

export function installWorkbenchGit({ mainWindow, readState, auditPath }: WorkbenchGitIpcOptions): void {
  const service = new WorkbenchGit({
    workspaces: async () => {
      const state = await readState();
      if (!state) throw new Error("AMO Host 尚未连接。");
      return state.workspaces;
    },
    confirm: async (detail, label) => {
      const owner = mainWindow();
      if (!owner || owner.isDestroyed() || !owner.isVisible() || !owner.isFocused()) return false;
      const { response } = await dialog.showMessageBox(owner, {
        type: "question", title: "确认 Git 操作", message: label, detail,
        buttons: ["取消", label], defaultId: 0, cancelId: 0, noLink: true,
      });
      return response === 1;
    },
    ...(auditPath ? { audit: async (event) => {
      await mkdir(dirname(auditPath), { recursive: true });
      await appendFile(auditPath, JSON.stringify({ ...event, actor: "local-studio-user" }) + "\n", "utf8");
    } } : {}),
  });

  const handle = <T>(run: () => Promise<T>) => async (event: IpcMainInvokeEvent): Promise<WorkbenchGitResult<T>> => {
    const owner = mainWindow();
    if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) {
      return { ok: false, error: "只能从 AMO Studio 主窗口访问。" };
    }
    try { return { ok: true, value: await run() }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : "Git 操作失败。" }; }
  };

  ipcMain.handle("amo:workbench-git-read", (event, id: unknown) => handle(() => service.read(id))(event));
  ipcMain.handle("amo:workbench-git-execute", (event, id: unknown, input: unknown) => handle(() => service.execute(id, input))(event));
}
