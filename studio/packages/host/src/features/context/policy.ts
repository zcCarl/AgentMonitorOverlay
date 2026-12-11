import { inTurn } from "@amo-studio/protocol";
import type { FeatureHost } from "../../core/feature.js";
import { newId, type Store } from "../../store/store.js";
import { readAutoCompact, readAutoCompactProfiles } from "../../runtime/compact.js";
import { governanceSnapshot } from "../model-selection/policy.js";
export const COMPACT_STAGE_KEY = "governance:compact-stage:";
const active=new WeakMap<object,Set<string>>();
export const contextCompacting=(store:Store,id:string):boolean=>active.get(store)?.has(id)??false;
export function requestStageCompact(store:Store,id:string,stageId:string):void{
  if(!governanceSnapshot(store).enabled)return;
  const old=store.getKv(COMPACT_STAGE_KEY+id)?.value;
  if(old){try{if(JSON.parse(old).stageId===stageId)return;}catch{}}
  store.setKv(COMPACT_STAGE_KEY+id,JSON.stringify({stageId,state:"pending"}));
}
export async function maybeCompact(host:FeatureHost,sessionId:string,blocked:()=>boolean):Promise<"scheduled"|"skipped"|"unsupported">{
  const state=governanceSnapshot(host.store),key=COMPACT_STAGE_KEY+sessionId;
  const raw=host.store.getKv(key)?.value;
  if(!raw)return"skipped";
  let stage:{stageId:string;state:string};try{stage=JSON.parse(raw);}catch{return"skipped";}
  if(stage.state!=="pending")return"skipped";
  if(!state.enabled){host.store.setKv(key,JSON.stringify({...stage,state:"cancelled"}));return"skipped";}
  const s=host.store.getSession(sessionId);
  if(!s||s.archivedAt||s.writer!=="workbench"||s.runtime==="remote"||s.kind==="sub"||inTurn(s.status)||blocked()||contextCompacting(host.store,sessionId))return"skipped";
  if(host.store.listUnfinishedItems(sessionId).some(i=>i.type==="approval"||i.type==="question"||i.type==="background") || host.store.listSessions().some(x=>x.parentId===sessionId&&inTurn(x.status)))return"skipped";
  const [last]=host.store.findItems(sessionId,"turn",{},{newest:true,limit:1});
  const explicit=host.store.getKv("settings:auto-compact-tokens") || readAutoCompactProfiles(host.store)[s.profileId]!==undefined;
  const threshold=explicit?readAutoCompact(host.store,s.profileId):state.policy.compactTokens;
  if(threshold===null||last?.type!=="turn"||(last.usage?.context??0)<threshold){host.store.setKv(key,JSON.stringify({...stage,state:"below-threshold"}));return"skipped";}
  let locked=active.get(host.store);if(!locked)active.set(host.store,locked=new Set());locked.add(sessionId);
  const notice=(message:string,level:"info"|"warning")=>{const item=host.store.appendItem({id:newId("i"),sessionId,type:"notice",createdAt:new Date().toISOString(),level,message});host.publish({type:"item.appended",item});};
  try{
    const list=await host.runtime.listCommands?.(sessionId);
    if(!list?.commands.some(c=>c.name==="compact") || !host.runtime.runCommand){host.store.setKv(key,JSON.stringify({...stage,state:"unsupported"}));notice("该会话当前没有原生压缩命令；完整历史、交接摘要和按需回读仍保留，不会通过删除历史模拟压缩。","info");return"unsupported";}
    const currentSession=host.store.getSession(sessionId);
    if(!governanceSnapshot(host.store).enabled||!currentSession||currentSession.writer!=="workbench"||currentSession.runtime==="remote"||currentSession.kind==="sub"||currentSession.archivedAt || blocked() || inTurn(currentSession.status))return"skipped";
    const current=host.store.getKv(key)?.value;
    if(!current||JSON.parse(current).state!=="pending"||JSON.parse(current).stageId!==stage.stageId)return"skipped";
    host.store.setKv(key,JSON.stringify({...stage,state:"requested"}));
    await host.runtime.runCommand(sessionId,"compact","保留原始目标、用户约束、已完成改动、验证结果、未完成事项及证据文件位置；不得降低功能要求。");
    return"scheduled";
  }catch{
    host.store.setKv(key,JSON.stringify({...stage,state:"failed"}));notice("这次阶段压缩未成功，原历史和交接记录已保留；不会自动反复重试。","warning");return"skipped";
  }finally{locked.delete(sessionId);}
}
