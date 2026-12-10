import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { SessionItem, UsageRecoveryPreview, UsageAmounts } from "@amo-studio/protocol";
import type { FeatureHost } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import { recoverCalls, type RecoveredCall } from "../../runtime/claude/usage-recovery.js";
import { asTurnUsage, recordCallUsage, zeroUsage } from "../../runtime/claude/turn-usage.js";
import { recoverySources } from "./recovery-sources.js";
import { governanceEnabled } from "../model-selection/policy.js";
type Host=FeatureHost<"claudeAccounts">;
type Turn=Extract<SessionItem,{type:"turn"}>;
interface Pending {preview:UsageRecoveryPreview;at:number;rows:Array<{turn:Turn;profileId:string;file:string;fingerprint:string;calls:RecoveredCall[]}>;applied?:{changed:number;unchanged:number}}
const previews=new WeakMap<object,Map<string,Pending>>();
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const add=(a:UsageAmounts,b:UsageAmounts)=>{for(const k of ["input","cacheWrite","cacheRead","output"] as const)a[k]+=b[k];};
const amounts=(t:Turn):UsageAmounts|null=>t.usage?{input:Math.max(0,t.usage.input-t.usage.cachedInput-(t.usage.cacheWrite??0)),cacheRead:t.usage.cachedInput,cacheWrite:t.usage.cacheWrite??0,output:t.usage.output}:null;
export async function previewUsageRecovery(host:Host,range:{from:unknown;to:unknown}):Promise<UsageRecoveryPreview>{
  if(!governanceEnabled(host.store))throw new HostError("bad_request","请先开启额度优化实验功能。");
  const from=Date.parse(String(range.from)),to=Date.parse(String(range.to));
  if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to||to-from>31*86400000)throw new HostError("bad_request","请选择最多 31 天的有效时间范围。");
  const preview:UsageRecoveryPreview={previewId:randomUUID(),matched:0,unmatched:0,before:zeroUsage(),after:zeroUsage(),changes:[],notes:[]};
  const pending:Pending={preview,at:Date.now(),rows:[]};
  const directories=new Map<string,string[]>();
  const sources=recoverySources(host);
  for(const source of sources){
    const s=source.session;
    const turns=host.store.findItems(s.id,"turn",{}).filter((t):t is Turn=>t.type==="turn").sort((a,b)=>a.startedAt.localeCompare(b.startedAt));
    const candidates=turns.filter(t=>t.bindingId===source.bindingId&&(!t.runtime||t.runtime==="claude")&&Date.parse(t.startedAt)>=from&&Date.parse(t.startedAt)<to&&t.state!=="running"&&(!t.usage||t.usage.status==="partial"||t.usage.status==="recovered"));
    if(!candidates.length)continue;
    const home=source.home;
    if(!home){preview.unmatched+=candidates.length;continue;}
    if(sources.some(other=>other.session.id!==s.id&&other.home===home&&other.runtimeRef===source.runtimeRef)){preview.unmatched+=candidates.length;preview.notes.push(`${s.title||s.id}：日志关联多个逻辑会话，未自动归属。`);continue;}
    let dirs=directories.get(home);if(!dirs){dirs=await readdir(join(home,"projects")).catch(()=>[]);directories.set(home,dirs);}
    const found:Array<{file:string;text:string}>=[];
    for(const dir of dirs){const file=join(home,"projects",dir,`${source.runtimeRef}.jsonl`);const text=await readFile(file,"utf8").catch(()=>null);if(text!==null)found.push({file,text});}
    if(found.length!==1){preview.unmatched+=candidates.length;preview.notes.push(`${s.title||s.id}：${found.length?"找到多份日志，未自动匹配":"未找到原始日志"}`);continue;}
    const {file,text}=found[0]!;
    for(const t of candidates){
      if(t.usage?.recoveryFingerprint===hash(text))continue;
      const next=turns[turns.indexOf(t)+1];
      // The range selects turns by start time. Recover the whole selected turn, never just the range's prefix.
      const end=Math.min(next?Date.parse(next.startedAt):Infinity,t.endedAt?Date.parse(t.endedAt)+1:Infinity);
      if(!Number.isFinite(end)){preview.unmatched++;continue;}
      const result=recoverCalls(text,source.runtimeRef,Date.parse(t.startedAt),end);
      if(!result.calls.length){preview.unmatched++;continue;}
      const before=amounts(t);const after=result.usage;
      // Never turn a partial record into a lower estimate because its log has missing tails.
      if(before&&after.input+after.cacheWrite+after.cacheRead<before.input+before.cacheWrite+before.cacheRead||before&&after.output<before.output){preview.unmatched++;continue;}
      preview.changes.push({sessionId:s.id,turnId:t.turnId,before,after,matchedMessages:result.calls.length,status:"partial",evidence:[{logPath:file,firstLine:Math.min(...result.calls.map(c=>c.firstLine)),lastLine:Math.max(...result.calls.map(c=>c.lastLine))}]});
      if(before)add(preview.before,before);add(preview.after,after);preview.matched++;
      pending.rows.push({turn:t,profileId:source.profileId,file,fingerprint:hash(text),calls:result.calls});
    }
  }
  if(preview.matched)preview.notes.push("日志恢复只确认已经找到的响应，尾部完整性尚未确认；保留 partial，日志追加后可再次预览补齐。");
  let map=previews.get(host.store);if(!map)previews.set(host.store,map=new Map());
  for(const [id,p] of map)if(Date.now()-p.at>30*60000)map.delete(id);
  map.set(preview.previewId,pending);return preview;
}
export async function applyUsageRecovery(host:Host,previewId:string):Promise<{changed:number;unchanged:number}>{
  if(!governanceEnabled(host.store))throw new HostError("bad_request","实验已关闭，不能应用新的补账。");
  const p=previews.get(host.store)?.get(previewId);if(!p||Date.now()-p.at>30*60000)throw new HostError("conflict","预览已过期，请重新预览。");
  if(p.applied)return{changed:0,unchanged:p.applied.changed+p.applied.unchanged};
  for(const row of p.rows){const text=await readFile(row.file,"utf8");const done=(p as Pending).applied;if(done)return{changed:0,unchanged:done.changed+done.unchanged};if(hash(text)!==row.fingerprint||JSON.stringify(host.store.getItem(row.turn.id))!==JSON.stringify(row.turn))throw new HostError("conflict","日志或用量已变化，请重新预览。");}
  const updated:SessionItem[]=[];
  host.store.transaction(()=>{
    if(p.applied)return;
    // Recheck together under the writer transaction: earlier file reads yielded to other requests.
    for(const row of p.rows)if(JSON.stringify(host.store.getItem(row.turn.id))!==JSON.stringify(row.turn))throw new HostError("conflict","用量在预览后发生变化，请重新预览。");
    for(const [i,row] of p.rows.entries()){
      for(const c of row.calls)recordCallUsage(host.store,row.turn.sessionId,row.turn.turnId,c.id,c.usage,c.model);
      updated.push(host.store.replaceItem({...row.turn,profileId:row.turn.profileId??row.profileId,runtime:"claude",model:row.turn.model??row.calls[0]?.model,usage:{...row.turn.usage,...asTurnUsage(p.preview.changes[i]!.after,"partial","log"),recoveryFingerprint:row.fingerprint}}));
    }
    p.applied={changed:updated.length,unchanged:0};
  });
  for(const item of updated)host.publish({type:"item.updated",item});
  return updated.length?p.applied!:{changed:0,unchanged:p.applied!.changed};
}
