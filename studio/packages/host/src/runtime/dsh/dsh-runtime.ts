import { createHash } from "node:crypto";
import { join } from "node:path";
import { inTurn, type AccountUsage, type ApprovalDecision, type Attachment, type DshCheck, type FolderAccessStatus, type Id, type ProfileChoices, type Session, type SessionOptions, type UserDelivery, type Workspace, type McpApply, type McpServerSpec } from "@amo-studio/protocol";
import { newId } from "../../store/store.js";
import { MCP_SESSION_HEADER } from "../../mcp/identity.js";
import { DSH_DEFAULT_PERMISSION, DSH_PERMISSIONS, dshPermissionMode } from "../choices.js";
import type { CliRecord } from "../../core/purging.js";
import { BindingResumeUnavailableError, RuntimeBase, STOP_GRACE_MS, type PrepareBindingInput, type PrepareBindingResult, type SendMode, type SendOptions, type SessionRuntimeApi } from "../runtime.js";
import { withDelivery } from "../items.js";
import { AcpConnection, AcpError } from "./acp.js";
import { allTurnStats, dshLogText, dshTurnStats, forgetDshSession, type DshTurnStats } from "./session-log.js";
import { DSH_ALLOW, DSH_EFFORT_OPTION, DSH_IMAGE_MODELS, DSH_MODEL_OPTION, DSH_REJECT, type DshPermissionMode } from "./install.js";
import { blockText, DshTranscript, toolOutput, type AcpUpdate } from "./transcript.js";
import { DshSubagents } from "./subagents.js";
import { DshFolders } from "./folders.js";
import { grantFailurePath, windowsFolderAccess } from "./folder-access.js";
import { DshLaunch, channelModels, dshModelId, dshModelValue, failingMcpOf, fitMcp, noImagesMessage, pruneDshLogs, type ConfigOption } from "./launch.js";
import { mcpSkippedNotice, type McpSkipped } from "../mcp-launch.js";
import type { DshRuntimeOptions } from "./options.js";
import { imageBlocks, takeQueue, type ImageBlock, type Live, type Waiting } from "./live.js";

export type { DshProviderDef, DshRuntimeOptions } from "./options.js";

export { catalogPatchYaml, channelModels, dshModelId, dshModels, dshModelValue, failingMcpOf, fitMcp, modelPatchYaml, noImagesMessage, pruneDshLogs, rotateLog } from "./launch.js";

/** How often a running turn's speed is read again from DSH's log (on whatever update DSH sends next). */
const MEASURE_EVERY_MS = 15_000;

/** How far a turn in DSH's log may start from Studio's turn and still be taken for it (backfillStats). */
const BACKFILL_SLACK_MS = 5000;

/**
 * DSH tells over ACP neither when a turn it runs by itself starts nor when it ends (2026-11-03, 问题 #13): the quiet
 * after a reply that ends it (the user: 60 s; DSH sends a message only once its model call is written, so tens of
 * seconds between two updates are normal), and after anything else (a model call still thinking).
 */
const AUTO_QUIET_MS = 60_000;
const AUTO_STALL_MS = 10 * 60_000;
/** After 停止 on such a turn: it ends this long after DSH's last update. */
const AUTO_STOP_MS = 3000;

export class DshRuntime extends RuntimeBase implements SessionRuntimeApi {
  private readonly live = new Map<Id, Live>();
  /** Sessions whose process is being started or resumed. */
  private readonly starting = new Map<Id, Promise<Live>>();
  /** What each session was last told about MCP servers left out (said again only when it changes). */
  private readonly mcpTold = new Map<Id, string>();
  private closing = false;
  private readonly folders: DshFolders;
  private readonly launcher: DshLaunch;
  /** DSH's own subagents, from their logs (2026-11-06; ACP sends nothing of them). */
  private readonly subagents: DshSubagents;

  constructor(private readonly options: DshRuntimeOptions) {
    super(options.store, "dsh", options.now, options.profiles);
    this.subagents = new DshSubagents({ core: this.makeCore(), home: join(options.dir, "home"), turnRef: (id) => this.live.get(id)?.transcript.turnRef() ?? {} });
    const access = options.folderAccess !== undefined ? options.folderAccess : options.agent || process.platform !== "win32" ? null : windowsFolderAccess(join(options.dir, "acl-backup"));
    const core = this.makeCore();
    this.folders = new DshFolders(core, access, options.folderScanEveryMs, (id) => this.live.get(id)?.transcript.turnRef() ?? {});
    this.launcher = new DshLaunch(core, options, (method, params) => this.onRequest(method, params));
    // The last Host stopped mid-turn: the turn is over (its process went with the Host), and what waited for it was
    // never read (没送到).
    for (const s of this.store.listSessions()) {
      if (s.runtime !== "dsh" || !inTurn(s.status)) continue;
      this.settleLeftovers(s.id, { approvals: true });
      this.setStatus(s.id, "interrupted");
    }
  }

  // ---- operations -------------------------------------------------------------------------------------------------

  async startSession(input: Parameters<import("../runtime.js").SessionRuntimeApi["startSession"]>[0]): Promise<Session> {
    const profile = this.launcher.profile(input.profileId);
    // A channel's own model when none was picked (DSH's catalog id, `deepseek-official/<model>`).
    const options = { ...(profile.model && !input.options?.model ? { model: profile.model } : {}), ...(input.options ?? {}) };
    const permission = dshPermissionMode(options.permission);
    const conn = this.launcher.spawn(input.workspace.path, profile, permission, `new-${Date.now()}`, options.model);
    const token = this.options.identities?.issue({ runtime: "dsh", permission: options.permission });
    const extra = this.extraMcp({ workspaceId: input.workspace.id, ...(options.mcp ? { mcp: options.mcp } : {}) });
    let session: Session;
    let image = false;
    let skipped: McpSkipped[] = [];
    try {
      const init = await this.launcher.initialize(conn);
      image = init.image;
      const fit = fitMcp(extra.specs, init.mcp);
      skipped = fit.skipped;
      const created = await withoutFailingMcp(fit, skipped, (list) => conn.request<{ sessionId: string; configOptions?: ConfigOption[] }>("session/new", { cwd: input.workspace.path, mcpServers: [...this.mcpServers(token), ...list] }));
      this.launcher.remember(created.configOptions, profile);
      session = this.createSession({
        taskId: input.taskId,
        topicId: input.topicId,
      ...(input.squadId ? { squadId: input.squadId } : {}),
        parentId: null,
        kind: "main",
        profileId: profile.id,
        workspaceId: input.workspace.id,
        title: input.title ?? "",
        runtimeRef: created.sessionId,
        options,
      });
    } catch (err) {
      this.options.identities?.discard(token);
      conn.kill();
      throw this.launcher.explain(err);
    }
    if (token) this.options.identities!.bind(token, session.id);
    const live = this.adopt(session, conn, {}, permission, image, options.model);
    live.mcpKey = extra.key;
    this.tellSkippedMcp(session.id, skipped);
    await this.applyOptions(session.id, live);
    if (input.text) await this.sendMessage(session.id, input.text, [], input.by ? { by: input.by } : {});
    return this.store.getSession(session.id)!;
  }

