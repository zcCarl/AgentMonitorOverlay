import { BrowserWindow, ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import { DictationSessions } from "./sessions.js";
import { windowsDictation } from "./windows-process.js";

const IPC = "amo:workbench-dictation:";

export function installWorkbenchDictation(allowed: (sender: WebContents) => boolean): void {
  const sessions = new DictationSessions(windowsDictation);
  const watched = new WeakSet<WebContents>();

  const owner = (event: IpcMainInvokeEvent): WebContents => {
    const sender = event.sender;
    if (sender.isDestroyed() || !allowed(sender) || event.senderFrame !== sender.mainFrame) throw new Error("只有 AMO 工作台可以启动本机听写。");
    return sender;
  };

  const watch = (sender: WebContents): void => {
    if (watched.has(sender)) return;
    watched.add(sender);
    const id = sender.id;
    const cancel = () => sessions.cancelOwner(id);
    sender.once("destroyed", cancel);
    sender.on("render-process-gone", cancel);
    sender.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) cancel();
    });
    BrowserWindow.fromWebContents(sender)?.on("blur", () => sessions.cancelOwner(id, true));
  };

  ipcMain.handle(IPC + "list", (event) => {
    owner(event);
    return sessions.list();
  });
  ipcMain.handle(IPC + "start", (event, request: unknown) => {
    const sender = owner(event);
    if (!BrowserWindow.fromWebContents(sender)?.isFocused()) throw new Error("请在当前 Studio 窗口中开始听写。");
    watch(sender);
    return sessions.start(sender.id, request, (message) => {
      if (!sender.isDestroyed()) sender.send(IPC + "event", message);
    });
  });
  ipcMain.handle(IPC + "stop", (event, id: unknown) => sessions.stop(owner(event).id, id));
  ipcMain.handle(IPC + "cancel", (event, id: unknown) => sessions.cancel(owner(event).id, id));
}
