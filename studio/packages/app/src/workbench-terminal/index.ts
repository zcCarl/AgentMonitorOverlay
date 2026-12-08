import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import { TerminalSessions } from "./session-pool.js";

const IPC = "amo:workbench-terminal:";

export function installWorkbenchTerminal(allowed: (sender: WebContents) => boolean): void {
  const sessions = new TerminalSessions();
  const watched = new WeakSet<WebContents>();

  const owner = (event: IpcMainInvokeEvent): WebContents => {
    const sender = event.sender;
    if (sender.isDestroyed() || !allowed(sender) || event.senderFrame !== sender.mainFrame) throw new Error("只有 AMO 工作台可以操作内嵌终端。");
    return sender;
  };

  const watch = (sender: WebContents): void => {
    if (watched.has(sender)) return;
    watched.add(sender);
    const id = sender.id;
    const close = () => sessions.closeOwner(id);
    sender.once("destroyed", close);
    sender.on("render-process-gone", close);
    sender.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) close();
    });
  };

  ipcMain.handle(IPC + "start", (event, request: unknown) => {
    const sender = owner(event);
    watch(sender);
    return sessions.start(sender.id, request, (message) => {
      if (!sender.isDestroyed()) sender.send(IPC + "event", message);
    });
  });
  ipcMain.handle(IPC + "write", (event, id: unknown, input: unknown) => sessions.write(owner(event).id, id, input));
  ipcMain.handle(IPC + "resize", (event, id: unknown, cols: unknown, rows: unknown) => sessions.resize(owner(event).id, id, cols, rows));
  ipcMain.handle(IPC + "ack", (event, id: unknown, sequence: unknown) => sessions.ack(owner(event).id, id, sequence));
  ipcMain.handle(IPC + "close", (event, id: unknown) => sessions.close(owner(event).id, id));
}
