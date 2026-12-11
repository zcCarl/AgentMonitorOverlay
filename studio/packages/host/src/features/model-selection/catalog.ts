import { SELECTION_TIERS, sameSelectionModel, type SelectionRules } from "@amo-studio/protocol";
import { activeRules, modelRule, RULES_KEY } from "./rules.js";
import { createHash } from "node:crypto";
import type { AccountUsage, ModelCandidate, SelectionCatalog } from "@amo-studio/protocol";
import type { FeatureHost } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import { startedPeer } from "../../core/owner.js";
import { governanceSnapshot } from "./policy.js";
import { assessQuota } from "./quota.js";

type Host = FeatureHost<"config" | "channels">;
type Snapshot = { at: number; stamp: string; rules: Pick<SelectionRules, "text" | "tiers">; id: string; candidates: ModelCandidate[] };
const cache = new WeakMap<object, Map<string, Snapshot>>();
const pending = new WeakMap<object, Map<string, Promise<Snapshot>>>();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
export function catalogStamp(host: FeatureHost<"config">, callerId: string): string {
  return hash([host.store.getKv(RULES_KEY)?.value,host.profiles, host.config.subsessionNotes(), host.config.settings().modelPrefs, governanceSnapshot(host.store), host.store.getSession(callerId)?.options.permission,host.store.getKv("settings:claude-accounts")?.value,host.store.getKv("settings:claude-login")?.value,host.profiles.map(p=>{const u=host.runtime.cachedUsage?.(p.id);return Array.isArray(u)?u.map(x=>[x.account?.id,x.account?.current]):u?.account?.id;})]);
}
export function catalogSnapshot(host: FeatureHost<"config">, callerId: string, id: string): Snapshot {
  const row = cache.get(host.store)?.get(callerId);
  if (!row || row.id !== id || row.stamp !== catalogStamp(host, callerId) || Date.now() - row.at > 60000) throw new HostError("conflict", "refresh_required：型号目录已变化或过期，请重新读取 model_catalog。");
  return row;
}
export function currentUsage(host: FeatureHost, profileId: string): AccountUsage | null {
  const u = host.runtime.cachedUsage?.(profileId);
  const selected = Array.isArray(u) ? u.find(x => !x.account || x.account.current) : u;
  if (!selected) return null;
  // Credentials and account email/name have no place in the model's routing context.
  const { account: _account, ...shown } = selected;
  return shown;
}
export async function catalogFor(host: Host, callerId: string, query: { profileId?: string; cursor?: string; reusableCursor?:string; refresh?: boolean }): Promise<SelectionCatalog> {
  const caller = host.store.getSession(callerId);
  if (!caller || caller.archivedAt || caller.kind === "sub" || caller.runtime === "remote") throw new HostError("bad_request", "没有可派活的会话身份。");
  const policy = governanceSnapshot(host.store);
  if (!policy.enabled) throw new HostError("bad_request", "请先开启测试功能「AI 自主选型与额度优化」。");
  let rows = cache.get(host.store); if (!rows) cache.set(host.store, rows = new Map());
  const stamp = catalogStamp(host, callerId);
  let snapshot = rows.get(callerId);
  if (!snapshot || snapshot.stamp !== stamp || Date.now() - snapshot.at > 60000 || query.refresh) {
    let work = pending.get(host.store); if (!work) pending.set(host.store, work = new Map());
    let building = work.get(callerId + stamp);
    if (!building) {
      building = (async () => {
        const rules = activeRules(host);
        const profiles = host.profiles.filter(p => !p.hidden && p.runtime !== "remote");
        const candidates: ModelCandidate[] = [];
        for (let i = 0; i < profiles.length; i += 2) {
          await Promise.all(profiles.slice(i,i+2).map(async p => {
            if (query.refresh) await host.runtime.usage?.(p.id, true).catch(() => null);
            const choices = await host.config.choices(p.id).catch(() => null);
            const quota = currentUsage(host, p.id);
            const balance=host.channels.cachedBalance(p.id)??await host.channels.balance(p.id,false).catch(()=>null);
            for (const m of choices?.models ?? []) {
              const ref = { profileId: p.id, model: m.id };
              const rule = modelRule(rules, ref);
              if (rule === "blocked") continue;
              const tiers = SELECTION_TIERS.flatMap(tier => {
                const position = rules.tiers[tier].findIndex(choice => sameSelectionModel(choice, ref)) + 1;
                return position ? [{ tier, position }] : [];
              });
              const note = host.config.subsessionNotes().filter(n => n.profileId === p.id && (!n.model || n.model === m.id)).map(n => n.note).join("\n").slice(0,1500);
              const q = assessQuota(quota, m.id, Date.now(), policy.policy);
              const exhausted=balance?.ok && balance.remaining!==null && balance.remaining<=0 && Date.now()-Date.parse(balance.checkedAt)<5*60000;
              candidates.push({ rule, tiers, profileId: p.id, model: m.id, label: `${p.label} / ${m.label}`, efforts: m.efforts, defaultEffort: m.defaultEffort, isDefault:m.isDefault,source:choices?.source,verified:choices?.verified!==false,balance,note, availability: choices?.verified===false || exhausted || q.state === "blocked" ? "blocked" : q.state === "unknown" && !balance?.ok ? "unknown" : "available", quota, reason:choices?.verified===false?choices.sourceNote:exhausted?`渠道余额为 ${balance.remaining} ${balance.unit}`:q.reason??undefined });
            }
          }));
        }
        const names = new Intl.Collator("en", { numeric: true });
        candidates.sort((a, b) => {
          const first = a.tiers[0], second = b.tiers[0];
          if (first && second) return first.tier.localeCompare(second.tier) || first.position - second.position;
          if (first || second) return first ? -1 : 1;
          return Number(b.rule === "preferred") - Number(a.rule === "preferred") || names.compare(b.model, a.model) || a.profileId.localeCompare(b.profileId);
        });
        if (stamp !== catalogStamp(host, callerId)) throw new HostError("conflict", "refresh_required：目录读取期间规则或渠道已变化，请重新读取。");
        const at = Date.now();
        const next = { at, stamp, rules: { text: rules.text, tiers: rules.tiers }, id: hash([callerId,stamp,candidates,at]), candidates };
        rows!.set(callerId,next); return next;
      })();
      work.set(callerId + stamp,building);
      void building.finally(() => work!.delete(callerId + stamp)).catch(() => {});
    }
    snapshot = await building;
  }
  const offset = query.cursor ? Number(query.cursor) : 0;
  if (!Number.isInteger(offset) || offset < 0) throw new HostError("bad_request", "无效目录分页位置。");
  const candidates = snapshot.candidates.filter(c => !query.profileId || c.profileId === query.profileId);
  const reuseOffset=Number(query.reusableCursor??0);
  if(!Number.isInteger(reuseOffset)||reuseOffset<0)throw new HostError("bad_request","无效会话分页位置。");
  const owned=host.store.listSessions().filter(s=>s.id!==callerId&&!s.archivedAt&&startedPeer(caller,s)).sort((a,b)=>a.id.localeCompare(b.id));
  const reusable=owned.slice(reuseOffset,reuseOffset+30).map(s=>{
    const turn=host.store.findItems(s.id,"turn",{},{newest:true,limit:1})[0];
    const note=host.store.db.prepare("SELECT id,body FROM task_notes WHERE session_id=? AND json_extract(body,'$.kind')='handoff' ORDER BY created_at DESC LIMIT 1").get(s.id) as {id:string;body:string}|undefined;
    const reply=host.store.findItems(s.id,"agent",{streaming:false},{newest:true,limit:1})[0];
    return {sessionId:s.id,profileId:s.profileId,model:s.options.model??host.profiles.find(p=>p.id===s.profileId)?.model??"",status:s.status,item:s.title||null,context:turn?.type==="turn"?turn.usage?.context??null:null,summary:note?String(JSON.parse(note.body).text??"").slice(0,800):reply?.type==="agent"?reply.markdown.slice(0,800):null,reportRef:note?`note:${note.id}`:reply?`item:${reply.id}`:null};
  });
  return { id: snapshot.id, rules: snapshot.rules, createdAt: new Date(snapshot.at).toISOString(), candidates: candidates.slice(offset,offset+30), nextCursor: offset+30 < candidates.length ? String(offset+30) : null, reusable,nextReusableCursor:reuseOffset+30<owned.length?String(reuseOffset+30):null };
}
