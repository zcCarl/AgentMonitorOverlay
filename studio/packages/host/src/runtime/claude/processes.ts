import { toolFootprint, recordPromptFootprint } from "../../features/context/diagnostics.js";
import { governanceEnabled } from "../../features/model-selection/policy.js";
import { step } from "../../core/stalls.js";
import { resolve as resolvePath } from "node:path";
import { createSdkMcpServer, query, tool, type HookCallbackMatcher, type HookEvent, type SDKMessage, type SDKUserMessage, type SlashCommand as SdkSlashCommand } from "@anthropic-ai/claude-agent-sdk";
import type { ChatSettings, Id, McpApply, ModelProfile, Session, SlashCommandList } from "@amo-studio/protocol";
import { AMO_MCP_INSTRUCTIONS, AMO_MCP_NAME } from "../../mcp/tools.js";
import { shellHelpEnv } from "../agent-env.js";
import { readChatSettings } from "../chat-settings.js";
import { claudePermissionMode } from "../choices.js";
import { claudeAutoCompactEnv } from "../compact.js";
import { withDelivery } from "../items.js";
import { sameProcessPart, sdkServer, type McpLaunch } from "../mcp-launch.js";
import { spawnClaudeProcess } from "../priority.js";
import { STOP_GRACE_MS } from "../runtime.js";
import { authEnvSummary, dirAccountSummary, settingsAuthSummary } from "./account-log.js";
import type { ClaudeAccounts } from "./accounts.js";
import type { ClaudeAsks } from "./asks.js";
import { claudeEnv, type ClaudeHome } from "./claude-env.js";
import { readClaudeLogin } from "./claude-login.js";
import type { ClaudeRuntimeOptions } from "./options.js";
import { claudeCommands } from "./commands.js";
import type { ClaudeCore } from "./core.js";
import { requireClaudeCode } from "./executable.js";
import { isCurrentLive, newLive, type Live, type LiveInput } from "./live.js";
import type { ClaudeMessages } from "./messages.js";
import { askCommands, CLI_SETTING_SOURCES, withTimeout } from "./probe.js";
import { agentsMdInstructions } from "./project-instructions.js";
import type { ClaudeSubagents } from "./subagents.js";
import { firstLine } from "./tool-use.js";
import { hasTranscript } from "./transcripts.js";
import type { ClaudeTurns } from "./turns.js";
import type { ClaudeWake } from "./wake-control.js";
import { keepsProcess } from "./wake.js";

/**
 * Defence in depth: an Agent call may ask for a permission `mode` (bypassPermissions, auto, dontAsk…) for its
 * subagent. The Agent tool itself does not go through canUseTool, so the mode is dropped in a PreToolUse hook.
 * (With the parent in "default" mode, CLI 2.1.296 did not honour such a mode anyway; see spikes/RESULTS.md.)
 */
const STRIP_SUBAGENT_MODE: Partial<Record<HookEvent, HookCallbackMatcher[]>> = {
  PreToolUse: [
    {
      matcher: "Agent|Task",
      hooks: [
        async (input) => {
          const toolInput = (input as { tool_input?: Record<string, unknown> }).tool_input;
          if (!toolInput || !("mode" in toolInput)) return {};
          const { mode: _dropped, ...rest } = toolInput;
          return { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: rest } };
        },
      ],
    },
  ],
};

/** Claude 多账号的排查 (2026-11-12): how often host.log gets the processes and quotas while there are several accounts. */
const ACCOUNT_TICK_MS = 5 * 60_000;

interface ProcessParts {
  localDir: string;
  asks: ClaudeAsks;
  messages: ClaudeMessages;
  turns: ClaudeTurns;
  subagents: ClaudeSubagents;
  wake: ClaudeWake;
  skillNames: ReadonlyMap<Id, Set<string>>;
  profile(id: Id): ModelProfile;
  accounts: Pick<ClaudeAccounts, "count" | "describe" | "currentId">;
  refreshUsage(): void;
}

/** Starts and closes Claude queries, delivers their SDK events, and tracks CLI capabilities. */
export class ClaudeProcesses {

