import type { AccountUsage, ApprovalDecision, Attachment, Id, McpApply, ModelProfile, ProfileChoices, QuestionReply, Session, SessionItem, SessionOptions, SlashCommandList, SlashCommandResult } from "@amo-studio/protocol";
import type { CliRecord } from "../../core/purging.js";
import type { ApprovalRules } from "../../core/approval-rules.js";
import type { Store } from "../../store/store.js";
import { withDelivery } from "../items.js";
import { profileGone } from "../profiles.js";
import { BindingResumeUnavailableError, RuntimeBase, type ForkSpec, type PrepareBindingInput, type PrepareBindingResult, type SendMode, type SendOptions, type SessionRuntimeApi } from "../runtime.js";
import { SessionFlow } from "./flow.js";
import { NativeSessions, type NativeOptions, type Opened } from "./native.js";
import { actionClosed, allowsCommand, badRequest, checkPrompt, explain } from "./protocol.js";

export interface AntigravityRuntimeOptions extends NativeOptions {
  store: Store;
  profiles: readonly ModelProfile[];
  usage?: (accountId: string, refresh: boolean) => Promise<AccountUsage | AccountUsage[] | null>;
  cachedUsage?: (accountId: string) => AccountUsage | AccountUsage[] | null;
  forget?: (accountId: string, ref: string) => void;
  attachment?: (id: Id) => Attachment | undefined;
  stopGraceMs?: number;
  approvalRules?: ApprovalRules;
  now?: () => Date;
}

const replayKey = (id: Id): string => `antigravity-replay:${id}`;
const isUser = (i: SessionItem): i is Extract<SessionItem, { type: "user" }> => i.type === "user";

function isAntigravityResumeUnavailable(error: unknown): boolean {
  const message = String((error as Error)?.message ?? error);
  if (/auth|credential|sign[ -]?in|quota|rate.?limit|network|timed? ?out|connection|unavailable upstream/i.test(message)) return false;
  return /session.{0,40}(not found|missing|unknown|invalid|expired|does not exist|corrupt|cannot be resumed)|conversation.{0,40}(not found|missing|unknown|invalid|expired|corrupt)|unrecoverable/i.test(message);
}

function replayFrom(items: readonly SessionItem[], attachment?: AntigravityRuntimeOptions["attachment"]) {
  const history: string[] = [];
  const attachments = new Map<Id, Attachment>();
  for (const item of items) {
    if (item.type === "agent" && !item.streaming && item.markdown) history.push(`助手：${item.markdown}`);
    else if (item.type === "user" && !item.delivery) {
      const files = item.images ?? [];
      for (const file of files) if (file.id && !attachments.has(file.id)) {
        const stored = attachment?.(file.id);
        if (stored) attachments.set(file.id, stored);
      }
      history.push(`用户：${[item.text, ...files.map((file) => `附件路径：${file.path}`)].filter(Boolean).join("\n")}`);
    } else if (item.type === "question" && item.state === "answered" && item.answers?.length) {
      history.push(`用户回答：${item.answers.flatMap((answer) => [...answer.selected, ...(answer.other ? [answer.other] : [])]).join("，")}`);
    }
  }
  return history.length ? {
    text: ["以下是这个会话从原会话继承的对话记录。请把它作为背景，接下来处理本条消息中另附的用户需求。", ...history, "继承记录结束。"].join("\n\n"),
    attachments: [...attachments.values()],
  } : null;
}

export class AntigravityRuntime extends RuntimeBase implements SessionRuntimeApi {
  private readonly native: NativeSessions;
  private readonly flows = new Map<Id, SessionFlow>();
  private readonly catalog = new Map<Id, ProfileChoices>();
  private readonly probing = new Map<Id, Promise<ProfileChoices>>();

  constructor(private readonly options: AntigravityRuntimeOptions) {
    super(options.store, "antigravity", options.now, options.profiles);
    this.native = new NativeSessions(options);
  }