  namespaceFingerprint(profileId: Id): string {
    const profile = this.launcher.profile(profileId);
    const endpoint = profile.provider ? this.options.providers?.[profile.provider]?.baseUrl ?? profile.provider : "deepseek";
    const namespace = createHash("sha256").update(JSON.stringify({ home: join(this.options.dir, "home"), credentialId: profile.credentialId ?? "desktop", endpoint })).digest("hex").slice(0, 24);
    return `dsh:${profile.id}:${namespace}`;
  }

  async prepareBinding(input: PrepareBindingInput): Promise<PrepareBindingResult> {
    const profile = this.launcher.profile(input.profileId);
    const fingerprint = this.namespaceFingerprint(input.profileId);
    const resumeRef = input.expectedNamespaceFingerprint !== undefined && input.expectedNamespaceFingerprint !== fingerprint ? undefined : input.resumeRef;
    const permission = dshPermissionMode(input.options.permission);
    const conn = this.launcher.spawn(input.workspace.path, profile, permission, `binding-${input.bindingId}`, input.options.model);
    try {
      const init = await this.launcher.initialize(conn);
      const extra = this.extraMcp({ workspaceId: input.workspace.id, ...(input.options.mcp ? { mcp: input.options.mcp } : {}) });
      const fit = fitMcp(extra.specs, init.mcp);
      // The staged process must not acquire an identity before the orchestrator rotates the session token.
      const params = { cwd: input.workspace.path, mcpServers: fit.list };
      let runtimeRef: string;
      let resumed = false;
      if (resumeRef) {
        try {
          await conn.request("session/resume", { ...params, sessionId: resumeRef });
          runtimeRef = resumeRef;
          resumed = true;
        } catch (error) {
          if (!isDshResumeUnavailable(error)) throw error;
          throw new BindingResumeUnavailableError(String((error as Error).message ?? error));
        }
      } else {
        const created = await conn.request<{ sessionId: string }>("session/new", params);
        runtimeRef = created.sessionId;
      }
      return { runtimeRef, namespaceFingerprint: fingerprint, resumed };
    } finally {
      await conn.close().catch(() => conn.kill());
    }
  }

  async detachSession(sessionId: Id): Promise<void> {
    this.mcpTold.delete(sessionId);
    this.starting.delete(sessionId);
    const live = this.live.get(sessionId);
    if (!live) return;
    this.live.delete(sessionId);
    this.settleTurnEndedWaiters(live);
    if (live.idleTimer) clearTimeout(live.idleTimer);
    if (live.auto?.timer) clearTimeout(live.auto.timer);
    live.queue.length = 0;
    for (const wait of live.waiting.values()) wait.answer({ outcome: { outcome: "cancelled" } });
    live.waiting.clear();
    this.subagents.forgetTree(sessionId);
    if (live.conn.alive) {
      await live.conn.request("session/close", { sessionId: live.acpId }, 15_000).catch(() => undefined);
      await live.conn.close();
    }
  }

