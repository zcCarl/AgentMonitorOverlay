import { DEFAULT_AGENT_SELECTION, experimentalEnabled, type AgentSelectionPolicy, type GovernanceSnapshot } from "@amo-studio/protocol";
import type { Store } from "../../store/store.js";
import { HostError, EXPERIMENTAL_FEATURES_KEY } from "../../core/shared.js";

export const SELECTION_POLICY_KEY = "settings:agent-selection";
export function checkSelectionPolicy(input: unknown): AgentSelectionPolicy {
  const p = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const { mode, defaultEffort, warningPercent: w, criticalPercent: c, compactTokens: t } = p;
  if ((mode !== "agent" && mode !== "legacy") || defaultEffort !== "high" || typeof w !== "number" || !Number.isFinite(w) || typeof c !== "number" || !Number.isFinite(c) || w < 0 || w >= c || c >= 100 || typeof t !== "number" || !Number.isInteger(t) || t < 20000 || t > 1000000) throw new HostError("bad_request", "选型设置无效：默认强度为 high，提醒阈值须满足 0 ≤ 提醒 < 强提醒 < 100，压缩点为 20000–1000000 tokens。");
  return { mode, defaultEffort, warningPercent: w, criticalPercent: c, compactTokens: t };
}
export function readSelectionPolicy(store: Store): AgentSelectionPolicy {
  try { return checkSelectionPolicy(JSON.parse(store.getKv(SELECTION_POLICY_KEY)?.value ?? "null")); }
  catch { return { ...DEFAULT_AGENT_SELECTION }; }
}
export function governanceSnapshot(store: Store): GovernanceSnapshot {
  let on: unknown;
  try { on = JSON.parse(store.getKv(EXPERIMENTAL_FEATURES_KEY)?.value ?? "[]"); } catch { on = []; }
  return { enabled: experimentalEnabled(Array.isArray(on) ? on : [], "agent-governance"), policy: readSelectionPolicy(store) };
}
export const governanceEnabled = (store: Store): boolean => governanceSnapshot(store).enabled;
/** Old native clients keep their original launch contract until a safe MCP reconnect advertises new tools. */
export const selectionReady = (store:Store,id:string):boolean => governanceEnabled(store)&&store.getSession(id)?.options.governanceReady===true;
