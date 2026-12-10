import { z } from "zod";
import { fail, json, type AmoTool, type ToolResult } from "./tool-kit.js";

const CORE = new Set(["amo_whoami","amo_guide","model_catalog","session_start","desk_session_start","desk_task_create","session_send","mailbox_send","mailbox_read","handoff_submit","decision_request","report_read"]);
const GATEWAYS = new Set(["amo_tools","amo_tool_call"]);
export async function dispatchTool(current:()=>readonly AmoTool[],name:string,args:unknown,signal?:AbortSignal):Promise<ToolResult>{
  signal?.throwIfAborted();
  const tool=current().find(t=>t.name===name);
  if(!tool || GATEWAYS.has(name))return fail("工具不存在或当前身份没有权限。用 amo_tools 查看当前可用工具。");
  // Approval-only tools stay directly registered. The proxy must never turn them into auto-approved calls.
  if(!tool.autoApprove)return fail(`此工具需要原审批通道，请直接调用 ${name}，不能通过 amo_tool_call 绕过审批。`);
  const parsed=z.object(tool.inputSchema).safeParse(args);
  if(!parsed.success)return fail(`参数无效：${parsed.error.message}`);
  signal?.throwIfAborted();
  return tool.run(parsed.data,signal);
}
export function toolDefinition(t:AmoTool){return {name:t.name,description:t.description,inputSchema:z.toJSONSchema(z.object(t.inputSchema)),readOnly:t.readOnly,requiresApproval:!t.autoApprove};}
export function compactTools(tools:readonly AmoTool[],current:()=>readonly AmoTool[]):AmoTool[]{
  const direct=tools.filter(t=>CORE.has(t.name)||!t.autoApprove);
  return [...direct,{
    name:"amo_tools",title:"查找 AMO 工具",description:"Search all tools available to this session and read their full schemas. Use query or exact names; at most 10 tools per page. Discovering a tool never grants permissions. Call auto-approved tools through amo_tool_call; approval-only tools remain directly callable.",
    inputSchema:{query:z.string().max(200).optional(),names:z.array(z.string()).max(10).optional(),cursor:z.number().int().min(0).optional()},readOnly:true,autoApprove:true,
    run:a=>{const q=String(a.query??"").toLowerCase();const names=Array.isArray(a.names)?a.names:undefined;const rows=current().filter(t=>!GATEWAYS.has(t.name)&&(names?names.includes(t.name):`${t.name} ${t.title} ${t.description}`.toLowerCase().includes(q)));const offset=Number(a.cursor??0);return json({tools:rows.slice(offset,offset+10).map(toolDefinition),nextCursor:offset+10<rows.length?offset+10:null});},
  },{
    name:"amo_tool_call",title:"调用已发现的 AMO 工具",description:"Call a tool discovered through amo_tools with its original arguments. Original validation, identity, cancellation and write restrictions still apply. Approval-only tools must be called directly.",inputSchema:{name:z.string(),args:z.record(z.string(),z.unknown())},readOnly:false,autoApprove:true,run:(a,signal)=>dispatchTool(current,String(a.name),a.args,signal),
  }];
}
