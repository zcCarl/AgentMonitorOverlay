import { z } from "zod";
import type { AmoTool, ToolContext } from "../../mcp/tool-kit.js";
import { readReport } from "./reports.js";
export function contextTools({service,caller}:ToolContext):AmoTool[]{
  if(!caller)return [];
  // Previously issued references remain readable after disabling the experiment.
  return [{name:"report_read",title:"读取完整交接",description:"Read a handoff/report reference already sent to you, in bounded pages; no access to unrelated sessions.",inputSchema:{ref:z.string(),offset:z.number().int().min(0).optional(),limit:z.number().int().min(1).max(6000).optional()},readOnly:true,autoApprove:true,run:async a=>({content:[{type:"text",text:JSON.stringify(readReport(service.store,caller.sessionId,String(a.ref),Number(a.offset??0),Number(a.limit??6000)))}]})}];
}
