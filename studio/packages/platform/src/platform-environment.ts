import { firstOnPath } from "@amo-studio/locate";
import { join } from "node:path";
import { claudeSources, installClaude } from "./claude-install.js";
import { codexSources, installCodex } from "./codex-install.js";
import type { EnvFrom, EnvironmentView, EnvItemView, EnvTaskView, EnvUpdateResult } from "./environment-view.js";
import { CLAUDE_INSTALL_COMMAND, downloadUrl, EnvironmentChecker, latestVersion, runUpdate, studioSdkClaudeCodeVersion, updatePlan } from "./environment.js";
import { startEnv } from "./launch.js";
import { PlatformState } from "./platform-state.js";
import { InstallError, SOURCE_NAME, type InstallProgress as EnvInstallProgress } from "./tool-mirror.js";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The platform's environment checks and toolchain installation. */
export abstract class PlatformEnvironment extends PlatformState {
  private envChecker: EnvironmentChecker | null = null;

  /** The last check of what the tools run on, or a new one (重新检测: `fresh`). */
  async environment(fresh = false): Promise<EnvironmentView> {
    // Studio's own SDK, when it is installed, tells an outdated Claude Code as Studio's 设置 → 模型 does.
    // AMO_PLATFORM_NPM_REGISTRY: another registry for the newest versions (tests point it nowhere).
    const registry = this.options.env.AMO_PLATFORM_NPM_REGISTRY;
    this.envChecker ??= new EnvironmentChecker(() => ({ env: this.options.env, sdkClaudeCodeVersion: studioSdkClaudeCodeVersion(this.programs().studio?.dir), ...(registry ? { latest: (pkg: string) => latestVersion(pkg, fetch, 8000, registry) } : {}), sources: { claude: () => claudeSources(this.claudeOptions()), codex: () => codexSources(this.codexOptions()) } }));
    return this.envChecker.check(fresh);
  }

  private serverAccount(): { server: string; key: string } | null {
    return this.account ? { server: this.account.server, key: this.account.key } : null;
  }

  /** Claude Code 安装 / 更新's sources (claude-install.ts): the account's server, Anthropic (AMO_PLATFORM_CLAUDE_BASE in tests). */
  private claudeOptions() {
    const base = this.options.env.AMO_PLATFORM_CLAUDE_BASE;
    return { env: this.options.env, account: this.serverAccount(), ...(this.options.fetch ? { fetch: this.options.fetch } : {}), ...(base ? { base } : {}) };
  }

  /** Codex 安装 / 更新's sources (codex-install.ts): the account's server, npm (AMO_PLATFORM_NPM_REGISTRY in tests). */
  private codexOptions() {
    const registry = this.options.env.AMO_PLATFORM_NPM_REGISTRY;
    return { env: this.options.env, account: this.serverAccount(), ...(this.options.fetch ? { fetch: this.options.fetch } : {}), ...(registry ? { registry } : {}) };
  }

  private envUpdating: string | null = null;
  protected override envTask: EnvTaskView | null = null;
  private envTaskSent = 0;
  private envSpeed: { at: number; done: number }[] = [];

  /** Where a download waits between tries: the platform's own folder, as the tools' downloads (2026-10-28). */
  envDownloadsDir(id: "claude" | "codex"): string {
    return join(this.place.root, "downloads", id === "claude" ? "claude-code" : "codex");
  }

  /**
   * 安装 / 更新 Claude Code (2026-11-03, plans/done/claude-code-mirror.md): from the team server's mirror when it has the
   * version, else Anthropic; the progress goes out with the view (at most every 300 ms while downloading).
   */
  private async installHere(it: EnvItemView, from: EnvFrom, view: EnvironmentView): Promise<EnvUpdateResult> {
    const install = it.install!;
    const version = from === "server" ? install.server?.version : install.official?.version;
    if (!version) return { ok: false, message: from === "server" ? "团队服务器上现在没有备好的版本：点「重新检测」看看。" : "没连上官方，不知道最新版：点「重新检测」看看。", view };
    if (install.blocked) return { ok: false, message: install.blocked.text, view };
    const npm = it.id === "codex" ? firstOnPath(["npm.cmd"], this.options.env) : null;
    if (it.id === "codex") {
      if (!npm) return { ok: false, message: "没找到 npm。", view };
      const busy = await this.codexRunning(it);
      if (busy) return { ok: false, message: busy, view };
    }
    this.envUpdating = it.id;
    this.envSpeed = [];
    this.envTask = { id: it.id, version, from, phase: "manifest", done: 0, total: null, bytesPerSec: 0 };
    this.changed();
    const onProgress = (p: EnvInstallProgress) => {
      const now = Date.now();
      if (p.phase === "downloading") {
        this.envSpeed.push({ at: now, done: p.done });
        while (this.envSpeed.length > 2 && now - this.envSpeed[0]!.at > 5000) this.envSpeed.shift();
      }
      const first = this.envSpeed[0];
      const secs = first ? (now - first.at) / 1000 : 0;
      const phaseChanged = this.envTask?.phase !== p.phase;
      this.envTask = { id: it.id, version, from, phase: p.phase, done: p.done, total: p.total, bytesPerSec: first && secs > 0.5 ? Math.round((p.done - first.done) / secs) : (this.envTask?.bytesPerSec ?? 0) };
      if (phaseChanged || now - this.envTaskSent >= 300) {
        this.envTaskSent = now;
        this.changed();
      }
    };
    try {
      const common = { downloadsDir: this.envDownloadsDir(it.id as "claude" | "codex"), runEnv: startEnv(this.options.env), onProgress };
      if (it.id === "claude") await installClaude(version, from, { ...this.claudeOptions(), ...common, runningPaths: () => this.runningPaths(), ...(this.options.claudeRun ? { run: this.options.claudeRun } : {}) });
      else await installCodex(version, from, { ...this.codexOptions(), ...common, npm: npm!, ...(this.options.npmRun ? { run: this.options.npmRun } : {}) });
      const fresh = await this.environment(true);
      const now = fresh.items.find((i) => i.id === it.id);
      const how = `从${SOURCE_NAME[from]}下载`;
      return { ok: true, message: now?.version ? `已${it.version ? "更新" : "安装"}，现在是 ${now.version}（${how}）` : `已装好 ${version}（${how}）。还显示没装的话，退出平台再打开（新装的程序要平台重新读 PATH）。`, view: fresh };
    } catch (err) {
      const fresh = await this.environment(true).catch(() => view);
      return { ok: false, message: err instanceof InstallError ? err.message : `没装成功：${message(err)}`, view: fresh };
    } finally {
      this.envUpdating = null;
      this.envTask = null;
      this.changed();
    }
  }

