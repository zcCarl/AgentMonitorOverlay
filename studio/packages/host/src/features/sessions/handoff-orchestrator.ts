import { inTurn, splitRoleUpdate, type Attachment, type Id, type Session, type SessionBinding, type SessionHandoff, type SessionOptions } from "@amo-studio/protocol";
import { Feature } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import { fillDefaults, readModelPrefs } from "../../core/model-prefs.js";
import { McpIdentities } from "../../mcp/identity.js";
import { BindingResumeUnavailableError, RuntimeRouter, type PrepareBindingResult, type SendOptions } from "../../runtime/runtime.js";
import { newId, type SessionItemInput } from "../../store/store.js";
import { buildHandoffPayload, extractHandoffCandidates, itemVersion, type HandoffStrategy } from "./handoff-budget.js";

const retryContextKey = (sessionId: Id, inputId: Id): string => `sessions.fork-context:${sessionId}:handoff:${inputId}`;
interface RetryContext {
  text: string;
  context: string;
  by?: SendOptions["by"];
  coveredItemVersions: Record<Id, string>;
  scannedSeq: number;
}
const notSubmitted = (error: unknown): boolean => !!error && typeof error === "object" && "handoffNotSubmitted" in error && error.handoffNotSubmitted === true;

/** Commands belong to the current CLI; selecting another channel waits for an ordinary message. */
export const isSlashMessage = (text: string): boolean => /^\s*\/[^\s/]+/.test(text);

/** Entry points hold SessionsFeature.lock before entering this state machine. */
export class HandoffOrchestrator extends Feature<"config" | "mcp"> {
  private credentials: McpIdentities | undefined;
  /** Production Host and runtimes share the same in-memory generation registry. */
  useIdentities(identities: McpIdentities): void { this.credentials = identities; }
  private get identities(): McpIdentities { return this.credentials ??= new McpIdentities(this.store); }

  private add(sessionId: Id, body: SessionItemInput): void {
    this.publish({ type: "item.appended", item: this.store.appendItem({ ...body, id: newId("i"), sessionId, createdAt: new Date().toISOString() }) });
  }

  private writePhase(handoffId: Id, phase: SessionHandoff["phase"], error: string | null = null) {
    return this.store.transaction(() => {
      const handoff = this.store.updateSessionHandoff(handoffId, { phase, error });
      const item = this.store.findItems(handoff.sessionId, "handoff").find((i) => i.type === "handoff" && i.handoffId === handoffId);
      return item?.type === "handoff" ? this.store.replaceItem({ ...item, phase, error: error ?? undefined }) : undefined;
    });
  }

  private phase(handoffId: Id, phase: SessionHandoff["phase"], error: string | null = null): void {
    const updated = this.writePhase(handoffId, phase, error);
    if (updated) this.publish({ type: "item.updated", item: updated });
  }

  /** Runs synchronously before inbox.watch; never resends a possibly accepted prompt. */
  recoverPendingHandoffs(): void {
    for (const handoff of this.store.listPendingSessionHandoffs()) {
      if (handoff.phase !== "prepared" && handoff.phase !== "submitted") continue;
      const session = this.store.getSession(handoff.sessionId);
      const unsent = handoff.phase === "prepared" && !!handoff.sourceBindingId && session?.activeBindingId === handoff.sourceBindingId;
      this.phase(handoff.handoffId, unsent ? "failed" : "uncertain", unsent ? "Host 在交接发送前重启，原会话未切换，可以重新发送。" : "Host 在交接过程中重启，无法确认模型是否接收；未自动重发历史，请检查对话后继续。");
      const item = handoff.inputItemId ? this.store.getItem(handoff.inputItemId) : undefined;
      if (item?.type === "user" && (item.delivery === "held" || item.delivery === "waiting")) this.publish({ type: "item.updated", item: this.store.replaceItem({ ...item, delivery: "unsent" }) });
    }
  }

