import { isAbsolute, resolve } from "node:path";
import { LATEST_ITEMS, REPORT_WHEN, type ReportWhen, sessionLatest, type SessionLatest, experimentalEnabled, inTurn, isCommon, type ModelOption, type SubsessionNote, type SubsessionSetup, type Workspace, asyncAnswerText, composeAnnotationRefs, composeRoleUpdate, formContent, type Attachment, type SessionOptions, type ProfileChoices, type ApprovalDecision, type ForkRequest, type ForkTurn, type Id, type Session, type SessionItem } from "@amo-studio/protocol";
import type { SendMode, SendOptions } from "../../runtime/runtime.js";
import { notPurging } from "../../core/purging.js";
import { HostError, isRemoteCopy, optionValue, boundedText } from "../../core/shared.js";
import { FOR_PERSON_KEY, REPORT_PERSON_KEY, REPORT_WHEN_KEY } from "../../core/shared.js";
import { readSquads, personTyped, memberOfLead } from "../../core/squads.js";
import { startedPeer } from "../../core/owner.js";
import type { Store } from "../../store/store.js";
import { questionReply } from "./question-reply.js";
import { SessionTerminals } from "./terminals.js";
import { isPeerRuntime, widerPermission, peerPermission, PERMISSIONS, PERMISSION_LEVELS, type PermissionLevel } from "./peer-permissions.js";
import type { PeerInput } from "../model-selection/launch.js";
import { launchQuota } from "../model-selection/preflight.js";
import { deliveryId } from "../model-selection/records.js";
export { peerPermission } from "./peer-permissions.js";
import { roleUpdate } from "../../core/role.js";
import { tracksHint } from "../../core/tracks.js";
import { whiteboardHint, readWhiteboard } from "../../core/whiteboard.js";
import { readReviewProgress, reviewProgressHint } from "../../core/reviewprogress.js";
import { coworkHint } from "../../core/cowork.js";
import { fillDefaults, readModelPrefs } from "../../core/model-prefs.js";
import { SessionInbox } from "./inbox.js";
import { readSetups, rememberSetups } from "./setups.js";
import { forkTurns, itemsThrough } from "./fork.js";
import { newId, type SessionItemInput } from "../../store/store.js";

export class SessionPeerModels extends SessionTerminals {
  protected async validatePeerReuse(fromSessionId:Id,target:Session,input:PeerInput,into?:Id|{squadId:Id},initialPermission?:string):Promise<void>{
    const from=this.requireSession(fromSessionId);
    const taskId=typeof into==="string"?into:typeof into==="object"?null:from.taskId;
    const task=taskId?this.requireTask(taskId):null;
    const workspace=input.workspace?this.workspaceByRef(input.workspace):this.requireLiveWorkspace(task?.workspaceId??from.workspaceId);
    if(target.workspaceId!==workspace.id)throw new HostError("bad_request","复用会话不在本次指定的工作目录里。");
    const remote=task?this.f.remote.grants.limitDelegation(task.id,{profileId:target.profileId,elsewhere:workspace.id!==task.workspaceId}):null;
    if(remote?.note)throw new HostError("bad_request","复用会话的型号不在当前远程授权范围内。");
    // Creation defaults are not a ceiling on later work explicitly authorized by the caller.
    const setup=this.setupOf(fromSessionId,input.setup);
    const requested=setup?.permission??input.permission;
    const level=requested===undefined?null:PERMISSION_LEVELS.find(p=>p===requested);
    if(level===undefined)throw new HostError("bad_request","permission 无效。");
    if(!isPeerRuntime(target.runtime))return;
    // Native defaults describe an existing session; config.choices includes prefs for future sessions.
    const choices=await this.runtime.choices(target.profileId);
    const permission=target.options.permission??choices.defaultPermission;
    const caller=await this.peerCaller(from);
    // peerPermission(null level) selects creation defaults, not the caller's cross-runtime authority.
    const explicit=initialPermission??(level!==null?await this.peerPermission(from,target.profileId,level,!!setup?.permission):undefined);
    const authority=explicit!==undefined?{runtime:target.runtime,permission:explicit}:caller??{runtime:target.runtime,permission:choices.defaultPermission};
    if(widerPermission(target.runtime,permission,authority.runtime,authority.permission)||remote?.permission&&widerPermission(target.runtime,permission,target.runtime,remote.permission))throw new HostError("bad_request","复用会话权限比本次允许的权限宽，请选择合适会话或新开。");
  }
  async preflightContinuation(fromSessionId:Id,target:Session,itemId?:string):Promise<void>{
    const identity=target.options.governance;
    const pending=target.pendingHandoff;
    const profileId=pending?.profileId??target.profileId;
    const choices=await this.runtime.choices(profileId);
    const options=pending?fillDefaults(pending.options,choices,readModelPrefs(this.store)[profileId]):target.options;
    const actual={...target,profileId,runtime:pending?.runtime??target.runtime,options};
    const initialPermission=!pending&&identity&&identity.callerId===fromSessionId&&identity.receipt.profileId===actual.profileId&&actual.runtime===target.runtime&&itemId===deliveryId(fromSessionId,identity.receipt.requestId)?identity.permissionFromPerson:undefined;
    await this.validatePeerReuse(fromSessionId,actual,{workspace:actual.workspaceId},actual.taskId??(actual.squadId?{squadId:actual.squadId}:undefined),initialPermission);
    await launchQuota(this.host,actual.profileId,actual.options.model??this.requireProfile(actual.profileId).model??choices.models.find(m=>m.isDefault)?.id??"",false,this.f.channels);
  }
  protected async peerPermission(from: Session, profileId: Id, level: PermissionLevel | null, personChose = false): Promise<string | undefined> {
    const runtime = this.requireProfile(profileId).runtime;
    if (!isPeerRuntime(runtime)) return undefined;
    const choices = await this.f.config.choices(profileId).catch(() => null);
    if (personChose && level) return peerPermission(null, runtime, level, choices);
    return peerPermission(await this.peerCaller(from), runtime, level, choices);
  }
  private async peerCaller(from:Session) {
    if(!isPeerRuntime(from.runtime))return null;
    const permission=from.options.permission||(await this.runtime.choices(from.profileId).catch(()=>null))?.defaultPermission;
    return permission?{runtime:from.runtime,permission}:null;
  }

