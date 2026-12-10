import { forkSession, getSessionInfo, getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import type { Id, MessageSender, ModelProfile, OutsideSessionList, OutsideSessionPreview, Session, SessionOptions, Workspace } from "@amo-studio/protocol";
import type { ClaudeCore } from "./core.js";
import type { ClaudeHome } from "./claude-env.js";
import { rememberSessionLogin } from "./claude-login.js";
import { importTranscript, withConfigDir } from "./transcripts.js";
import { adoptedKey, isCompactSummary, listOutsideSessions, previewOutsideSession, sameFolder } from "./outside.js";

interface OutsideParts {
  home(): ClaudeHome | null;
  isSubscription(profileId: Id): boolean;
  send(sessionId: Id, text: string, by?: MessageSender): Promise<unknown>;
}

/** Discovery and adoption of terminal sessions, separate from model-binding lifecycle. */
export class ClaudeOutside {
  constructor(private readonly core: ClaudeCore, private readonly parts: OutsideParts) {}
  /**
   * 接续已有会话 (2026-11-05, plans/done/resume-cli-sessions.md): Claude sessions started outside Studio (a terminal, the
   * Claude desktop app), read where the local login's sessions are. Only the subscription on the local login sees them.
   */
  async outsideSessions(): Promise<OutsideSessionList> {
    const home = this.parts.home();
    if (!home) return { sessions: [], unavailable: "Claude 订阅没有用本机 Claude Code 的登录，看不到终端和 Claude desktop app 里的会话" };
    return { sessions: await listOutsideSessions(home, this.core.store, this.core.store.listWorkspaces()) };
  }

  async outsidePreview(ref: string): Promise<OutsideSessionPreview | null> {
    const home = this.parts.home();
    return home ? previewOutsideSession(home, ref) : null;
  }

  /** Whether a new session of this profile can go on from that outside session; throws why not (before a task is made). */
  async checkResume(profileId: Id, ref: string): Promise<void> {
    await this.outsideSource(profileId, ref);
  }

  private async outsideSource(profileId: Id, ref: string) {
    const home = this.parts.isSubscription(profileId) ? this.parts.home() : null;
    if (!home) throw Object.assign(new Error("接续已有会话只能用 Claude 订阅（本机 Claude Code 的登录）"), { code: "bad_request" });
    if (this.core.store.getKv(adoptedKey(ref)) || this.core.store.findSessionByRuntimeRef("claude", ref)) throw Object.assign(new Error("这个会话已经在 Studio 里了"), { code: "conflict" });
    const info = await withConfigDir(home, () => getSessionInfo(ref));
    if (!info) throw Object.assign(new Error("找不到这个会话的对话记录（可能已被删除）"), { code: "not_found" });
    return { home, info };
  }

  /**
   * A new session that goes on from an outside one: always from a copy (forkSession, no model call), so the original is
   * left as it is — it may still be open in the desktop app, and two writers on one transcript would break it. The copy
   * sits beside the original (its folder is the original's); the CLI finds it by id from the project folder Studio runs
   * it in (checked 2026-11-05). The conversation since its last compaction is imported, as the model will see it.
   */
  async resumeOutside(input: { taskId: Id | null; topicId: Id | null; workspace: Workspace; title?: string; text?: string; options?: SessionOptions ; squadId?: Id; by?: import("@amo-studio/protocol").MessageSender }, profile: ModelProfile, ref: string): Promise<Session> {
    const { home, info } = await this.outsideSource(profile.id, ref);
    const original = (info.customTitle || info.summary || info.firstPrompt || "").trim().slice(0, 100);
    const title = (input.title?.trim() || original || "接续的会话").slice(0, 100);
    const forked = await withConfigDir(home, () => forkSession(ref, { title }));
    const session = this.core.createSession({
      taskId: input.taskId,
      topicId: input.topicId,
      ...(input.squadId ? { squadId: input.squadId } : {}),
      parentId: null,
      kind: "main",
      profileId: profile.id,
      workspaceId: input.workspace.id,
      title,
      runtimeRef: forked.sessionId,
      options: input.options ?? {},
    });
    rememberSessionLogin(this.core.store, session.id, home.login);
    this.core.store.setKv(adoptedKey(ref), session.id);
    const messages = await withConfigDir(home, () => getSessionMessages(forked.sessionId));
    const compacted = messages.some(isCompactSummary);
    const where = info.cwd && !sameFolder(info.cwd, input.workspace.path) ? `原来在 ${info.cwd} 里工作，接过来后在项目目录 ${input.workspace.path} 里继续。` : "";
    const parts = [
      `接续自 Studio 之外的会话「${original || ref}」（${ref.slice(0, 8)}）。原会话没有改动，这里是它的一份副本。`,
      where,
      compacted ? "原会话压缩过上下文：下面只有最后一次压缩之后的对话，模型那边也只记得压缩摘要和之后的内容。" : "",
    ];
    this.core.appendItem(session.id, { type: "notice", level: "info", message: parts.filter(Boolean).join("") });
    importTranscript(this.core, session.id, input.workspace.path, messages.filter((m) => !isCompactSummary(m)));
    if (input.text) await this.parts.send(session.id, input.text, input.by);
    return this.core.store.getSession(session.id)!;
  }

}