  async sendMessage(sessionId: Id, text: string, images: readonly Attachment[] = [], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    const session = this.writable(sessionId);
    if (options.guard && !this.isCurrentGeneration(sessionId, options.guard.generation, options.guard.bindingId)) throw Object.assign(new Error("这个会话已交接，旧代次的消息没有发送"), { code: "conflict" });
    // Read the images first: a missing file fails the send before anything is shown or queued.
    let blocks: ImageBlock[];
    try { blocks = imageBlocks(images); } catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { handoffNotSubmitted: true }); }
    if (!session.title) this.updateSession(sessionId, { title: (text || "图片").slice(0, 60) });
    const shown = images.map((a) => ({ id: a.id, path: a.path }));
    const prompt = [options.handoffContext, text].filter(Boolean).join("\n\n");
    return this.deliver(session, blocks, prompt, options, (mode, live, delivery) => {
      const existing = options.userItemId ? this.store.getItem(options.userItemId) : undefined;
      if (existing?.type === "user" && existing.sessionId === sessionId) {
        this.updateItem(existing.id, (it) => it.type === "user" ? withDelivery(it, delivery) : it);
        return existing.id;
      }
      const item = { type: "user" as const, text, ...(options.by ? { by: options.by } : {}), ...(shown.length ? { images: shown } : {}), ...(delivery ? { delivery } : {}) };
      // Queued: shown in the running turn (as Claude's queued messages are), so that turn still reads as running.
      return this.appendItem(sessionId, item, mode === "queue" ? { method: "user/queued", ...live.transcript.turnRef() } : { method: "user" }).id;
    });
  }

  /**
   * One message into the session's process: a turn starts, or it waits for the running one to end (`waiting`). `item`
   * makes its row (or brings one back, for 重新发送 and Studio's inbox) and returns its id. `now` (立即发送 from the
   * composer, or B's): the running turn gives way to it (sendNow).
   */
  private async deliver(session: Session, blocks: ImageBlock[], text: string, options: SendOptions, item: (mode: SendMode, live: Live, delivery: UserDelivery | undefined) => Id): Promise<{ mode: SendMode }> {
    const sessionId = session.id;
    let live: Live;
    try {
      live = await this.ensureLive(session);
      if (blocks.length) live = await this.takesImages(session, live);
    } catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { handoffNotSubmitted: true }); }
    if (live.inflight && (options.awaitHandoffAck || options.handoffContext)) {
      await new Promise<void>((resolve) => { (live.turnEndedWaiters ??= []).push(resolve); });
      if (this.closing || this.live.get(sessionId) !== live || !this.isCurrentGeneration(sessionId, live.generation, live.bindingId)) throw Object.assign(new Error("Stale DSH binding before handoff submission"), { handoffNotSubmitted: true });
      return this.deliver(session, blocks, text, options, item);
    }
    if (live.inflight) {
      const itemId = item("queue", live, "waiting");
      live.queue.push({ itemId, text, images: blocks });
      if (options.now === true) await this.sendNow(sessionId, itemId);
      return { mode: "queue" };
    }
    // DSH going on by itself: that turn ends here; DSH takes the message in when its step is done.
    if (live.auto) this.endAuto(sessionId, live, "end_turn", true);
    const itemId = item("start", live, undefined);
    try { await this.prompt(sessionId, live, text, blocks, [], Boolean(options.awaitHandoffAck || options.handoffContext)); }
    catch (error) {
      if (error && typeof error === "object" && "handoffNotSubmitted" in error) this.updateItem(itemId, (it) => it.type === "user" ? withDelivery(it, "unsent") : it);
      throw error;
    }
    return { mode: "start" };
  }

  /**
   * 立即发送 on a waiting message (2026-11-04; ACP cannot steer a running turn): the turn is cancelled — DSH's own
   * cancel, as 停止 does, approvals waiting are cancelled with it — and the waiting messages go at once as the next turn.
   */
  async sendNow(sessionId: Id, itemId: Id): Promise<void> {
    this.writable(sessionId);
    const live = this.live.get(sessionId);
    if (!live?.inflight || !live.queue.some((q) => q.itemId === itemId)) return;
    for (const w of live.waiting.values()) this.settleWaiting(sessionId, live, w, "cancelled");
    live.conn.notify("session/cancel", { sessionId: live.acpId });
  }

  /** 重新发送 a message DSH never read (没送到), or one of Studio's inbox: the same row goes again, with its `images`. */
  async resend(sessionId: Id, itemId: Id, images: readonly Attachment[] = [], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    const session = this.writable(sessionId);
    const it = this.store.getItem(itemId);
    if (it?.type !== "user" || it.sessionId !== sessionId) throw Object.assign(new Error(`message ${itemId} not found`), { code: "not_found" });
    if (it.delivery !== "unsent" && it.delivery !== "held") return { mode: this.live.get(sessionId)?.inflight ? "queue" : "start" };
    const text = options.handoffContext ? `${options.handoffContext}\n\n${it.text}` : it.text;
    let blocks: ImageBlock[];
    try { blocks = imageBlocks(images); } catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { handoffNotSubmitted: true }); }
    return this.deliver(session, blocks, text, options, (_mode, _live, delivery) => {
      this.updateItem(itemId, (x) => (x.type === "user" ? withDelivery(x, delivery) : x));
      return itemId;
    });
  }

  /**
   * A message with pictures: DSH tells at initialize whether its ACP agent takes images, for the model the agent
   * starts on. When the session switched models since its process started, the process starts again on the new one
   * (between turns); a model that takes none is refused with its name.
   */
  private async takesImages(session: Session, live: Live): Promise<Live> {
    const model = session.options.model;
    const profile = this.launcher.profile(session.profileId);
    // The channel's 能看图 changed since the process started (2026-11-11): its catalog says so only from the next start.
    const stale = (model ?? "") !== (live.model ?? "") || this.launcher.imageKey(profile) !== live.imageKey;
    if (stale && !live.inflight && !live.auto) {
      await this.release(session.id);
      live = await this.ensureLive(this.requireSession(session.id));
    }
    if (live.images) return live;
    const own = this.launcher.ownModels(profile);
    const images = this.launcher.ownImages(profile);
    const takes = (id: string) => (own ? images.has(id.slice(id.indexOf("/") + 1)) : DSH_IMAGE_MODELS.has(id.slice(id.indexOf("/") + 1)));
    throw Object.assign(new Error(noImagesMessage(profile, this.launcher.pickable(profile), model, (model ?? "") !== (live.model ?? ""), takes)), { code: "bad_request" });
  }

  async choices(profileId: Id): Promise<ProfileChoices> {
    const profile = this.launcher.profile(profileId);
    let config = this.launcher.cachedOptions(profile);
    if (!config) {
      // Asked on this profile's own sign-in (a third-party channel's key, or the built-in one's account or key).
      await this.launcher.probe(profile).catch(() => undefined);
      config = this.launcher.cachedOptions(profile);
    }
    const base = { profileId, permissions: DSH_PERMISSIONS, defaultPermission: DSH_DEFAULT_PERMISSION };
    // A channel with its own model names: those (the efforts are DSH's).
    const own = this.launcher.ownModels(profile);
    if (own) return { ...base, models: channelModels(own, profile.model, config), source: "builtin" };
    return { ...base, models: config ? this.launcher.modelsOf(profile, config) : [], source: config ? "cli" : "builtin" };
  }

  /**
   * Model and effort go to DSH before the next turn. A new permission restarts the session's process (at once when it
   * is idle, else once the running turn ends), which is all an older DSH needed. DSH 0.2 writes the permission a session
   * starts with into the session itself and keeps it across restarts (2026-10-22: a session switched to 完全访问 went on
   * asking after a stop and 继续), so: 完全访问 is Studio saying yes to whatever DSH asks, the requests already waiting
   * included, from the moment it is chosen (as in DSH's own CLI); a stricter permission cannot reach a session that
   * has started, and the session says so.
   */
  async setOptions(sessionId: Id, options: SessionOptions): Promise<Session> {
    const before = this.requireSession(sessionId);
    const updated = this.updateSession(sessionId, { options });
    const from = dshPermissionMode(before.options.permission);
    const to = dshPermissionMode(options.permission);
    const live = this.live.get(sessionId);
    if (from !== to && before.runtimeRef) {
      const message =
        to === "danger-full-access"
          ? "已切到完全访问：DSH 再要权限时 Studio 直接同意（正在等的也一并同意）"
          : "DSH 把会话开始时的权限记在会话里，已经开始的会话收紧权限不会生效（放宽到完全访问可以）；要更严的权限，请新开一个会话";
      this.appendItem(sessionId, { type: "notice", level: "info", message }, { method: "dsh/permission", ...(live?.inflight ? live.transcript.turnRef() : {}) });
    }
    if (!live) return updated;
    if (to === "danger-full-access") for (const w of [...live.waiting.values()]) this.settleWaiting(sessionId, live, w, "allow");
    // Not while DSH goes on by itself either: a restart would cut it off (it restarts when that turn ends).
    if (!live.inflight && !live.auto) {
      if (live.permission !== to) await this.release(sessionId);
      else await this.applyOptions(sessionId, live).catch((err: unknown) => this.emit("log", `dsh set options failed for ${sessionId}: ${String(err)}`));
    }
    return updated;
  }

  async usage(): Promise<AccountUsage | null> {
    return null;
  }

  /** ACP has no titles: only Studio's changes. */
  async rename(sessionId: Id, title: string): Promise<Session> {
    this.requireSession(sessionId);
    return this.updateSession(sessionId, { title });
  }

  async interrupt(sessionId: Id): Promise<void> {
    const live = this.live.get(sessionId);
    // A turn DSH runs by itself: session/cancel without a prompt stops DSH's own work (its ACP cancel()). The turn
    // ends shortly after DSH's last update, so what it still sends while stopping stays in it.
    if (live?.auto && !live.inflight) {
      for (const w of live.waiting.values()) this.settleWaiting(sessionId, live, w, "cancelled");
      live.conn.notify("session/cancel", { sessionId: live.acpId });
      live.auto.stopping = true;
      this.armAutoEnd(sessionId, live);
      return;
    }
    if (!live?.inflight) return;
    // What waits for the turn goes on after it, as with Claude and Codex (the user, 2026-11-02: 停止 sends what waits).
    for (const w of live.waiting.values()) this.settleWaiting(sessionId, live, w, "cancelled");
    live.conn.notify("session/cancel", { sessionId: live.acpId });
    // 停止's fallback (2026-11-04): a DSH stuck in a command or a model call that does not end the prompt has its
    // process closed; what waited for the turn becomes 没送到 (a process that had to be killed may be stuck again).
    const grace = this.options.stopGraceMs ?? STOP_GRACE_MS;
    // Only the prompt that was stopped (2026-11-09: with Claude, a message sent right after a quick 停止 had its new turn
    // cut 15 s after 停止; DSH's process lives on between prompts the same way).
    const turnId = live.transcript.turnRef().turnId;
    this.armStopGrace(sessionId, grace, () => this.live.get(sessionId) === live && live.inflight && live.transcript.turnRef().turnId === turnId, () => {
      live.killedOnStop = true;
      this.appendItem(sessionId, { type: "notice", level: "warning", message: `点了停止 ${Math.round(grace / 1000)} 秒后 DSH 还没停下（它可能卡在某个命令上），Studio 关掉了它的进程。发一条消息即可接着对话。` }, { method: "dsh/stop", ...live.transcript.turnRef() });
      live.conn.kill();
    }, "closing its process");
  }

  async fork(): Promise<Session> {
    throw Object.assign(new Error("DSH 会话不能分支（DSH 的 ACP 不支持 fork）"), { code: "bad_request" });
  }

  async archive(sessionId: Id): Promise<Session[]> {
    const changed = this.archiveTree(sessionId);
    await this.putAway(changed);
    return changed;
  }

  async putAway(sessions: readonly Session[]): Promise<void> {
    for (const s of sessions) await this.release(s.id);
  }

  async unarchive(sessionId: Id): Promise<Session[]> {
    return this.unarchiveTree(sessionId);
  }

  async takeBack(): Promise<void> {}

  /** DSH has no way to delete a session: its log's folder, and what it keeps read of it, in Studio's own DSH home. */
  async forget({ ref }: CliRecord): Promise<void> {
    forgetDshSession(join(this.options.dir, "home"), ref);
  }

  async respondApproval(sessionId: Id, approvalId: string, decision: ApprovalDecision): Promise<void> {
    const live = this.live.get(sessionId);
    const w = live?.waiting.get(approvalId);
    if (!live || !w) throw new Error(`approval ${approvalId} is not pending`);
    this.settleWaiting(sessionId, live, w, decision === "accept" ? "allow" : "reject");
  }

  async answerQuestion(): Promise<void> {
    throw new Error("DSH sessions ask no questions through Studio");
  }

  async attachInfo(): Promise<{ url: string; token: string; threadId: string }> {
    throw Object.assign(new Error("DSH 会话不能在终端打开"), { code: "bad_request" });
  }

  setWriter(sessionId: Id, writer: Session["writer"]): Session {
    return this.updateSession(sessionId, { writer });
  }

  check(): Promise<DshCheck> { return this.launcher.check(); }

  /** Host shutdown: every DSH process ends (its sessions resume on the next message). */
  async closeAll(): Promise<void> {
    this.closing = true;
    await Promise.all([...this.live.keys()].map((id) => this.release(id)));
    this.subagents.close();
  }

  /** A DSH subagent's session is shown from DSH's log: its parent talks to it (DSH's send_message). */
  protected override writable(id: Id): Session {
    const s = super.writable(id);
    if (s.kind === "sub") throw Object.assign(new Error("DSH 的子 agent 不能单独接收消息，请在父会话里继续"), { code: "read_only" });
    return s;
  }

  /** The session's process, started and resumed when there is none. */
  private ensureLive(session: Session): Promise<Live> {
    const existing = this.live.get(session.id);
    if (existing?.conn.alive) return Promise.resolve(existing);
    const pending = this.starting.get(session.id);
    if (pending) return pending;
    const p = (async () => {
      if (!session.runtimeRef) throw new Error(`session ${session.id} has no DSH session`);
      const workspace = this.store.getWorkspace(session.workspaceId);
      if (!workspace) throw new Error(`workspace ${session.workspaceId} not found`);
      const permission = dshPermissionMode(session.options.permission);
      const conn = this.launcher.spawn(workspace.path, this.launcher.profile(session.profileId), permission, session.id, session.options.model);
      let image = false;
      const extra = this.extraMcp(session.id);
      let skipped: McpSkipped[] = [];
      try {
        const init = await this.launcher.initialize(conn);
        image = init.image;
        const fit = fitMcp(extra.specs, init.mcp);
        skipped = fit.skipped;
        const token = this.options.identities?.tokenFor(session.id);
        const resumed = await withoutFailingMcp(fit, skipped, (list) => conn.request<{ configOptions?: ConfigOption[] }>("session/resume", { sessionId: session.runtimeRef, cwd: workspace.path, mcpServers: [...this.mcpServers(token), ...list] }));
        this.launcher.remember(resumed.configOptions, this.launcher.profile(session.profileId));
      } catch (err) {
        conn.kill();
        throw this.launcher.explain(err);
      }
      if (!this.isCurrentGeneration(session.id, session.generation, session.activeBindingId)) {
        conn.kill();
        return Promise.reject(new Error("Stale DSH binding"));
      }
      const live = this.adopt(session, conn, {}, permission, image, session.options.model);
      live.mcpKey = extra.key;
      this.tellSkippedMcp(session.id, skipped);
      await this.applyOptions(session.id, live);
      return live;
    })().finally(() => this.starting.delete(session.id));
    this.starting.set(session.id, p);
    return p;
  }

  private adopt(session: Session, conn: AcpConnection, applied: Live["applied"], permission: DshPermissionMode, images: boolean, model: string | undefined): Live {
    const profile = this.launcher.profile(session.profileId);
    const config = this.launcher.cachedOptions(profile);
    const defaultModel = config?.find((option) => option.id === DSH_MODEL_OPTION)?.currentValue;
    const defaultEffort = config?.find((option) => option.id === DSH_EFFORT_OPTION)?.currentValue;
    const active: { live?: Live } = {};
    const live: Live = { conn, acpId: session.runtimeRef!, permission, applied: { ...applied, model: applied.model ?? (defaultModel ? dshModelId(defaultModel) : undefined), effort: applied.effort ?? defaultEffort }, inflight: false, queue: [], images, imageKey: this.launcher.imageKey(profile), model, generation: session.generation, bindingId: session.activeBindingId, transcript: new DshTranscript(this.makeCore(), session.id, this.store.getWorkspace(session.workspaceId)?.path, () => { const current = this.store.getSession(session.id); return { bindingId: current?.activeBindingId, profileId: current?.profileId, runtime: "dsh", model: active.live?.applied.model, effort: active.live?.applied.effort }; }, this.subagents), waiting: new Map(), idleTimer: null, measuredAt: 0, auto: null, mcpKey: "" };
    active.live = live;
    this.live.set(session.id, live);
    conn.on("notification", (method, params) => {
      // ACP can deliver buffered updates after release removes this process from the session.
      if (method !== "session/update" || this.live.get(session.id) !== live || !this.isCurrentGeneration(session.id, live.generation, live.bindingId)) return;
      const p = params as { sessionId?: string; update?: AcpUpdate };
      if (p.sessionId !== live.acpId || !p.update) return;
      if (!live.inflight) this.autonomous(session.id, live, p.update);
      live.transcript.update(p.update);
      if (live.handoffAck) { clearTimeout(live.handoffAck.timer); live.handoffAck.resolve(); live.handoffAck = undefined; }
      if (live.auto) this.armAutoEnd(session.id, live);
      // DSH could not set its sandbox up on the folder: the fix is offered.
      if (p.update.sessionUpdate === "tool_call_update" && p.update.status === "failed") {
        const failed = grantFailurePath(`${toolOutput(p.update.content)}\n${typeof p.update.rawOutput === "string" ? p.update.rawOutput : JSON.stringify(p.update.rawOutput ?? "")}`);
        if (failed) this.folders.offerFolderFix(session.id, failed);
      }
      // Now and then while a turn runs, its speed so far. 2026-10-27: on any update, not only usage_update — DSH sends
      // that about once a turn, at its start (the log still empty), so a long turn showed no speed until it ended.
      if ((live.inflight || live.auto) && Date.now() - live.measuredAt >= MEASURE_EVERY_MS) this.measure(live, live.transcript.turnItemId());
    });
    conn.on("exit", (code) => {
      if (this.live.get(session.id) !== live || !this.isCurrentGeneration(session.id, live.generation, live.bindingId)) return;
      if (!this.closing && live.inflight) void this.endTurn(session.id, live, live.killedOnStop ? "cancelled" : "error", live.killedOnStop ? undefined : `DSH process exited (${code})`);
      this.live.delete(session.id);
      // Its subagents ran in this process: what they last wrote is read, those still running stopped with it.
      this.subagents.stopTree(session.id);
      if (live.idleTimer) clearTimeout(live.idleTimer);
      if (!this.closing && live.inflight) this.emit("log", `DSH process of ${session.id} exited mid-turn (${code})`);
      // A turn DSH ran by itself is cut off with its process (a Host shutdown leaves it to the next start).
      if (!this.closing && live.auto) this.endAuto(session.id, live, "cancelled");
    });
    this.armIdle(session.id, live);
    // Before its first command: the folder's permissions let DSH set its write sandbox up.
    if (permission === "workspace-write") void this.folders.checkFolder(session.id);
    return live;
  }

  fixFolderAccess(sessionId: Id): Promise<void> { return this.folders.fixFolderAccess(sessionId); }

  get foldersAvailable(): boolean { return this.folders.foldersAvailable; }

  folderStatus(path: string): Promise<Omit<FolderAccessStatus, "workspaceId" | "name" | "path">> { return this.folders.folderStatus(path); }

  setupFolder(path: string): void { this.folders.setupFolder(path); }

  revertFolder(path: string): void { this.folders.revertFolder(path); }

  scanFolder(path: string): void { this.folders.scanFolder(path); }

  /** Ends the session's process (when it is idle or archived, or for a new permission). */
  private async release(sessionId: Id): Promise<void> {
    const live = this.live.get(sessionId);
    if (!live) return;
    this.live.delete(sessionId);
    this.settleTurnEndedWaiters(live);
    if (live.idleTimer) clearTimeout(live.idleTimer);
    for (const w of live.waiting.values()) this.settleWaiting(sessionId, live, w, "cancelled");
    // Archived or the Host closing mid-turn: what waited for the turn goes with the process.
    this.unsent(live);
    if (live.conn.alive) {
      await live.conn.request("session/close", { sessionId: live.acpId }, 15_000).catch(() => undefined);
      await live.conn.close();
    }
  }

  private armIdle(sessionId: Id, live: Live): void {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = null;
    if (live.inflight || live.auto) return;
    live.idleTimer = setTimeout(() => {
      if (!live.inflight && !live.auto && this.live.get(sessionId) === live) void this.release(sessionId);
    }, this.options.idleMs ?? 20 * 60_000);
    live.idleTimer.unref();
  }

  // ---- turns ------------------------------------------------------------------------------------------------------

  private async prompt(sessionId: Id, live: Live, text: string, images: readonly ImageBlock[] = [], sent: readonly Id[] = [], awaitAck = false): Promise<void> {
    if (this.live.get(sessionId) !== live || !this.isCurrentGeneration(sessionId, live.generation, live.bindingId)) {
      if (awaitAck) throw Object.assign(new Error("Stale DSH binding before prompt submission"), { handoffNotSubmitted: true });
      return;
    }
    live.inflight = true;
    live.killedOnStop = false;
    // Queued messages going now: on their way to the model.
    for (const id of sent) this.updateItem(id, (it) => (it.type === "user" ? withDelivery(it, undefined) : it));
    if (live.idleTimer) clearTimeout(live.idleTimer);
    try { await this.applyOptions(sessionId, live); } catch (err) {
      live.inflight = false;
      if (awaitAck) {
        this.settleTurnEndedWaiters(live);
        this.armIdle(sessionId, live);
        throw Object.assign(this.launcher.explain(err), { handoffNotSubmitted: true });
      }
      this.emit("log", `dsh set options failed for ${sessionId}: ${String(err)}`);
      live.inflight = true;
    }
    if (this.live.get(sessionId) !== live || !this.isCurrentGeneration(sessionId, live.generation, live.bindingId)) {
      if (awaitAck) throw Object.assign(new Error("Stale DSH binding before prompt submission"), { handoffNotSubmitted: true });
      return;
    }
    live.transcript.openTurn();
    this.setStatus(sessionId, "running");
    let resolveAck!: () => void; let rejectAck!: (error: unknown) => void;
    const ack = awaitAck ? new Promise<void>((resolve, reject) => { resolveAck = resolve; rejectAck = reject; }) : undefined;
    if (ack) {
      const timer = setTimeout(() => rejectAck(new Error("DSH did not acknowledge the handoff prompt within 30 seconds")), 30_000);
      timer.unref?.();
      live.handoffAck = { resolve: resolveAck, reject: rejectAck, timer };
    }
    let request: Promise<{ stopReason?: string }>;
    try { request = live.conn.request<{ stopReason?: string }>("session/prompt", { sessionId: live.acpId, prompt: [...(text ? [{ type: "text", text }] : []), ...images] }, 0); }
    catch (error) {
      if (live.handoffAck) { clearTimeout(live.handoffAck.timer); live.handoffAck.reject(error); live.handoffAck = undefined; }
      if (awaitAck) throw Object.assign(error instanceof Error ? error : new Error(String(error)), { handoffNotSubmitted: true });
      throw error;
    }
    request.then((r) => { if (live.handoffAck) { clearTimeout(live.handoffAck.timer); live.handoffAck.resolve(); live.handoffAck = undefined; } return this.endTurn(sessionId, live, r.stopReason ?? "end_turn"); }, (err: unknown) => { const detail = this.launcher.explain(err); if (live.handoffAck) { clearTimeout(live.handoffAck.timer); live.handoffAck.reject(detail); live.handoffAck = undefined; } return this.endTurn(sessionId, live, "error", detail.message); }).catch((err: unknown) => this.emit("log", `dsh turn end failed for ${sessionId}: ${String(err)}`));
    if (ack) await ack;
  }

  private settleTurnEndedWaiters(live: Live): void {
    for (const resolve of live.turnEndedWaiters?.splice(0) ?? []) resolve();
  }

  private async endTurn(sessionId: Id, live: Live, stopReason: string, error?: string): Promise<void> {
    if (this.live.get(sessionId) !== live || !this.isCurrentGeneration(sessionId, live.generation, live.bindingId) || !live.inflight) return;
    // The Host is closing: the turn is cut off, not failed — the next start settles it (and its waiting messages were
    // marked 没送到 by release).
    if (this.closing) { this.settleTurnEndedWaiters(live); return; }
    // Closed after 停止 went unanswered (interrupt): a stopped turn, not an error.
    if (error && live.killedOnStop) {
      stopReason = "cancelled";
      error = undefined;
    }
    for (const w of live.waiting.values()) this.settleWaiting(sessionId, live, w, "cancelled");
    const turnItem = live.transcript.turnItemId();
    live.transcript.closeTurn(stopReason, error);
    // The turn's tokens and speed, from DSH's log; read again shortly in case its last lines were still being written.
    this.measure(live, turnItem);
    setTimeout(() => this.measure(live, turnItem), 2000).unref?.();
    live.inflight = false;
    this.settleTurnEndedWaiters(live);
    this.folders.autoScan(sessionId, live.permission);
    if (error) {
      // 2026-11-04: they were dropped unseen; now 没送到, sent again by the person (重新发送).
      this.unsent(live);
      this.appendItem(sessionId, { type: "error", message: error }, { method: "session/prompt" });
      this.setStatus(sessionId, "error");
      this.armIdle(sessionId, live);
      return;
    }
    // A permission changed during the turn: its process ends now; the next message (or the queue) resumes it anew.
    const session = this.store.getSession(sessionId);
    // So did its MCP servers (MCP 设置): DSH takes them only at session/new or resume.
    if (session && (live.permission !== dshPermissionMode(session.options.permission) || this.mcpChanged(sessionId, live)) && this.live.get(sessionId) === live) {
      const queued = live.queue.splice(0);
      await this.release(sessionId);
      if (!queued.length) return this.setStatus(sessionId, "idle");
      try {
        const fresh = await this.ensureLive(session);
        fresh.queue.push(...queued);
        const next = takeQueue(fresh)!;
        await this.prompt(sessionId, fresh, next.text, next.images, next.items);
      } catch (err) {
        // The new process did not come up: the messages are 没送到 and the session says why.
        for (const q of queued) this.updateItem(q.itemId, (it) => (it.type === "user" && it.delivery === "waiting" ? withDelivery(it, "unsent") : it));
        this.appendItem(sessionId, { type: "error", message: this.launcher.explain(err).message }, { method: "session/resume" });
        this.setStatus(sessionId, "error");
      }
      return;
    }
    if (live.queue.length && live.conn.alive && this.live.get(sessionId) === live) {
      const next = takeQueue(live)!;
      await this.prompt(sessionId, live, next.text, next.images, next.items);
      return;
    }
    // The process went (or was replaced) with messages still waiting: never read.
    this.unsent(live);
    this.setStatus(sessionId, "idle");
    this.armIdle(sessionId, live);
  }

  /** Messages waiting for the turn that this process will never send: 没送到 (重新发送 sends them again). */
  private unsent(live: Live): void {
    for (const q of live.queue.splice(0)) this.updateItem(q.itemId, (it) => (it.type === "user" && it.delivery === "waiting" ? withDelivery(it, "unsent") : it));
  }

  /**
   * DSH works with no prompt of Studio's running (2026-11-03, 问题 #13): a goal's next round starts by itself once the
   * turn before has ended. Before, those rows had no turn: the turn before kept them, its answer folded away with the
   * work after it, the session read as idle (no 停止, nothing in Focus) and its process was closed after the idle time
   * mid-goal. Now each such round is a turn: one opens on DSH's first update with none running; a reply followed
   * straight by a new model call (no tool between; a DSH turn ends on a message without tool calls) ends it and opens
   * the next; the last ends after a quiet spell (armAutoEnd), on the person's next message, 停止, or the process ending.
   */
  private autonomous(sessionId: Id, live: Live, u: AcpUpdate): void {
    const work = ((u.sessionUpdate === "agent_message_chunk" || u.sessionUpdate === "agent_thought_chunk") && !!blockText(u.content)) || (u.sessionUpdate === "tool_call" && !!u.toolCallId);
    if (!work) return;
    if (live.auto && !live.auto.stopping && live.transcript.endsRound(u)) this.endAuto(sessionId, live, "end_turn", true);
    if (live.auto) return;
    live.auto = { timer: null };
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = null;
    live.transcript.openTurn();
    this.setStatus(sessionId, "running");
  }

  /** When a turn DSH runs by itself is taken to be over, from its latest update on. */
  private armAutoEnd(sessionId: Id, live: Live): void {
    if (!this.isCurrentGeneration(sessionId, live.generation, live.bindingId)) return;
    const auto = live.auto;
    if (!auto) return;
    if (auto.timer) clearTimeout(auto.timer);
    const ms = auto.stopping ? AUTO_STOP_MS : live.transcript.lastWasReply() ? (this.options.autoQuietMs ?? AUTO_QUIET_MS) : (this.options.autoStallMs ?? AUTO_STALL_MS);
    auto.timer = setTimeout(() => {
      if (live.auto !== auto) return;
      // A command still running or a question to the person: not over (their own updates arm this again).
      if (!auto.stopping && (live.waiting.size || live.transcript.toolsRunning())) return void this.armAutoEnd(sessionId, live);
      this.endAuto(sessionId, live, auto.stopping ? "cancelled" : "end_turn");
    }, ms);
    auto.timer.unref?.();
  }

  /** Ends the turn DSH ran by itself; `next`: another turn (DSH's next round, or the person's message) follows at once. */
  private endAuto(sessionId: Id, live: Live, stopReason: string, next = false): void {
    if (!this.isCurrentGeneration(sessionId, live.generation, live.bindingId)) return;
    const auto = live.auto;
    if (!auto) return;
    if (auto.timer) clearTimeout(auto.timer);
    live.auto = null;
    const turnItem = live.transcript.turnItemId();
    live.transcript.closeTurn(stopReason);
    this.measure(live, turnItem);
    setTimeout(() => this.measure(live, turnItem), 2000).unref?.();
    if (next) return;
    // Idle after 停止 too, as after a stopped turn of Studio's (the turn itself says 已停止).
    this.setStatus(sessionId, "idle", { generation: live.generation, bindingId: live.bindingId });
    if (this.live.get(sessionId) !== live) return;
    // A permission changed meanwhile: the process ends now (as after a turn of Studio's).
    const session = this.store.getSession(sessionId);
    if (session && live.permission !== dshPermissionMode(session.options.permission)) return void this.release(sessionId);
    this.armIdle(sessionId, live);
  }

  private async applyOptions(sessionId: Id, live: Live): Promise<void> {
    const session = this.store.getSession(sessionId);
    const opts = session?.options ?? {};
    const profile = (session && this.options.profiles.find((p) => p.id === session.profileId)) ?? null;
    // A channel with its own names: a model it does not list (picked before the list was set) stays on its default.
    const own = profile ? this.launcher.ownModels(profile) : null;
    const listed = !own || !opts.model || own.some((m) => `deepseek-official/${m}` === opts.model);
    // A model of the other sign-in (picked before 设置 changed it, 2026-11-03) stays on the default too.
    if (opts.model && listed && this.launcher.routeAllowed(profile, opts.model) && opts.model !== live.applied.model) {
      const value = dshModelValue(opts.model, this.launcher.cachedOptions(profile));
      const r = await live.conn.request<{ configOptions?: ConfigOption[] }>("session/set_config_option", { sessionId: live.acpId, configId: DSH_MODEL_OPTION, value });
      live.applied.model = opts.model;
      this.launcher.remember(r.configOptions, profile);
    }
    if (opts.effort && opts.effort !== live.applied.effort) {
      const r = await live.conn.request<{ configOptions?: ConfigOption[] }>("session/set_config_option", { sessionId: live.acpId, configId: DSH_EFFORT_OPTION, value: opts.effort });
      live.applied.effort = opts.effort;
      this.launcher.remember(r.configOptions, profile);
    }
  }

  /** `logs/` was never cleaned (2026-11-04, 架构整理第 6 步): see pruneDshLogs. */
  pruneLogs(now = Date.now()): number {
    return pruneDshLogs(join(this.options.dir, "logs"), now);
  }

  /**
   * Turns that ended without their tokens and speed (2026-10-27: until then Studio read only the first frame of DSH's
   * logs, so every DSH turn had none): read once from each session's log, matched to its turns by start time. One
   * session at a time, `gapMs` apart, so a Host just started is not held up. No model is called.
   */
  async backfillStats(gapMs = 200): Promise<number> {
    const home = join(this.options.dir, "home");
    let filled = 0;
    for (const s of this.store.listSessions()) {
      if (s.runtime !== "dsh" || !s.runtimeRef) continue;
      // One session per turn of the event loop (R3-11): the Host answers meanwhile.
      await new Promise((r) => setImmediate(r));
      const missing =this.store.findItems(s.id, "turn").filter((t) => t.type === "turn" && t.state !== "running" && !t.decode);
      if (!missing.length) continue;
      await new Promise((r) => setTimeout(r, gapMs));
      try {
        const text = dshLogText(home, s.runtimeRef);
        if (text === null) continue;
        const stats = allTurnStats(text);
        const transcript = new DshTranscript(this.makeCore(), s.id);
        for (const t of missing) {
          if (t.type !== "turn") continue;
          const at = Date.parse(t.startedAt);
          const best = stats.reduce<DshTurnStats | null>((b, x) => (Math.abs(x.startedAt - at) < Math.abs((b?.startedAt ?? Infinity) - at) ? x : b), null);
          if (!best || Math.abs(best.startedAt - at) > BACKFILL_SLACK_MS || !best.decode) continue;
          transcript.applyStats(t.id, best);
          filled++;
        }
      } catch (err) {
        this.emit("log", `dsh stats backfill failed for ${s.id}: ${String(err)}`);
      }
    }
    return filled;
  }

  /** A turn's tokens and speed from DSH's own session log (ACP tells only the context size). */
  private measure(live: Live, turnItem: Id | null): void {
    if (!turnItem) return;
    live.measuredAt = Date.now();
    try {
      const stats = dshTurnStats(join(this.options.dir, "home"), live.acpId);
      if (stats) live.transcript.applyStats(turnItem, stats);
    } catch (err) {
      this.emit("log", `dsh turn stats failed for ${live.acpId}: ${String(err)}`);
    }
  }

  // ---- approvals --------------------------------------------------------------------------------------------------

  private async onRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== "session/request_permission") throw new AcpError(`Studio does not handle ${method}`, -32601);
    const p = params as { sessionId?: string; toolCall?: { toolCallId?: string; title?: string; rawInput?: unknown }; options?: Array<{ optionId: string; kind: string; name?: string }> };
    const entry = [...this.live.entries()].find(([, l]) => l.acpId === p.sessionId);
    if (!entry) return { outcome: { outcome: "cancelled" } };
    const [sessionId, live] = entry;
    if (!this.isCurrentGeneration(sessionId, live.generation, live.bindingId)) return { outcome: { outcome: "cancelled" } };
    const shown = live.transcript.approvalText(p.toolCall?.toolCallId, p.toolCall);
    const approvalId = newId("ap");
    // Switched to 完全访问 while this process still runs under its old sandbox: what it asks is granted at once.
    const allow = (p.options ?? []).find((o) => o.kind === DSH_ALLOW);
    if (allow && dshPermissionMode(this.store.getSession(sessionId)?.options.permission) === "danger-full-access") {
      this.appendItem(sessionId, { type: "approval", approvalId, kind: shown.kind, summary: shown.summary, detail: [shown.detail, "完全访问：Studio 已直接同意"].filter(Boolean).join(" · "), state: "accepted" }, { method, ...(p.toolCall?.toolCallId ? { itemId: p.toolCall.toolCallId } : {}), ...live.transcript.turnRef() });
      return { outcome: { outcome: "selected", optionId: allow.optionId } };
    }
    const command = live.transcript.commandOf(p.toolCall?.toolCallId, p.toolCall);
    const rules = allow && command ? this.options.approvalRules?.({ sessionId, approvalId, kind: "command", ...command }) : null;
    if (allow && rules) {
      this.appendItem(sessionId, { type: "approval", approvalId, kind: shown.kind, summary: shown.summary, ...(shown.detail ? { detail: shown.detail } : {}), state: "accepted", rules }, { method, ...(p.toolCall?.toolCallId ? { itemId: p.toolCall.toolCallId } : {}), ...live.transcript.turnRef() });
      return { outcome: { outcome: "selected", optionId: allow.optionId } };
    }
    return new Promise((resolve) => {
      const item = this.appendItem(sessionId, { type: "approval", approvalId, kind: shown.kind, summary: shown.summary, ...(shown.detail ? { detail: shown.detail } : {}), state: "pending" }, { method, ...(p.toolCall?.toolCallId ? { itemId: p.toolCall.toolCallId } : {}), ...live.transcript.turnRef() });
      live.waiting.set(approvalId, { approvalId, itemId: item.id, options: p.options ?? [], answer: resolve });
      this.setStatus(sessionId, "awaiting-approval");
    });
  }

  private settleWaiting(sessionId: Id, live: Live, w: Waiting, how: "allow" | "reject" | "cancelled"): void {
    live.waiting.delete(w.approvalId);
    const kind = how === "allow" ? DSH_ALLOW : DSH_REJECT;
    const option = w.options.find((o) => o.kind === kind);
    w.answer(how === "cancelled" || !option ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId: option.optionId } });
    this.updateItem(w.itemId, (it) => (it.type === "approval" && it.state === "pending" ? { ...it, state: how === "allow" ? "accepted" : "declined" } : it));
    if (!live.waiting.size && (live.inflight || live.auto) && this.store.getSession(sessionId)?.status === "awaiting-approval") this.setStatus(sessionId, "running");
  }

  // ---- helpers ----------------------------------------------------------------------------------------------------

  /** The session's other MCP servers that are on, and a key to tell a change. */
  private extraMcp(target: Id | { workspaceId: Id; mcp?: Record<string, boolean> }): { specs: Array<[string, McpServerSpec]>; key: string } {
    try {
      const plan = this.options.mcpServers?.launch(target, false);
      if (!plan) return { specs: [], key: "" };
      const names = Object.keys(plan.explicit).sort();
      return { specs: names.map((n) => [n, plan.explicit[n]!]), key: JSON.stringify(names.map((n) => [n, plan.explicit[n]])) };
    } catch (err) {
      this.emit("log", `MCP servers for a DSH session could not be read: ${String(err)}`);
      return { specs: [], key: "" };
    }
  }

  /** Which servers that are on could not go with the session: said when its process starts, not again while it is the same. */
  private tellSkippedMcp(sessionId: Id, skipped: ReadonlyArray<McpSkipped>): void {
    const message = skipped.length ? mcpSkippedNotice(skipped, "DeepSeek") : "";
    if (this.mcpTold.get(sessionId) === message) return;
    this.mcpTold.set(sessionId, message);
    if (message) this.appendItem(sessionId, { type: "notice", level: "warning", message }, { method: "dsh/mcp" });
  }

  private mcpChanged(sessionId: Id, live: Live): boolean {
    return !!this.options.mcpServers && this.extraMcp(sessionId).key !== live.mcpKey;
  }

  /** MCP 设置: a change reaches the process when it next starts — now if it is idle, else once the turn ends. */
  async refreshMcp(sessionId: Id): Promise<McpApply> {
    const live = this.live.get(sessionId);
    if (!live) return "next-message";
    if (!this.mcpChanged(sessionId, live)) return "now";
    if (live.inflight || live.auto) return "after-turn";
    await this.release(sessionId);
    return "next-message";
  }

  private mcpServers(token: string | undefined): unknown[] {
    const mcp = this.options.mcp?.();
    if (!mcp || !token) return [];
    return [{ type: "http", name: "amo", url: mcp.url, headers: [{ name: "Authorization", value: `Bearer ${mcp.token}` }, { name: MCP_SESSION_HEADER, value: token }] }];
  }

}