  /**
   * Codex is not replaced while a codex.exe from its npm folder runs (Studio's Codex runs one in the background): Windows
   * would refuse halfway. What to say, or null when nothing holds it.
   */
  private async codexRunning(it: EnvItemView): Promise<string | null> {
    const dir = this.options.env.APPDATA ? join(this.options.env.APPDATA, "npm", "node_modules", "@openai", "codex").toLowerCase() + "\\" : null;
    if (!dir || !it.version) return null;
    const paths = await this.runningPaths().catch(() => [] as string[]);
    if (!paths.some((p) => p.toLowerCase().startsWith(dir))) return null;
    return `${it.name} 正在运行（Studio 的 Codex 会话在后台开着它，或者终端里开着 codex），这时 Windows 不让替换它：先在托盘里「完全退出 Studio」、关掉终端里的 codex，再更新。`;
  }

  /**
   * 更新 on the 环境 page (2026-10-29, the user: like cc-switch; only when clicked): Claude Code or Codex to npm's latest,
   * the way it was installed (npm, or Claude Code's own `claude update`); then checked again. Codex is not replaced while
   * a codex.exe from its folder runs (Studio's Codex runs one in the background): Windows would refuse halfway.
   * Claude Code and Codex the platform installs itself (item.install, 2026-11-03): from `from`, the block clicked.
   */
  async updateEnvironment(id: string, from?: unknown): Promise<EnvUpdateResult> {
    if (this.envUpdating) return { ok: false, message: "正在更新另一项，等它做完。", view: null };
    const view = await this.environment();
    const it = view.items.find((i) => i.id === id);
    if (it?.install) return this.installHere(it, from === "server" ? "server" : "official", view);
    const plan = it ? updatePlan(it.id, it.path, this.options.env) : null;
    if (!it || !plan) return { ok: false, message: "这一项不能在这里更新。", view };
    if (plan.packageDir) {
      const dir = plan.packageDir.toLowerCase() + "\\";
      const paths = await this.runningPaths().catch(() => [] as string[]);
      if (paths.some((p) => p.toLowerCase().startsWith(dir))) return { ok: false, message: `${it.name} 正在运行（Studio 的 Codex 会话在后台开着它，或者终端里开着 codex），这时 Windows 不让替换它：先在托盘里「完全退出 Studio」、关掉终端里的 codex，再更新。`, view };
    }
    this.envUpdating = id;
    try {
      const run = await (this.options.runUpdate ?? runUpdate)(plan, startEnv(this.options.env));
      const fresh = await this.environment(true);
      const now = fresh.items.find((i) => i.id === id);
      if (!run.ok) {
        const tail = run.out.trim().split(/\r?\n/).slice(-4).join("\n");
        return { ok: false, message: `没更新成功（${run.reason === "timeout" ? "等了 5 分钟还没做完" : plan.how + " 出错"}）${tail ? "：\n" + tail : ""}`, view: fresh };
      }
      return { ok: true, message: now?.version ? `已更新，现在是 ${now.version}` : "已运行更新，重新检测看看", view: fresh };
    } finally {
      this.envUpdating = null;
    }
  }

  /** 去下载: the item's official page (the platform's own list, https only) in the system browser. */
  async openDownload(id: string): Promise<void> {
    const url = downloadUrl(id);
    if (url) await this.options.shell.openExternal?.(url);
  }

  /** 复制: Claude Code's PowerShell install command. */
  async copyInstallCommand(): Promise<void> {
    this.options.shell.copyText?.(CLAUDE_INSTALL_COMMAND);
  }
}
