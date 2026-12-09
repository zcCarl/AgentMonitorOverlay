import type { SessionItem, StateSnapshot } from "@amo-studio/protocol";
/// <reference lib="dom" />
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron, expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { programLaunch } from "./packed.js";
import { fakeAcpAgent, MOCK_MODEL_CATALOG, removeTempDir, startMockAnthropic, startMockModel, type ClaudeMockServer, type MockModelServer } from "@amo-studio/testkit";

// Launch helper for Studio end-to-end tests: temp data dir, hidden window, attached Host on an ephemeral port, and by
// default the mock model as the only model (no budget, no real Codex home).

const here = dirname(fileURLToPath(import.meta.url));
export const studioRoot = resolve(here, "..", "..");

export interface Studio {
  app: ElectronApplication;
  page: Page;
  dataDir: string;
  /** Temp root; `workspace(name)` dirs live here. */
  root: string;
  mock: MockModelServer | null;
  claudeMock: ClaudeMockServer | null;
  /** Creates an empty project dir under the sandbox root. */
  workspace(name: string): string;
  /** Calls the Host API directly (setup and assertions), with the token from the data dir. */
  api<T = unknown>(method: string, path: string, body?: unknown): Promise<T>;
  /** `keepData` leaves the temp root in place so a second launch can reuse it (`launchStudio({ root })`). */
  close(options?: { keepData?: boolean }): Promise<void>;
}

export async function launchStudio(
  options: {
    mockModel?: boolean;
    env?: Record<string, string>;
    root?: string;
    /** Behave as the portable build in this folder, with its saved data dir. */
    portable?: { dir: string; dataDir: string };
    /**
     * 工作步骤展示. Tests default to "verbose" (every work row shown, turns never fold) so they can reach tool rows and
     * answered approvals directly; chat-experience.spec.ts covers the folding views.
     */
    transcriptView?: "compact" | "standard" | "detailed" | "verbose";
    /** Whether the task page's right column (进度、批注…) starts shown; true unless a spec checks the default. */
    taskSidebar?: boolean;
    /** Adds the 「Mock DSH」 model, whose sessions run the scripted ACP agent (stage 17). */
    dsh?: boolean;
    /** Focus starts folded to its tile, as for people (2026-11-10); the specs that work in its panel start it open. */
    focusCollapsed?: boolean;
  } = {},
): Promise<Studio> {
  const root = options.root ?? mkdtempSync(join(tmpdir(), "amo-studio-e2e-"));
  const dataDir = options.portable?.dataDir ?? join(root, "data");
  const codexHome = join(root, "codex-home");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(codexHome, { recursive: true });
  // No plugin marketplace sync (2026-11-05): with a fresh CODEX_HOME every Codex app-server the test starts clones
  // github.com/openai/plugins in the background, and that git inherits the Electron process's stdio. When GitHub is
  // slow it outlives the app, so app.close() (which waits for those pipes to close) hung for the whole 90 s afterEach
  // timeout. The same switch as server-manager.test.ts.
  writeFileSync(join(codexHome, "config.toml"), "[features]\nplugins = false\n");
  const mock = options.mockModel === false ? null : await startMockModel();
  const claudeMock = options.mockModel === false ? null : await startMockAnthropic();
  const mockEnv: Record<string, string> = mock
    ? {
        AMO_STUDIO_TEST_PROVIDER_URL: mock.baseUrl,
        AMO_STUDIO_TEST_CATALOG: MOCK_MODEL_CATALOG,
        AMO_STUDIO_TEST_CODEX_HOME: codexHome,
        ...(claudeMock ? { AMO_STUDIO_TEST_CLAUDE_URL: claudeMock.baseUrl } : {}),
        ...(options.dsh ? { AMO_STUDIO_TEST_DSH_AGENT: fakeAcpAgent().args[0]! } : {}),
      }
    : {};
  const app = await _electron.launch({
    ...programLaunch("app", join(studioRoot, "packages", "app", "dist", "main.js")),
    env: {
      ...withoutDataDir(process.env),
      AMO_STUDIO_TEST: "1",
      // This machine may have the DeepSeek Harness desktop app; tests set up their own DSH.
      AMO_STUDIO_DSH_DESKTOP: "",
      ...(options.portable ? { AMO_STUDIO_PORTABLE_DIR: options.portable.dir } : { AMO_STUDIO_DATA_DIR: dataDir }),
      AMO_STUDIO_PORT: "0",
      // The AMO platform's shared files (account.json, device.json…) of the test, never this machine's own: a login there
      // would connect the test's Host to the real team server (远程, 2026-10-29).
      AMO_HOME: join(root, "amo-home"),
      AMO_LOCAL_HOME: join(root, "amo-local"),
      ...mockEnv,
      ...options.env,
    },
  });
  const page = await app.firstWindow();
  skipHiddenTabs(page);
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(
    ({ view, sidebar, focusCollapsed }) => {
      localStorage.setItem("amo.transcriptView", view);
      window.dispatchEvent(new CustomEvent("amo:transcript-view", { detail: view }));
      // The task page's right column is off for people by default; most specs work in it, so it starts on here.
      localStorage.setItem("amo.taskSidebar", sidebar ? "1" : "0");
      // The same in the workbench's conversation tabs (TaskPage's dock keys): the 检查器 as the right column, and the
      // session list shown, as on the classic task page the specs were written for (2026-12-09).
      localStorage.setItem("amo.workbench.inspector", sidebar ? "1" : "0");
      localStorage.setItem("amo.workbench.sessions", "0");
      localStorage.setItem("amo.focusCollapsed", focusCollapsed ? "1" : "0");
    },
    { view: options.transcriptView ?? "verbose", sidebar: options.taskSidebar ?? true, focusCollapsed: options.focusCollapsed ?? false },
  );

  async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const info = JSON.parse(readFileSync(join(dataDir, "host.json"), "utf8")) as { url: string };
    const token = readFileSync(join(dataDir, "host-token"), "utf8").trim();
    const res = await fetch(`${info.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = (await res.json()) as T;
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(data)}`);
    return data;
  }

  return {
    app,
    page,
    dataDir,
    root,
    mock,
    claudeMock,
    workspace(name) {
      const dir = join(root, "workspaces", name);
      mkdirSync(dir, { recursive: true });
      return dir;
    },
    api,
    close: async ({ keepData = false } = {}) => {
      await app.close();
      await mock?.close();
      await claudeMock?.close();
      if (!keepData) removeTempDir(root);
    },
  };
}