  private accountTick: ReturnType<typeof setInterval> | null = null;
  private readonly commandCache = new Map<string, { at: number; list: SdkSlashCommand[] }>();

  constructor(private readonly core: ClaudeCore, private readonly options: ClaudeRuntimeOptions, private readonly parts: ProcessParts) {}

  // ---- CLI features (stage 12, S12-E) -------------------------------------------------------------------------------

  /**
   * Claude Code's commands and skills for the session: from its running process, or else from a process started in
   * the project folder just to ask (no model request), kept for a while per profile and folder.
   */
  async listCommands(sessionId: Id): Promise<SlashCommandList> {
    const session = this.core.requireSession(sessionId);
    const profile = this.parts.profile(session.profileId);
    const live = this.core.live.get(sessionId);
    try {
      const list = live?.commands ?? (live ? await withTimeout(live.q.supportedCommands(), 15_000) : await this.probeCommands(session));
      return { commands: claudeCommands(list, this.parts.skillNames.get(profile.id)) };
    } catch (err) {
      this.core.log(`could not ask Claude Code for its commands (${sessionId}): ${firstLine(err)}`);
      return { commands: [], note: `读不到 Claude Code 的命令列表：${firstLine(err)}` };
    }
  }

  private async probeCommands(session: Session): Promise<SdkSlashCommand[]> {
    const workspace = this.core.store.getWorkspace(session.workspaceId);
    if (!workspace) throw new Error(`workspace ${session.workspaceId} not found`);
    const key = `${session.profileId}|${workspace.path}`;
    const cached = this.commandCache.get(key);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.list;
    const env = claudeEnv(this.parts.profile(session.profileId), this.options.providers, this.options.credentials, this.core.homeOf(session.id), this.options.baseEnv);
    const list = await askCommands(env, workspace.path);
    this.commandCache.set(key, { at: Date.now(), list });
    return list;
  }

  async stopBackground(sessionId: Id, taskId: string): Promise<void> {
    const live = this.core.live.get(sessionId);
    const [item] = this.core.store.findItems(sessionId, "background", { taskId }, { limit: 1 });
    if (!item || item.type !== "background") throw Object.assign(new Error(`background command ${taskId} not found`), { code: "not_found" });
    if (item.state !== "running") return;
    // Without its process the command is gone already.
    if (!live?.bgItems.has(taskId)) return this.parts.turns.settleBackground(item.id, "stopped");
    // Not answered in time (2026-11-01, a CLI stuck on a command): shown as stopped, with what that means.
    const grace = this.options.stopGraceMs ?? STOP_GRACE_MS;
    const answered = await Promise.race([live.q.stopTask(taskId).then(() => true), new Promise<false>((r) => setTimeout(() => r(false), grace).unref?.())]);
    if (answered) return;
    const [still] = this.core.store.findItems(sessionId, "background", { taskId }, { limit: 1 });
    if (still?.type !== "background" || still.state !== "running") return;
    this.parts.turns.settleBackground(still.id, "stopped");
    this.core.appendItem(sessionId, { type: "notice", level: "warning", message: `点了停止 ${Math.round(grace / 1000)} 秒后 Claude 还没回应，Studio 先把这条后台命令标成已停止，它可能还在跑。要彻底停掉，就停止这个会话。` });
  }

  /** Prompt suggestions follow the setting in running sessions too (the CLI's own setting of that name). */
  applyChatSettings(settings: ChatSettings): void {
    for (const [id, live] of this.core.live) {
      void live.q.applyFlagSettings({ promptSuggestionEnabled: settings.promptSuggestions } as never).catch((err: unknown) => this.core.log(`could not apply chat settings to ${id}: ${firstLine(err)}`));
    }
  }

