import { launchQuota } from "../model-selection/preflight.js";
import { governanceEnabled } from "../model-selection/policy.js";
import { delegationTask, readDelegation, delegationEffect, selectionRequestId, requestHash } from "../model-selection/records.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DESK_CAPABILITIES, DESK_CAPABILITY_LABEL, DESK_CAPABILITY_TOOL, DISPATCH_SQUAD, inTurn, messageOrigin, splitRoleUpdate, SQUAD_MODE_LABEL, titleFromText, type DeskCapability, type DeskSquads, type HostEvent, type Id, type NewSessionInput, type Session, type SessionItem, type SquadGiven, type SquadMode, type SquadRecap, type SquadView, type Task, type Workspace } from "@amo-studio/protocol";
import { HostError, isRemoteCopy } from "../../core/shared.js";
import { leadTools, type SquadKeeper } from "./squads.js";
import { modeOf, type SquadTemplate } from "./templates.js";
import { readSquads, leadCard, memberCard, squadLedBy, squadPlace, startingLeads, type SquadRecord } from "../../core/squads.js";
import { newId } from "../../store/store.js";
import { recordRole } from "../../core/role.js";
import { PERSON } from "../../runtime/runtime.js";
import { DeskFiles } from "./files.js";

export { DESK_FOLDER_KEY, DESK_TASK_KEY } from "./files.js";

/** The 调度's own tools (R3-4): starting a 小队 and changing one. Never a 领队's. */
export const DISPATCH_TOOLS = ["desk_squad_start", "desk_squad_update"] as const;

/** What the opener wrote in a 队员's first message: without the role card before it and Studio's note on who opened it after it. */
function givenFirst(text: string): string {
  const rule = "\n\n---\n\n";
  const card = /^## 小队「/m.exec(text);
  const from = card ? text.indexOf(rule, card.index) : -1;
  const body = from >= 0 ? text.slice(from + rule.length) : text;
  const note = body.lastIndexOf("\n\n（这个会话是");
  return (note >= 0 ? body.slice(0, note) : body).trim();
}

/**
 * 工作台 (2026-12-02, protocol/src/desk.ts, plans/desk.md): one for the whole of AMO, a folder on this computer. This
 * feature makes it ready (its git, its first files, the project 工作台 the 主控's sessions run in), keeps _amo/ as AMO
 * changes, says when the folder's files change and commits them, answers the page's bridge, and gives the 工作台主控 its
 * cross-task work (mcp.ts). All of it only while 设置 → 测试功能 「工作台」 is on (the user, 12-02: 做成测试功能…不要过度
 * 耦合，这样万一不好用方便我们随时回滚): off, it does nothing and the folder and the task stay as they are.
 */
export class DeskFeature extends DeskFiles {
  /** Publishing renamed questions must not record them as new questions. */
  private renaming = false;