  private assertSafe(session: Session): void {
    if (session.archivedAt || session.writer !== "workbench" || session.kind === "sub" || session.runtime === "remote") throw new HostError("conflict", "当前会话不能交接，请先恢复为 Studio 可写的主会话。");
    if (inTurn(session.status) || this.store.findItems(session.id, "turn", { state: "running" }).length) throw new HostError("conflict", "这一轮还在运行，等它结束后再发送交接消息。");
    if (this.store.findItems(session.id, "approval", { state: "pending" }).length || this.store.findItems(session.id, "question", { state: "pending" }).length) throw new HostError("conflict", "会话还有等待处理的审批或问题，请处理后再交接。");
    if (this.store.findItems(session.id, "background", { state: "running" }).length) throw new HostError("conflict", "会话还有后台任务在运行，请结束后台任务后再交接。");
  }

  private async sourceBinding(session: Session): Promise<SessionBinding> {
    const known = session.activeBindingId && this.store.getSessionBinding(session.activeBindingId);
    if (known && known.namespaceFingerprint != null) return known;
    const namespaceFingerprint = await this.runtime.namespaceFingerprint?.(session.profileId) ?? null;
    if (known) return namespaceFingerprint == null ? known : this.store.updateSessionBinding(known.bindingId, { namespaceFingerprint });
    const binding = this.store.createSessionBinding({ sessionId: session.id, profileId: session.profileId, runtime: session.runtime, runtimeRef: session.runtimeRef, generation: session.generation ?? 1, namespaceFingerprint, status: "active" });
    this.store.updateSession(session.id, { activeBindingId: binding.bindingId });
    return binding;
  }

