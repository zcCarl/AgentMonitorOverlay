import type { TurnUsage } from "@amo-studio/protocol";
import type { Store } from "../../store/store.js";
export interface ClaudeCallUsage { input:number; cacheWrite:number; cacheRead:number; output:number }
export type ProviderUsage={input_tokens?:number;output_tokens?:number;cache_read_input_tokens?:number|null;cache_creation_input_tokens?:number|null};
const keys=["input","cacheWrite","cacheRead","output"] as const;
export const zeroUsage=():ClaudeCallUsage=>({input:0,cacheWrite:0,cacheRead:0,output:0});
const count=(n:unknown)=>typeof n==="number" && Number.isFinite(n) ? Math.max(0,Math.floor(n)):0;
export const providerUsage=(u:ProviderUsage):ClaudeCallUsage=>({input:count(u.input_tokens),cacheWrite:count(u.cache_creation_input_tokens),cacheRead:count(u.cache_read_input_tokens),output:count(u.output_tokens)});
export function recordCallUsage(store:Store,sessionId:string,turnId:string,messageId:string,usage:ClaudeCallUsage,model:string):void{
  if(!messageId || model==="<synthetic>")return;
  store.transaction(()=>{
    const old=store.db.prepare("SELECT body FROM claude_call_usage WHERE session_id=? AND turn_id=? AND message_id=?").get(sessionId,turnId,messageId) as {body:string}|undefined;
    const prior:ClaudeCallUsage=old?JSON.parse(old.body):zeroUsage();
    const next=Object.fromEntries(keys.map(k=>[k,Math.max(count(prior[k]),count(usage[k]))]));
    store.db.prepare("INSERT INTO claude_call_usage(session_id,turn_id,message_id,model,body) VALUES(?,?,?,?,?) ON CONFLICT(session_id,turn_id,message_id) DO UPDATE SET body=excluded.body").run(sessionId,turnId,messageId,model,JSON.stringify(next));
  });
}
/** Move a provisional response without losing counters already confirmed by its stream. */
export function mergeCallUsage(store:Store,sessionId:string,turnId:string,fromId:string,toId:string,usage:ClaudeCallUsage,model:string):void{
  store.transaction(()=>{
    const old=store.db.prepare("SELECT body FROM claude_call_usage WHERE session_id=? AND turn_id=? AND message_id=?").get(sessionId,turnId,fromId) as {body:string}|undefined;
    if(old)recordCallUsage(store,sessionId,turnId,toId,JSON.parse(old.body) as ClaudeCallUsage,model);
    recordCallUsage(store,sessionId,turnId,toId,usage,model);
    if(fromId!==toId)store.db.prepare("DELETE FROM claude_call_usage WHERE session_id=? AND turn_id=? AND message_id=?").run(sessionId,turnId,fromId);
  });
}
export function settleTurnUsage(store:Store,sessionId:string,turnId:string,final:ClaudeCallUsage|null,hasChildren=false):{usage:ClaudeCallUsage;status:"confirmed"|"partial";source:"responses"|"result"}{
  const rows=store.db.prepare("SELECT body FROM claude_call_usage WHERE session_id=? AND turn_id=?").all(sessionId,turnId) as Array<{body:string}>;
  const total=zeroUsage();for(const row of rows){const u=JSON.parse(row.body) as ClaudeCallUsage;for(const k of keys)total[k]+=count(u[k]);}
  // A rejected/synthetic result may be zero even though earlier calls succeeded.
  // A parent SDK result can include child agents, whose own turns are already counted separately.
  // Keep the independent response ledger rather than guess which aggregate fields overlap.
  if(final && !hasChildren && keys.every(k=>count(final[k])>=total[k]))return{usage:final,status:"confirmed",source:"result"};
  return{usage:total,status:"partial",source:"responses"};
}
export function asTurnUsage(u:ClaudeCallUsage,status:TurnUsage["status"],source:TurnUsage["source"]):TurnUsage{
  return{input:u.input+u.cacheWrite+u.cacheRead,cachedInput:u.cacheRead,cacheWrite:u.cacheWrite,output:u.output,reasoning:0,status,source};
}