  /**
   * A session an agent sets up for later (duty_save, 2026-10-31): model, permission and effort as session_start takes
   * them; the permission left out is the caller's own (an unattended session that asks would wait for nobody).
   */
  async optionsFor(fromSessionId: Id, input: { model?: unknown; permission?: unknown; effort?: unknown }): Promise<{ profileId: Id; options: SessionOptions }> {
    const from = this.requireSession(fromSessionId);
    const picked: { profileId: Id; model?: string } = typeof input.model === "string" && input.model.trim() ? await this.modelByRef(input.model.trim()) : { profileId: from.profileId };
    let options: SessionOptions = picked.model ? { model: picked.model } : {};
    let level: PermissionLevel | null = null;
    if (input.permission !== undefined && input.permission !== null && input.permission !== "") {
      level = PERMISSION_LEVELS.find((l) => l === input.permission) ?? null;
      if (!level) throw new HostError("bad_request", `permission must be one of: ${PERMISSION_LEVELS.join(", ")}`);
    }
    const permission = await this.peerPermission(from, picked.profileId, level);
    if (permission) options = { ...options, permission };
    if (typeof input.effort === "string" && input.effort.trim()) options = { ...options, effort: await this.effortFor(picked.profileId, picked.model, input.effort.trim()) };
    return { profileId: picked.profileId, options };
  }

  /** session_start's `setup`: the 子会话设定 of that name sent to the caller (null when none is asked for). */
  protected setupOf(fromId: Id, name: unknown): SubsessionSetup | null {
    if (name === undefined || name === null || name === "") return null;
    if (typeof name !== "string") throw new HostError("bad_request", "setup must be the name of a 子会话设定, e.g. 子会话·Opus·high");
    const want = name.trim().replace(/^@/, "");
    const all = readSetups(this.store, fromId);
    const hit = all.find((s) => s.name === want);
    if (hit) return hit;
    throw new HostError(
      "bad_request",
      all.length
        ? `没有叫「${want}」的子会话设定。人发给你的有：${all.map((s) => `「${s.name}」`).join("、")}`
        : `没有叫「${want}」的子会话设定：人还没在发给你的消息里 @ 过子会话。去掉 setup，自己用 model、effort 开。`,
    );
  }

  /**
   * 设置 → 子会话's defaults for a model as a sub-session: its own entry's (the account's entry is the default model's
   * own), else the account's fast and permission (an effort only fits the list of the model it was set for).
   */
  protected noteDefaults(profileId: Id, model: string | null): Pick<SubsessionNote, "effort" | "fast" | "permission"> {
    const notes = this.f.config.subsessionNotes().filter((n) => n.profileId === profileId);
    const own = notes.find((n) => (n.model ?? null) === model);
    const account = notes.find((n) => n.model === null);
    const fast = own?.fast ?? account?.fast;
    const permission = own?.permission ?? account?.permission;
    return { ...(own?.effort ? { effort: own.effort } : {}), ...(fast !== undefined ? { fast } : {}), ...(permission ? { permission } : {}) };
  }