  async send(session: Session, text: string, images: readonly Attachment[], sendOptions: SendOptions, userText = text) {
    this.assertSafe(session);
    const target = session.pendingHandoff!;
    const profile = this.requireProfile(target.profileId);
    if (profile.unavailable) throw new HostError("conflict", `目标渠道现在用不了：${profile.unavailable}`);
    if (profile.runtime !== target.runtime) throw new HostError("conflict", "目标渠道类型已变化，请重新选择交接渠道。");
    const workspace = this.requireLiveWorkspace(session.workspaceId);
    const choices = await this.f.config.choices(target.profileId).catch(() => null);
    const options: SessionOptions = choices ? { ...fillDefaults(target.options, choices, readModelPrefs(this.store)[target.profileId]) } : { ...target.options };
    const mcp = this.f.mcp.chooseFor(session.workspaceId, session.taskId, target.runtime, undefined, {});
    if (mcp) options.mcp = mcp;
    const generation = (session.generation ?? 1) + 1;
    const source = await this.sourceBinding(session);
    const items = this.store.listItems(session.id).filter((i) => i.id !== sendOptions.userItemId);
    const currentFp = await this.runtime.namespaceFingerprint?.(target.profileId) ?? null;
    let reusable = this.store.findReusableBinding(session.id, target.profileId, currentFp ?? undefined);
    if (reusable && this.store.listPendingSessionHandoffs(session.id).some((h) => h.phase === "uncertain" && h.targetBindingId === reusable!.bindingId)) reusable = undefined;
    let strategy: HandoffStrategy = reusable?.runtimeRef ? "delta" : "full";
    let bindingId = reusable?.bindingId ?? newId("binding");
    const last = [...items].reverse().find((i) => i.type === "turn" && i.bindingId === reusable?.bindingId && i.usage);
    const payloadFor = (prepared?: PrepareBindingResult) => buildHandoffPayload({ items, strategy, coveredItemVersions: reusable?.coveredItemVersions, userText: text, imageCount: images.filter((i) => i.mime.startsWith("image/")).length, otherAttachmentCount: images.filter((i) => !i.mime.startsWith("image/")).length, targetContextWindow: prepared?.contextWindow ?? (last?.type === "turn" ? last.usage?.contextWindow : undefined), nativeUsedTokens: strategy === "delta" ? prepared?.nativeUsedTokens ?? (last?.type === "turn" ? last.usage?.context : undefined) : 0 });
    const fresh = (preserve = false) => {
      if (reusable && !preserve) this.store.updateSessionBinding(reusable.bindingId, { status: "superseded" });
      reusable = undefined;
      strategy = "full";
      bindingId = newId("binding");
    };
    let payload = payloadFor();
    if (strategy === "delta" && payload.budgetExceeded) { fresh(); payload = payloadFor(); }
    if (payload.budgetExceeded) throw new HostError("conflict", "这条消息和附件没有给交接历史留下空间，请缩短消息或减少附件后再试。");
    if (!this.runtime.prepareBinding) throw new HostError("conflict", "目标运行时暂不支持交接。");
    const prepare = () => this.runtime.prepareBinding!({ sessionId: session.id, profileId: target.profileId, workspace, options, bindingId, generation, resumeRef: reusable?.runtimeRef ?? null, expectedNamespaceFingerprint: reusable?.namespaceFingerprint });
    let prepared: PrepareBindingResult;
    try { prepared = await prepare(); }
    catch (error) {
      if (!(error instanceof BindingResumeUnavailableError) || strategy !== "delta") throw error;
      fresh();
      prepared = await prepare();
    }
    payload = payloadFor(prepared);
    const incompatible = !!reusable && (!prepared.resumed || (reusable.namespaceFingerprint != null && prepared.namespaceFingerprint != null && reusable.namespaceFingerprint !== prepared.namespaceFingerprint));
    if (incompatible || (strategy === "delta" && payload.budgetExceeded)) {
      fresh(incompatible);
      prepared = await prepare();
      payload = payloadFor(prepared);
    }
    if (payload.budgetExceeded) throw new HostError("conflict", "目标模型上下文空间不足，交接尚未切换，请缩短消息或减少附件。");
    // Native wake/notifications can run while preparation awaits I/O even though the caller holds the session lock.
    this.assertSafe(this.requireSession(session.id));
    const targetBinding = reusable
      ? this.store.updateSessionBinding(bindingId, { runtimeRef: prepared.runtimeRef, namespaceFingerprint: prepared.namespaceFingerprint ?? reusable.namespaceFingerprint })
      : this.store.createSessionBinding({ bindingId, sessionId: session.id, profileId: target.profileId, runtime: target.runtime, runtimeRef: prepared.runtimeRef, namespaceFingerprint: prepared.namespaceFingerprint ?? null, generation, status: "detached" });
    let userItemId = sendOptions.userItemId;
    if (!userItemId) {
      userItemId = newId("i");
      const item = this.store.appendItem({ id: userItemId, sessionId: session.id, createdAt: new Date().toISOString(), type: "user", text: splitRoleUpdate(userText).text, delivery: "unsent", ...(sendOptions.by ? { by: sendOptions.by } : {}), ...(images.length ? { images: images.map((i) => ({ id: i.id, path: i.path })) } : {}) });
      this.publish({ type: "item.appended", item });
    }
    const handoff = this.store.createSessionHandoff({ requestId: newId("handoff-request"), sessionId: session.id, sourceBindingId: source.bindingId, targetBindingId: targetBinding.bindingId, generation, inputItemId: userItemId, strategy, deliveryMode: "inline", phase: "prepared", includedItemIds: payload.includedItemIds, omittedItemIds: payload.omittedItemIds, payloadHash: payload.payloadHash });
    // Keep the exact wire payload: re-rendering edited history would change the retry and its coverage hash.
    this.store.setKv(retryContextKey(session.id, userItemId), JSON.stringify({ text, context: payload.renderedContext, by: sendOptions.by, coveredItemVersions: payload.coveredItemVersions, scannedSeq: payload.scannedSeq } satisfies RetryContext));
    this.add(session.id, { type: "handoff", handoffId: handoff.handoffId, phase: "prepared", strategy, deliveryMode: "inline", fromProfileId: session.profileId, fromRuntime: session.runtime, fromModel: session.options.model, toProfileId: target.profileId, toRuntime: target.runtime, toModel: options.model, sourceBindingId: source.bindingId, targetBindingId: bindingId, includedCount: payload.includedItemIds.length, omittedCount: payload.omittedItemIds.length, includedItemIds: payload.includedItemIds, omittedItemIds: payload.omittedItemIds } as SessionItemInput);
    let activated = false, submitted = false, detachAttempted = false;
    try {
      const covered = { ...source.coveredItemVersions };
      for (const candidate of extractHandoffCandidates(items, "full")) {
        // Omitted history was never seen by this binding, despite the scan watermark.
        if (candidate.seq > source.scannedSeq || covered[candidate.itemId]) covered[candidate.itemId] = candidate.version;
      }
      detachAttempted = true;
      if (this.runtime instanceof RuntimeRouter) await this.runtime.detachSession(session.id, session.runtime);
      else await this.runtime.detachSession?.(session.id);
      this.assertSafe(this.requireSession(session.id));
      const committed = this.store.transaction(() => {
        this.store.updateSessionBinding(source.bindingId, { coveredItemVersions: covered, scannedSeq: payload.scannedSeq, status: "detached" });
        const active = this.store.activateSessionBinding(session.id, bindingId, { options, generation, pendingHandoff: null });
        return { active, item: this.writePhase(handoff.handoffId, "submitted") };
      });
      activated = true;
      this.identities.rotateForSession(session.id, generation);
      this.publish({ type: "session.upserted", session: committed.active });
      if (committed.item) this.publish({ type: "item.updated", item: committed.item });
      submitted = true;
      const result = await this.runtime.sendMessage(session.id, text, images, { ...sendOptions, handoffContext: payload.renderedContext, awaitHandoffAck: true, userItemId, guard: { bindingId, generation } });
      const user = this.store.getItem(userItemId);
      if (user?.type === "user" && user.delivery === "unsent") throw new Error("交接消息未确认送达，请检查对话后重试。");
      const versions = { ...payload.coveredItemVersions, ...(user?.type === "user" && !user.delivery ? { [user.id]: itemVersion(user) } : {}) };
      this.store.updateSessionBinding(bindingId, { coveredItemVersions: versions, scannedSeq: payload.scannedSeq, runtimeRef: this.store.getSession(session.id)?.runtimeRef ?? prepared.runtimeRef });
      this.phase(handoff.handoffId, "accepted");
      this.store.deleteKv(retryContextKey(session.id, userItemId));
      return result;
    } catch (error) {
      const failed = !submitted || notSubmitted(error);
      let restored: Session | undefined;
      try {
        const recovered = this.store.transaction(() => {
          let sourceSession: Session | undefined;
          if (failed && activated) {
            // Never reuse an empty prepared thread as if it had received the handoff. Existing resumed history stays valid.
            if (!reusable) this.store.updateSessionBinding(bindingId, { status: "superseded" });
            this.store.activateSessionBinding(session.id, source.bindingId, { options: session.options, generation: generation + 1, pendingHandoff: target });
            sourceSession = this.store.updateSession(session.id, { status: session.status });
          }
          const item = this.writePhase(handoff.handoffId, failed ? "failed" : "uncertain", error instanceof Error ? error.message : String(error));
          const user = this.store.getItem(userItemId);
          const unsent = user?.type === "user" ? this.store.replaceItem({ ...user, delivery: "unsent" }) : undefined;
          return { sourceSession, item, unsent };
        });
        restored = recovered.sourceSession;
        if (restored) this.identities.rotateForSession(session.id, restored.generation!);
        if (recovered.item) this.publish({ type: "item.updated", item: recovered.item });
        if (recovered.unsent) this.publish({ type: "item.updated", item: recovered.unsent });
      } finally {
        // Recovery of a detached source must not depend on successfully persisting the diagnostic phase.
        if (failed && detachAttempted && (!activated || restored)) await this.runtime.takeBack([this.requireSession(session.id)]);
      }
      if (restored) this.publish({ type: "session.upserted", session: this.requireSession(session.id) });
      throw error;
    }
  }

