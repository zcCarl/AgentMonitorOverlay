import { providerUsage, zeroUsage, type ClaudeCallUsage, type ProviderUsage } from "./turn-usage.js";
export interface RecoveredCall { id:string; model:string; usage:ClaudeCallUsage; firstLine:number; lastLine:number }
export function recoverCalls(text:string,sessionRef:string,from:number,to:number):{usage:ClaudeCallUsage;calls:RecoveredCall[]}{
  const calls=new Map<string,RecoveredCall>();
  let line=0;
  for(const raw of text.split("\n")){
    line++;
    let r:{type?:string;sessionId?:string;timestamp?:string;parent_tool_use_id?:string;isSidechain?:boolean;message?:{id?:string;model?:string;usage?:ProviderUsage}};
    try{r=JSON.parse(raw);}catch{continue;}
    const at=Date.parse(r.timestamp??"");const m=r.message;
    if(r.type!=="assistant" || r.sessionId!==sessionRef || r.parent_tool_use_id || r.isSidechain || !Number.isFinite(at) || at<from || at>=to || !m?.id || !m.usage || !m.model || m.model==="<synthetic>")continue;
    const u=providerUsage(m.usage),old=calls.get(m.id);
    if(old){for(const k of ["input","cacheWrite","cacheRead","output"] as const)old.usage[k]=Math.max(old.usage[k],u[k]);old.lastLine=line;}
    else calls.set(m.id,{id:m.id,model:m.model,usage:u,firstLine:line,lastLine:line});
  }
  const usage=zeroUsage();for(const c of calls.values())for(const k of ["input","cacheWrite","cacheRead","output"] as const)usage[k]+=c.usage[k];
  return{usage,calls:[...calls.values()]};
}
