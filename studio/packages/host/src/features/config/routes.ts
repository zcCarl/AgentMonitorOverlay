import { amoToolsFor, amoInstructions } from "../../mcp/tools.js";
import { compactTools } from "../../mcp/tool-dispatch.js";
import { readPromptFootprint } from "../context/diagnostics.js";
import { governanceEnabled } from "../model-selection/policy.js";
import { catalogFor } from "../model-selection/catalog.js";
import type { HostService } from "../../service.js";
import { route, type Route, obj } from "../../http/route.js";

/** The HTTP routes of this feature (see protocol/src/api.ts for each route's request and response). */
export function configRoutes(service: HostService): Route[] {
  return [
    route("GET /api/sessions/:id/model-catalog",({params,query})=>catalogFor(service,params.id!,{profileId:query.get("profileId")??undefined,cursor:query.get("cursor")??undefined,reusableCursor:query.get("reusableCursor")??undefined,refresh:query.get("refresh")==="1"})),
    route("GET /api/sessions/:id/context-footprint",({params})=>{ service.requireSession(params.id!); return readPromptFootprint(service.store,params.id!); }),
    route("GET /api/settings", () => service.config.settings()),
    route("GET /api/usage", ({ query }) => service.config.usage(query.get("refresh") === "1")),
    route("PUT /api/settings", ({ body }) => service.config.updateSettings(obj(body))),
    route("GET /api/profiles/:id/choices", ({ params }) => service.config.choices(params.id!)),
    route("GET /api/credentials", () => service.config.credentials()),
    route("PUT /api/credentials/:id", ({ params, body }) => service.config.saveCredential(params.id!, obj(body).secret)),
    route("DELETE /api/credentials/:id", ({ params }) => service.config.removeCredential(params.id!)),
  ];
}
