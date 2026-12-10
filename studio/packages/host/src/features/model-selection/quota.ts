import type { AccountUsage, AgentSelectionPolicy } from "@amo-studio/protocol";

export interface QuotaAssessment { state: "ok" | "warning" | "critical" | "blocked" | "unknown"; resetsAt: string | null; reason: string | null }
export function assessQuota(usage: AccountUsage | null, model: string, now: number, policy: AgentSelectionPolicy): QuotaAssessment {
  const unknown: QuotaAssessment = { state: "unknown", resetsAt: null, reason: "额度未知，不代表无限；不会根据本机 token 数推算额度。" };
  if (!usage?.updatedAt || !Number.isFinite(Date.parse(usage.updatedAt))) return unknown;
  const windows = usage.windows.filter(w => (!w.model || model.toLowerCase().includes(w.model.toLowerCase())) && w.usedPercent !== null && Number.isFinite(w.usedPercent) && (!w.resetsAt || Date.parse(w.resetsAt) > now));
  if (!windows.length) return unknown;
  const w = windows.reduce((a,b) => a.usedPercent! >= b.usedPercent! ? a : b);
  // A stale non-exhausted reading is not a promise of remaining capacity.
  if (now - Date.parse(usage.updatedAt) > 5 * 60000 && (w.usedPercent! < 100 || !w.resetsAt)) return unknown;
  const n = w.usedPercent!;
  const state = n >= 100 ? "blocked" : n >= policy.criticalPercent ? "critical" : n >= policy.warningPercent ? "warning" : "ok";
  return { state, resetsAt: w.resetsAt, reason: state === "ok" ? null : `${usage.label} ${w.label}已用 ${n}%，${w.resetsAt ? `恢复时间 ${w.resetsAt}` : "恢复时间未知"}。` };
}