  recover(): void {
    for (const session of this.store.listSessions()) {
      if (session.runtime !== "antigravity") continue;
      const interrupted = this.settleLeftovers(session.id, { approvals: true });
      for (const item of this.store.listUnfinishedItems(session.id)) {
        if (item.type === "question" && item.state === "pending") this.updateItem(item.id, (current) => current.type === "question" ? { ...current, state: "cancelled" } : current);
      }
      if (interrupted || session.status === "running" || session.status === "awaiting-approval" || session.status === "awaiting-answer") this.setStatus(session.id, "interrupted");
    }
  }

  private profile(id: Id): ModelProfile {
    const profile = this.options.profiles.find((p) => p.id === id && p.runtime === "antigravity");
    if (!profile) throw profileGone(id);
    return profile;
  }

  private accountId(profile: ModelProfile): string {
    const id = profile.credentialId;
    if (!id) throw badRequest("这个会话没有可用的 Antigravity 账号，请在「设置 → 模型」里检查。");
    return id;
  }

  protected override writable(id: Id): Session {
    const session = super.writable(id);
    if (session.kind === "sub") throw Object.assign(new Error("Antigravity 的子代理由原会话控制"), { code: "read_only" });
    return session;
  }

  private applyConfig(wire: Opened, profile: ModelProfile, options: SessionOptions, restored = false): Promise<void> {
    return wire.agent.config.apply(options, {
      fixedModel: profile.model,
      read: async () => (this.catalog.get(profile.id) ?? await this.refreshChoices(profile.id)).models,
    }, restored);
  }

  private flow(session: Session, opened?: Opened): SessionFlow {
    const known = this.flows.get(session.id);
    if (known) return known;
    const workspace = this.store.getWorkspace(session.workspaceId);
    if (!workspace) throw badRequest("会话的项目目录找不到了");
    const profile = this.profile(session.profileId);
    const result = new SessionFlow(this.makeCore(), session.id, workspace.path, {
      native: async () => {
        const latest = this.writable(session.id);
        const opened = await this.native.open({ accountId: this.accountId(profile), cwd: workspace.path, target: session.id,
          resume: latest.runtimeRef!, sessionToken: this.options.identities?.tokenFor(session.id), attachments: this.store.listItems(session.id).filter(isUser).filter((i) => !i.delivery).flatMap((i) => i.images ?? []) });
        try {
          await this.applyConfig(opened, profile, latest.options, true);
          return opened;
        } catch (error) {
          await opened.agent.close();
          throw explain(error);
        }
      },
      mcpKey: () => this.native.mcpKey(session.id),
      replay: () => this.store.getKv(replayKey(session.id)) ? replayFrom(this.store.listItems(session.id), this.options.attachment) : null,
      clearReplay: () => { if (this.store.getKv(replayKey(session.id))) this.store.deleteKv(replayKey(session.id)); },
      applyConfig: (wire, options) => this.applyConfig(wire, profile, options),
      stopGraceMs: this.options.stopGraceMs,
      approvalRules: this.options.approvalRules,
      current: () => { const latest = this.store.getSession(session.id); return !!latest && this.isCurrentGeneration(session.id, session.generation, session.activeBindingId); },
      turnSnapshot: (wire) => { const latest = this.store.getSession(session.id); return { bindingId: latest?.activeBindingId, profileId: latest?.profileId, runtime: "antigravity", model: wire?.agent.config.model?.current ?? latest?.options.model ?? profile.model ?? undefined, effort: wire?.agent.config.thought?.current ?? latest?.options.effort }; },
    }, opened);
    this.flows.set(session.id, result);
    return result;
  }

  namespaceFingerprint(profileId: Id): string {
    const profile = this.profile(profileId);
    return `antigravity:${profile.id}:${this.accountId(profile)}`;
  }

