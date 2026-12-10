import { randomUUID } from "node:crypto";
import { forkSession, renameSession, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { inTurn, parseSlashCommand, type ApprovalDecision, type Attachment, type ChatSettings, type Id, type ModelOption, type ModelProfile, type ProfileChoices, type QuestionReply, type Session, type SessionItem, type SessionOptions, type UserDelivery, type SlashCommandList, type SlashCommandResult, type Workspace, type AccountUsage, type McpApply, type OutsideSessionList, type OutsideSessionPreview } from "@amo-studio/protocol";
import { CLAUDE_BUILTIN_MODELS, CLAUDE_DEFAULT_PERMISSION, CLAUDE_PERMISSIONS, claudePermissionMode } from "../choices.js";
import { RuntimeBase, STOP_GRACE_MS, type ForkSpec, type NewItemBody, type SendMode, type SendOptions, type SessionRuntimeApi, type PrepareBindingInput, type PrepareBindingResult, type WriteGuard } from "../runtime.js";
import { withDelivery } from "../items.js";
import { claudeEnv, type ClaudeHome } from "./claude-env.js";
import { claudeAutoCompactEnv } from "../compact.js";
import { localClaudeHome, readClaudeLogin, rememberSessionLogin, sessionClaudeLogin } from "./claude-login.js";
import { shellHelpEnv } from "../agent-env.js";
import { AMO_MCP_NAME, amoApprovalNote } from "../../mcp/tools.js";
import { ClaudeAsks } from "./asks.js";
import { BLOCKED_COMMANDS } from "./commands.js";
import type { ClaudeCore } from "./core.js";
import { beforeSdkQueue, isCurrentLive, messageContent, type Live } from "./live.js";
import { claudeNamespaceFingerprint, prepareClaudeBinding } from "./binding.js";
import { ClaudeMessages } from "./messages.js";
import { ClaudeProcesses } from "./processes.js";
import { askModels } from "./probe.js";
import { ClaudeSubagents } from "./subagents.js";
import { firstLine } from "./tool-use.js";
import { requireClaudeCode } from "./executable.js";
import { handoffKey, hasTranscript, importTranscript, readTranscript, withConfigDir } from "./transcripts.js";
import { ClaudeTurns } from "./turns.js";
import { ClaudeUsageTracker } from "./usage-tracker.js";
import { ClaudeAccounts } from "./accounts.js";
import { windowsSummary } from "./account-log.js";
import { ClaudeWake } from "./wake-control.js";
import { ClaudeOutside } from "./outside-control.js";
import type { ClaudeRuntimeOptions } from "./options.js";

export type { ClaudeRuntimeOptions } from "./options.js";

export { claudeCommands, localCommandText } from "./commands.js";
export { askedQuestions, describeToolUse, retryReason } from "./tool-use.js";

/** How long after a process is up its MCP servers' statuses are read (they connect in the background). */
const MCP_STATUS_DELAY_MS = 8_000;

export class ClaudeRuntime extends RuntimeBase implements SessionRuntimeApi {
  private readonly prepared = new Map<Id, { input: PrepareBindingInput; ref: string | null; home: ClaudeHome }>();
  private readonly detached = new Set<Id>();
  private readonly live = new Map<Id, Live>();
  private readonly modelCache = new Map<string, { at: number; models: ModelOption[] }>();
  private readonly askingModels = new Map<string, Promise<ModelOption[]>>();
  /** Queries being closed: a new one for the same session must wait, or the CLI says the session id is in use. */
  private readonly closing = new Map<Id, Promise<void>>();
  /** Skill names per profile, from the CLI's init message (its command list does not tell skills apart). */
  private readonly skillNames = new Map<Id, Set<string>>();
  /** The `/` command a session was last sent, to name the output of a command that runs without the model. */
  private readonly lastCommand = new Map<Id, string>();
  /** Claude 多账号的排查 (2026-11-12): the last rate-limit line logged per session, each account's last quota logged. */
  private readonly lastRateLog = new Map<Id, string>();
  private readonly lastUsageLog = new Map<string, string>();

  /** The person's own config dir; `explicit` when they set CLAUDE_CONFIG_DIR (read once: helpers set it for a while). */
  private readonly local: { dir: string; explicit: boolean };
  /** Claude 多账号: the subscription runs on the current one (its dir shares the default dir's records). */
  readonly accounts: ClaudeAccounts;

  private readonly outside: ClaudeOutside;
  private readonly core: ClaudeCore;
  private readonly usageTracker: ClaudeUsageTracker;
  private readonly wake: ClaudeWake;
  private readonly turns: ClaudeTurns;
  private readonly asks: ClaudeAsks;
  private readonly subagents: ClaudeSubagents;
  private readonly processes: ClaudeProcesses;

  constructor(private readonly options: ClaudeRuntimeOptions) {
    super(options.store, "claude", options.now, options.profiles);
    const env = options.baseEnv ?? process.env;
    this.local = { dir: options.localClaudeHome ?? localClaudeHome(env), explicit: !!options.localClaudeHome || !!env.CLAUDE_CONFIG_DIR?.trim() };
    this.core = {
      ...this.makeCore(),
      live: this.live,
      isCurrent: (id, guard) => this.current(id, guard),
      closing: this.closing,
      homeOf: (id) => this.homeOf(id),
      cwdOf: (id) => this.cwdOf(id),
      ensureLive: (s) => this.ensureLive(s),
      sendMessage: (id, text, options) => this.sendMessage(id, text, [], options),
      close: (id) => this.close(id),
      clearIdle: (live) => this.clearIdle(live),
      ...(options.approvalRules ? { approvalRules: options.approvalRules } : {}),
      approvalNote: (id, toolName, input) => {
        const prefix = `mcp__${AMO_MCP_NAME}__`;
        return toolName.startsWith(prefix) ? amoApprovalNote(this.options.mcpTools?.(id) ?? [], toolName.slice(prefix.length), input) : undefined;
      },
    };
    this.accounts = options.accounts ?? new ClaudeAccounts(this.store, { defaultDir: this.local.dir, defaultExplicit: this.local.explicit, ...(options.baseEnv ? { baseEnv: options.baseEnv } : {}) });
    this.outside = new ClaudeOutside(this.core, {
      home: () => {
        const profile = this.options.profiles.find(p => p.runtime === "claude" && this.isSubscription(p));
        return profile && this.newHome(profile).login === "local" ? this.accountHome() : null;
      },
      isSubscription: id => this.isSubscription(this.profile(id)),
      send: (id, text, by) => this.sendMessage(id, text, [], by ? { by } : {}),
    });
    this.accounts.setGuard({ blocked: () => this.switchBlocked(), beforeSwitch: (from, to) => this.beforeAccountSwitch(from, to) });
    this.usageTracker = new ClaudeUsageTracker(this.store, { accounts: this.accounts, baseUrl: (p) => (p.provider ? this.options.providers[p.provider]?.baseUrl : undefined), log: (line) => this.emit("log", line) });
    this.wake = new ClaudeWake(this.core, (sessionId) => {
      const profileId = this.store.getSession(sessionId)?.profileId;
      return profileId ? this.usageTracker.usedUpUntil(this.limitKey(profileId), this.now().getTime()) : null;
    });
    this.turns = new ClaudeTurns(this.core, (sessionId, live, by) => {
      this.wake.onTurnStart(sessionId, live, by);
      this.processes.traceTurnStart(sessionId, live, by);
    });
    this.asks = new ClaudeAsks(this.core);
    this.subagents = new ClaudeSubagents(this.core, this.turns);
    const messages = new ClaudeMessages(this.core, {
      turns: this.turns,
      subagents: this.subagents,
      wake: this.wake,
      recordRateLimit: (sessionId, info) => {
        const profileId = this.store.getSession(sessionId)?.profileId;
        if (!profileId) return;
        // Claude 多账号的排查 (2026-11-12): Anthropic's answer for the account this process bills, with the account
        // Studio started it on — the two must be the same.
        const live = this.live.get(sessionId);
        const line = `${info.rateLimitType ?? "?"} ${typeof info.utilization === "number" ? info.utilization : "?"}${info.resetsAt ? ` resets ${new Date(info.resetsAt * 1000).toISOString()}` : ""}`;
        if (this.lastRateLog.get(sessionId) !== line) {
          this.lastRateLog.set(sessionId, line);
          this.emit("log", `claude account: rate limit event in ${sessionId} (process on ${live?.account ?? "-"}, current ${this.accounts.currentId()}): ${line}`);
        }
        this.usageTracker.record(this.limitKey(profileId), info);
      },
      noteSkills: (sessionId, skills) => {
        const profileId = this.store.getSession(sessionId)?.profileId;
        if (profileId) this.skillNames.set(profileId, new Set(skills));
      },
      lastCommand: (sessionId) => this.lastCommand.get(sessionId),
      scheduleIdle: (sessionId, live) => this.scheduleIdle(sessionId, live),
      noteMcp: (sessionId, live) => {
        if (!this.options.mcp?.noteStatus) return;
        setTimeout(() => {
          if (!isCurrentLive(this.core, sessionId, live)) return;
          void this.mcpStatus(sessionId)
            .then((list) => isCurrentLive(this.core, sessionId, live) && list && this.options.mcp?.noteStatus?.(sessionId, list))
            .catch(() => undefined);
        }, MCP_STATUS_DELAY_MS).unref?.();
      },
    });
    this.processes = new ClaudeProcesses(this.core, options, {
      localDir: this.local.dir,
      asks: this.asks,
      messages,
      turns: this.turns,
      subagents: this.subagents,
      wake: this.wake,
      skillNames: this.skillNames,
      profile: (id) => this.profile(id),
      accounts: this.accounts,
      refreshUsage: () => {
        const profile = this.options.profiles.find((p) => p.runtime === "claude" && this.isSubscription(p));
        if (profile) void this.usage(profile.id, true).catch(() => undefined);
      },
    });
    this.recoverAfterRestart();
    this.processes.startAccountTick();
  }

  // ---- operations -------------------------------------------------------------------------------------------------

  async startSession(input: Parameters<import("../runtime.js").SessionRuntimeApi["startSession"]>[0]): Promise<Session> {
    const profile = this.profile(input.profileId);
    if (input.resumeFrom) return this.outside.resumeOutside(input, profile, input.resumeFrom);
    // Fail early (missing provider, key or login) rather than on the first message.
    const home = this.newHome(profile);
    claudeEnv(profile, this.options.providers, this.options.credentials, home, this.options.baseEnv);
    // Studio picks the Claude session id up front (SDK option `sessionId`), so the session is addressable at once.
    const session = this.createSession({
      taskId: input.taskId,
      topicId: input.topicId,
      ...(input.squadId ? { squadId: input.squadId } : {}),
      parentId: null,
      kind: "main",
      profileId: profile.id,
      workspaceId: input.workspace.id,
      title: input.title ?? "",
      runtimeRef: randomUUID(),
      options: input.options ?? {},
    });
    rememberSessionLogin(this.store, session.id, home.login);
    if (input.text) await this.sendMessage(session.id, input.text, [], input.by ? { by: input.by } : {});
    return this.store.getSession(session.id)!;
  }

  outsideSessions(): Promise<OutsideSessionList> { return this.outside.outsideSessions(); }
  outsidePreview(ref: string): Promise<OutsideSessionPreview | null> { return this.outside.outsidePreview(ref); }
  checkResume(profileId: Id, ref: string): Promise<void> { return this.outside.checkResume(profileId, ref); }

  /** Images go as base64 image blocks before the text (the CLI keeps them in the transcript). */
  async sendMessage(sessionId: Id, text: string, images: readonly Attachment[] = [], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    return beforeSdkQueue(options, () => this.sendPreparedMessage(sessionId, text, images, options));
  }

  private async sendPreparedMessage(sessionId: Id, text: string, images: readonly Attachment[], options: SendOptions): Promise<{ mode: SendMode }> {
    this.activatePrepared(sessionId);
    const session = this.writable(sessionId);
    const slash = parseSlashCommand(text);
    const blocked = slash ? BLOCKED_COMMANDS[slash.name.toLowerCase()] : undefined;
    if (blocked) throw Object.assign(new Error(blocked), { code: "bad_request" });
    if (slash) this.lastCommand.set(sessionId, slash.name);
    // Read the images first: a missing file fails the send before anything is shown or queued.
    const guard = options.guard ?? { generation: session.generation ?? 0, ...(session.activeBindingId ? { bindingId: session.activeBindingId } : {}) };
    if (!this.current(sessionId, guard)) throw new Error("Stale Claude binding");
    options = { ...options, guard };
    const content = messageContent(options.handoffContext ? `${options.handoffContext}\n\n${text}` : text, images);
    if (!session.title) this.updateSession(sessionId, { title: (text || "图片").slice(0, 60) });
    return this.deliver(session, content, options, (mode, delivery) => {
      const existing = options.userItemId ? this.store.getItem(options.userItemId) : undefined;
      if (existing) {
        if (existing.type !== "user" || existing.sessionId !== sessionId) throw new Error("Invalid user item for Claude binding");
        this.updateItem(existing.id, it => it.type === "user" ? withDelivery(it, delivery) : it);
        return existing.id;
      }
      const shown = images.map((a) => ({ id: a.id, path: a.path }));
      return this.appendItem(sessionId, { type: "user", text, ...(options.by ? { by: options.by } : {}), ...(shown.length ? { images: shown } : {}), ...(delivery ? { delivery } : {}) }, { method: mode === "queue" ? "user/queued" : "user" }).id;
    });
  }

  /**
   * One message into the session's process: a turn starts, or it waits at the CLI while one runs (its item `waiting`
   * until command_lifecycle says the model got it — only when the CLI reports msg_lifecycle_v1, else it would never
   * clear). `item` makes the message's row (or brings one back, for 重新发送) and returns its id.
   */
  private async deliver(session: Session, content: SDKUserMessage["message"]["content"], options: SendOptions, item: (mode: SendMode, delivery: UserDelivery | undefined) => Id): Promise<{ mode: SendMode }> {
    const sessionId = session.id;
    const guard = options.guard ?? { generation: session.generation ?? 0, ...(session.activeBindingId ? { bindingId: session.activeBindingId } : {}) };
    await this.closing.get(sessionId);
    if (!this.current(sessionId, guard)) throw new Error("Stale Claude binding");
    const live = this.ensureLive(this.requireSession(sessionId));
    if (!isCurrentLive(this.core, sessionId, live)) throw new Error("Stale Claude process");
    const mode: SendMode = live.running ? "queue" : "start";
    if (!live.running && !options.awaitHandoffAck && !options.handoffContext) this.turns.started(sessionId, live, "person");
    const itemId = item(mode, mode === "queue" && live.capabilities.has("msg_lifecycle_v1") ? "waiting" : undefined);
    const uuid = randomUUID();
    live.undelivered.set(uuid, itemId);
    this.clearIdle(live);
    // Goes in once the permission mode is in force, without waiting for it here: a new session's process takes a few
    // seconds to come up, and the caller (开始, 新会话) is not held for it (2026-10-23). Sends queue up in order on it.
    if (options.awaitHandoffAck || options.handoffContext) {
      try {
        await live.ready;
        if (live.readyError) throw live.readyError;
        if (!isCurrentLive(this.core, sessionId, live) || live.finished) throw new Error("Claude process exited before the handoff message was queued");
        live.push({ content, uuid });
        if (!live.running) this.turns.started(sessionId, live, "person");
      } catch (error) {
        live.undelivered.delete(uuid);
        this.updateItem(itemId, (it) => it.type === "user" ? withDelivery(it, "unsent") : it);
        if (this.live.get(sessionId) === live) await this.close(sessionId);
        else { live.end(); live.q.close(); }
        if (this.current(sessionId, guard)) this.setStatus(sessionId, "idle");
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { handoffNotSubmitted: true });
      }
    } else {
      void live.ready.then(() => { if (isCurrentLive(this.core, sessionId, live) && !live.finished) live.push({ content, uuid }); }).catch(error => { live.end(); live.q.close(); this.finish(sessionId, live, error); });
    }
    // 立即发送 from the composer (Ctrl+Enter, 2026-11-02): the running turn gives way to it, as the button under a
    // waiting message does. 2026-11-03 (问题 #16, "it seems to hang a long time"): it went as a `priority: "now"` message,
    // which CLI 2.1.304 only lets through at once while a shell command is in its first second or two — after that the
    // turn waited for the command to finish (33–40 s for a 41 s sleep against the mock; the Send now request and 停止
    // took 0.03–0.1 s at any point, the command ended). So the message goes as any other and is sent now once at the CLI.
    if (options.now === true && mode === "queue") {
      void this.sendNow(sessionId, itemId).catch((err: unknown) => this.emit("log", `send now after Ctrl+Enter failed for ${sessionId}: ${String(err)}`));
    }
    return { mode };
  }

  /**
   * 立即发送 on a waiting message (2026-11-02): the CLI's own Send now (the interrupt request with `send_now`, internal
   * to the SDK; CLI 2.1.304 advertises interrupt_send_now_v1) — the turn gives way and the message runs at once, nothing
   * queued is cancelled. A CLI without it (or an SDK without `request`) gets a plain interrupt, which does the same here:
   * the waiting messages run right after. Not 停止: approvals are left to the turn's end, and there is no 15 s close.
   */
  async sendNow(sessionId: Id, itemId: Id): Promise<void> {
    this.writable(sessionId);
    const live = this.live.get(sessionId);
    const uuid = live ? [...live.undelivered].find(([, id]) => id === itemId)?.[0] : undefined;
    if (!live || !uuid || !live.running || !isCurrentLive(this.core, sessionId, live)) return;
    // Pressed right after sending: the CLI may still be taking the message in (it would find nothing waiting).
    if (!live.atCli.has(uuid)) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 3000);
        live.onAtCli.set(uuid, () => (clearTimeout(timer), resolve()));
      });
      live.onAtCli.delete(uuid);
      if (!isCurrentLive(this.core, sessionId, live) || !live.undelivered.has(uuid) || !live.running || live.finished) return;
    }
    live.givingWay = true;
    const request = (live.q as unknown as { request?: (r: Record<string, unknown>) => Promise<{ response?: { send_now?: unknown } } | undefined> }).request;
    try {
      if (live.capabilities.has("interrupt_send_now_v1") && typeof request === "function") {
        const answer = await request.call(live.q, { subtype: "interrupt", send_now: true, message_uuid: uuid });
        // "stopped": the turn ends (its result comes after this answer). Anything else (nothing waiting, or the CLI
        // moved what the turn waited on to the background and the turn takes the message in) ends no turn.
        if (answer?.response?.send_now !== "stopped") live.givingWay = false;
        this.emit("log", `${sessionId}: send now -> ${String(answer?.response?.send_now)}`);
      } else {
        await live.q.interrupt();
      }
    } catch (err) {
      live.givingWay = false;
      this.emit("log", `send now failed for ${sessionId}: ${String(err)}`);
      throw Object.assign(new Error(`没能立即发送：${firstLine(err)}`), { code: "conflict" });
    }
  }

  /**
   * 重新发送 (2026-11-02): a message its process never read goes again, as the same row (no second copy of it). Also
   * how Studio's inbox sends a held one (2026-11-04).
   */
  async resend(sessionId: Id, itemId: Id, images: readonly Attachment[] = [], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    const session = this.writable(sessionId);
    const item = this.store.getItem(itemId);
    if (item?.type !== "user" || item.sessionId !== sessionId) throw Object.assign(new Error(`message ${itemId} not found`), { code: "not_found" });
    if (item.delivery !== "unsent" && item.delivery !== "held") return { mode: this.live.get(sessionId)?.running ? "queue" : "start" };
    const text = options.handoffContext ? `${options.handoffContext}\n\n${item.text}` : item.text;
    const content = messageContent(text, images);
    return this.deliver(session, content, options, (_mode, delivery) => {
      this.updateItem(itemId, (it) => (it.type === "user" ? withDelivery(it, delivery) : it));
      return itemId;
    });
  }

  /**
   * 停止. 2026-11-01 (the user: a session hung after moving its project's Claude memory folder; 停止 left it 正在工作
   * until the computer was restarted): the CLI is asked to stop, and Studio does not wait on it for long — a process
   * that has not ended the turn after stopGraceMs is closed, and one that does not even go then is let go.
   */
  async interrupt(sessionId: Id): Promise<void> {
    const live = this.live.get(sessionId);
    if (!live?.running) return;
    live.interrupted = true;
    this.asks.declineAll(live);
    const grace = this.options.stopGraceMs ?? STOP_GRACE_MS;
    // The turn that was stopped, not just one (2026-11-09, the user: s-35db5a8c, 停止 then a fuller message sent a few
    // seconds later — the stopped turn had ended at once, and 15 s after 停止 Studio closed the process in the middle of
    // the new one). The process lives on between turns, so `running` alone is any turn's.
    const turn = live.turn;
    const stillRunning = () => isCurrentLive(this.core, sessionId, live) && this.live.get(sessionId) === live && live.running && !live.finished && live.turn === turn;
    this.armStopGrace(sessionId, grace, stillRunning, () => {
      this.appendItem(sessionId, { type: "notice", level: "warning", message: `点了停止 ${Math.round(grace / 1000)} 秒后 Claude 还没停下（它可能卡在某个命令或文件操作上），Studio 关掉了它的进程。发一条消息即可接着对话。` });
      void this.close(sessionId);
      // The process did not go either: its end is handled here, so the session is not left 正在工作.
      this.armStopGrace(sessionId, grace, () => isCurrentLive(this.core, sessionId, live) && !live.finished, () => {
        this.finish(sessionId, live, null);
        // The next message starts a new process rather than waiting on this one (nor does the Host's shutdown).
        this.closing.delete(sessionId);
      }, "the CLI process did not exit after close; leaving it");
    }, "closing its process");
    await Promise.race([live.q.interrupt().catch((err: unknown) => this.emit("log", `interrupt failed for ${sessionId}: ${String(err)}`)), new Promise((r) => setTimeout(r, grace).unref?.())]);
  }

  /**
   * Copies the transcript into a new Claude session (no model call); the branch continues from there. `through.forkPoint`:
   * only up to that message (the end of a turn, 2026-11-10).
   */
  async fork(sessionId: Id, spec: ForkSpec = {}): Promise<Session> {
    const parent = this.requireSession(sessionId);
    if (parent.kind === "sub") throw Object.assign(new Error("Claude 的子 agent 没有独立的对话，不能分支"), { code: "read_only" });
    const profile = this.profile(spec.profileId ?? parent.profileId);
    const workspace = this.store.getWorkspace(parent.workspaceId);
    if (!workspace || !parent.runtimeRef) throw new Error(`session ${sessionId} cannot be forked`);
    const home = this.homeOf(parent.id);
    if (!hasTranscript(parent.runtimeRef, home)) throw Object.assign(new Error("这个会话还没有对话内容，不能分支"), { code: "conflict" });
    // The copy stays in the parent's config dir, so the branch runs the way the parent did.
    if (home.login === "local" && !this.isSubscription(profile)) throw Object.assign(new Error("这个会话用本机 Claude Code 的登录，分支只能继续用 Claude 订阅"), { code: "bad_request" });
    const title = spec.title || `${parent.title || "会话"} · 分支`;
    const upTo = spec.through?.forkPoint;
    const forked = await withConfigDir(home, () => forkSession(parent.runtimeRef!, { dir: workspace.path, title, ...(upTo ? { upToMessageId: upTo } : {}) }));
    const child = this.createSession({
      taskId: parent.taskId,
      topicId: parent.topicId,
      ...(parent.squadId ? { squadId: parent.squadId } : {}),
      parentId: spec.peer ? null : parent.id,
      kind: spec.peer ? "main" : "fork",
      profileId: profile.id,
      workspaceId: parent.workspaceId,
      title,
      runtimeRef: forked.sessionId,
      options: spec.options ?? parent.options,
    });
    rememberSessionLogin(this.store, child.id, home.login);
    return child;
  }

  /** The Claude subscription's quota (see ClaudeUsageTracker); none for other profiles. */
  /**
   * Finished subagents whose usage turn has no speed (before 2026-10-27 none had, and their output was counted far too
   * low): their tokens and speed from Claude Code's transcripts, one session at a time, `gapMs` apart. No model is called.
   */
  async backfillSubagentStats(gapMs = 100): Promise<number> {
    let filled = 0;
    for (const s of this.store.listSessions()) {
      if (s.runtime !== "claude" || s.kind !== "sub" || s.status === "running") continue;
      // One session per turn of the event loop (R3-11, 2026-12-04): looking at all 292 subagents in one go held the Host
      // 1.3 s, 20 s after it started, while the windows were loading.
      await new Promise((r) => setImmediate(r));
      const turn = this.store.findItems(s.id, "turn", {}, { newest: true, limit: 1 })[0];
      if (turn?.type !== "turn" || turn.decode) continue;
      await new Promise((r) => setTimeout(r, gapMs));
      try {
        if (this.subagents.fillFromLog(s)) filled++;
      } catch (err) {
        this.emit("log", `claude subagent stats backfill failed for ${s.id}: ${String(err)}`);
      }
    }
    return filled;
  }

  /** One entry per account (current first) once there are several (Claude 多账号, 2026-11-03). */
  async usage(profileId: Id, refresh = false): Promise<AccountUsage | AccountUsage[] | null> {
    const profile = this.profile(profileId);
    if (!this.isSubscription(profile)) return null;
    const answer = await this.usageTracker.usage(profile, refresh);
    this.logUsage(answer);
    return answer;
  }

  /** Claude 多账号的排查 (2026-11-12): each account's quota into host.log whenever it changed (only with several accounts). */
  private logUsage(answer: AccountUsage | AccountUsage[]): void {
    if (!Array.isArray(answer)) return;
    for (const u of answer) {
      if (!u.account) continue;
      const line = `${windowsSummary(u.windows)}${u.note ? ` (${u.note})` : ""}`;
      const key = `${u.profileId}|${u.account.id}`;
      if (this.lastUsageLog.get(key) === line) continue;
      this.lastUsageLog.set(key, line);
      this.emit("log", `claude account: quota of ${u.account.id} (${u.account.label}${u.account.current ? ", in use" : ", not in use"}): ${line}`);
    }
  }

  /** 远程额度 (2026-11-06): what usage() last read, without asking the account. */
  cachedUsage(profileId: Id): AccountUsage | AccountUsage[] | null {
    const profile = this.options.profiles.find((p) => p.id === profileId);
    if (!profile || !this.isSubscription(profile)) return null;
    return this.usageTracker.cached(profile);
  }

  /** The session's title in its transcript (what `claude --resume` lists); a session without a transcript yet keeps it here only. */
  async rename(sessionId: Id, title: string): Promise<Session> {
    const session = this.requireSession(sessionId);
    const home = this.homeOf(sessionId);
    if (session.runtimeRef && hasTranscript(session.runtimeRef, home)) {
      const dir = this.store.getWorkspace(session.workspaceId)?.path;
      try {
        await withConfigDir(home, () => renameSession(session.runtimeRef!, title, dir ? { dir } : {}));
      } catch (err) {
        this.emit("log", `could not rename the Claude session of ${sessionId}: ${String(err)}`);
      }
    }
    return this.updateSession(sessionId, { title });
  }

  /** Switches model, effort or permissions; a running Claude Code process takes them at once. */
  async setOptions(sessionId: Id, options: SessionOptions): Promise<Session> {
    this.requireSession(sessionId);
    const session = this.updateSession(sessionId, { options });
    const live = this.live.get(sessionId);
    if (live) {
      try {
        await live.q.setModel(options.model ?? this.profile(session.profileId).model ?? undefined);
        if (!isCurrentLive(this.core, sessionId, live)) return this.requireSession(sessionId);
        if (live.applied) {
          const model = options.model ?? this.profile(session.profileId).model;
          const { model: _previous, ...rest } = live.applied;
          live.applied = { ...rest, ...(model ? { model } : {}) };
        }
        await live.q.setPermissionMode(claudePermissionMode(options.permission));
        live.permissionMode = claudePermissionMode(options.permission);
        await live.q.applyFlagSettings({ effortLevel: (options.effort as never) ?? null, fastMode: (options.fast as never) ?? null });
        if (isCurrentLive(this.core, sessionId, live) && live.applied) {
          const { effort: _previous, ...rest } = live.applied;
          const effort = options.effort ?? this.profile(session.profileId).reasoningEffort;
          live.applied = { ...rest, ...(effort ? { effort } : {}) };
        }
      } catch (err) {
        this.emit("log", `could not switch options of ${sessionId}: ${String(err)}`);
      }
    }
    return session;
  }

  /** Models: the provider's own list (GLM), or Claude Code's list for the account (asked without a model call). */
  async choices(profileId: Id): Promise<ProfileChoices> {
    const profile = this.profile(profileId);
    const provider = profile.provider ? this.options.providers[profile.provider] : undefined;
    // 帮我审批 (auto) asks Anthropic's classifier: another endpoint (GLM…) has none.
    const permissions = provider?.baseUrl ? CLAUDE_PERMISSIONS.map((p) => (p.id === "auto" ? { ...p, unavailable: "只有 Anthropic 的 Claude 能用（第三方模型没有这个分类器）" } : p)) : CLAUDE_PERMISSIONS;
    const base = { profileId, permissions, defaultPermission: CLAUDE_DEFAULT_PERMISSION };
    if (provider?.models) return { ...base, models: provider.models.map((m) => ({ ...m, ...(m.id === profile.model ? { isDefault: true } : {}) })), source: "builtin" };
    const cacheKey = `${profileId}|${this.newHome(profile).login}|${this.isSubscription(profile) ? this.accounts.currentId() : ""}`;
    const cached = this.modelCache.get(cacheKey);
    // An older list is answered at once and asked again behind it: asking starts a CLI, seconds that 开始 and 新会话
    // waited for (2026-10-23).
    if (cached) {
      if (Date.now() - cached.at >= 10 * 60_000) this.askModelsFor(profile, cacheKey).catch((err: unknown) => this.emit("log", `could not ask Claude Code for its models (${profileId}): ${firstLine(err)}`));
      return { ...base, models: cached.models, source: "cli" };
    }
    try {
      return { ...base, models: await this.askModelsFor(profile, cacheKey), source: "cli" };
    } catch (err) {
      this.emit("log", `could not ask Claude Code for its models (${profileId}): ${firstLine(err)}`);
      return { ...base, models: CLAUDE_BUILTIN_MODELS, source: "builtin", verified: false, sourceNote: "未能读取当前账号的型号，显示内置回退列表；自动派活前需要成功读取型号。" };
    }
  }

  /** Asks the CLI for the profile's models into the cache; one ask at a time per profile and login. */
  private async askModelsFor(profile: ModelProfile, cacheKey: string): Promise<ModelOption[]> {
    let asking = this.askingModels.get(cacheKey);
    if (!asking) {
      const env = claudeEnv(profile, this.options.providers, this.options.credentials, this.newHome(profile), this.options.baseEnv);
      asking = askModels(profile, env, this.options.claudeHome).finally(() => this.askingModels.delete(cacheKey));
      this.askingModels.set(cacheKey, asking);
    }
    const models = await asking;
    this.modelCache.set(cacheKey, { at: Date.now(), models });
    return models;
  }

  async archive(sessionId: Id): Promise<Session[]> {
    const changed = this.archiveTree(sessionId);
    await this.putAway(changed);
    return changed;
  }

  async putAway(changed: readonly Session[]): Promise<void> {
    // Claude 多账号的排查 (2026-11-12, 那边: 归档的会话是不是还在跑): what was alive when it was archived.
    const alive = changed.filter((s) => this.live.has(s.id));
    if (alive.length || changed.some((s) => s.wake)) {
      this.emit("log", `claude account: archived ${changed.map((s) => s.id).join(", ")}; closing ${alive.length ? alive.map((s) => `${s.id} on ${this.live.get(s.id)?.account ?? "-"}${this.live.get(s.id)?.running ? " (in a turn)" : ""}`).join(", ") : "no process"}${changed.some((s) => s.wake) ? ` · wake was set: ${changed.filter((s) => s.wake).map((s) => `${s.id}${s.wake?.limit ? ` limit autoContinue=${s.wake.limit.autoContinue}` : ""}${s.wake?.loop ? " loop" : ""}`).join(", ")}` : ""}`);
    }
    await Promise.all(changed.map((s) => this.close(s.id)));
  }

  async unarchive(sessionId: Id): Promise<Session[]> {
    return this.unarchiveTree(sessionId);
  }

  async takeBack(sessions: readonly Session[]): Promise<void> {
    for (const s of sessions) {
      const current = this.store.getSession(s.id);
      if (!current || current.archivedAt || current.runtime !== "claude" || current.generation !== s.generation || current.activeBindingId !== s.activeBindingId) continue;
      this.detached.delete(s.id);
      this.wake.arm(s.id);
    }
  }

  async respondApproval(sessionId: Id, approvalId: string, decision: ApprovalDecision): Promise<void> {
    this.asks.respondApproval(sessionId, approvalId, decision);
  }

  answerQuestion(sessionId: Id, itemId: Id, reply: QuestionReply): Promise<void> {
    return this.asks.answerQuestion(sessionId, itemId, reply);
  }

  /**
   * Hands the session to a terminal: closes Studio's own process for it, remembers how far the transcript went, and
   * marks the session read-only. Returns what the terminal should run; the key is only in `env`.
   */
  async handoff(sessionId: Id): Promise<{ command: string; cwd: string; env: Record<string, string> }> {
    const session = this.writable(sessionId);
    if (this.live.get(sessionId)?.running) throw Object.assign(new Error("回复还在生成，等这一轮结束或先打断，再交给终端"), { code: "conflict" });
    const exe = requireClaudeCode();
    const workspace = this.store.getWorkspace(session.workspaceId);
    if (!workspace) throw new Error(`workspace ${session.workspaceId} not found`);
    const home = this.homeOf(sessionId);
    const env = { ...shellHelpEnv(this.store), ...claudeEnv(this.profile(session.profileId), this.options.providers, this.options.credentials, home, this.options.baseEnv), ...claudeAutoCompactEnv(this.store, session.profileId) };
    await this.close(sessionId);
    const ref = session.runtimeRef!;
    const seen = hasTranscript(ref, home) ? (await readTranscript(ref, workspace.path, home)).length : 0;
    this.store.setKv(handoffKey(sessionId), String(seen));
    this.updateSession(sessionId, { writer: "terminal-handoff" });
    // The Claude Code the sessions run on, so the transcript format matches; never the "auto" permission mode.
    const resume = hasTranscript(ref, home) ? `--resume ${ref}` : `--session-id ${ref}`;
    return { command: `& '${exe.replace(/'/g, "''")}' ${resume} --permission-mode default`, cwd: workspace.path, env };
  }

  /** Takes a handed-off session back and imports what the terminal added to the transcript. */
  async reclaim(sessionId: Id): Promise<Session> {
    const session = this.requireSession(sessionId);
    if (session.writer !== "terminal-handoff") return session;
    const workspace = this.store.getWorkspace(session.workspaceId);
    const seen = Number(this.store.getKv(handoffKey(sessionId))?.value ?? "0") || 0;
    let added = 0;
    const home = this.homeOf(sessionId);
    if (workspace && session.runtimeRef && hasTranscript(session.runtimeRef, home)) {
      const messages = await readTranscript(session.runtimeRef, workspace.path, home);
      added = importTranscript(this.core, sessionId, this.cwdOf(sessionId), messages.slice(seen));
    }
    this.store.setKv(handoffKey(sessionId), "");
    this.appendItem(sessionId, { type: "notice", level: "info", message: added ? `已从终端收回，导入了终端里新增的 ${added} 条内容。` : "已从终端收回。" });
    return this.updateSession(sessionId, { writer: "workbench" });
  }

  async attachInfo(): Promise<{ url: string; token: string; threadId: string }> {
    throw new Error("Claude sessions are handed to a terminal with `claude --resume` (S4-05), not attached");
  }

  setWriter(sessionId: Id, writer: Session["writer"]): Session {
    return this.updateSession(sessionId, { writer });
  }

  /** Closes every running query and waits for the processes to end (Host shutdown). Sessions resume on the next message. */
  async closeAll(): Promise<void> {
    this.wake.shutdown();
    this.accounts.shutdown();
    this.processes.stopAccountTick();
    await Promise.all([...this.live.keys()].map((id) => this.close(id)));
    await Promise.all([...this.closing.values()]);
  }

  /** The person: stop the loop, or switch going on after a usage limit (stage 15). */
  setWakeChoice(sessionId: Id, choice: { stopLoop?: boolean; autoContinue?: boolean }): Promise<Session> {
    return this.wake.setChoice(sessionId, choice);
  }

  listCommands(sessionId: Id): Promise<SlashCommandList> { return this.processes.listCommands(sessionId); }

  /** Every command goes to Claude Code as the text `/name args` (compact included); it answers as for a message. */
  async runCommand(sessionId: Id, name: string, args: string): Promise<SlashCommandResult> {
    const sent = await this.sendMessage(sessionId, `/${name}${args ? ` ${args}` : ""}`);
    return { mode: sent.mode };
  }

  stopBackground(sessionId: Id, taskId: string): Promise<void> { return this.processes.stopBackground(sessionId, taskId); }

  applyChatSettings(settings: ChatSettings): void { this.processes.applyChatSettings(settings); }

  private current(id: Id, guard?: WriteGuard): boolean {
    return !this.detached.has(id) && this.store.getSession(id)?.runtime === "claude" && this.isCurrentGeneration(id, guard?.generation, guard?.bindingId);
  }

  namespaceFingerprint(profileId: Id): string {
    const profile = this.profile(profileId);
    return claudeNamespaceFingerprint(profile, this.newHome(profile), this.options, this.accounts.currentId());
  }

  async prepareBinding(input: PrepareBindingInput): Promise<PrepareBindingResult> {
    const profile = this.profile(input.profileId);
    const home = this.newHome(profile);
    const account = this.accounts.currentId();
    const fingerprint = claudeNamespaceFingerprint(profile, home, this.options, account);
    const safeInput = input.expectedNamespaceFingerprint !== undefined && input.expectedNamespaceFingerprint !== fingerprint ? { ...input, resumeRef: undefined } : input;
    const result = prepareClaudeBinding(safeInput, profile, home, this.options, account);
    this.prepared.set(input.sessionId, { input, ref: result.runtimeRef, home });
    return result;
  }

  private activatePrepared(sessionId: Id): void {
    const staged = this.prepared.get(sessionId);
    const session = this.store.getSession(sessionId);
    if (!staged || session?.runtime !== "claude" || session.runtimeRef !== staged.ref || session.profileId !== staged.input.profileId || !this.isCurrentGeneration(sessionId, staged.input.generation, staged.input.bindingId)) return;
    rememberSessionLogin(this.store, sessionId, staged.home.login);
    this.detached.delete(sessionId);
    this.prepared.delete(sessionId);
  }

  async detachSession(sessionId: Id): Promise<void> {
    this.detached.add(sessionId);
    this.wake.detach(sessionId);
    this.lastCommand.delete(sessionId);
    this.lastRateLog.delete(sessionId);
    const live = this.live.get(sessionId);
    if (live) live.detached = true;
    await this.close(sessionId);
  }

  private ensureLive(session: Session): Live { return this.processes.ensureLive(session); }

  private finish(sessionId: Id, live: Live, err: unknown): void { this.processes.finish(sessionId, live, err); }

  private close(sessionId: Id): Promise<void> { return this.processes.close(sessionId); }

  private scheduleIdle(sessionId: Id, live: Live): void { this.processes.scheduleIdle(sessionId, live); }

  private clearIdle(live: Live): void { this.processes.clearIdle(live); }

  /** Items appended while a turn runs belong to it (the subagent sessions' items do not). */
  protected override appendItem(sessionId: Id, body: NewItemBody, raw?: { method: string; itemId?: string; turnId?: string }): SessionItem {
    const turnId = raw?.turnId ?? (body.type === "turn" ? undefined : this.live.get(sessionId)?.turn?.id);
    return super.appendItem(sessionId, body, turnId ? { method: body.type, ...raw, turnId } : raw);
  }

  // ---- helpers ----------------------------------------------------------------------------------------------------

  /** After a Host restart no Claude process is running: turns that were in flight are over. */
  private recoverAfterRestart(): void {
    for (const s of this.store.listSessions()) {
      if (s.runtime !== "claude") continue;
      // Only what was under way, picked out by SQLite (2026-10-20: every item of every session was read and parsed; R3-11
      // 2026-12-04: from an index, as the scan of every item still held the start for seconds).
      for (const item of this.store.listUnfinishedItems(s.id)) if (item.type === "question" && item.state === "pending") this.asks.cancelQuestion(item.id);
      this.settleLeftovers(s.id, { approvals: true });
      if (inTurn(s.status)) {
        if (s.kind !== "sub") this.appendItem(s.id, { type: "notice", level: "warning", message: "Host 重启时这条会话的回复被中断了。发一条消息即可接着对话。" });
        this.setStatus(s.id, "interrupted");
      } else if (s.kind === "sub" && s.status === "idle") {
        // Before 2026-10-27 a stopped subagent was left `idle`: nothing else leaves one there (a finished one is completed).
        this.setStatus(s.id, "interrupted");
      }
      // The CLI's own timers went with its process: Studio sends the loop's wakeup (and goes on after a limit) itself.
      if (s.wake && !s.archivedAt) {
        if (s.wake.loop) this.appendItem(s.id, { type: "notice", level: "info", message: "Host 重启后，这条会话的 loop 由 Studio 按时唤醒。" });
        this.wake.arm(s.id);
      }
    }
  }

  refreshMcp(sessionId: Id): Promise<McpApply> { return this.processes.refreshMcp(sessionId); }

  mcpStatus(sessionId: Id): ReturnType<ClaudeProcesses["mcpStatus"]> { return this.processes.mcpStatus(sessionId); }

  /** Whether the profile is the Claude subscription (the only one the local login applies to). */
  private isSubscription(profile: ModelProfile): boolean {
    return !!profile.provider && this.options.providers[profile.provider]?.auth === "oauth";
  }

  /** Where a session started now runs: the subscription on the current account, every other profile Studio's own dir. */
  private newHome(profile: ModelProfile): ClaudeHome {
    return this.isSubscription(profile) && readClaudeLogin(this.store) === "local" ? this.accountHome() : { dir: this.options.claudeHome, login: "token" };
  }

  /**
   * Where an existing session runs: the way it was started. With the local login that is the current account, whichever
   * it was started on: every account's dir shares the default dir's `projects`, so the transcript is found (2026-11-03).
   */
  private homeOf(sessionId: Id): ClaudeHome {
    return sessionClaudeLogin(this.store, sessionId) === "local" ? this.accountHome() : { dir: this.options.claudeHome, login: "token" };
  }

  private accountHome(): ClaudeHome {
    const { dir, explicit } = this.accounts.currentHome();
    return { dir, explicit, login: "local" };
  }

  /** The key of a profile's rate-limit windows: the subscription's are the current account's. */
  private limitKey(profileId: Id): string {
    const profile = this.options.profiles.find((p) => p.id === profileId);
    return profile && this.isSubscription(profile) ? `${profileId}|${this.accounts.currentId()}` : profileId;
  }

  /**
   * Claude 多账号: switching waits until no session on the local login is at work — a turn, an approval or question
   * waiting, a background command or a subagent in its process (the user, 2026-11-03: 会话进行中禁止切换).
   */
  private switchBlocked(): string | null {
    const busy = new Set<Id>();
    for (const s of this.store.listSessions()) {
      if (s.runtime !== "claude" || s.archivedAt || s.kind === "sub") continue;
      if (!inTurn(s.status)) continue;
      if (sessionClaudeLogin(this.store, s.id) === "local") busy.add(s.id);
    }
    for (const [id, live] of this.live) {
      if (sessionClaudeLogin(this.store, id) !== "local") continue;
      if (live.running || live.background.size || live.approvals.size || live.questions.size) busy.add(id);
    }
    return busy.size ? `有 ${busy.size} 个 Claude 会话正在进行，等它${busy.size > 1 ? "们" : ""}结束（或停止）后再切换账号` : null;
  }

  /** Before switching: the idle processes on the old account close; their next message resumes on the new one. */
  private async beforeAccountSwitch(from?: Id, to?: Id): Promise<void> {
    const ids = [...this.live.keys()].filter((id) => sessionClaudeLogin(this.store, id) === "local");
    this.emit("log", `claude account: switching ${from ?? "?"} -> ${to ?? "?"}; closing ${ids.length} process(es)${ids.length ? `: ${ids.map((id) => `${id} on ${this.live.get(id)?.account ?? "-"}`).join(", ")}` : ""}`);
    await Promise.all(ids.map((id) => this.close(id)));
    await Promise.all(ids.map((id) => this.closing.get(id)));
    const left = [...this.live.keys()].filter((id) => sessionClaudeLogin(this.store, id) === "local");
    this.emit("log", `claude account: switch ${from ?? "?"} -> ${to ?? "?"}: processes closed${left.length ? `; WARNING still alive: ${left.join(", ")}` : ""}`);
  }

  private cwdOf(sessionId: Id): string | undefined {
    const s = this.store.getSession(sessionId);
    return s ? this.store.getWorkspace(s.workspaceId)?.path : undefined;
  }

  private profile(id: Id): ModelProfile {
    const p = this.options.profiles.find((x) => x.id === id);
    if (!p || p.runtime !== "claude") throw new Error(`unknown Claude profile ${id}`);
    return p;
  }

  protected override writable(id: Id): Session {
    if (this.requireSession(id).kind === "sub") throw Object.assign(new Error("Claude 的子 agent 不能单独接收消息，请在父会话里继续"), { code: "read_only" });
    return super.writable(id);
  }
}
