import { ipcMain, session, type BrowserWindow, type Session } from "electron";
import { parseBrowserRequest, type BrowserReply } from "./model.js";
import { BrowserTab } from "./tab.js";

const REQUEST_CHANNEL = "amo:workbench-browser";

export function installWorkbenchBrowser(mainWindow: () => BrowserWindow | null | undefined) {
  const tabs = new Map<string, BrowserTab>();
  let owner: BrowserWindow | null = null;
  let webSession: Session | null = null;

  const clearTabs = () => {
    for (const tab of tabs.values()) tab.close();
    tabs.clear();
  };

  const prepareSession = () => {
    if (webSession) return webSession;
    // Sites can share their own cookies across browser tabs without sharing any of Studio's session or storage.
    const isolated = session.fromPartition("amo-workbench-browser");
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    isolated.setDevicePermissionHandler(() => false);
    isolated.on("will-download", (event, _download, contents) => {
      event.preventDefault();
      for (const tab of tabs.values()) {
        if (tab.view.webContents !== contents) continue;
        tab.warningForDownload();
        break;
      }
    });
    webSession = isolated;
    return isolated;
  };

  const watchOwner = (window: BrowserWindow) => {
    if (owner === window) return;
    clearTabs();
    owner = window;
    const contents = window.webContents;
    contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (owner === window && isMainFrame && !isSameDocument) clearTabs();
    });
    contents.on("render-process-gone", () => {
      if (owner === window) clearTabs();
    });
    window.once("closed", () => {
      if (owner !== window) return;
      clearTabs();
      owner = null;
    });
  };

  ipcMain.handle(REQUEST_CHANNEL, async (event, input: unknown): Promise<BrowserReply> => {
    const window = mainWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      return { ok: false, error: "只能在 AMO 工作台主窗口操作浏览器。" };
    }
    const command = parseBrowserRequest(input);
    if (!command) return { ok: false, error: "浏览器请求无效。" };
    watchOwner(window);
    const tab = tabs.get(command.id);
    if (command.action === "open") {
      if (tab) return { ok: true, state: tab.state() };
      const created = new BrowserTab(command.id, window, prepareSession());
      tabs.set(command.id, created);
      return command.url ? created.navigate(command.url) : { ok: true, state: created.state() };
    }
    if (command.action === "close") {
      tabs.delete(command.id);
      tab?.close();
      return { ok: true };
    }
    if (!tab) {
      return command.action === "bounds" ? { ok: true } : { ok: false, error: "这个浏览器标签已经关闭。" };
    }
    switch (command.action) {
      case "bounds":
        tab.setBounds(command.rect);
        return { ok: true };
      case "navigate":
        return tab.navigate(command.url);
      case "inspect":
        return tab.inspect();
      case "cancel-inspect":
        tab.cancelInspection();
        return { ok: true };
      default:
        return tab.act(command.action);
    }
  });
}
