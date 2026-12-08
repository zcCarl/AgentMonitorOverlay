import { randomUUID } from "node:crypto";
import { WebContentsView, type BrowserWindow, type Session } from "electron";
import { cancelInspectionScript, inspectionScript, INSPECTION_WORLD } from "./inspection.js";
import { acceptBrowserUrl, normalizeBrowserAddress, toNativeBrowserBounds, type BrowserBounds, type BrowserInspection, type BrowserReply, type BrowserState } from "./model.js";

export const BROWSER_STATE_CHANNEL = "amo:workbench-browser-state";

export class BrowserTab {
  readonly view: WebContentsView;
  private rect: BrowserBounds | null = null;
  private url = "";
  private hasPage = false;
  private error: string | undefined;
  private notice: string | undefined;
  private pendingUrl: string | undefined;
  private inspector: string | null = null;
  private closed = false;
  private loading = false;
  private navigation = 0;

  constructor(readonly id: string, private readonly owner: BrowserWindow, isolatedSession: Session) {
    this.view = new WebContentsView({
      webPreferences: {
        session: isolatedSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        devTools: false,
      },
    });
    this.view.setVisible(false);
    this.owner.contentView.addChildView(this.view);
    const contents = this.view.webContents;
    contents.setWindowOpenHandler(({ url }) => {
      this.pendingUrl = acceptBrowserUrl(url) ?? undefined;
      this.notice = this.pendingUrl ? "网页请求打开另一个页面。" : "已阻止网页打开不支持的地址。";
      this.publish();
      return { action: "deny" };
    });
    contents.on("will-frame-navigate", (details) => {
      if (acceptBrowserUrl(details.url) || (!details.isMainFrame && details.url === "about:blank")) return;
      details.preventDefault();
      if (details.isMainFrame) this.warn("已阻止网页跳转到不支持的地址。");
    });
    contents.on("will-redirect", (details) => {
      const address = acceptBrowserUrl(details.url);
      if (!address) {
        details.preventDefault();
        if (details.isMainFrame) this.warn("已阻止网页重定向到不支持的地址。");
      } else if (details.isMainFrame) {
        this.url = address;
        this.publish();
      }
    });
    contents.on("did-start-navigation", (details) => {
      if (!details.isMainFrame) return;
      const address = acceptBrowserUrl(details.url);
      if (!address) return;
      this.url = address;
      if (!details.isSameDocument) {
        this.error = undefined;
        this.cancelInspection();
      }
      this.publish();
    });
    contents.on("did-navigate", (_event, address) => this.commit(address));
    contents.on("did-navigate-in-page", (_event, address, isMainFrame) => {
      if (isMainFrame) this.commit(address);
    });
    contents.on("did-start-loading", () => {
      this.loading = true;
      this.publish();
    });
    contents.on("did-stop-loading", () => {
      this.loading = false;
      this.publish();
    });
    contents.on("page-title-updated", () => this.publish());
    contents.on("did-fail-load", (_event, code, description, address, isMainFrame) => {
      if (!isMainFrame || code === -3 || acceptBrowserUrl(address) !== this.url) return;
      this.error = "网页加载失败（" + description + "）";
      this.loading = false;
      this.publish();
    });
    contents.on("render-process-gone", () => {
      this.error = "网页进程已经退出。请重新加载。";
      this.hasPage = false;
      this.loading = false;
      this.inspector = null;
      this.publish();
    });
    contents.on("will-prevent-unload", () => {
      this.url = acceptBrowserUrl(contents.getURL()) ?? this.url;
      this.loading = false;
      this.warn("网页要求保留未保存的内容，当前页面仍然打开。");
    });
  }

  state(): BrowserState {
    const contents = this.view.webContents;
    const history = contents.navigationHistory;
    return {
      id: this.id, url: this.url, title: contents.getTitle().trim().slice(0, 120),
      loading: this.loading, canBack: history.canGoBack(), canForward: history.canGoForward(), inspecting: this.inspector !== null,
      error: this.error, notice: this.notice, pendingUrl: this.pendingUrl,
    };
  }

