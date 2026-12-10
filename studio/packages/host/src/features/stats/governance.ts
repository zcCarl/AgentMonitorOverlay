import type { GovernanceUsageRow } from "@amo-studio/protocol";
import type { Store } from "../../store/store.js";
export function governanceUsageRows(store:Store):GovernanceUsageRow[]{
  const rows=store.db.prepare(`SELECT i.session_id AS sessionId,s.title,s.profile_id AS fallbackProfile,s.options,i.body FROM items i JOIN sessions s ON s.id=i.session_id WHERE i.type='turn' AND json_extract(i.body,'$.usage') IS NOT NULL ORDER BY i.created_at`).all() as Array<{sessionId:string;title:string;fallbackProfile:string;options:string;body:string}>;
  const groups=new Map<string,GovernanceUsageRow>();
  for(const r of rows){
    const t=JSON.parse(r.body),u=t.usage;const profileId=t.profileId??"__unfrozen__",model=t.model??null,key=JSON.stringify([r.sessionId,profileId,model]);
    let g=groups.get(key);if(!g)groups.set(key,g={sessionId:r.sessionId,title:r.title,profileId,model,effort:t.effort??null,context:null,input:0,cacheWrite:0,cacheRead:0,output:0,partialTurns:0,recoveredTurns:0});
    g.input+=Math.max(0,(u.input??0)-(u.cachedInput??0)-(u.cacheWrite??0));g.cacheWrite+=u.cacheWrite??0;g.cacheRead+=u.cachedInput??0;g.output+=u.output??0;
    if(typeof u.context==="number")g.context=u.context;
    if(u.status==="partial")g.partialTurns++;if(u.status==="recovered"||u.source==="log")g.recoveredTurns++;
  }
  return[...groups.values()].sort((a,b)=>b.input+b.cacheRead+b.cacheWrite+b.output-(a.input+a.cacheRead+a.cacheWrite+a.output));
}
