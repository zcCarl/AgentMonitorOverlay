import type { AmoTool } from "../../mcp/tool-kit.js";
import { toolDefinition } from "../../mcp/tool-dispatch.js";
import type { Store } from "../../store/store.js";
import type { PromptFootprintResponse } from "@amo-studio/protocol";
export const FOOTPRINT_KEY = "governance:footprint:";
type SavedFootprint=PromptFootprintResponse&{usageStartRow?:number};
export interface PromptSection { name:string; bytes:number; chars:number; tokens:number|null; measurement:"actual"|"estimate"|"unavailable" }
export function measurePromptFootprint(parts:Array<{name:string;text?:string}>):PromptSection[]{
  return parts.map(p=>({name:p.name,bytes:p.text===undefined?0:Buffer.byteLength(p.text,"utf8"),chars:p.text?.length??0,tokens:null,measurement:p.text===undefined?"unavailable":"actual"}));
}
export function toolFootprint(all:readonly AmoTool[],loaded:readonly AmoTool[],instructions:string){
  const parts=measurePromptFootprint([{name:"AMO 全量工具定义",text:JSON.stringify(all.map(toolDefinition))},{name:"AMO 当前工具定义",text:JSON.stringify(loaded.map(toolDefinition))},{name:"AMO 共享说明",text:instructions},{name:"CLI 原生系统提示、技能与外部 MCP"}]);
  return {generatedAt:new Date().toISOString(),tools:{available:all.length,initial:loaded.length},sections:parts,reductionPercent:parts[0]!.bytes?Math.round((1-parts[1]!.bytes/parts[0]!.bytes)*100):0,note:"字节数为 AMO 实际生成内容的大小；未取得 tokenizer，不换算精确 tokens。原生 CLI 隐藏输入不可见。"};
}
export function recordPromptFootprint(store:Store,sessionId:string,footprint:PromptFootprintResponse):void{
  let old:SavedFootprint|null=null;try{old=JSON.parse(store.getKv(FOOTPRINT_KEY+sessionId)?.value??"null");}catch{}
  // This is the first measured startup, not a blend of the latest tools and earlier role/message sections.
  if(old?.mode)return;
  const extras=old?.sections.filter(s=>s.name==="实际角色卡"||s.name==="首条消息（含委派前缀）")??[];
  const row=store.db.prepare("SELECT COALESCE(MAX(rowid),0) AS last FROM claude_call_usage WHERE session_id=?").get(sessionId) as {last:number};
  const session=store.getSession(sessionId);
  const next={...footprint,bindingId:session?.activeBindingId,generation:session?.generation,runtime:session?.runtime,usageStartRow:row.last,sections:[...footprint.sections,...extras.filter(s=>!footprint.sections.some(x=>x.name===s.name))]};
  if(JSON.stringify(old)!==JSON.stringify(next))store.setKv(FOOTPRINT_KEY+sessionId,JSON.stringify(next));
}
export function recordPromptPart(store:Store,sessionId:string,name:string,text:string|undefined):void{
  const current=readPromptFootprint(store,sessionId);
  if(current.sections.some(s=>s.name===name&&s.measurement!=="unavailable"))return;
  current.sections=[...current.sections.filter(s=>s.name!==name),...measurePromptFootprint([{name,text}])];
  store.setKv(FOOTPRINT_KEY+sessionId,JSON.stringify(current));
}
export function readPromptFootprint(store:Store,sessionId:string):PromptFootprintResponse{
  let saved:SavedFootprint|null=null;try{saved=JSON.parse(store.getKv(FOOTPRINT_KEY+sessionId)?.value??"null");}catch{}
  const first=saved?.runtime==="claude"&&saved.usageStartRow!==undefined?store.db.prepare("SELECT c.body FROM claude_call_usage c JOIN items i ON i.session_id=c.session_id AND i.type='turn' AND json_extract(i.body,'$.turnId')=c.turn_id WHERE c.session_id=? AND c.rowid>? AND json_extract(i.body,'$.bindingId') IS ? ORDER BY c.rowid LIMIT 1").get(sessionId,saved.usageStartRow,saved.bindingId??null) as {body:string}|undefined:undefined;
  const usage=first?JSON.parse(first.body):null;
  return {...(saved??{generatedAt:new Date().toISOString(),tools:{available:0,initial:0},sections:measurePromptFootprint([{name:"尚无 native 启动/重连快照"}]),reductionPercent:null,note:"这个会话尚无完整启动快照。新建或安全重连后记录；不会用当前开关模拟历史首请求。"}),firstResponseInput:usage?usage.input+usage.cacheWrite+usage.cacheRead:null};
}
