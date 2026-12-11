import type { AccountUsage, Id, SessionStatus } from "./entities.js";
import type { ChannelBalance } from "./channels.js";

export const SELECTION_TIERS = ["A", "B", "C"] as const;
export type SelectionTier = typeof SELECTION_TIERS[number];
export interface ModelRef { profileId: Id; model: string }
export type ModelRule = "preferred" | "allowed" | "blocked";
export interface TierChoice extends ModelRef { effort?: string }
export interface SelectionRules {
  models: Array<ModelRef & { rule: ModelRule }>;
  tiers: Record<SelectionTier, TierChoice[]>;
  text: string;
}
export const EMPTY_SELECTION_RULES: SelectionRules = { models: [], tiers: { A: [], B: [], C: [] }, text: "" };
export const SELECTION_RULE_LIMITS = { models: 512, perTier: 64, text: 2000 };
export const sameSelectionModel = (a: ModelRef, b: ModelRef) => a.profileId === b.profileId && a.model === b.model;

/** Optional governance, enabled only by the experimental feature. */
export interface AgentSelectionPolicy {
  mode: "legacy" | "agent";
  defaultEffort: "high";
  warningPercent: number;
  criticalPercent: number;
  compactTokens: number;
}
export const DEFAULT_AGENT_SELECTION: AgentSelectionPolicy = { mode: "agent", defaultEffort: "high", warningPercent: 80, criticalPercent: 95, compactTokens: 120000 };
export interface GovernanceSnapshot { enabled: boolean; policy: AgentSelectionPolicy }
export interface AgentSelection {
  requestId: string;
  catalogId: string;
  tier: "A" | "B" | "C";
  profileId: Id;
  model: string;
  reason: string;
  ruleOverride?: string;
  reuseSessionId?: Id;
  newSessionReason?: string;
}
export interface ModelCandidate {
  rule: Exclude<ModelRule, "blocked">;
  tiers: Array<{ tier: SelectionTier; position: number }>;
  source?: "cli" | "builtin";
  verified?: boolean;
  isDefault?: boolean;
  balance?: ChannelBalance | null;
  profileId: Id;
  model: string;
  label: string;
  efforts: string[];
  defaultEffort?: string;
  note: string;
  availability: "available" | "blocked" | "unknown";
  quota: AccountUsage | null;
  reason?: string;
}
export interface SelectionCatalog {
  id: string;
  createdAt: string;
  rules: Pick<SelectionRules, "text" | "tiers">;
  candidates: ModelCandidate[];
  nextCursor: string | null;
  nextReusableCursor?: string | null;
  reusable: Array<{ sessionId: Id; profileId: Id; model: string; status: SessionStatus; item: string | null; context: number | null; summary?:string|null; reportRef?:string|null }>;
}
export interface SelectionReceipt {
  requestId: string;
  source: "person" | "agent";
  tier?: "A" | "B" | "C";
  profileId: Id;
  model: string;
  effort?: string;
  reason: string;
  action: "started" | "reused" | "queued";
  deviation?: string;
  notes: string[];
}
