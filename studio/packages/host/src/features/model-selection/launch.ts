import { activeRules, assertModelAllowed } from "./rules.js";
import { launchQuota } from "./preflight.js";
import { z } from "zod";
import { inTurn, sameSelectionModel, type ChannelBalance, type AgentSelection, type TierChoice, type SelectionReceipt, type Session, type SessionOptions } from "@amo-studio/protocol";
import type { FeatureHost } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import { startedPeer } from "../../core/owner.js";
import { governanceSnapshot, selectionReady } from "./policy.js";
import { catalogSnapshot, currentUsage } from "./catalog.js";
import { assessQuota } from "./quota.js";
import { deliveryId, readDelegation, requestHash, saveDelegation, type DelegationRecord } from "./records.js";
import { assertDelegationAccepted, delegationStatus } from "../sessions/delegation-delivery.js";

export const selectionSchema = z.object({ requestId: z.string().min(1).max(100), catalogId: z.string().min(1), tier: z.enum(["A","B","C"]), profileId: z.string(), model: z.string().min(1), reason: z.string().trim().min(1).max(500), ruleOverride: z.string().trim().min(1).max(500).optional().describe("Required for any model other than the configured tier's first choice, including a listed fallback."), reuseSessionId: z.string().optional(), newSessionReason: z.string().max(500).optional() });
type Host = FeatureHost<"config">;
export interface PeerInput { text?: unknown; model?: unknown; effort?: unknown; selection?: unknown; setup?: unknown; [key: string]: unknown }
function deviationFromFirst(first: TierChoice | undefined, selection: AgentSelection): string | undefined {
  if (!first || sameSelectionModel(first, selection)) return undefined;
  const preferred = `${first.profileId}/${first.model}`;
  if (!selection.ruleOverride) throw new HostError("bad_request", `该档首选是 ${preferred}，选备选或其他型号请在 selection.ruleOverride 写原因。`);
  return `偏离规则：该档首选 ${preferred}；原因：${selection.ruleOverride}`;
}
export function prepareSelection(host: Host, callerId: string, input: PeerInput): { selection: AgentSelection; receipt: SelectionReceipt } | null {
  const state = governanceSnapshot(host.store);
  if (!selectionReady(host.store,callerId) || state.policy.mode === "legacy") {
    if(input.selection!==undefined&&input.selection!==null)throw new HostError("conflict","自主选型当前未生效，尚未创建任务或派活；请按现有方式显式指定 model，或安全重连后再选择。");
    return null;
  }
  if(typeof input.setup === "string" && input.setup.trim())return null;
  const result = selectionSchema.safeParse(input.selection);
  if (!result.success && result.error.issues.some(issue => issue.path[0] === "ruleOverride")) throw new HostError("bad_request", "selection.ruleOverride 须填写非空原因，最多 500 字。");
  if (!result.success) throw new HostError("bad_request", "selection_required：请先调用 model_catalog，按任务选择具体型号，传 selection（requestId、catalogId、tier、profileId、model、reason）。");
  const selection = result.data;
  const rules = activeRules(host);
  assertModelAllowed(rules, selection);
  const snap = catalogSnapshot(host,callerId,selection.catalogId);
  const candidate = snap.candidates.find(c => c.profileId === selection.profileId && c.model === selection.model);
  if (!candidate || !host.profiles.some(p => p.id === selection.profileId && !p.hidden)) throw new HostError("bad_request", "所选型号不在本次许可目录中，请重新读取 model_catalog。");
  if(candidate.verified===false)throw new HostError("conflict","refresh_required：当前账号型号探测失败，请刷新目录，不能把内置回退列表当作已验证能力。");
  const quota = assessQuota(currentUsage(host,selection.profileId), selection.model, Date.now(),state.policy);
  if (quota.state === "blocked") throw new HostError("conflict", `quota_blocked：${quota.reason} 请在 model_catalog 中选择能力合适的其他型号。`);
  const list = rules.tiers[selection.tier];
  const entry = list.find(m => sameSelectionModel(m, selection));
  const deviation = deviationFromFirst(list[0], selection);
  const own = host.config.subsessionNotes().find(n => n.profileId === selection.profileId && (n.model === selection.model || n.model===null&&candidate.isDefault));
  const effort = [own?.effort, entry?.effort, "high", candidate.defaultEffort].find((value): value is string => !!value && candidate.efforts.includes(value));
  const notes = [...(quota.reason ? [quota.reason] : []), ...(!candidate.efforts.includes("high") ? [`该型号不支持 high，使用${effort ?? "型号原生默认（无强度参数）"}。`] : [])];
  if (!selection.reuseSessionId && !selection.newSessionReason?.trim()) throw new HostError("bad_request", "新开会话请写 selection.newSessionReason，先判断已有同任务会话是否适合复用。");
  return { selection, receipt: { requestId: selection.requestId, source: "agent", tier: selection.tier, profileId: selection.profileId, model: selection.model, effort, reason: selection.reason, deviation, action: selection.reuseSessionId ? "reused" : "started", notes } };
}
const running = new WeakMap<object, Map<string, {hash:string;promise:Promise<Session>}>>();
export async function runSelectedPeer(host: Host, callerId: string, input: PeerInput, into: string | { squadId: string } | undefined, hooks: {
  channels: {cachedBalance(id:string):ChannelBalance|null;balance(id:string,refresh:boolean):Promise<ChannelBalance>};
  create(input: PeerInput, identity?: SessionOptions["governance"], existingId?: string): Promise<Session>;
  person(): Promise<{profileId:string;model:string;effort?:string}|null>;
  validateReuse(target:Session):Promise<void>;
  paused(id: string): boolean;
  send(id: string, text: string, itemId: string): Promise<{ delivered: boolean }>;
}): Promise<Session> {
  const enabled = governanceSnapshot(host.store);
  const parsed = selectionSchema.safeParse(input.selection);
  const requestId = parsed.success ? parsed.data.requestId : typeof input.requestId === "string" && input.requestId.length<=100 ? input.requestId : null;
  const existing = requestId ? readDelegation(host.store,callerId,requestId) : null;
  if ((!selectionReady(host.store,callerId) || enabled.policy.mode === "legacy") && !existing) {
    if(input.selection!==undefined&&input.selection!==null)throw new HostError("conflict","自主选型当前未生效，尚未执行派活。请按现有方式显式指定 model，或等待会话安全重连后再读取 model_catalog。");
    return hooks.create(input);
  }
  const person = input.setup ? await hooks.person() : null;
  if(person && !requestId)throw new HostError("bad_request","requestId_required：用户指定型号也需要 requestId，避免超时重试重复派活；无需再选择型号。");
  if (!person && !parsed.success) { prepareSelection(host,callerId,input); throw new HostError("bad_request","selection_required"); }
  const selection:AgentSelection = person ? {requestId:requestId!,catalogId:"person",tier:parsed.success?parsed.data.tier:"B",profileId:person.profileId,model:person.model,reason:"按用户的子会话设定",...(parsed.success&&parsed.data.reuseSessionId?{reuseSessionId:parsed.data.reuseSessionId}:{})} : parsed.success ? parsed.data : (()=>{throw new HostError("bad_request","selection_required");})();
  const key = `${callerId}/${selection.requestId}`;
  // A refreshed catalog is not a change to the work itself.
  const hash = requestHash([callerId,into,{...input,selection:{...selection,catalogId:undefined}}]);
  let rows = running.get(host.store); if (!rows) running.set(host.store,rows=new Map());
  const old = readDelegation(host.store,callerId,selection.requestId);
  if (old && old.hash !== hash) throw new HostError("conflict","requestId 已用于另一份派活内容。");
  const pending=rows.get(key);
  if(pending){if(pending.hash!==hash)throw new HostError("conflict","requestId 已用于另一份派活内容。");return pending.promise;}
  const work = (async () => {
    const record: DelegationRecord = old ?? (() => {
      const receipt:SelectionReceipt=person?{requestId:selection.requestId,source:"person",profileId:person.profileId,model:person.model,effort:person.effort,reason:"按用户的子会话设定",action:selection.reuseSessionId?"reused":"started",notes:[]}:prepareSelection(host,callerId,input)!.receipt;
      const row = { callerId, requestId: selection.requestId, hash, receipt, state: "prepared" as const };
      saveDelegation(host.store,row); return row;
    })();
    const saved = record.sessionId ? host.store.getSession(record.sessionId) : host.store.listSessions().find(s => s.options.governance?.callerId === callerId && s.options.governance.receipt.requestId === selection.requestId);
    const itemId=deliveryId(callerId,selection.requestId);
    const delivery=delegationStatus(host.store.getItem(itemId));
    if(saved&&(delivery==="delivered"||delivery==="queued"))return saved;
    if(saved&&delivery==="unknown")assertDelegationAccepted(host.store.getItem(itemId));
    const quota=await launchQuota(host,record.receipt.profileId,record.receipt.model,true,hooks.channels);
    if(record.receipt.source==="agent"){
      const choices=await host.config.choices(record.receipt.profileId);
      if(choices.verified===false || !choices.models.some(m=>m.id===record.receipt.model))throw new HostError("conflict","refresh_required：该账号已无法确认所选型号，请刷新目录后重新选择。");
    }
    const checkCurrentRule = () => {
      if (record.receipt.source !== "agent") return;
      const rules = activeRules(host);
      assertModelAllowed(rules, record.receipt);
      record.receipt.deviation = deviationFromFirst(rules.tiers[selection.tier][0], selection);
    };
    checkCurrentRule();
    if(quota?.reason && !record.receipt.notes.includes(quota.reason)) record.receipt.notes.push(quota.reason);
    const caller = host.store.getSession(callerId);
    if (!caller || caller.archivedAt) throw new HostError("bad_request","调用会话不存在或已归档。");
    let session: Session;
    if (selection.reuseSessionId) {
      const target = host.store.getSession(selection.reuseSessionId);
      const squadId = typeof into === "object" ? into.squadId : into ? undefined : caller.squadId;
      const taskId = squadId ? null : typeof into === "string" ? into : caller.taskId;
      if (!target || target.archivedAt || target.id === callerId || !(!!taskId && target.taskId === taskId || !!squadId && target.squadId === squadId) || !startedPeer(caller,target)) throw new HostError("bad_request","不能复用该会话：任务、目录或调用权限不匹配。");
      await hooks.validateReuse(target);
      if(target.pendingHandoff)throw new HostError("conflict","该会话有用户预选的模型交接；请通过 session_send 尊重该选择，或等交接完成后重新读取型号目录。");
      if (hooks.paused(target.id) || target.status === "interrupted") throw new HostError("conflict","该会话已被用户停止，不能自动恢复。");
      if (target.profileId !== record.receipt.profileId || target.options.model !== record.receipt.model || target.options.effort !== record.receipt.effort) throw new HostError("conflict","复用不能悄悄改变目标会话的型号或强度，请选择匹配的会话。");
      checkCurrentRule();
      session = target;
      record.receipt.action = inTurn(target.status) ? "queued" : "reused";
      record.sessionId = target.id; record.state = "created"; saveDelegation(host.store,record);
      await hooks.send(target.id,String(input.text ?? ""),deliveryId(callerId,selection.requestId));
    } else {
      const adjusted = { ...input, model: `${record.receipt.profileId}/${record.receipt.model}`, effort: record.receipt.effort, fast: false, report: input.report ?? "handoff" };
      session = await hooks.create(adjusted,{callerId,receipt:record.receipt},saved?.id);
    }
    const receiptId=`i-selection-${requestHash([callerId,selection.requestId]).slice(0,32)}`;
    if(!host.store.getItem(receiptId)){
      const r=record.receipt;
      const item=host.store.appendItem({id:receiptId,sessionId:session.id,type:"notice",level:r.deviation || r.notes.some(n=>n.includes("已用"))?"warning":"info",createdAt:new Date().toISOString(),message:`${r.source==="person"?"按用户设定":"AI 自主选型"}：${r.tier?`${r.tier} 档 · `:""}${r.model||"渠道默认"} · ${r.effort??"型号默认"} · ${r.action==="started"?"新会话":r.action==="queued"?"排队续发":"复用会话"}。${r.reason}${r.deviation?`\n${r.deviation}`:""}${r.notes.length?`\n${r.notes.join("\n")}`:""}`});
      host.publish({type:"item.appended",item});
    }
    record.sessionId = session.id; record.state=assertDelegationAccepted(host.store.getItem(itemId)); saveDelegation(host.store,record);
    return host.store.getSession(session.id)!;
  })();
  rows.set(key,{hash,promise:work});
  try { return await work; } finally { rows.delete(key); }
}
