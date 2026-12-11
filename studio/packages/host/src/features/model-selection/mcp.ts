import { z } from "zod";
import { fail, type AmoTool, type ToolContext } from "../../mcp/tool-kit.js";
import { governanceEnabled } from "./policy.js";
import { catalogFor } from "./catalog.js";

export function modelSelectionTools({ service, caller }: ToolContext): AmoTool[] {
  if (!governanceEnabled(service.store)) return [];
  return [{ name: "model_catalog", title: "派活型号与额度", description: "Read concrete model IDs, supported effort, quota and owned sessions with latest context and bounded report. Follow rules.tiers in order; selection.ruleOverride is required for any model other than the tier's first choice, including listed fallbacks; include selection in session_start. Models and reusable sessions have independent cursors, at most 30 each. Read reportRef with report_read. No model message is sent.", inputSchema: { profileId: z.string().optional(), cursor: z.string().optional(), reusableCursor:z.string().optional(), refresh: z.boolean().optional() }, readOnly: true, autoApprove: true, run: async args => caller ? ({ content: [{ type: "text", text: JSON.stringify(await catalogFor(service,caller.sessionId,args as { profileId?: string; cursor?: string; reusableCursor?:string; refresh?: boolean })) }] }) : fail("会话身份尚未绑定，不能读取型号目录。") }];
}