/**
 * Opens a DSH session with the servers that fit, leaving out each one DSH says it could not connect to and trying again
 * (2026-11-09, the user: 不应当要人去关掉 project 里指定的 MCP，应该在会话里处理 — one server it cannot reach is no
 * reason to have no session). What was left out goes into `skipped`, for the session to say.
 */
export async function withoutFailingMcp<T>(fit: { list: ReadonlyArray<Record<string, unknown>> }, skipped: McpSkipped[], open: (list: ReadonlyArray<Record<string, unknown>>) => Promise<T>): Promise<T> {
  let list = [...fit.list];
  for (;;) {
    try {
      return await open(list);
    } catch (err) {
      const bad = failingMcpOf(err, list.map((s) => String(s.name)));
      if (!bad) throw err;
      const server = list.find((s) => s.name === bad.name)!;
      list = list.filter((s) => s !== server);
      skipped.push({ name: bad.name, type: typeof server.type === "string" ? server.type : "stdio", failed: bad.why });
    }
  }
}

function isDshResumeUnavailable(error: unknown): boolean {
  const message = String((error as Error)?.message ?? error);
  if (/auth|credential|sign[ -]?in|quota|rate.?limit|network|timed? ?out|connection|unavailable upstream/i.test(message)) return false;
  return /session.{0,40}(not found|missing|unknown|invalid|expired|does not exist|corrupt)|conversation.{0,40}(not found|missing|unknown|invalid|expired|corrupt)|resume.{0,40}(not supported|unavailable)/i.test(message);
}
