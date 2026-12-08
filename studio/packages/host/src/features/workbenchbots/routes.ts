import { route, type Route } from "../../http/route.js";
import type { HostService } from "../../service.js";

export function workbenchBotsRoutes(service: HostService): Route[] {
  return [
    route("GET /api/workbench-bots", () => service.workbenchBots.list()),
    route("POST /api/workbench-bots", ({ body }) => service.workbenchBots.create(body)),
    route("PUT /api/workbench-bots/:id", ({ params, body }) => service.workbenchBots.update(params.id, body)),
    route("DELETE /api/workbench-bots/:id", ({ params }) => service.workbenchBots.remove(params.id)),
    route("POST /api/workbench-bots/:id/open", ({ params }) => service.workbenchBots.open(params.id)),
    route("PUT /api/workbench-bots/:id/schedule", ({ params, body }) => service.workbenchBots.schedule(params.id, body)),
    route("DELETE /api/workbench-bots/:id/schedule", ({ params }) => service.workbenchBots.removeSchedule(params.id)),
    route("POST /api/workbench-bots/:id/schedule/run", ({ params }) => service.workbenchBots.runScheduled(params.id)),
  ];
}
