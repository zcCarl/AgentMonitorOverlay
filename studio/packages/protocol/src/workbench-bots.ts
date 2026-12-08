import type { DutyRun, DutySchedule } from "./duty.js";
import type { Id, SessionOptions, Timestamp } from "./entities.js";

export type WorkbenchBotOptions = Pick<SessionOptions, "model" | "permission">;

export interface WorkbenchBotDraft {
  name: string;
  /** null uses the common workspace. */
  workspaceId: Id | null;
  profileId: Id;
  options: WorkbenchBotOptions;
  instructions: string;
  memory: string;
}

export interface WorkbenchBotScheduleInput {
  enabled: boolean;
  cadence: DutySchedule;
  prompt: string;
}

export interface WorkbenchBotSchedule extends WorkbenchBotScheduleInput {
  nextRunAt: Timestamp | null;
  lastRun: DutyRun | null;
  running: boolean;
}

export interface WorkbenchBot extends WorkbenchBotDraft {
  id: Id;
  taskId: Id | null;
  sessionId: Id | null;
  schedule: WorkbenchBotSchedule | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface WorkbenchBotSession { taskId: Id; sessionId: Id }

export const WORKBENCH_BOT_NAME_MAX = 80;
export const WORKBENCH_BOT_CONTEXT_MAX = 16_000;

export interface WorkbenchBotRoutes {
  "GET /api/workbench-bots": { req: void; res: WorkbenchBot[] };
  "POST /api/workbench-bots": { req: WorkbenchBotDraft; res: WorkbenchBot };
  "PUT /api/workbench-bots/:id": { req: WorkbenchBotDraft; res: WorkbenchBot };
  "DELETE /api/workbench-bots/:id": { req: void; res: { ok: true } };
  "POST /api/workbench-bots/:id/open": { req: void; res: WorkbenchBotSession };
  "PUT /api/workbench-bots/:id/schedule": { req: WorkbenchBotScheduleInput; res: WorkbenchBot };
  "DELETE /api/workbench-bots/:id/schedule": { req: void; res: WorkbenchBot };
  "POST /api/workbench-bots/:id/schedule/run": { req: void; res: WorkbenchBot };
}
