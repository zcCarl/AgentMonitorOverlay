import type { SessionStatus } from "@amo-studio/protocol";
import { SESSION_LOOK } from "../lib/status.js";
import { AgentStateDot, type AgentDotState } from "../orca/components/agent/status/AgentStateDot.js";

// Orca's own agent state mark (components/agent/status/AgentStateDot, ported 2026-12-09): the spinner while working,
// the question glyph while it waits on the person, the check when done, a red dot on failure. AMO's session states map
// onto Orca's: a turn finished and waiting for review is Orca's "done" (the agent has nothing left to do).
const STATE: Record<SessionStatus, AgentDotState> = {
  running: "working",
  "awaiting-approval": "permission",
  "awaiting-answer": "waiting",
  "awaiting-review": "done",
  idle: "idle",
  completed: "done",
  interrupted: "interrupted",
  error: "failed",
};

export function orcaState(status: SessionStatus | null): AgentDotState {
  return status ? STATE[status] : "idle";
}

export function WorkbenchStatus({ status, size = "md" }: { status: SessionStatus | null; size?: "sm" | "md" }) {
  const label = status ? SESSION_LOOK[status].label : "无会话";
  return (
    <span className="wb-state flex-none inline-flex shrink-0 items-center" data-state={status ?? "none"} data-size={size} role="img" aria-label={label}>
      <AgentStateDot state={orcaState(status)} size={size} title={label} />
    </span>
  );
}
