import { governanceUsageRows } from "./governance.js";
import { previewUsageRecovery, applyUsageRecovery } from "./recovery.js";
import type { HostService } from "../../service.js";
import { route, obj, type Route } from "../../http/route.js";

/** The HTTP routes of this feature (see protocol/src/api.ts for each route's request and response). */
export function statsRoutes(service: HostService): Route[] {
  return [route("GET /api/stats/governance",()=>governanceUsageRows(service.store)),route("POST /api/stats/claude-recovery/preview", ({body}) => previewUsageRecovery(service,{from:obj(body).from,to:obj(body).to})), route("POST /api/stats/claude-recovery/apply", ({body})=>applyUsageRecovery(service,String(obj(body).previewId??""))),route("GET /api/stats/tokens", () => service.stats.tokens()), route("GET /api/stats/tokens/range", ({ query }) => service.stats.tokensBetween(query.get("from"), query.get("to")))];
}