/**
 * The workbench keeps a tab it switched away from mounted in a hidden panel (its draft and scroll place stay), so one
 * test id can name the element in view and its copies in tabs behind it. The specs were written for the classic layout,
 * one page at a time (2026-12-09, plans/orca-ui.md): on the main window getByTestId, getByLabel, getByPlaceholder,
 * getByTitle and getByText leave out what sits in a hidden tab. getByRole already does (hidden elements are out of the
 * accessibility tree); page.locator(css) is left as written.
 */
export function skipHiddenTabs(page: Page): void {
  const shown = () => page.locator(":not(.wb-tab-panel[hidden] *)");
  const byTestId = page.getByTestId.bind(page);
  const byLabel = page.getByLabel.bind(page);
  const byPlaceholder = page.getByPlaceholder.bind(page);
  const byTitle = page.getByTitle.bind(page);
  const byText = page.getByText.bind(page);
  page.getByTestId = ((testId: string | RegExp) => byTestId(testId).and(shown())) as Page["getByTestId"];
  page.getByLabel = ((text: string | RegExp, options?: { exact?: boolean }) => byLabel(text, options).and(shown())) as Page["getByLabel"];
  page.getByPlaceholder = ((text: string | RegExp, options?: { exact?: boolean }) => byPlaceholder(text, options).and(shown())) as Page["getByPlaceholder"];
  page.getByTitle = ((text: string | RegExp, options?: { exact?: boolean }) => byTitle(text, options).and(shown())) as Page["getByTitle"];
  page.getByText = ((text: string | RegExp, options?: { exact?: boolean }) => byText(text, options).and(shown())) as Page["getByText"];
}

/**
 * The classic left column (board/ScopeNav.tsx: 置顶, 折叠, 分组, 排序, a project's or topic's right-click menu) lives in
 * the workbench's 管理项目与专题 dialog since the classic layout went (2026-12-09): opens it unless it is open, and
 * returns its 范围 navigation. Choosing a scope in it closes it.
 */
export async function scopeNav(page: Page): Promise<Locator> {
  const dialog = page.getByRole("dialog", { name: "管理项目与专题" });
  if (!(await dialog.isVisible())) await page.getByRole("button", { name: "管理项目与专题", exact: true }).click();
  const nav = dialog.getByRole("navigation", { name: "范围", exact: true });
  await expect(nav).toBeVisible();
  return nav;
}

/** Closes 管理项目与专题 when it is open (after an edit made from a row's menu, which leaves it open). */
export async function closeScopeNav(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "管理项目与专题" });
  // It may be closing on its own (a project just added opens its board and closes it): then the click finds nothing.
  if (await dialog.isVisible()) await dialog.getByRole("button", { name: "关闭项目与专题" }).click({ timeout: 3_000 }).catch(() => undefined);
  await expect(dialog).toHaveCount(0);
}

/**
 * The classic task and new-task pages' 「返回看板」 (← and where it goes back to): in the workbench the board stays open in
 * its own tab beside them (2026-12-09), so this selects the last board tab, or opens 全部任务 when there is none.
 */