  async prepareBinding(input: PrepareBindingInput): Promise<PrepareBindingResult> {
    const profile = this.profile(input.profileId);
    const accountId = this.accountId(profile);
    const fingerprint = this.namespaceFingerprint(input.profileId);
    const resumeRef = input.expectedNamespaceFingerprint !== undefined && input.expectedNamespaceFingerprint !== fingerprint ? undefined : input.resumeRef;
    let opened;
    try {
      opened = await this.native.open({ accountId, cwd: input.workspace.path, target: { workspaceId: input.workspace.id, mcp: input.options.mcp }, resume: resumeRef ?? undefined, preserveErrors: true });
      return { runtimeRef: opened.agent.sessionId, namespaceFingerprint: fingerprint, resumed: Boolean(resumeRef), contextWindow: null, nativeUsedTokens: null };
    } catch (error) {
      if (input.resumeRef && isAntigravityResumeUnavailable(error)) throw new BindingResumeUnavailableError((error as Error).message);
      throw error;
    } finally {
      await opened?.agent.close();
    }
  }

  async detachSession(sessionId: Id): Promise<void> {
    const flow = this.flows.get(sessionId);
    this.flows.delete(sessionId);
    await flow?.detach();
  }

  async startSession(input: Parameters<SessionRuntimeApi["startSession"]>[0]): Promise<Session> {
    const profile = this.profile(input.profileId);
    const token = this.options.identities?.issue({runtime:"antigravity"});
    const opened = await this.native.open({ accountId: this.accountId(profile), cwd: input.workspace.path, target: { workspaceId: input.workspace.id, mcp: input.options?.mcp }, sessionToken: token });
    let adopted = false;
    try {
      await this.applyConfig(opened, profile, input.options ?? {});
      const session = this.createSession({ taskId: input.taskId, topicId: input.topicId, ...(input.squadId ? { squadId: input.squadId } : {}), parentId: null, kind: "main", profileId: profile.id,
        workspaceId: input.workspace.id, title: input.title ?? "未命名会话", options: input.options, runtimeRef: opened.agent.sessionId });
      if (token) this.options.identities!.bind(token, session.id);
      this.flow(session, opened);
      adopted = true;
      if (input.text?.trim()) await this.sendMessage(session.id, input.text, [], input.by ? { by: input.by } : {});
      return this.requireSession(session.id);
    } catch (error) {
      if (!adopted) await opened.agent.close();
      throw explain(error);
    }
  }

