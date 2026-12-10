import type { AccountUsage, ChannelBalance } from "@amo-studio/protocol";
import type { FeatureHost } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import { governanceSnapshot } from "./policy.js";
import { assessQuota, type QuotaAssessment } from "./quota.js";
import { requestHash } from "./records.js";
const refreshed=new WeakMap<object,Map<string,number>>();
const refreshing=new WeakMap<object,Map<string,Promise<void>>>();
const snapshots=new WeakMap<object,Map<string,{usage:AccountUsage|null;balance:ChannelBalance|null}>>();
const pick=(u:AccountUsage|AccountUsage[]|null|undefined):AccountUsage|null=>Array.isArray(u)?u.find(x=>!x.account||x.account.current)??null:u??null;
/** Read-only quota refresh for the selected account; never starts a model turn. */
export async function launchQuota(host:FeatureHost,profileId:string,model:string,forceEnabled=false,channels?:{cachedBalance(id:string):ChannelBalance|null;balance(id:string,refresh:boolean):Promise<ChannelBalance>}):Promise<QuotaAssessment|null>{
  const state=governanceSnapshot(host.store);
  if(!state.enabled&&!forceEnabled)return null;
  let usage=pick(host.runtime.cachedUsage?.(profileId));
  let balance=channels?.cachedBalance(profileId)??null;
  const profile=host.profiles.find(p=>p.id===profileId);
  const identity=profile?.credentialId?`${profile.runtime}/${profile.provider}/${profile.credentialId}`:profile?.runtime==="claude"&&profile.provider==="anthropic"?`claude/${requestHash([host.store.getKv("settings:claude-accounts")?.value,host.store.getKv("settings:claude-login")?.value])}`:profileId;
  let shared=snapshots.get(host.store);if(!shared)snapshots.set(host.store,shared=new Map());
  let seen=refreshed.get(host.store);if(!seen)refreshed.set(host.store,seen=new Map());
  let active=refreshing.get(host.store);if(!active)refreshing.set(host.store,active=new Map());
  const pending=active.get(identity);
  if(pending)await pending;
  else if((!usage?.updatedAt||Date.now()-Date.parse(usage.updatedAt)>60000||balance&&Date.now()-Date.parse(balance.checkedAt)>60000)&&Date.now()-(seen.get(identity)??0)>60000){
    const work=(async()=>{
      usage=pick(await host.runtime.usage?.(profileId,true).catch(()=>null))??usage;
      balance=await channels?.balance(profileId,false).catch(()=>null)??balance;
      shared!.set(identity,{usage,balance});
      seen!.set(identity,Date.now());
    })();
    active.set(identity,work);
    try{await work;}finally{active.delete(identity);}
  }
  usage=pick(host.runtime.cachedUsage?.(profileId))??usage;balance=channels?.cachedBalance(profileId)??balance;
  const latest=shared.get(identity);
  if(latest?.usage&&(!usage?.updatedAt||Date.parse(latest.usage.updatedAt??"")>=Date.parse(usage.updatedAt)))usage=latest.usage;
  if(latest?.balance&&(!balance||Date.parse(latest.balance.checkedAt)>=Date.parse(balance.checkedAt)))balance=latest.balance;
  if(balance?.ok && balance.remaining!==null && balance.remaining<=0 && Date.now()-Date.parse(balance.checkedAt)<5*60000)throw new HostError("conflict",`quota_blocked：渠道余额为 ${balance.remaining} ${balance.unit}，请选择其他合适渠道或补充余额。`);
  const assessment=assessQuota(usage,model,Date.now(),state.policy);
  if(assessment.state==="blocked")throw new HostError("conflict",`quota_blocked：${assessment.reason} 型号保持不变；自动选型请重新读取 model_catalog 选择其他合适型号。`);
  return assessment;
}