  /** The page's 「对主控说」: into the 工作台 task's latest main session, marked as from the page (a click and a script of its own look the same: not the person's consent, R4-27). */
  async say(input: { text?: unknown }): Promise<{ sessionId: Id }> {
    this.requireEnabled();
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text) throw new HostError("bad_request", "text is required");
    if (text.length > 20_000) throw new HostError("bad_request", "text is too long");
    const taskId = this.taskId();
    if (!taskId) throw new HostError("conflict", "还没有工作台主控：在新建任务页的「工作台」选项卡里建一个");
    const session = this.latestMain(taskId);
    if (!session) throw new HostError("conflict", "工作台主控还没有会话：在它的任务里开一个");
    await this.f.sessions.sendMessage(session.id, `【来自工作台页面】${text}`, [], [], { by: { kind: "page" } });
    return { sessionId: session.id };
  }

  /** A task's latest main session not archived (where a word to the task goes). */
  latestMain(taskId: Id): Session | undefined {
    return this.store
      .listSessions({ taskId })
      .filter((s) => !s.archivedAt && s.kind === "main" && !s.parentId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }

  // ---- the 工作台主控's cross-task work (mcp.ts; the user, 12-01: 跨任务不用每次同意)

  /**
   * Whether a session is listed the 调度's desk tools: a main session of the 工作台 project. By project, not by task: the
   * task's first session asks for its tools before the new-task page has marked the task (markTask comes after it is made).
   */
  listedFor(sessionId: Id): boolean {
    const s = this.store.getSession(sessionId);
    const ws = s ? this.workspaceId() : null;
    return !!s && !!ws && s.workspaceId === ws && s.kind !== "sub";
  }

  /**
   * The desk_* tools a session is listed (A2, R3-4): the 调度 all of them; a 小队's 领队 those its 小队 was given (the
   * person ticks them in the 小队 panel, the 调度 adds them with desk_squad_update); everyone else none.
   */
  toolsFor(sessionId: Id): Set<string> {
    if (!this.enabled()) return new Set();
    if (this.listedFor(sessionId)) return new Set([...DESK_CAPABILITIES.map((c) => DESK_CAPABILITY_TOOL[c]), ...DISPATCH_TOOLS]);
    const s = this.store.getSession(sessionId);
    const squad = s && s.kind !== "sub" && !s.archivedAt ? squadLedBy(this.store, sessionId) : null;
    return leadTools(squad);
  }

  /** The caller, when it is a session of the 工作台主控 task: the 调度. */
  lead(sessionId: Id): Session {
    this.requireEnabled();
    const s = this.store.getSession(sessionId);
    const taskId = this.taskId();
    if (!s || !taskId || s.taskId !== taskId || s.kind === "sub") throw new HostError("bad_request", "只有调度（工作台主控，工作台任务里的会话）能用这个工具");
    return s;
  }

  /**
   * The caller of a desk_* tool (A2): the 调度 (squad null), or a 小队's 领队 given this capability. Refused otherwise,
   * saying where it is given.
   */
  caller(sessionId: Id, capability: DeskCapability): { session: Session; squad: SquadRecord | null } {
    this.requireEnabled();
    const s = this.store.getSession(sessionId);
    const taskId = this.taskId();
    if (s && taskId && s.taskId === taskId && s.kind !== "sub") return { session: s, squad: null };
    const squad = s && s.kind !== "sub" ? squadLedBy(this.store, sessionId) : null;
    if (!s || !squad) throw new HostError("bad_request", "只有调度（工作台主控）和给了这项能力的小队领队能用 desk_* 工具");
    if (!squad.grants.includes(capability)) throw new HostError("bad_request", `小队「${squad.name}」的领队没有「${DESK_CAPABILITY_LABEL[capability]}」这项能力：找调度补（desk_squad_update），或者人在工作台的小队面板里勾上`);
    return { session: s, squad };
  }

  /**
   * Who may give a window trust (window_open trust: true, R3-17, the user 12-04): the 调度 and a live 小队's 领队 — those
   * the person already lets change the 工作台 and act in its name. Any other session may open windows, not trusted ones.
   */
  mayTrustWindows(sessionId: Id): boolean {
    if (!this.enabled()) return false;
    const s = this.store.getSession(sessionId);
    if (!s || s.kind === "sub" || s.archivedAt) return false;
    return this.isDispatch(s.id) || !!squadLedBy(this.store, s.id);
  }

  /** A session of the 调度's task (a 领队 may not archive it). */
  private isDispatch(sessionId: Id): boolean {
    const taskId = this.taskId();
    return !!taskId && this.store.getSession(sessionId)?.taskId === taskId;
  }

  async createTask(fromId: Id, input: { project?: unknown; title?: unknown; description?: unknown; text?: unknown; model?: unknown; effort?: unknown; permission?: unknown; report?: unknown; sessionTitle?: unknown; mode?: unknown; item?: unknown; selection?: unknown }): Promise<{ task: Task; session: Session | null }> {
    this.caller(fromId, "task_create");
    if (typeof input.project !== "string" || !input.project.trim()) throw new HostError("bad_request", "project is required: a project's name, id or folder (_amo/projects.json lists them)");
    const workspace = this.f.sessions.workspaceByRef(input.project);
    if (workspace.id === this.workspaceId()) throw new HostError("bad_request", "工作台自己的项目里不另建任务：派活去别的项目");
    const title = typeof input.title === "string" ? input.title.trim().slice(0, 200) : "";
    if (!title) throw new HostError("bad_request", "title is required");
    const asked = input.selection && typeof input.selection === "object" ? input.selection as Record<string, unknown> : null;
    if(asked?.reuseSessionId)throw new HostError("bad_request","desk_task_create 新建任务不能复用既有会话，请用 desk_session_start 指定现有任务续派。");
    if(input.selection!=null&&!(typeof input.text==="string"&&input.text.trim()))throw new HostError("bad_request","selection 需要新会话的首消息，尚未创建任务。");
    const requestId = typeof asked?.requestId === "string" ? asked.requestId : null;
    const prior = requestId ? readDelegation(this.store,fromId,`task/${requestId}`) : null;
    const prepared = !prior && typeof input.text === "string" && input.text.trim() ? this.f.sessions.preparePeerSelection(fromId,input) : null;
    if(prepared){await launchQuota(this.host,prepared.receipt.profileId,prepared.receipt.model,false,this.f.channels);this.f.sessions.preparePeerSelection(fromId,input);}
    const reserved = requestId ? delegationTask(this.store,fromId,requestId,{...input,selection:{...asked,catalogId:undefined}},prepared?.receipt,title,workspace.id) : null;
    let task = reserved ?? (await this.f.tasks.createTask({ title, workspaceId: workspace.id })).task;
    if(reserved && !prior) this.publish({type: "task.upserted",task});
    if (typeof input.description === "string" && input.description.trim()) task = this.f.tasks.updateTask(task.id, { description: input.description });
    const text = typeof input.text === "string" ? input.text.trim() : "";
    const session = text ? await this.startSession(fromId, { taskId: task.id, text, model: input.model, effort: input.effort, permission: input.permission, report: input.report, title: input.sessionTitle, mode: input.mode, item: input.item, selection: input.selection }, "task_create") : null;
    return { task: this.requireTask(task.id), session };
  }

  /**
   * A session in any task, or with none in a 领队's own 小队 (no taskId: R3-25, 2026-12-07), sent off by the 调度 or a 领队 — its 队员 (R3-4): `mode` 手动 / 半自动 / 自动 decides how it
   * goes (manual: the person's session, telling its starter at a handoff; semi: at a handoff or when stuck; auto: each
   * turn), `item` which piece of work it is. Its 小队 part goes at the head of its first message (its role card is made
   * before it joins) and it is told no more of it. `workspace` (R3-16, the 调度 12-04): another registered project's
   * folder to work in, as session_start's (startPeer checks it and says so in its first message) — a round's work stays
   * in one task instead of a task per folder.
   */
  async startSession(fromId: Id, input: { taskId?: unknown; workspace?: unknown; text?: unknown; model?: unknown; effort?: unknown; permission?: unknown; report?: unknown; title?: unknown; mode?: unknown; item?: unknown; selection?: unknown }, as: DeskCapability = "session_start"): Promise<Session> {
    const { session: from, squad } = this.caller(fromId, as);
    const inTask = input.taskId !== undefined && input.taskId !== null && input.taskId !== "";
    // The 调度's own 队员 stay in tasks (the user 12-07); only a 领队 has a 小队 to open them in.
    if (inTask ? typeof input.taskId !== "string" : !squad) throw new HostError("bad_request", "taskId is required");
    const task = inTask ? this.requireTask(input.taskId as Id) : null;
    if (task?.archivedAt) throw new HostError("read_only", `任务「${task.title}」已归档`);
    if (task?.remote) throw new HostError("bad_request", "远程任务的会话在它自己的电脑上开");
    const given = input.mode !== undefined && input.mode !== null && input.mode !== "";
    const mode = given ? modeOf(input.mode) : squad ? squad.mode : "auto";
    if (!mode) throw new HostError("bad_request", "mode 只能是 manual / semi / auto（手动 / 半自动 / 自动）");
    const item = typeof input.item === "string" && input.item.trim() ? input.item.trim().slice(0, 120) : null;
    const text = typeof input.text === "string" ? input.text : "";
    // Every 档 wakes its 领队 (or the 调度) at a handoff or when stuck unless told otherwise (the user 12-04, R3-4 第二批 b).
    const report = input.report !== undefined && input.report !== null && input.report !== "" ? input.report : "handoff";
    const { taskId: _t, mode: _m, item: _i, ...rest } = input;
    // Its name: given, else its item, else its own first line — not the card's heading, which now comes first.
    if (rest.title === undefined || rest.title === null || rest.title === "") rest.title = item ?? (titleFromText(text) || undefined);
    const card = memberCard(this.store, squad, { mode, item });
    const since = new Date().toISOString();
    const session = await this.squads.starting(from.id, () => this.f.sessions.startPeer(from.id, { ...rest, text: text ? `${card}\n\n---\n\n${text}` : text, ...(report !== undefined ? { report } : {}), ...(mode === "manual" ? { forPerson: true } : {}) }, task ? task.id : { squadId: squad!.id }, squad ? `小队「${squad.name}」的领队` : "调度"));
    delegationEffect(this.store,from.id,selectionRequestId(input),"desk-member",row=>{
      if(row && row.receipt.action!=="started") this.itemFor(from.id,session.id,item,since)?.note(row.receipt.action==="queued");
      else this.squads.join(session.id, { squad: squad?.id ?? DISPATCH_SQUAD, mode, item }, since);
      recordRole(this.host, session.id);
    });
    return session;
  }

  /**
   * The 事项 a message gives a 队员 (`item` of desk_message, session_send, session_start; R3-25, 2026-12-07): its 领队's word
   * only (or the 调度's, for its own). Read before the message goes: whether it waits for the turn the 队员 is in, and
   * from when it is on it (`since`: session_start's, whose session is there only once its message went).
   */
  itemFor(fromId: Id, sessionId: Id, item: unknown, since = new Date().toISOString()): { item: string; note(waits: boolean): void } | null {
    const text = typeof item === "string" ? item.trim().slice(0, 120) : "";
    if (!text || !this.enabled()) return null;
    const place = squadPlace(this.store, sessionId);
    if (place?.role !== "member" || (place.squad ? place.squad.leadSessionId !== fromId : !this.isDispatch(fromId))) return null;
    return { item: text, note: (waits) => this.squads.give(sessionId, text, waits && inTurn(this.store.getSession(sessionId)?.status ?? "idle"), since) };
  }

  async message(fromId: Id, input: { taskId?: unknown; sessionId?: unknown; text?: unknown; item?: unknown }): Promise<{ sessionId: Id; mode: string }> {
    const { session: from, squad } = this.caller(fromId, "message");
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text) throw new HostError("bad_request", "text is required");
    let target: Session | undefined;
    if (typeof input.sessionId === "string" && input.sessionId) target = this.store.getSession(input.sessionId) ?? undefined;
    else if (typeof input.taskId === "string" && input.taskId) target = this.latestMain(this.requireTask(input.taskId).id);
    else throw new HostError("bad_request", "taskId or sessionId is required");
    if (!target) throw new HostError("not_found", "找不到要传话的会话（任务还没有会话时，用 desk_session_start 开一个）");
    if (target.archivedAt) throw new HostError("read_only", `会话「${target.title}」已归档`);
    if (target.id === from.id) throw new HostError("bad_request", "不用给自己传话");
    const next = this.itemFor(from.id, target.id, input.item);
    if (input.item && !next) throw new HostError("bad_request", `会话「${target.title}」不是你的队员，不能带 item：去掉它再发`);
    const message=`【${squad ? `小队「${squad.name}」的领队` : "工作台主控"}「${from.title || "工作台"}」传话：要回复它，用 mailbox_send 给会话 ${from.id}】\n${next ? `这件事：${next.item}\n` : ""}${text}`;
    if(governanceEnabled(this.store)){
      await this.f.sessions.preflightContinuation(from.id,target);
      const delivered=await this.f.sessions.inbox.put(target.id,message,{kind:"send",from:from.title||"工作台",sessionId:from.id});
      const mode=delivered.delivered?"start":"queue";next?.note(mode==="queue");return {sessionId:target.id,mode};
    }
    const { mode } = await this.f.sessions.sendMessage(target.id,message, [], [], { by: { kind: "session", sessionId: from.id } });
    next?.note(mode === "queue");
    return { sessionId: target.id, mode };
  }

  async archiveSession(fromId: Id, input: { sessionId?: unknown; stop?: unknown }): Promise<Session[]> {
    const { session: from, squad } = this.caller(fromId, "session_archive");
    if (typeof input.sessionId !== "string") throw new HostError("bad_request", "sessionId is required");
    const s = this.store.getSession(input.sessionId);
    if (!s) throw new HostError("not_found", `没有会话 ${input.sessionId}`);
    if (s.id === from.id) throw new HostError("bad_request", "不能归档你自己");
    if (squad && this.isDispatch(s.id)) throw new HostError("bad_request", "调度的会话由人或调度自己归档");
    if (s.archivedAt) throw new HostError("bad_request", `会话「${s.title}」已经归档了`);
    if (inTurn(s.status)) {
      if (input.stop !== true) throw new HostError("conflict", `会话「${s.title || s.id}」还在跑（${s.status}）：等它做完，或者带 stop: true 停掉再归档`);
      await this.f.sessions.interrupt(s.id).catch(() => undefined);
    }
    return this.f.sessions.archive(s.id);
  }

  /** desk_session_archive's `under` (R5-4): which sessions the caller may archive — as one by one. */
  underScope(fromId: Id): (s: Session) => boolean {
    const { squad } = this.caller(fromId, "session_archive");
    return (s) => !squad || !this.isDispatch(s.id);
  }

  async archiveTask(fromId: Id, input: { taskId?: unknown; stop?: unknown }): Promise<Task> {
    const { session: from } = this.caller(fromId, "task_archive");
    if (typeof input.taskId !== "string") throw new HostError("bad_request", "taskId is required");
    const task = this.requireTask(input.taskId);
    if (task.id === this.taskId()) throw new HostError("bad_request", "不能归档工作台主控自己的任务");
    if (task.id === from.taskId) throw new HostError("bad_request", "不能归档你自己所在的任务");
    if (task.archivedAt) throw new HostError("bad_request", `任务「${task.title}」已经归档了`);
    const moving = this.store.listSessions({ taskId: task.id }).filter((s) => !s.archivedAt && inTurn(s.status));
    if (moving.length) {
      if (input.stop !== true) throw new HostError("conflict", `任务「${task.title}」还有 ${moving.length} 个会话在跑：等它们做完，或者带 stop: true 停掉再归档`);
      for (const s of moving) await this.f.sessions.interrupt(s.id).catch(() => undefined);
    }
    return this.f.tasks.archiveTask(task.id);
  }

  // ---- 小队 (R3-4 第一批, 2026-12-03, plans/desk-squads.md)

  /** The 小队 panel and GET /api/desk/squads: the live ones and the templates (a 工作台 set up before gets the two first). */
  squadsView(): DeskSquads {
    this.requireEnabled();
    this.squads.seed();
    return this.squads.view();
  }

  /**
   * desk_squad_start (the 调度): a 小队 from a template, its 领队 a new session working in a project — the 小队's own, in no
   * task (R3-25, the user 12-07: 小队是 task 的变种) — or a session already there (sessionId: 设为领队), which stays in its
   * task. A new 领队 is the person's session (they talk to it directly; the user 12-03: 用户可以直接找某个领队), not
   * reporting to the 调度.
   */
  async startSquad(fromId: Id, input: { template?: unknown; name?: unknown; sessionId?: unknown; project?: unknown; text?: unknown; sessionTitle?: unknown; model?: unknown; effort?: unknown; permission?: unknown; grants?: unknown; mode?: unknown; selection?: unknown }): Promise<{ squad: SquadRecord; session: Session }> {
    const from = this.lead(fromId);
    const spec = this.squadSpec(input);
    const { template, name } = spec;
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (typeof input.sessionId === "string" && input.sessionId) return this.makeLead(from, input.sessionId, spec, text || `【调度把你设为小队「${name}」的领队】先读角色卡里小队那一节（amo_whoami），看看你们的区域和回报，再接着做。`);
    if (!text) throw new HostError("bad_request", "text is required: what the new 领队 is to do first (or sessionId: make a session already there the 领队)");
    if (typeof input.project !== "string" || !input.project.trim()) throw new HostError("bad_request", "where the new 领队 works: project (its name, id or folder), or sessionId: a session already there");
    const workspace = this.leadsProject(this.f.sessions.workspaceByRef(input.project));
    const selectionId=selectionRequestId(input);
    const squadId = selectionId ? `sq-${requestHash([from.id,selectionId]).slice(0,32)}` : newId("sq");
    const existingSquad=readSquads(this.store).find(q=>q.id===squadId);
    const draft = this.squads.draft({ ...spec, id: squadId });
    const by = { by: from.id, spec, draft };
    const start = (permission: unknown, effort: unknown) =>
      this.f.sessions.startPeer(
        from.id,
        {
          text: `${leadCard(draft)}\n\n---\n\n${text}`,
          model: input.model ?? template.model ?? undefined,
          selection: input.selection,
          ...(selectionId?{squadSpecHash:requestHash([template,name,spec.mode,spec.grants,spec.groups])}:{}),
          effort,
          permission,
          title: typeof input.sessionTitle === "string" && input.sessionTitle.trim() ? input.sessionTitle : `${name} · 领队`,
          forPerson: true,
          workspace: workspace.id,
          ...(spec.groups.length ? { tools: spec.groups } : {}),
        },
        { squadId },
        "调度",
      );
    // A template's permission and effort are defaults: wider than the 调度's own permission (never allowed), the 领队
    // gets the 调度's; an effort its model has not, the model's default. What the 调度 wrote itself is refused as usual.
    let permission = input.permission ?? template.permission ?? undefined;
    let effort = input.effort ?? template.effort ?? undefined;
    // Resolve the template's permission fallback before reserving an idempotent launch request.
    if(selectionId&&input.permission===undefined&&permission!==undefined){
      const selected=input.selection as {profileId?:string;model?:string};
      try{await this.f.sessions.optionsFor(from.id,{model:selected.profileId&&selected.model?`${selected.profileId}/${selected.model}`:input.model??template.model,permission});}
      catch(err){if(err instanceof HostError&&/不能比你宽/.test(err.message))permission=undefined;else throw err;}
    }
    for (;;) {
      try {
        return await this.squads.starting(from.id, async () => existingSquad ? {squad:existingSquad,session:await start(permission,effort)} : this.startLead(by, () => start(permission, effort)));
      } catch (err) {
        if (!(err instanceof HostError)) throw err;
        if (input.permission === undefined && permission !== undefined && /不能比你宽/.test(err.message)) permission = undefined;
        else if (input.effort === undefined && effort !== undefined && /思考强度|effort 只能是/.test(err.message)) effort = undefined;
        else throw err;
      }
    }
  }

  /**
   * Starts a new 领队, its 小队 on record as soon as its session is stored (R5-6, 2026-12-09): a runtime sends the first
   * message before startSession returns, so a 小队 recorded only then came too late for a Claude 领队's first turn — its card
   * said 执行 and it had no desk_*. Until the session exists it counts as a 领队 about to start (startingLead). Not started
   * after all: the 小队 goes again.
   */
  private async startLead({ by, spec, draft }: { by: Id | null; spec: ReturnType<DeskFeature["squadSpec"]>; draft: SquadRecord }, start: () => Promise<Session>): Promise<{ squad: SquadRecord; session: Session }> {
    let squad: SquadRecord | undefined;
    const stored = (leadId: Id): SquadRecord => {
      startingLeads.delete(draft.id);
      this.leadStored.delete(draft.id);
      return (squad ??= this.squadStarted(by, leadId, spec, true, draft.id));
    };
    startingLeads.set(draft.id, draft);
    this.leadStored.set(draft.id, stored);
    try {
      const session = await start();
      return { squad: stored(session.id), session };
    } catch (err) {
      startingLeads.delete(draft.id);
      this.leadStored.delete(draft.id);
      // An automatic launch stores its session before first-message delivery. Keep that creation checkpoint.
      if (squad && !this.store.listSessions().some(s=>s.squadId===draft.id&&s.options.governance)) this.squads.drop(squad);
      throw err;
    }
  }
  /** What to do once a new 领队's session is stored, by its 小队's id (startLead). */
  private readonly leadStored = new Map<Id, (leadId: Id) => SquadRecord>();

  /**
   * 起小队 by the person (R3-4 第二批, POST /api/desk/squads): the new-task page's 小队 row and a session's 起小队… start a
   * new 领队 in a project (the 公共目录 when none), the 小队's own — its first message required, the card put before it (as for one the 调度 starts) — and 设为领队…
   * makes a session already there the 领队, told with `text` when given, else with the person's next message.
   */
  async startSquadByPerson(input: Record<string, unknown>): Promise<{ squad: SquadView; session: Session }> {
    this.requireEnabled();
    const spec = this.squadSpec(input);
    const text = typeof input.text === "string" ? input.text.trim() : "";
    const view = (id: Id) => this.squads.view().squads.find((q) => q.id === id)!;
    if (typeof input.sessionId === "string" && input.sessionId) {
      const made = await this.makeLead(null, input.sessionId, spec, text);
      return { squad: view(made.squad.id), session: made.session };
    }
    const workspace = this.leadsProject(typeof input.workspaceId === "string" && input.workspaceId ? this.requireLiveWorkspace(input.workspaceId) : this.commonWorkspace());
    const asked = (input.session ?? null) as NewSessionInput | null;
    if (!asked || typeof asked !== "object" || typeof asked.profileId !== "string") throw new HostError("bad_request", "session is required: the new 领队's model (profileId) and first message");
    const first = typeof asked.text === "string" ? asked.text.trim() : "";
    if (!first) throw new HostError("bad_request", "写第一句话：要领队先做什么（角色说明会放在它前面）");
    const title = typeof asked.title === "string" && asked.title.trim() ? asked.title.trim() : titleFromText(first) || `${spec.name} · 领队`;
    this.requireProfile(asked.profileId);
    const draft = this.squads.draft({ ...spec, id: newId("sq") });
    const { squad, session } = await this.startLead({ by: null, spec, draft }, () => this.f.tasks.startSession({ taskId: null, topicId: null, squadId: draft.id }, workspace, { ...asked, title, text: `${leadCard(draft)}\n\n---\n\n${first}` }, PERSON));
    return { squad: view(squad.id), session: this.store.getSession(session.id) ?? session };
  }

  /** What a 小队 is started from: its template, name, grants and 档 (the template's unless given). */
  private squadSpec(input: { template?: unknown; name?: unknown; grants?: unknown; mode?: unknown }): { template: SquadTemplate; name: string; mode: SquadMode; grants: DeskCapability[]; groups: string[] } {
    this.squads.seed();
    const template = this.squads.template(input.template);
    const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 60) : template.name;
    const grants = input.grants === undefined || input.grants === null ? template.tools : this.squads.capabilities(input.grants);
    const modeGiven = input.mode !== undefined && input.mode !== null && input.mode !== "";
    const mode = modeGiven ? modeOf(input.mode) : template.mode;
    if (!mode) throw new HostError("bad_request", "mode 只能是 manual / semi / auto（手动 / 半自动 / 自动）");
    return { template, name, mode, grants, groups: template.groups };
  }

  /** A project a new 领队 may work in. */
  private leadsProject(workspace: Workspace): Workspace {
    if (workspace.id === this.workspaceId()) throw new HostError("bad_request", "工作台自己的文件夹里开的是调度，不当领队：领队开在别的项目里");
    return workspace;
  }

  /** 设为领队: a session already there, by the 调度 (`by`) or the person (null); told with `text`, else with its next message. */
  private async makeLead(by: Session | null, sessionId: Id, spec: ReturnType<DeskFeature["squadSpec"]>, text: string): Promise<{ squad: SquadRecord; session: Session }> {
    const s = this.store.getSession(sessionId);
    if (!s) throw new HostError("not_found", `没有会话 ${sessionId}`);
    if (s.archivedAt) throw new HostError("read_only", `会话「${s.title}」已归档`);
    if (s.kind === "sub" || !s.taskId) throw new HostError("bad_request", "领队要是任务里的主会话");
    if (isRemoteCopy(s)) throw new HostError("bad_request", "远程任务的会话在它自己的电脑上，不当这里的领队");
    if (this.isDispatch(s.id)) throw new HostError("bad_request", "调度自己不当领队");
    const led = squadLedBy(this.store, s.id);
    if (led) throw new HostError("conflict", `会话「${s.title}」已经是小队「${led.name}」的领队`);
    const squad = this.squadStarted(by?.id ?? null, s.id, spec, false);
    // Its card's 小队 part comes with the next message (the role update), and on every compaction after.
    if (text) await this.f.sessions.sendMessage(s.id, text, [], [], { by: by ? { kind: "session", sessionId: by.id } : PERSON });
    return { squad, session: this.store.getSession(s.id)! };
  }

  /**
   * The record of a 小队 whose 领队 is there now. `told`: its card went with its first message (a new 领队), else its next
   * message tells it. A 领队 is its task's 主控 (R3-4 第二批 d) unless the person picked another.
   */
  private squadStarted(by: Id | null, leadId: Id, spec: ReturnType<DeskFeature["squadSpec"]>, told = true, id?: Id): SquadRecord {
    const squad = this.squads.add({ ...(id ? { id } : {}), template: spec.template, name: spec.name, mode: spec.mode, grants: spec.grants, leadSessionId: leadId });
    this.leadTask(leadId);
    if (told) recordRole(this.host, leadId);
    this.squads.event(squad.id, "squad", { event: "started", by: by ?? "person", lead: leadId, grants: squad.grants, mode: spec.mode });
    // 设为领队 (R3-15, 12-04): what it opened with session_start before (forPerson too), still there, joins now as adopt()
    // makes one it opens later — else only that session's next change did it (the AMO 维护 领队's s-e9eb3fed, idle, never
    // was). Not recordRole: its next message tells it its 小队 part.
    for (const s of this.store.listSessions()) if (!s.archivedAt && s.id !== leadId) this.squads.adopt(s);
    return squad;
  }

  /**
   * A 领队 is the 主控 of its own task (R3-4 第二批 d, plans/desk-squads.md): the AMO 维护 领队 was told 「你不再是这个任务的
   * 主控」 when a 队员 it opened for the person (no startedBy) became the task's first person-opened session — and with it
   * where the task's other mail went. Not when the person picked another session that is still there.
   */
  private leadTask(sessionId: Id): void {
    const s = this.store.getSession(sessionId);
    const task = s?.taskId ? this.store.getTask(s.taskId) : undefined;
    if (!s || !task || task.remote || task.leadSessionId === s.id) return;
    const picked = task.leadSessionId ? this.store.getSession(task.leadSessionId) : undefined;
    if (picked && !picked.archivedAt) return;
    this.publish({ type: "task.upserted", task: this.store.setTaskLeadSession(task.id, s.id) });
  }

  /**
   * desk_squad_update (the 调度) and the 小队 panel (the person, `by` null): what its 领队 may do — the whole set
   * (grants), or some given (grant) or taken (revoke) — its name, its 队员's default 档, another 领队, or 归档 (end: true) and 恢复 (end: false).
   * The 调度 needs no one's word for it (the user took the suggestion, 12-03): every change is a line of its reports.
   */
  async updateSquad(by: Id | null, id: unknown, input: { grants?: unknown; grant?: unknown; revoke?: unknown; name?: unknown; mode?: unknown; lead?: unknown; end?: unknown }): Promise<SquadRecord> {
    this.requireEnabled();
    if (by) this.lead(by);
    const who = by ?? "person";
    if (input.end === false) return this.restoreSquad(who, id);
    const squad = this.squads.require(id);
    if (input.end === true) return this.archiveSquad(who, squad);
    let grants = squad.grants;
    if (input.grants !== undefined && input.grants !== null) grants = this.squads.capabilities(input.grants);
    if (input.grant !== undefined && input.grant !== null) grants = [...new Set([...grants, ...this.squads.capabilities(input.grant)])];
    if (input.revoke !== undefined && input.revoke !== null) {
      const off = this.squads.capabilities(input.revoke);
      grants = grants.filter((c) => !off.includes(c));
    }
    const change: Parameters<SquadKeeper["patch"]>[1] = {};
    if (DESK_CAPABILITIES.filter((c) => grants.includes(c)).join() !== squad.grants.join()) change.grants = grants;
    const name = typeof input.name === "string" ? input.name.trim().slice(0, 60).trim() : "";
    if (name && name !== squad.name) Object.assign(change, { name, firstName: squad.firstName ?? squad.name });
    if (input.mode !== undefined && input.mode !== null && input.mode !== "") {
      const mode = modeOf(input.mode);
      if (!mode) throw new HostError("bad_request", "mode 只能是 manual / semi / auto（手动 / 半自动 / 自动）");
      change.mode = mode;
    }
    if (typeof input.lead === "string" && input.lead) {
      const s = this.store.getSession(input.lead);
      if (!s || s.archivedAt || s.kind === "sub" || !(s.taskId || s.squadId === squad.id)) throw new HostError("bad_request", `会话 ${input.lead} 不能当领队：要是没归档的主会话，在任务里或者在这个小队里`);
      if (this.isDispatch(s.id)) throw new HostError("bad_request", "调度自己不当领队");
      const led = squadLedBy(this.store, s.id);
      if (led && led.id !== squad.id) throw new HostError("conflict", `会话「${s.title}」已经是小队「${led.name}」的领队`);
      change.leadSessionId = s.id;
    }
    if (!Object.keys(change).length) return squad;
    const next = this.squads.patch(squad.id, change);
    if (change.grants) this.squads.event(squad.id, "grant", { by: who, before: squad.grants, after: next.grants });
    if (change.leadSessionId) {
      this.leadTask(change.leadSessionId);
      this.squads.event(squad.id, "squad", { event: "lead", by: who, before: squad.leadSessionId, lead: next.leadSessionId });
    }
    if (change.name) this.renamed(next);
    if (change.name || change.mode) this.squads.event(squad.id, "squad", { event: "changed", by: who, ...(change.name ? { name: next.name } : {}), ...(change.mode ? { mode: next.mode, label: SQUAD_MODE_LABEL[next.mode] } : {}) });
    return next;
  }

  /**
   * 加到专题 / 移出专题 (R5-10, 2026-12-09; the user: 允许小队加到专题里): the person's, no AI tool for it. A 小队 is in one
   * topic at most: its card goes onto that topic's canvas (off the one before), and its 领队 and 队员 read the topic
   * (core/role.ts squadTopic) without becoming its 主控. Out of it: the card goes. An archived 小队 can only be taken out.
   */
  setSquadTopic(id: unknown, topic: unknown): SquadRecord {
    this.requireEnabled();
    if (topic !== null && (typeof topic !== "string" || !topic)) throw new HostError("bad_request", "topic 写专题的 id，或者 null（移出专题）");
    const squad = topic === null ? this.squads.find(id, "live") : this.squads.require(id);
    const before = squad.topicId ?? null;
    if (topic === null) {
      if (!before) return squad;
      const next = this.squads.patch(squad.id, { topicId: null });
      this.f.canvases.leaveSquad(before, squad.id);
      this.squads.event(squad.id, "squad", { event: "topic", by: "person", before, topic: null });
      return next;
    }
    const target = this.requireLiveTopic(topic);
    if (before === target.id) return squad;
    // In the topic first: the canvas takes a card only of a 小队 that is in it.
    const next = this.squads.patch(squad.id, { topicId: target.id });
    try {
      this.f.canvases.placeSquad(target.id, squad.id);
    } catch (err) {
      this.squads.patch(squad.id, { topicId: before });
      throw err;
    }
    if (before) this.f.canvases.leaveSquad(before, squad.id);
    this.squads.event(squad.id, "squad", { event: "topic", by: "person", before, topic: target.id, title: target.title });
    return next;
  }

  /** desk_tell (R4-14): 领队告诉你, for a 领队 whatever it was given. */
  tell(fromId: Id, input: { item?: unknown; text?: unknown }): { item: string; changed: boolean } {
    this.requireEnabled();
    const s = this.store.getSession(fromId);
    const squad = s && s.kind !== "sub" ? squadLedBy(this.store, fromId) : null;
    if (!s || !squad) throw new HostError("bad_request", "只有小队的领队能用 desk_tell");
    return this.squads.tell(s, squad, input);
  }

  /** GET /api/desk/squads/:id/recap: 小结 since the person was last there. */
  recap(squadId: Id, since: string | null, until: string | null): SquadRecap {
    this.requireEnabled();
    if (!since || Number.isNaN(Date.parse(since)) || (until && Number.isNaN(Date.parse(until)))) throw new HostError("bad_request", "since (and until) must be times");
    return this.squads.recap(squadId, since, until ?? undefined);
  }

  /** GET /api/desk/members/:sessionId/given (R4-14): what the 领队 told a 队员 — its first message without the role card Studio put in front, then every message another session sent it. */
  given(sessionId: Id): SquadGiven[] {
    this.requireEnabled();
    const s = this.store.getSession(sessionId);
    if (!s) throw new HostError("not_found", `session ${sessionId} not found`);
    const lead = squadPlace(this.store, sessionId)?.squad?.leadSessionId ?? s.startedBy;
    const users = this.store.findItems(sessionId, "user", {});
    return users.flatMap((u, n) => {
      if (u.type !== "user" || u.delivery === "withdrawn") return [];
      const { text } = splitRoleUpdate(u.text);
      const from = messageOrigin({ text, ...(u.origin ? { origin: u.origin } : {}) });
      const first = n === 0 && !!s.startedBy;
      // 传话 (desk_message) has no origin, only its head.
      if (!first && !(from?.origin.sessionId && from.origin.sessionId === lead) && !/^【[^】\n]*传话/.test(text)) return [];
      return [{ id: u.id, at: u.createdAt, text: first ? givenFirst(from?.body ?? text) : (from?.body ?? text) }];
    });
  }

  /** PATCH /api/desk/members/:sessionId: the person changes a 队员's 档 (R4-14); every window has it now. */
  updateMember(sessionId: Id, input: { mode?: unknown }): void {
    this.requireEnabled();
    const mode = modeOf(input.mode);
    if (!mode) throw new HostError("bad_request", "mode 只能是 manual / semi / auto（手动 / 半自动 / 自动）");
    this.squads.setMode(sessionId, mode);
    if (this.watcher) this.publishSnapshot();
  }

  /** A question of the model's own (R4-14): into the 小队's reports; one Codex asked in passing that 自动 kept from the person is answered why. */
  private modelAsked(q: Extract<SessionItem, { type: "question" }>, isNew: boolean): void {
    if (!isNew && q.state === "pending") return;
    if (isNew && q.source === "codex-async" && q.state === "dismissed" && q.reason) {
      void this.f.sessions.inbox.put(q.sessionId, `【AMO Studio】你问的「${q.questions?.[0]?.question.split("\n")[0] ?? ""}」：${q.reason}`, { kind: "mail", from: "AMO Studio" }).catch((err: unknown) => this.log(`desk: ${q.sessionId} not told why its question was kept: ${String(err)}`));
      return;
    }
    this.squads.question(q);
  }

  /** 改名 (R4-6, 2026-12-08): the questions still open say the new name, and every window has it now, not in SNAPSHOT_DELAY. */
  private renamed(squad: SquadRecord): void {
    this.renaming = true;
    try {
      for (const d of this.store.listDecisions({ state: "open" })) {
        if (d.squad?.id !== squad.id) continue;
        const decision = { ...d, squad: { ...d.squad, name: squad.name } };
        this.store.putDecision(decision);
        this.publish({ type: "decision.upserted", decision });
      }
    } finally {
      this.renaming = false;
    }
    if (this.watcher) this.publishSnapshot();
  }

  /**
   * 归档 a 小队 (R3-25, the user 12-07: 小队不解散，归档): its own sessions go with it, its 领队's capabilities are taken back;
   * those in other tasks stay as they are. Not while one of its 领队 and 队员 is in a turn.
   */
  private async archiveSquad(who: string, squad: SquadRecord): Promise<SquadRecord> {
    const owned = this.store.listSessions({ squadId: squad.id });
    const busy = [...new Map([...owned, ...this.squads.peopleIn(squad)].map((s) => [s.id, s])).values()].filter((s) => !s.archivedAt && inTurn(s.status));
    if (busy.length) throw new HostError("conflict", `小队「${squad.name}」还有 ${busy.length} 个会话在跑或在等你（${busy.slice(0, 3).map((s) => `「${s.title || s.id}」`).join("、")}${busy.length > 3 ? "…" : ""}）：等它们停下再归档`);
    // Marked first: no session is opened in it meanwhile, and what is archived from now on comes back with it.
    const ended = this.squads.patch(squad.id, { endedAt: new Date().toISOString(), grants: [], archivedGrants: squad.grants });
    this.squads.event(squad.id, "squad", { event: "ended", by: who });
    await this.f.tasks.archiveSessions(owned);
    return ended;
  }

  /** 恢复: the sessions archived with it and its 领队's capabilities come back (one 解散 before 12-07: the template's). */
  private async restoreSquad(who: string, id: unknown): Promise<SquadRecord> {
    const squad = this.squads.find(id, "archived");
    if (!squad.endedAt) return squad;
    const lead = this.store.getSession(squad.leadSessionId);
    if (!lead) throw new HostError("bad_request", `小队「${squad.name}」的领队会话已经删掉了，不能恢复：另起一个小队`);
    const led = squadLedBy(this.store, lead.id);
    if (led) throw new HostError("conflict", `它的领队「${lead.title}」现在是小队「${led.name}」的领队：先归档那个小队`);
    const since = squad.endedAt;
    const next = this.squads.patch(squad.id, { endedAt: null, grants: squad.archivedGrants ?? this.squads.templateTools(squad.template), archivedGrants: undefined });
    this.squads.event(squad.id, "squad", { event: "restored", by: who, grants: next.grants });
    await this.f.tasks.unarchiveSessions(this.store.listSessions({ squadId: squad.id }), since);
    return next;
  }

  /** handoff_submit by a session (collab's tool): kept for how it stands (people.ts); a 小队's session leaves a line of it (A3). */
  noteHandoff(sessionId: Id, summary: string, stuck: boolean, woke: boolean, delivery?: { receipt: import("@amo-studio/protocol").MessageDelivery; retry: boolean; noteId: string }): void {
    if (!this.enabled()) return;
    const s = this.store.getSession(sessionId);
    if (s) this.squads.handoff(s, summary, stuck, woke, delivery);
  }

  // ---- keeping the folder

  /** Started with the Host: _amo/ follows AMO, and the folder is watched while 工作台 is on and the folder ready. */
  watch(): void {
    this.keepOldFolder();
    this.host.on("event", (e: HostEvent) => {
      if (e.type === "settings.updated") return this.startWatching();
      if (e.type === "task.upserted" || e.type === "session.upserted" || e.type === "workspace.upserted" || e.type === "topic.upserted" || e.type === "workspace.removed") this.scheduleSnapshot();
      // What waits for the person beside how a session stands (R4-32).
      if (e.type === "teamsend.upserted" || e.type === "mail.upserted") this.scheduleSnapshot();
      // A command left running ended, or began (how its session stands).
      if ((e.type === "item.appended" || e.type === "item.updated") && e.item.type === "background") this.scheduleSnapshot();
      if ((e.type === "item.appended" || e.type === "item.updated") && e.item.type === "question" && this.enabled()) {
        try {
          this.modelAsked(e.item, e.type === "item.appended");
        } catch (err) {
          this.log(`desk: 小队 report of ${e.item.id}: ${String(err)}`);
        }
      }
      // 小队 (R3-4): a 领队's session_start in its own task makes a 队员 too; a turn of a 小队's session ended → a line.
      if (e.type === "decision.upserted" && this.enabled() && !this.renaming) {
        try {
          this.squads.decision(e.decision);
          // Asked or answered: how the one asking stands changed (squads.json).
          if (e.decision.squad) this.scheduleSnapshot();
        } catch (err) {
          this.log(`desk: 小队 report of ${e.decision.id}: ${String(err)}`);
        }
      }
      if (e.type === "session.upserted" && this.enabled()) {
        try {
          if (e.session.squadId) this.leadStored.get(e.session.squadId)?.(e.session.id);
          if (this.squads.adopt(e.session)) recordRole(this.host, e.session.id);
          this.squads.settleItems(e.session);
          this.squads.turnEnded(e.session);
        } catch (err) {
          this.log(`desk: 小队 report of ${e.session.id}: ${String(err)}`);
        }
      }
    });
    this.startWatching();
  }
}
