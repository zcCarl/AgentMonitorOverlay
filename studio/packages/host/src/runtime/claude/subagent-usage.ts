import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SessionItem } from "@amo-studio/protocol";
import type { ClaudeCore } from "./core.js";
import type { Live } from "./live.js";
import { recordCallUsage, providerUsage, settleTurnUsage, asTurnUsage, type ProviderUsage } from "./turn-usage.js";

type Turn=Extract<SessionItem,{type:"turn"}>;
type Message={id?:string;model?:string;usage?:ProviderUsage};
export class ClaudeSubagentUsage {
  constructor(private readonly core:ClaudeCore){}
  start(child:string,live:Live):void {
    const s=this.core.requireSession(child);
    const item=this.core.appendItem(child,{type:"turn",turnId:randomUUID(),governance:true,bindingId:s.activeBindingId,profileId:s.profileId,runtime:"claude",effort:s.options.effort,state:"running",startedAt:this.core.now().toISOString()},{method:"agent/usage"});
    live.subUsage.set(child,{itemId:item.id,calls:new Map()});
  }
  count(child:string,live:Live,message:Message):boolean {
    const latest=this.core.store.findItems(child,"turn",{},{newest:true,limit:1})[0];
    if(!live.turn?.governance&&!(latest?.type==="turn"&&latest.governance))return false;
    if(!message.id||!message.usage||message.model==="<synthetic>")return true;
    const old=this.core.store.db.prepare("SELECT turn_id FROM claude_call_usage WHERE session_id=? AND message_id=? LIMIT 1").get(child,message.id) as {turn_id:string}|undefined;
    let turn=old?this.core.store.findItems(child,"turn",{turnId:old.turn_id})[0]:latest?.type==="turn"&&latest.state==="running"?latest:undefined;
    if(!turn){this.start(child,live);turn=this.core.store.findItems(child,"turn",{},{newest:true,limit:1})[0];}
    if(turn?.type!=="turn")return true;
    if(turn.state==="running")live.subUsage.set(child,{itemId:turn.id,calls:new Map()});
    this.record(turn,message,"responses");
    return true;
  }
  private record(turn:Turn,message:Message,source:"responses"|"log"):void {
    this.core.store.transaction(()=>{
      recordCallUsage(this.core.store,turn.sessionId,turn.turnId,message.id!,providerUsage(message.usage!),message.model??turn.model??"");
      const total=settleTurnUsage(this.core.store,turn.sessionId,turn.turnId,null);
      this.core.updateItem(turn.id,it=>it.type==="turn"?{...it,model:message.model??it.model,usage:asTurnUsage(total.usage,"partial",source)}:it);
      this.parentSummary(turn.sessionId);
    });
  }
  private parentSummary(child:string):void {
    const s=this.core.requireSession(child);if(!s.parentId)return;
    const row=this.core.store.findItems(s.parentId,"subagent",{childSessionId:child},{limit:1})[0];if(!row)return;
    const usage={input:0,cachedInput:0,cacheWrite:0,output:0,reasoning:0,status:"partial" as const,source:"responses" as const};
    for(const t of this.core.store.findItems(child,"turn"))if(t.type==="turn"&&t.usage){usage.input+=t.usage.input;usage.cachedInput+=t.usage.cachedInput;usage.cacheWrite+=t.usage.cacheWrite??0;usage.output+=t.usage.output;}
    this.core.updateItem(row.id,it=>it.type==="subagent"?{...it,usage}:it);
  }
  /** Merge log responses into their original turns; never replace the latest turn with a lifetime total. */
  fill(child:string,file:string):boolean {
    const turns=this.core.store.findItems(child,"turn").filter((t):t is Turn=>t.type==="turn"&&!!t.governance);
    if(!turns.length)return false;
    let text:string;try{text=readFileSync(file,"utf8");}catch{return true;}
    for(const line of text.split("\n")){
      let r:{type?:string;timestamp?:string;message?:Message};try{r=JSON.parse(line);}catch{continue;}
      const m=r.message;if(r.type!=="assistant"||!m?.id||!m.usage||m.model==="<synthetic>")continue;
      const old=this.core.store.db.prepare("SELECT turn_id FROM claude_call_usage WHERE session_id=? AND message_id=? LIMIT 1").get(child,m.id) as {turn_id:string}|undefined;
      const at=Date.parse(r.timestamp??"");
      const matches=turns.filter(t=>at>=Date.parse(t.startedAt)&&at<=(t.endedAt?Date.parse(t.endedAt):Infinity));
      const turn=old?turns.find(t=>t.turnId===old.turn_id):matches.length===1?matches[0]:undefined;
      if(turn)this.record(turn,m,"log");
    }
    return true;
  }
}
