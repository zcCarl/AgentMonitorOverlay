import { CircleCheck, MessageCircleQuestion } from "lucide-react";
import type { SessionStatus } from "@amo-studio/protocol";
import { SESSION_LOOK } from "../lib/status.js";

// Orca's agent state mark (components/agent/status/AgentStateDot.tsx, 2026-12-08): working an arc turning over a faint
// track (AgentWorkingSpinner: 12 steps a second, on the compositor), waiting on the person a question bubble, done a
// check, failed a red dot, stopped a muted dot, idle a faint one. `size` is Orca's: sm 10px, md 12px.
export function WorkbenchStatus({ status, size = "md" }: { status: SessionStatus | null; size?: "sm" | "md" }) {
  const label = status ? SESSION_LOOK[status].label : "无会话";
  const px = size === "md" ? 12 : 10;
  let mark;
  if (status === "running") mark = <span className="orca-spinner" />;
  else if (status === "awaiting-approval" || status === "awaiting-answer" || status === "awaiting-review") mark = <MessageCircleQuestion size={px} strokeWidth={2} className="orca-state-question" aria-hidden="true" />;
  else if (status === "completed") mark = <CircleCheck size={px} strokeWidth={2} className="orca-state-done" aria-hidden="true" />;
  else mark = <span className="orca-state-dot" />;
  return (
    <span className="wb-state" data-state={status ?? "none"} data-size={size} role="img" aria-label={label} title={label}>
      {mark}
    </span>
  );
}