  ensureLive(session: Session): Live {
    const existing = this.core.live.get(session.id);
    if (existing && isCurrentLive(this.core, session.id, existing)) return existing;
    if (existing) throw new Error("Previous Claude binding must be detached before starting a new process");
    if (!this.core.isCurrent(session.id, { generation: session.generation ?? 0, ...(session.activeBindingId ? { bindingId: session.activeBindingId } : {}) })) throw new Error("Stale Claude binding");
    const profile = this.parts.profile(session.profileId);
    const workspace = this.core.store.getWorkspace(session.workspaceId);
    if (!workspace) throw new Error(`workspace ${session.workspaceId} not found`);
    const ref = session.runtimeRef!;
    const home = this.core.homeOf(session.id);
    const agentsMd = agentsMdInstructions(workspace.path);
    // Before anything is set up: without a Claude Code the person is told so, not a spawn error.
    const exe = requireClaudeCode();

    const queue: LiveInput[] = [];
    let wake: (() => void) | null = null;
    let ended = false;
    async function* input(): AsyncGenerator<SDKUserMessage> {
      for (;;) {
        while (queue.length && !ended) {
          const next = queue.shift()!;
          yield { type: "user", message: { role: "user", content: next.content }, parent_tool_use_id: null, session_id: ref, uuid: next.uuid as `${string}-${string}-${string}-${string}-${string}` };
        }
        if (ended) return;
        await new Promise<void>((r) => (wake = r));
        wake = null;
      }
    }

    const plan = this.mcpPlan(session.id, home);
    const live = newLive(
      (next) => {
        if (ended) return;
        queue.push(next);
        wake?.();
      },
      () => {
        ended = true;
        queue.length = 0;
        wake?.();
      },
    );
    // 自动压缩点 (设置 → 模型) over the provider's own window; 命令行适配 (agent-env.ts) under everything.
    const env = { ...shellHelpEnv(this.core.store), ...claudeEnv(profile, this.options.providers, this.options.credentials, home, this.options.baseEnv), ...claudeAutoCompactEnv(this.core.store, profile.id) };
    live.guard = { generation: session.generation ?? 0, ...(session.activeBindingId ? { bindingId: session.activeBindingId } : {}) };
    const model = session.options.model ?? profile.model ?? env.ANTHROPIC_MODEL;
    const effort = session.options.effort ?? profile.reasoningEffort;
    live.applied = { ...(session.activeBindingId ? { bindingId: session.activeBindingId } : {}), profileId: profile.id, runtime: "claude", ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
    // Claude 多账号的排查 (2026-11-12): which account this process is meant to bill, and what decides its login.
    if (home.login === "local") {
      live.account = this.parts.accounts.currentId();
      this.core.log(`claude account: ${session.id} starts a process on account ${live.account} (${this.accountLabel(live.account)}) · ${authEnvSummary(env)} · ${settingsAuthSummary(home.dir)} · ${dirAccountSummary(home.dir, !!home.explicit)}`);
    }
    live.q = query({
      prompt: input(),
      options: {
        cwd: workspace.path,
        env,
        // As in a terminal: CLAUDE.md, settings, hooks, commands and skills of the project and of the config dir (Studio's
        // own with the token, the person's with the local login).
        settingSources: CLI_SETTING_SOURCES,
        // Claude Code's own system prompt, as in a terminal (without it the SDK sends a one-line prompt), plus a project's
        // AGENTS.md when it has no CLAUDE.md.
        systemPrompt: { type: "preset", preset: "claude_code", ...(agentsMd ? { append: agentsMd } : {}) },
        permissionMode: claudePermissionMode(session.options.permission),
        // Lets the person switch to 全部允许 mid-session; the mode itself stays what the session chose.
        allowDangerouslySkipPermissions: true,
        ...(model ? { model } : {}),
        ...(effort ? { effort: effort as never } : {}),
        includePartialMessages: true,
        // A subagent's thinking and text as well as its tool calls (2026-10-27): its child session reads as a
        // conversation, and its output counts come closer to the real ones.
        forwardSubagentText: true,
        promptSuggestions: readChatSettings(this.core.store).promptSuggestions,
        canUseTool: (toolName, toolInput, ctx) => this.parts.asks.askPerson(session.id, live, toolName, toolInput, ctx),
        hooks: STRIP_SUBAGENT_MODE,
        ...this.mcpOptions(session.id, plan, live),
        // MCP 设置 (2026-11-04): in the person's own config dir the CLI loads their servers itself (OAuth, plugins and
        // its approvals as in a terminal); those turned off are denied to this process only (managedSettings is the
        // SDK's policy tier: nothing is written, unlike toggleMcpServer, which writes ~/.claude.json), .mcp.json ones
        // turned on are approved for it. Elsewhere, or with 加载本机 off, only what Studio passes (strict).
        ...(plan.strict ? { strictMcpConfig: true } : {}),
        ...(plan.deny.length ? { managedSettings: { deniedMcpServers: plan.deny.map((serverName) => ({ serverName })) } } : {}),
        // Fast mode (2026-11-05): only when chosen (on or off); never chosen, the person's own setting applies.
        ...(plan.enableJson.length || session.options.fast !== undefined
          ? { settings: { ...(plan.enableJson.length ? { enabledMcpjsonServers: plan.enableJson } : {}), ...(session.options.fast !== undefined ? { fastMode: session.options.fast } : {}) } }
          : {}),
        // A session that already has a transcript continues it; a new one starts under the id Studio chose.
        ...(hasTranscript(ref, home) ? { resume: ref } : { sessionId: ref }),
        pathToClaudeCodeExecutable: exe,
        spawnClaudeCodeProcess: spawnClaudeProcess(
          (line) => this.core.log(`${session.id}: ${line}`),
          live.account
            ? {
                started: (pid, spawned) => this.core.log(`claude account: ${session.id} pid ${pid ?? "?"} started on ${live.account} · ${authEnvSummary(spawned)}`),
                exited: (pid, code, sig) => this.core.log(`claude account: ${session.id} pid ${pid ?? "?"} (on ${live.account}) exited${code !== null ? ` code ${code}` : ""}${sig ? ` ${sig}` : ""}`),
              }
            : undefined,
        ),
      },
    });
    if (live.account) this.checkProcessAccount(session.id, live);
    // With CLAUDE_CODE_SUBPROCESS_ENV_SCRUB the CLI starts in "default" whatever --permission-mode says (CLI 2.1.296,
    // checked in S12-B); switching once it runs works, so a session in another mode switches before its first message.
    const mode = claudePermissionMode(session.options.permission);
    const initialized = (async () => {
      // Real SDK queries expose initialize; older test doubles may only expose the commands or permission handshake.
      if (typeof live.q.initializationResult === "function") await live.q.initializationResult();
      else if (typeof live.q.supportedCommands === "function") await live.q.supportedCommands();
      else if (mode === "default") await live.q.setPermissionMode(mode);
      if (mode !== "default") await live.q.setPermissionMode(mode);
    })();
    this.core.live.set(session.id, live);
    live.done = this.consume(session.id, live);
    live.ready = withTimeout(Promise.race([initialized, live.done.then(() => { throw new Error("Claude process exited before initialization completed"); })]), 30_000).catch((err: unknown) => {
      live.readyError = err;
      this.core.log(`could not initialize Claude for ${session.id}: ${String(err)}`);
      throw err;
    });
    // A regular send is fire-and-forget; retain the rejection for a later handoff without an unhandled rejection.
    void live.ready.catch(() => undefined);
    return live;
  }

  private async consume(sessionId: Id, live: Live): Promise<void> {
    try {
      for await (const m of live.q) {
        try {
          this.onMessage(sessionId, live, m);
        } catch (err) {
          // One message Studio cannot handle stays a line in its conversation (and the log); the session goes on.
          this.core.log(`failed to handle a ${m.type} message for ${sessionId}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
          if (isCurrentLive(this.core, sessionId, live) && !live.handlerErrors.has(m.type) && this.core.store.getSession(sessionId)) {
            live.handlerErrors.add(m.type);
            this.core.appendItem(sessionId, { type: "notice", level: "warning", message: `Studio 处理 Claude 的一条消息（${m.type}）时出错，这条可能没显示出来：${firstLine(err)}。详情在 host.log。` });
          }
        }
      }
      this.finish(sessionId, live, null);
    } catch (err) {
      this.finish(sessionId, live, err);
    }
  }

  private onMessage(sessionId: Id, live: Live, m: SDKMessage): void {
    if (!isCurrentLive(this.core, sessionId, live) || live.finished) return;
    step(`Claude ${m.type}`, () => this.parts.messages.onMessage(sessionId, live, m));
  }

  /** The query ended: normally (closed), after an interrupt, or with an error. */
  finish(sessionId: Id, live: Live, err: unknown): void {
    if (live.finished) return;
    const current = isCurrentLive(this.core, sessionId, live);
    live.finished = true;
    if (!current) {
      this.clearIdle(live);
      if (this.core.live.get(sessionId) === live) this.core.live.delete(sessionId);
      for (const pending of [...live.approvals.values(), ...live.questions.values()]) pending.resolve({ behavior: "deny", message: "The session binding was replaced", interrupt: true });
      live.approvals.clear();
      live.questions.clear();
      live.undelivered.clear();
      live.atCli.clear();
      for (const settle of live.onAtCli.values()) settle();
      live.onAtCli.clear();
      live.end();
      return;
    }
    if (live.account) this.core.log(`claude account: ${sessionId} query on ${live.account} ended (${live.closedByHost ? "closed by Studio" : err ? `error: ${firstLine(err)}` : "by the CLI"})`);
    if (this.core.live.get(sessionId) === live) this.core.live.delete(sessionId);
    this.clearIdle(live);
    for (const id of live.streaming) this.core.updateItem(id, (it) => (it.type === "agent" ? { ...it, markdown: live.text.get(id) ?? it.markdown, streaming: false } : it));
    for (const t of live.thinking) this.core.updateItem(t.itemId, (it) => (it.type === "reasoning" ? { ...it, text: live.text.get(t.itemId) ?? it.text, streaming: false } : it));
    this.parts.turns.end(live, err && !live.interrupted ? "failed" : "interrupted");
    this.parts.asks.dropAll(live);
    for (const id of live.tools.values()) this.core.updateItem(id, (it) => (it.type === "tool" && it.status === "running" ? { ...it, status: "failed" } : it));
    // Background commands end with their Claude Code process.
    for (const id of live.bgItems.values()) this.parts.turns.settleBackground(id, "stopped");
    if (live.compaction) this.core.updateItem(live.compaction, (it) => (it.type === "compaction" && it.state === "running" ? { ...it, state: "failed" } : it));
    // Messages still waiting went with the process (2026-11-02: the 15 s close after 停止 lost them unseen): the person
    // sends them again (重新发送) — not by itself, a process that had to be closed may be stuck.
    for (const itemId of live.undelivered.values()) this.core.updateItem(itemId, (it) => (it.type === "user" && it.delivery === "waiting" ? withDelivery(it, "unsent") : it));
    live.undelivered.clear();
    live.atCli.clear();
    for (const settle of live.onAtCli.values()) settle();
    this.parts.subagents.endAll(live, !!err && !live.interrupted);
    if (!this.core.store.getSession(sessionId)) return;
    // Its CLI's timers went with the process: Studio's own takes over (see studioWakeDue).
    if (this.core.store.getSession(sessionId)?.wake) this.parts.wake.arm(sessionId);
    if (err && !live.interrupted) {
      this.core.appendItem(sessionId, { type: "error", message: `Claude 会话异常结束：${firstLine(err)}` }, { method: "query/error" });
      this.core.setStatus(sessionId, "error");
    } else if (live.running || live.interrupted) {
      const cut = live.closedByHost && !live.interrupted;
      if (cut) this.core.appendItem(sessionId, { type: "notice", level: "warning", message: "Host 关闭时这条会话的回复被中断了。发一条消息即可接着对话。" });
      // Cut off from outside (2026-10-28): red until a message carries it on; the person's 停止 leaves it idle.
      this.core.setStatus(sessionId, cut ? "interrupted" : "idle");
    }
  }

  close(sessionId: Id): Promise<void> {
    const live = this.core.live.get(sessionId);
    if (!live) return this.core.closing.get(sessionId) ?? Promise.resolve();
    this.core.live.delete(sessionId);
    this.clearIdle(live);
    live.closedByHost = true;
    live.end();
    live.q.close();
    const done = live.done.finally(() => {
      if (this.core.closing.get(sessionId) === done) this.core.closing.delete(sessionId);
    });
    this.core.closing.set(sessionId, done);
    return done;
  }

  scheduleIdle(sessionId: Id, live: Live): void {
    this.clearIdle(live);
    if (!isCurrentLive(this.core, sessionId, live)) return;
    // A change of the person's MCP servers waited for this turn: the next message starts a process that has it.
    if (live.mcpStale && this.canRestart(live) && !keepsProcess(this.core.store.getSession(sessionId)?.wake, this.core.now())) {
      void this.close(sessionId);
      return;
    }
    if (live.background.size || live.approvals.size || live.questions.size) return;
    live.idleTimer = setTimeout(() => {
      if (!isCurrentLive(this.core, sessionId, live) || live.running || live.background.size) return;
      // The agent's loop wakeup or the CLI's wait at a usage limit lives in this process, and so do its agents (one
      // resumed with SendMessage may run without a task of its own): kept, looked at again later.
      const agentRunning = [...live.subs.values()].some((id) => this.core.store.getSession(id)?.status === "running");
      if (agentRunning || keepsProcess(this.core.store.getSession(sessionId)?.wake, this.core.now())) return this.scheduleIdle(sessionId, live);
      void this.close(sessionId);
    }, this.options.idleCloseMs ?? 10 * 60_000);
    live.idleTimer.unref?.();
  }

  clearIdle(live: Live): void {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = null;
  }

  /**
   * The AMO MCP as an in-process SDK server bound to this session. Reads and writes to the session's own task are
   * allowed up front; everything else still goes through canUseTool.
   */
  private mcpOptions(sessionId: Id, plan: McpLaunch, live: Live) {
    const currentSession=this.core.store.getSession(sessionId),ready=governanceEnabled(this.core.store);
    if(currentSession&&(ready||currentSession.options.governanceReady!==undefined)&&currentSession.options.governanceReady!==ready)this.core.store.updateSession(sessionId,{options:{...currentSession.options,governanceReady:ready}});
    const tools = this.options.mcpTools?.(sessionId) ?? [];
    const others = Object.fromEntries(Object.entries(plan.explicit).map(([name, spec]) => [name, sdkServer(spec)]));
    if (!tools.length) {
      live.mcp = { plan, amo: null, dynamic: {} };
      return Object.keys(others).length ? { mcpServers: others as never } : {};
    }
    const server = createSdkMcpServer({
      name: AMO_MCP_NAME,
      version: "0.5.0",
      instructions: this.options.mcpInstructions?.(sessionId) ?? AMO_MCP_INSTRUCTIONS,
      tools: tools.map((t) => tool(t.name, t.description, t.inputSchema, async (args, extra) => {
        if (!isCurrentLive(this.core, sessionId, live) || live.finished) throw new Error("Stale Claude MCP binding");
        const signal = (extra as { signal?: unknown } | undefined)?.signal;
        return step(`tool ${t.name}`, () => t.run(args as Record<string, unknown>, signal instanceof AbortSignal ? signal : undefined));
      }, { annotations: { readOnlyHint: t.readOnly } })),
      // Claude Code 2.1.304 (SDK 0.3.304) defers MCP tools behind ToolSearch by default: the agent would have to look
      // AMO's few, always-used tools up before every first use. They stay in the prompt (2026-10-20).
      alwaysLoad: !governanceEnabled(this.core.store),
    });
    if(governanceEnabled(this.core.store)){
      const footprint=toolFootprint(tools,[],this.options.mcpInstructions?.(sessionId) ?? AMO_MCP_INSTRUCTIONS);
      recordPromptFootprint(this.core.store,sessionId,{...footprint,mode:"native-deferred",reductionPercent:null,note:"Claude 使用原生 ToolSearch。已记录实际注册定义和共享/角色说明的字节数；原生延迟加载后的首请求工具 tokens 不可见，不能按 HTTP 代理目录估算降幅。",sections:footprint.sections.map(s=>s.name==="AMO 当前工具定义"?{...s,name:"Claude 首请求工具输入（由 CLI 延迟加载）",bytes:0,chars:0,measurement:"unavailable"}:s)});
    }
    live.mcp = { plan, amo: server, dynamic: {} };
    return { mcpServers: { ...(others as Record<string, never>), [AMO_MCP_NAME]: server }, allowedTools: tools.filter((t) => t.autoApprove).map((t) => `mcp__${AMO_MCP_NAME}__${t.name}`) };
  }

  /** The session's MCP servers now. `native`: it runs in the person's own config dir (the default account's). */
  private mcpPlan(sessionId: Id, home: ClaudeHome): McpLaunch {
    const native = home.login === "local" && sameDir(home.dir, this.parts.localDir);
    return this.options.mcp?.launch(sessionId, native) ?? { explicit: {}, deny: [], enableJson: [], strict: home.login === "local" };
  }

  /**
   * MCP 设置: a change of Studio's servers reaches the running process at once (setMcpServers, amo passed along: it
   * replaces the whole dynamic set); one of the person's own (denied or approved names, strict) needs a new process —
   * closed now when idle, else when it gets idle (scheduleIdle); the next message resumes it.
   */
  async refreshMcp(sessionId: Id): Promise<McpApply> {
    const live = this.core.live.get(sessionId);
    if (!live?.mcp || !this.options.mcp) return "next-message";
    const next = this.mcpPlan(sessionId, this.core.homeOf(sessionId));
    const started = live.mcp.plan.explicit;
    // What only a new process takes: the person's own servers, or one given at the start going or changing.
    const startChanged = Object.entries(started).some(([name, spec]) => JSON.stringify(next.explicit[name]) !== JSON.stringify(spec));
    if (!sameProcessPart(live.mcp.plan, next) || startChanged) {
      live.mcpStale = true;
      if (this.canRestart(live)) {
        await this.close(sessionId);
        return "next-message";
      }
      return "after-turn";
    }
    const dynamic = Object.fromEntries(Object.entries(next.explicit).filter(([name]) => !(name in started)));
    if (JSON.stringify(sortedEntries(dynamic)) === JSON.stringify(sortedEntries(live.mcp.dynamic))) return "now";
    const all = Object.fromEntries(Object.entries(dynamic).map(([name, spec]) => [name, sdkServer(spec)])) as Record<string, never>;
    if (live.mcp.amo) all[AMO_MCP_NAME] = live.mcp.amo as never;
    const result = await live.q.setMcpServers(all);
    if (!isCurrentLive(this.core, sessionId, live)) return "next-message";
    live.mcp = { ...live.mcp, dynamic };
    const failed = Object.entries(result.errors ?? {});
    if (failed.length) this.core.appendItem(sessionId, { type: "notice", level: "warning", message: `MCP 没连上：${failed.map(([n, e]) => `${n}（${firstLine(e)}）`).join("；")}` });
    return "now";
  }

  async mcpStatus(sessionId: Id): Promise<Array<{ name: string; status: string; error?: string; source?: string }> | null> {
    const live = this.core.live.get(sessionId);
    if (!live || live.finished) return null;
    const list = await withTimeout(live.q.mcpServerStatus(), 5_000);
    return list
      .filter((x) => x.name !== AMO_MCP_NAME)
      .map((x) => {
        const source = x.source ?? x.scope;
        return { name: x.name, status: x.status, ...(x.error ? { error: x.error } : {}), ...(source ? { source } : {}) };
      });
  }

  /** Nothing of the process's own is under way: no turn, approval, question, background command or running agent. */
  private canRestart(live: Live): boolean {
    if (live.running || live.background.size || live.approvals.size || live.questions.size) return false;
    return ![...live.subs.values()].some((id) => this.core.store.getSession(id)?.status === "running");
  }

  private accountLabel(id: Id): string {
    const a = this.parts.accounts.describe(id);
    return a ? `${a.label}${a.email && a.email !== a.label ? ` <${a.email}>` : ""}` : "?";
  }

  /**
   * Claude 多账号的排查 (2026-11-12): what the process itself says it is signed in as (accountInfo answers from its own
   * login, no model call), against the account Studio started it on.
   */
  private checkProcessAccount(sessionId: Id, live: Live): void {
    const expected = live.account!;
    withTimeout(live.q.accountInfo(), 60_000)
      .then((info) => {
        const want = this.parts.accounts.describe(expected)?.email ?? null;
        const mismatch = !!want && !!info.email && want.toLowerCase() !== info.email.toLowerCase();
        this.core.log(
          `claude account: ${sessionId} process says ${info.email ?? "(no email)"} org=${info.organization ?? "-"} plan=${info.subscriptionType ?? "-"} tokenSource=${info.tokenSource ?? "-"} apiKeySource=${info.apiKeySource ?? "-"} provider=${info.apiProvider ?? "-"}${mismatch ? ` · WARNING: started on ${expected} (${want}), but signed in as someone else` : ""}`,
        );
      })
      .catch((err: unknown) => {
        if (this.core.live.get(sessionId) === live) this.core.log(`claude account: ${sessionId} could not ask its process for the account: ${firstLine(err)}`);
      });
  }

  /**
   * Every turn start, for the account log (2026-11-12): a turn in a process of an account no longer current, and — the
   * other side's lead: 归档时取消了「恢复后自动继续」，归档后它还在跑？ — a turn in an archived session. Studio never starts
   * one there (archive closes the process, its wake timer skips archived sessions), so it can only be the CLI going on
   * by itself in a process that did not go away: said so, and that process is closed.
   */
  traceTurnStart(sessionId: Id, live: Live, by: "cli" | "person"): void {
    const session = this.core.store.getSession(sessionId);
    const current = this.parts.accounts.currentId();
    if (session?.archivedAt) {
      this.core.log(`claude account: WARNING turn started (by ${by}) in archived session ${sessionId} (process on ${live.account ?? "-"}, current ${current}): closing its process`);
      setTimeout(() => {
        if (this.core.live.get(sessionId) === live) void this.close(sessionId);
      }, 0).unref?.();
      return;
    }
    if (!live.account) return;
    if (live.account !== current) this.core.log(`claude account: WARNING turn started (by ${by}) in ${sessionId} in a process on ${live.account}, but the current account is ${current}`);
    else this.core.log(`claude account: turn starts in ${sessionId} (by ${by}) on ${live.account}`);
  }

  /**
   * With several accounts: every 5 minutes, the Claude processes alive and the account each runs on, and each
   * account's quota (logged when it changed) — so a quota that moves while nothing of Studio runs on that account
   * shows up as such.
   */
  startAccountTick(): void {
    const tick = () => {
      try {
        if (this.parts.accounts.count() < 2 || readClaudeLogin(this.core.store) !== "local") return;
        const procs = [...this.core.live.entries()].map(([id, l]) => {
          const s = this.core.store.getSession(id);
          return `${id} on ${l.account ?? "-"} (${l.running ? "running" : "idle"}${s?.archivedAt ? ", ARCHIVED" : ""}${s?.wake ? `, wake ${s.wake.limit ? `limit autoContinue=${s.wake.limit.autoContinue}` : ""}${s.wake.loop ? " loop" : ""}` : ""})`;
        });
        const waking = this.core.store.listSessions().filter((s) => s.runtime === "claude" && s.wake && !this.core.live.has(s.id)).map((s) => `${s.id}${s.archivedAt ? " (archived)" : ""}`);
        this.core.log(`claude account: tick · current ${this.parts.accounts.currentId()} · processes: ${procs.length ? procs.join(", ") : "none"}${waking.length ? ` · wake set without a process: ${waking.join(", ")}` : ""}`);
        this.parts.refreshUsage();
      } catch (err) {
        this.core.log(`claude account: tick failed: ${firstLine(err)}`);
      }
    };
    this.accountTick = setInterval(tick, ACCOUNT_TICK_MS);
    this.accountTick.unref?.();
  }

  stopAccountTick(): void {
    if (this.accountTick) clearInterval(this.accountTick);
    this.accountTick = null;
  }
}

/** Two config dirs are the same folder (case and slashes aside, as on Windows). */
function sameDir(a: string, b: string): boolean {
  const norm = (p: string) => resolvePath(p).replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

function sortedEntries<T>(v: Record<string, T>): Array<[string, T]> {
  return Object.entries(v).sort(([a], [b]) => a.localeCompare(b));
}