  /** Called only under the scheduler lock, before resend can fall through to the plain user message. */
  async retry(session: Session, inputItemId: Id, images: readonly Attachment[], options: SendOptions) {
    const handoff = this.store.findItems(session.id, "handoff").reverse()
      .map(i => i.type === "handoff" ? this.store.getSessionHandoff(i.handoffId) : undefined)
      .find(h => h?.inputItemId === inputItemId);
    if (!handoff || handoff.phase === "superseded") return undefined;
    if (handoff.phase !== "failed") throw new HostError("conflict", "这次交接可能已被模型接收，不能重复注入历史。请先核对对话；需要重新交接时，选择其他渠道并发送新的继续指令。");
    this.assertSafe(session);
    if (session.activeBindingId === handoff.sourceBindingId && session.pendingHandoff) {
      // A pre-send abort or rollback left the selection intact; re-enter the full handoff pipeline from the source.
      this.phase(handoff.handoffId, "superseded");
      this.store.deleteKv(retryContextKey(session.id, inputItemId));
      return undefined;
    }
    if (session.activeBindingId !== handoff.targetBindingId || session.generation !== handoff.generation) throw new HostError("conflict", "这条消息所属的交接绑定已经变化，请在当前会话发送新的继续指令。");
    const saved = this.store.getKv(retryContextKey(session.id, inputItemId));
    if (!saved) throw new HostError("conflict", "交接载荷已不可用，请重新选择渠道交接，避免只发送消息而丢失历史。");
    const replay = JSON.parse(saved.value) as RetryContext;
    this.phase(handoff.handoffId, "submitted");
    try {
      const result = await this.runtime.sendMessage(session.id, replay.text, images, { ...options, ...(replay.by ? { by: replay.by } : {}), userItemId: inputItemId, handoffContext: replay.context, awaitHandoffAck: true, guard: { bindingId: handoff.targetBindingId!, generation: handoff.generation } });
      const user = this.store.getItem(inputItemId);
      if (user?.type === "user" && user.delivery === "unsent") throw new Error("交接消息未确认送达，请检查对话后重试。");
      this.store.updateSessionBinding(handoff.targetBindingId!, { coveredItemVersions: { ...replay.coveredItemVersions, ...(user?.type === "user" && !user.delivery ? { [user.id]: itemVersion(user) } : {}) }, scannedSeq: replay.scannedSeq, runtimeRef: this.requireSession(session.id).runtimeRef });
      this.phase(handoff.handoffId, "accepted");
      this.store.deleteKv(retryContextKey(session.id, inputItemId));
      return result;
    } catch (error) {
      this.phase(handoff.handoffId, notSubmitted(error) ? "failed" : "uncertain", error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  /** Compare effective options with the last completed turn, not the latest dropdown edit. */
  async recordModelSwitch(session: Session): Promise<void> {
    const last = this.store.findItems(session.id, "turn", { state: "completed" }, { newest: true, limit: 1 })[0];
    if (last?.type !== "turn" || (last.profileId && last.profileId !== session.profileId) || (last.bindingId && last.bindingId !== session.activeBindingId)) return;
    const choices = await this.f.config.choices(session.profileId).catch(() => null);
    const configured = choices ? fillDefaults(session.options, choices, readModelPrefs(this.store)[session.profileId]) : session.options;
    const model = configured.model ?? this.requireProfile(session.profileId).model ?? choices?.models.find((m) => m.isDefault)?.id;
    const runs = choices?.models.find((m) => m.id === model);
    const effective = { ...configured, model, effort: configured.effort ?? runs?.defaultEffort };
    if (last.model === effective.model && last.effort === effective.effort) return;
    if (!last.model && !last.effort) return;
    const recent = this.store.findItems(session.id, "model_switch", {}, { newest: true, limit: 1 })[0];
    if (recent?.type === "model_switch" && recent.seq > last.seq && recent.toProfileId === session.profileId && recent.model === effective.model && recent.effort === effective.effort) return;
    this.add(session.id, { type: "model_switch", fromProfileId: last.profileId ?? session.profileId, fromModel: last.model, fromEffort: last.effort, toProfileId: session.profileId, runtime: session.runtime, model: effective.model, effort: effective.effort, generation: session.generation ?? 1 } as SessionItemInput);
  }
}