  warningForDownload() {
    this.warn("已拦截下载。你可以在外部浏览器打开该页面。");
  }

  setBounds(rect: BrowserBounds | null) {
    this.rect = rect;
    this.place();
  }

  navigate(input: string): BrowserReply {
    const url = normalizeBrowserAddress(input);
    if (!url) return { ok: false, error: "请输入有效的 HTTP 或 HTTPS 地址。" };
    this.error = undefined;
    this.notice = undefined;
    this.pendingUrl = undefined;
    this.url = url;
    this.loading = true;
    const seq = ++this.navigation;
    this.publish();
    void this.view.webContents.loadURL(url).catch((error: unknown) => {
      if (this.closed || seq !== this.navigation || (error instanceof Error && error.message.includes("ERR_ABORTED"))) return;
      this.loading = false;
      this.error ??= "网页加载失败。请检查地址及连接后重试。";
      this.publish();
    });
    return { ok: true, state: this.state() };
  }

  act(action: "back" | "forward" | "reload" | "stop") {
    this.notice = undefined;
    this.pendingUrl = undefined;
    const contents = this.view.webContents;
    if (action === "stop") {
      contents.stop();
    } else if (action === "reload" && (!this.hasPage || this.error) && this.url) {
      return this.navigate(this.url);
    } else if (action === "reload") {
      contents.reload();
    } else if (action === "back" && contents.navigationHistory.canGoBack()) {
      contents.navigationHistory.goBack();
    } else if (action === "forward" && contents.navigationHistory.canGoForward()) {
      contents.navigationHistory.goForward();
    }
    this.publish();
    return { ok: true, state: this.state() } as const;
  }

  async inspect(): Promise<BrowserReply> {
    if (!this.hasPage || this.error || !this.rect) return { ok: false, error: "网页载入后才能选择页面元素。" };
    if (this.inspector) return { ok: false, error: "正在选择页面元素。" };
    const cancelEvent = "amo-browser-inspect-" + randomUUID();
    this.inspector = cancelEvent;
    this.publish();
    try {
      const inspection = await this.view.webContents.executeJavaScriptInIsolatedWorld(INSPECTION_WORLD, [{ code: inspectionScript(cancelEvent) }]) as BrowserInspection | null;
      return { ok: true, inspection: this.inspector === cancelEvent ? inspection : null };
    } catch {
      return { ok: true, inspection: null };
    } finally {
      if (this.inspector === cancelEvent) {
        this.inspector = null;
        this.publish();
      }
    }
  }

  cancelInspection() {
    const event = this.inspector;
    if (!event) return;
    this.inspector = null;
    this.publish();
    const contents = this.view.webContents;
    if (!contents.isDestroyed()) void contents.executeJavaScriptInIsolatedWorld(INSPECTION_WORLD, [{ code: cancelInspectionScript(event) }]).catch(() => undefined);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (!this.owner.isDestroyed()) this.owner.contentView.removeChildView(this.view);
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close({ waitForBeforeUnload: false });
  }

  private commit(address: string) {
    const url = acceptBrowserUrl(address);
    if (!url) return;
    this.url = url;
    this.hasPage = true;
    this.error = undefined;
    this.publish();
  }

  private warn(notice: string) {
    this.notice = notice;
    this.publish();
  }

  private place() {
    if (this.closed || this.owner.isDestroyed()) return;
    const rect = this.rect && !this.error && (this.hasPage || this.loading)
      ? toNativeBrowserBounds(this.rect, this.owner.webContents.getZoomFactor(), this.owner.getContentBounds())
      : null;
    if (rect) this.view.setBounds(rect);
    this.view.setVisible(rect !== null);
  }

  private publish() {
    if (this.closed || this.owner.isDestroyed() || this.owner.webContents.isDestroyed()) return;
    this.place();
    this.owner.webContents.send(BROWSER_STATE_CHANNEL, this.state());
  }
}