export async function backToBoard(page: Page): Promise<void> {
  if (!(await backToTab(page, "board"))) await page.getByTestId("scope-all").first().click();
}

/** 「返回画布」, 「返回全景」…: selects the last open tab of that page (the view's kind); false when there is none. */
export async function backToTab(page: Page, view: string): Promise<boolean> {
  const tab = page.locator(`[role="tab"][data-view="${view}"]`).last();
  if (!(await tab.count())) return false;
  await tab.click();
  return true;
}

/** The task's own actions sit in its ⋯ (任务) menu on a conversation's head in the workbench: opens it and picks one. */
export async function taskAction(page: Page, testId: "task-marks" | "task-copy-ref" | "task-archive" | "task-topic" | "task-describe" | "task-grant" | "task-lead-toggle" | "task-bind-todo"): Promise<void> {
  // A task without a session has no conversation head: its page keeps the plain head, 书签 and 归档 on it as buttons.
  // (⋯ is on both heads: wait for it, so the page is there before looking.)
  await expect(page.getByTestId("task-more")).toBeVisible();
  const direct = page.locator(".task-head-actions").getByTestId(testId).and(page.locator(":not(.wb-tab-panel[hidden] *)"));
  if (await direct.isVisible()) return direct.click();
  await page.getByTestId("task-more").click();
  await page.getByTestId("task-menu").getByTestId(testId).click();
}

/** The environment without a data dir, so a portable launch picks its own. */
export function withoutDataDir(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && k !== "AMO_STUDIO_DATA_DIR") out[k] = v;
  return out;
}

/** Launches the app as the portable build's first run (setup window only; it exits once setup is done). */
export async function launchFirstRun(portableDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await _electron.launch({
    ...programLaunch("app", join(studioRoot, "packages", "app", "dist", "main.js")),
    env: { ...withoutDataDir(process.env), AMO_STUDIO_TEST: "1", AMO_STUDIO_PORTABLE_DIR: portableDir },
  });
  return { app, page: await app.firstWindow() };
}

/** Which window: the workbench, the Focus window (#focus), the scratchpad window (#scratchpad), a Git Review window (#review?…), the file marks window (#marks…) or a viewer window (#viewer?…). */
export type WindowKind = "main" | "focus" | "scratchpad" | "review" | "marks" | "viewer" | "canvas-mini" | "plan" | "round" | "desk-win";

/** Saves a PNG of the (hidden) main window, or another window, to studio/screenshots/<stage>/<name>.png. */
/** 分支 (2026-11-10): from ⋯ at the latest turn, with the dialog as it opens (a fork under the session). */
export async function forkLatest(page: Page): Promise<void> {
  await page.getByTestId("session-more").click();
  await page.getByTestId("session-fork").click();
  await expect(page.getByTestId("fork-submit")).toBeEnabled();
  await page.getByTestId("fork-submit").click();
  await expect(page.getByTestId("fork-dialog")).toHaveCount(0);
}

export async function screenshot(app: ElectronApplication, stage: string, name: string, page?: Page, which: WindowKind = "main"): Promise<string> {
  if (page) await settlePaint(page);
  // Entrance animations (popups, notices) finish first; endless ones (spinners) are left alone. At most 2 s: one in a
  // turn just scrolled out of view is paused there (content-visibility) and would never finish (2026-10-24).
  if (page)
    await page.evaluate(() =>
      Promise.race([
        Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))),
        new Promise((r) => setTimeout(r, 2000)),
      ]),
    );
  // Several windows of a kind (viewers): the one showing `page`.
  const exact = page && which !== "main" ? page.url() : null;
  const base64 = await app.evaluate(async ({ BrowserWindow }, [kind, url]) => {
    const kindOf = (url: string) => (url.endsWith("#focus") ? "focus" : url.endsWith("#scratchpad") ? "scratchpad" : url.includes("#review") ? "review" : url.includes("#marks") ? "marks" : url.includes("#viewer") ? "viewer" : url.includes("#canvas-mini") ? "canvas-mini" : url.includes("#plan") ? "plan" : url.includes("#round") ? "round" : url.includes("#desk-win") ? "desk-win" : "main");
    const all = BrowserWindow.getAllWindows();
    const win = (url && all.find((w) => w.webContents.getURL() === url)) || all.find((w) => kindOf(w.webContents.getURL()) === kind)!;
    return (await win.webContents.capturePage()).toPNG().toString("base64");
  }, [which, exact] as const);
  const file = join(studioRoot, "screenshots", stage, `${name}.png`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(base64, "base64"));
  return file;
}

