import type { GovernanceUsageRow, TurnUsage } from "@amo-studio/protocol";
export interface UsageTurn {
  id: string; sessionId: string; seq: number; createdAt: string;
  profileId?: string; model?: string; effort?: string; usage: TurnUsage;
}
export function aggregateGovernance(turns: UsageTurn[], titles: ReadonlyMap<string, string>): GovernanceUsageRow[]{
  turns.sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.seq-b.seq);
  const groups=new Map<string,GovernanceUsageRow>();
  for(const t of turns){
    const u=t.usage;const profileId=t.profileId??"__unfrozen__",model=t.model??null,key=JSON.stringify([t.sessionId,profileId,model]);
    let g=groups.get(key);if(!g)groups.set(key,g={sessionId:t.sessionId,title:titles.get(t.sessionId)??"",profileId,model,effort:t.effort??null,context:null,input:0,cacheWrite:0,cacheRead:0,output:0,partialTurns:0,recoveredTurns:0});
    g.input+=Math.max(0,(u.input??0)-(u.cachedInput??0)-(u.cacheWrite??0));g.cacheWrite+=u.cacheWrite??0;g.cacheRead+=u.cachedInput??0;g.output+=u.output??0;
    if(typeof u.context==="number")g.context=u.context;
    if(u.status==="partial")g.partialTurns++;if(u.status==="recovered"||u.source==="log")g.recoveredTurns++;
  }
  return[...groups.values()].sort((a,b)=>b.input+b.cacheRead+b.cacheWrite+b.output-(a.input+a.cacheRead+a.cacheWrite+a.output));
}