  /** The model a session of `profileId` would run (the chosen one, else the profile's default), as its CLI lists it. */
  protected async modelOption(profileId: Id, chosen: string | undefined): Promise<ModelOption | undefined> {
    const choices = await this.f.config.choices(profileId).catch(() => null);
    if (!choices?.models.length) return undefined;
    const model = chosen ?? fillDefaults({}, choices, readModelPrefs(this.store)[profileId]).model;
    return choices.models.find((m) => m.id === model) ?? choices.models.find((m) => m.isDefault) ?? choices.models[0];
  }

  /** Keeps 子会话设定 sent with a message to this session (POST /api/sessions/:id/messages, a task's first session). */
  rememberSetups(sessionId: Id, setups: readonly SubsessionSetup[]): void {
    this.requireSession(sessionId);
    for (const s of setups) this.requireProfile(s.profileId);
    rememberSetups(this.store, sessionId, setups);
  }

  async effortFor(profileId: Id, chosen: string | undefined, want: string): Promise<string> {
    const choices = await this.f.config.choices(profileId).catch(() => null);
    if (!choices?.models.length) return want;
    const model = chosen ?? fillDefaults({}, choices, readModelPrefs(this.store)[profileId]).model;
    const runs = choices.models.find((m) => m.id === model) ?? choices.models.find((m) => m.isDefault) ?? choices.models[0]!;
    const name = `${this.requireProfile(profileId).label}（${runs.label}）`;
    if (!runs.efforts.length) throw new HostError("bad_request", `${name} 没有思考强度可选，去掉 effort 再开`);
    const hit = runs.efforts.find((e) => e.toLowerCase() === want.toLowerCase());
    if (!hit) throw new HostError("bad_request", `${name} 的 effort 只能是：${runs.efforts.join(", ")}`);
    return hit;
  }

  /**
   * An agent's model (session_start, task_plan_propose; 2026-10-26: 「@ 开子会话」 picks a model of an account, not only
   * the account): a model profile as amo_whoami names it; or "<profile>/<model>", one of that profile's models by id or
   * name; or a model's id or name in any profile's list (the first profile that has it).
   */
  async modelByRef(ref: string): Promise<{ profileId: Id; model?: string }> {
    try {
      return { profileId: this.host.profileByRef(ref).id };
    } catch (err) {
      const slash = ref.indexOf("/");
      const named = slash > 0 ? this.profiles.find((p) => !p.hidden && [p.id, p.label].some((x) => x.toLowerCase() === ref.slice(0, slash).trim().toLowerCase())) : undefined;
      const want = (named ? ref.slice(slash + 1) : ref).trim().toLowerCase();
      for (const p of named ? [named] : this.profiles.filter((x) => !x.hidden)) {
        const choices = await this.f.config.choices(p.id).catch(() => null);
        const m = choices?.models.find((x) => x.id.toLowerCase() === want || x.label.toLowerCase() === want);
        if (m) return m.isDefault ? { profileId: p.id } : { profileId: p.id, model: m.id };
      }
      if (named) throw new HostError("bad_request", `${named.label} 没有型号 ${ref.slice(slash + 1).trim()}`);
      throw err;
    }
  }

  /** A live project (or the common space) by id, name or folder path, as project_context lists them. */
  workspaceByRef(ref: unknown): Workspace {
    if (typeof ref !== "string") throw new HostError("bad_request", "workspace must be a project's name, id or path");
    const want = ref.trim();
    const norm = (p: string) => resolve(p).replace(/[\\/]+$/, "").toLowerCase();
    const live = this.store.listWorkspaces().filter((w) => !w.archivedAt);
    const byId = live.find(w => w.id === want);
    const byPath = live.find(w => norm(w.path) === norm(want));
    const explicitPath = isAbsolute(want) || /[\\/]/.test(want);
    const names = live.filter(w => w.name.toLowerCase() === want.toLowerCase());
    if (!byId && !(explicitPath && byPath) && names.length > 1) throw new HostError("bad_request", `项目名「${want}」不唯一，请用项目 id 或完整目录：${names.map(w => `${w.id} (${w.path})`).join("、")}`);
    const found = byId ?? (explicitPath ? byPath : undefined) ?? names[0] ?? byPath;
    if (!found) throw new HostError("bad_request", `未登记项目「${want}」(project not found)。请用已登记项目 id/目录；已获登记授权时可调用 project_add 走现有批准流程。登记不是目录写锁。已有项目：${live.filter((w) => !isCommon(w)).map((w) => w.name).join(", ")}`);
    return found;
  }

}