/** Window state used to assert the red line: test windows never take focus and stay off every display. */
export function windowState(app: ElectronApplication, which: WindowKind = "main") {
  return app.evaluate(({ BrowserWindow, screen }, kind) => {
    const kindOf = (url: string) => (url.endsWith("#focus") ? "focus" : url.endsWith("#scratchpad") ? "scratchpad" : url.includes("#review") ? "review" : url.includes("#marks") ? "marks" : url.includes("#viewer") ? "viewer" : url.includes("#canvas-mini") ? "canvas-mini" : url.includes("#plan") ? "plan" : url.includes("#round") ? "round" : url.includes("#desk-win") ? "desk-win" : "main");
    const win = BrowserWindow.getAllWindows().find((w) => kindOf(w.webContents.getURL()) === kind)!;
    const b = win.getBounds();
    const onScreen = screen.getAllDisplays().some((d) => {
      const a = d.bounds;
      return b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y;
    });
    return {
      visible: win.isVisible(),
      focused: win.isFocused(),
      anyFocused: BrowserWindow.getFocusedWindow() !== null,
      onScreen,
      focusable: win.isFocusable(),
      alwaysOnTop: win.isAlwaysOnTop(),
    };
  }, which);
}

/** Waits until the renderer has painted the current state, so capturePage does not return a stale frame. */
export async function settlePaint(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
}

/**
 * Shows the main window, without taking focus. Tests keep it hidden, where every turn is drawn; shown, as for a person,
 * turns off screen are drawn only once in view and stand in at 300px before (chat.css), which jumps must follow.
 */
export async function showMainWindow(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes("#"))?.showInactive());
}

/** A long message (the mock model echoes it back): a turn far taller than the 300px of a turn not drawn yet. */
export const longTurn = (n: number) => [`第 ${n} 轮`, ...Array.from({ length: 40 }, (_, i) => `第 ${n} 轮第 ${i + 1} 段，一段占一行的说明文字。`)].join("\n\n");

/** 书签说明 (2026-10-20): the note asked for when a bookmark is added, filled (or left empty) and confirmed. */
export async function confirmBookmarkNote(page: Page, note = ""): Promise<void> {
  const dialog = page.getByTestId("bookmark-note");
  await expect(dialog).toBeVisible();
  if (note) await dialog.getByTestId("bookmark-note-text").fill(note);
  await dialog.getByTestId("bookmark-note-ok").click();
  await expect(dialog).toHaveCount(0);
}

export async function clickClosing(win: Page, target: Locator): Promise<void> {
  const closed = win.waitForEvent("close");
  await target.click().catch((err: Error) => {
    if (!/has been closed[^]*performing click action/.test(err.message)) throw err;
  });
  await closed;
}

export async function turnOver(studio: Studio, sessionId: string, replies: number): Promise<void> {
  const now = async () => {
    const session = (await studio.api<StateSnapshot>("GET", "/api/state")).sessions.find((s) => s.id === sessionId);
    const items = await studio.api<SessionItem[]>("GET", `/api/sessions/${sessionId}/items`);
    return { running: session?.status === "running", replies: items.filter((i) => i.type === "agent" && !i.streaming).length };
  };
  await expect.poll(now, { timeout: 60_000 }).toEqual({ running: false, replies });
}

/** Orca new-task page (2026-12-09): opens the 项目 or 专题 popover and selects an item (or "不选"). */
export async function pickDraftChoice(page: Page, kind: "project" | "topic", name: string): Promise<void> {
  await page.getByTestId(`draft-${kind}`).click();
  const popover = page.getByTestId(`draft-${kind}-popover`);
  await expect(popover).toBeVisible();
  if (name === "不选") {
    await popover.getByTestId(`draft-${kind}-none`).click();
  } else {
    await popover.getByTestId(`draft-${kind}-option`).filter({ hasText: name }).first().click();
  }
  await expect(popover).toHaveCount(0);
}

/** Orca new-task page (2026-12-09): opens the searchable model popover and selects a model by text or account/model. */
export async function pickDraftModel(page: Page, name: string | RegExp, account?: string): Promise<void> {
  await page.getByTestId("draft-model-trigger").click();
  const drawer = page.getByTestId("model-drawer");
  await expect(drawer).toBeVisible();
  const scope = account ? drawer.locator(`[aria-label="${account}"]`) : drawer;
  await scope.getByRole("option").filter({ hasText: name }).first().click();
  await expect(drawer).toHaveCount(0);
}

/** Orca remote new-task page (2026-12-09): opens the remote model popover and selects a model. */
export async function pickRemoteModel(page: Page, name: string | RegExp): Promise<void> {
  await page.getByTestId("remote-draft-model-trigger").click();
  const item = page.getByTestId("remote-draft-model").filter({ hasText: name }).first();
  await expect(item).toBeVisible();
  await item.click();
}