  async sendMessage(sessionId: Id, text: string, attachments: readonly Attachment[] = [], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    const session = this.writable(sessionId);
    if (options.guard && !this.isCurrentGeneration(sessionId, options.guard.generation, options.guard.bindingId)) throw Object.assign(new Error("这个会话已交接，旧代次的消息没有发送"), { code: "conflict" });
    try { checkPrompt(text, session.options.permission); } catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { handoffNotSubmitted: true }); }
    const images = attachments.map((a) => ({ id: a.id, path: a.path, ...(a.mime.startsWith("image/") ? {} : { mime: a.mime }) }));
    return this.flow(session).submit(text, attachments, options, (delivery, turnId) => {
      const existing = options.userItemId ? this.store.getItem(options.userItemId) : undefined;
      if (existing?.type === "user" && existing.sessionId === sessionId) {
        this.updateItem(existing.id, (item) => item.type === "user" ? withDelivery(item, delivery) : item);
        return existing.id;
      }
      return this.appendItem(sessionId, { type: "user", text, delivery, ...(options.by ? { by: options.by } : {}), ...(images.length ? { images } : {}) }, { method: turnId ? "user/queued" : "user", turnId }).id;
    });
  }

  async resend(sessionId: Id, itemId: Id, attachments: readonly Attachment[], options: SendOptions = {}): Promise<{ mode: SendMode }> {
    const session = this.writable(sessionId);
    const item = this.store.getItem(itemId);
    if (item?.type !== "user" || item.sessionId !== session.id) throw Object.assign(new Error("这条消息找不到了"), { code: "not_found" });
    try { checkPrompt(item.text, session.options.permission); } catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { handoffNotSubmitted: true }); }
    if (item.delivery !== "unsent" && item.delivery !== "held") return { mode: "queue" };
    return this.flow(session).submit(item.text, attachments, options, (delivery) => {
      this.updateItem(item.id, (current) => current.type === "user" ? withDelivery(current, delivery) : current);
      return item.id;
    });
  }

  async sendNow(sessionId: Id, itemId: Id): Promise<void> {
    this.writable(sessionId);
    await this.flows.get(sessionId)?.sendNow(itemId);
  }

  async interrupt(sessionId: Id): Promise<void> {
    this.requireSession(sessionId);
    await this.flows.get(sessionId)?.interrupt();
  }

  async choices(profileId: Id): Promise<ProfileChoices> {
    const profile = this.profile(profileId);
    const cached = this.catalog.get(profileId);
    if (cached) return cached;
    try { return await this.refreshChoices(profileId); }
    catch { return { profileId: profile.id, defaultPermission: "approval-required", permissions: [{ id: "approval-required", label: "需要时审批", description: "Antigravity 的操作审批交给你确认" }], models: [], source: "builtin" }; }
  }

  refreshChoices(profileId: Id): Promise<ProfileChoices> {
    const pending = this.probing.get(profileId);
    if (pending) return pending;
    const profile = this.profile(profileId);
    const probe = this.native.choices(profile, this.accountId(profile));
    const result = probe.then((choices) => {
      if (this.probing.get(profileId) === result) this.catalog.set(profileId, choices);
      return choices;
    }).catch((error: unknown) => { throw explain(error); }).finally(() => {
      if (this.probing.get(profileId) === result) this.probing.delete(profileId);
    });
    this.probing.set(profileId, result);
    return result;
  }

  async setOptions(sessionId: Id, options: SessionOptions): Promise<Session> {
    const session = this.requireSession(sessionId);
    if (session.runtime !== "antigravity") throw badRequest("这不是 Antigravity 会话");
    let saved = session;
    const save = () => { saved = this.updateSession(session.id, { options }); };
    const flow = this.flows.get(sessionId);
    if (flow) await flow.applyOptions(options, save);
    else save();
    return saved;
  }

  async fork(sessionId: Id, spec: ForkSpec = {}): Promise<Session> {
    const parent = this.writable(sessionId);
    const profile = this.profile(spec.profileId ?? parent.profileId);
    const workspace = this.store.getWorkspace(parent.workspaceId);
    if (!workspace) throw badRequest("会话的项目目录找不到了");
    const token = this.options.identities?.issue({runtime:"antigravity"});
    const options = spec.options ?? parent.options;
    const parentItems = this.store.listItems(parent.id);
    const latest = parentItems.findLast((item) => item.type === "turn");
    if (spec.through && !parentItems.some((i) => i.type === "turn" && i.turnId === spec.through!.turnId && i.state !== "running")) throw badRequest("选择的这一轮还不能分支");
    const sameAccount = parent.profileId === profile.id;
    const atTip = !spec.through || spec.through.turnId === latest?.turnId;
    const opened = await this.native.open({ accountId: this.accountId(profile), cwd: workspace.path, target: { workspaceId: workspace.id, mcp: options.mcp }, sessionToken: token,
      fork: sameAccount && atTip && latest?.state !== "running" ? parent.runtimeRef! : undefined });
    try {
      await this.applyConfig(opened, profile, options, opened.forked);
      const child = this.createSession({ taskId: parent.taskId, topicId: parent.topicId, ...(parent.squadId ? { squadId: parent.squadId } : {}), parentId: spec.peer ? null : parent.id, kind: spec.peer ? "main" : "fork",
        profileId: profile.id, workspaceId: workspace.id, title: spec.title ?? `${parent.title} · 分支`, options, runtimeRef: opened.agent.sessionId });
      if (token) this.options.identities!.bind(token, child.id);
      if (!opened.forked) this.store.setKv(replayKey(child.id), "pending");
      this.flow(child, opened);
      return child;
    } catch (error) {
      await opened.agent.close();
      throw explain(error);
    }
  }

  async rename(sessionId: Id, title: string): Promise<Session> { return this.updateSession(sessionId, { title }); }

  async archive(sessionId: Id): Promise<Session[]> {
    const archived = this.archiveTree(sessionId);
    await this.putAway(archived);
    return archived.map((s) => this.requireSession(s.id));
  }

  async putAway(sessions: readonly Session[]): Promise<void> { await Promise.all(sessions.map((s) => this.release(s.id))); }
  async takeBack(): Promise<void> {}

  async unarchive(sessionId: Id): Promise<Session[]> { return this.unarchiveTree(sessionId); }

  async forget({ profileId, ref }: CliRecord): Promise<void> {
    const accountId = /^antigravity:([0-9a-f-]{36})$/i.exec(profileId)?.[1];
    if (!accountId || !this.options.forget) throw new Error("找不到这条 Antigravity 记录对应的 Studio 账号");
    this.options.forget(accountId, ref);
  }

  async respondApproval(sessionId: Id, approvalId: string, decision: ApprovalDecision): Promise<void> {
    this.requireSession(sessionId);
    const flow = this.flows.get(sessionId);
    if (!flow) throw actionClosed();
    flow.respondApproval(approvalId, decision);
  }

  async answerQuestion(sessionId: Id, itemId: Id, reply: QuestionReply): Promise<void> {
    this.requireSession(sessionId);
    const flow = this.flows.get(sessionId);
    if (!flow) throw actionClosed();
    flow.answerQuestion(itemId, reply);
  }

  async listCommands(sessionId: Id): Promise<SlashCommandList> {
    const session = this.requireSession(sessionId);
    if (session.archivedAt) return { commands: [] };
    try { return { commands: (await this.flow(session).commands()).filter((command) => allowsCommand(command.name, session.options.permission)) }; }
    catch (error) { return { commands: [], note: explain(error).message }; }
  }

  async runCommand(sessionId: Id, name: string, args: string): Promise<SlashCommandResult> {
    const { commands } = await this.listCommands(sessionId);
    if (!commands.some((command) => command.name === name)) throw badRequest(`Antigravity 没有提供 /${name} 命令`);
    return this.sendMessage(sessionId, `/${name}${args ? ` ${args}` : ""}`);
  }

  async usage(profileId: Id, refresh: boolean): Promise<AccountUsage | AccountUsage[] | null> {
    return this.options.usage?.(this.accountId(this.profile(profileId)), refresh) ?? null;
  }

  cachedUsage(profileId: Id): AccountUsage | AccountUsage[] | null {
    return this.options.cachedUsage?.(this.accountId(this.profile(profileId))) ?? null;
  }

  async refreshMcp(sessionId: Id): Promise<McpApply> {
    return this.flows.get(sessionId)?.refreshMcp() ?? "next-message";
  }

  async mcpStatus(sessionId: Id): Promise<Array<{ name: string; status: string; error?: string }> | null> {
    return this.flows.get(sessionId)?.mcpStatus() ?? null;
  }

  async attachInfo(): Promise<{ url: string; token: string; threadId: string }> { throw badRequest("Antigravity 会话不提供终端接管"); }

  setWriter(sessionId: Id, writer: Session["writer"]): Session { return this.updateSession(sessionId, { writer }); }

  private async release(sessionId: Id): Promise<void> {
    const flow = this.flows.get(sessionId);
    this.flows.delete(sessionId);
    await flow?.close();
  }

  async closeAccount(accountId: string): Promise<void> {
    for (const profile of this.options.profiles) {
      if (profile.runtime === "antigravity" && profile.credentialId === accountId) {
        this.catalog.delete(profile.id);
        this.probing.delete(profile.id);
      }
    }
    const ids = [...this.flows.keys()].filter((id) => {
      const session = this.store.getSession(id);
      return !!session && (session.profileId === `antigravity:${accountId}` || this.options.profiles.some((p) => p.id === session.profileId && p.credentialId === accountId));
    });
    await Promise.all([...ids.map((id) => this.release(id)), this.native.closeAccount(accountId)]);
  }

  async closeAll(): Promise<void> {
    this.probing.clear();
    await Promise.all([...this.flows.keys()].map((id) => this.release(id)).concat(this.native.closeAll()));
  }
}
