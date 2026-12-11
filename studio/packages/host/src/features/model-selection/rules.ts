import { z } from "zod";
import { EMPTY_SELECTION_RULES, SELECTION_RULE_LIMITS as limits, sameSelectionModel, type ModelRef, type SelectionRules } from "@amo-studio/protocol";
import type { FeatureHost } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import type { Store } from "../../store/store.js";

export const RULES_KEY = "settings:selection-rules";
const id = z.string().trim().min(1).max(256);
const ref = z.object({ profileId: id, model: id });
const unique = (rows: ModelRef[]) => new Set(rows.map(r => JSON.stringify([r.profileId,r.model]))).size === rows.length;
const tier = z.array(ref.extend({ effort: z.string().trim().min(1).max(64).optional() }).strict()).max(limits.perTier).refine(unique);
const schema = z.object({
  models: z.array(ref.extend({rule: z.enum(["preferred","allowed","blocked"])}).strict()).max(limits.models).refine(unique),
  tiers: z.object({ A: tier, B: tier, C: tier }).strict(),
  text: z.string().max(limits.text),
}).strict();

export function checkRules(input: unknown): SelectionRules {
  const result = schema.safeParse(input);
  if (!result.success) throw new HostError("bad_request", `选型规则无效（${result.error.issues[0]?.path.join(".")}）。每个型号只能分级一次，每档不能重复型号，最多 ${limits.models} 个型号、每档 ${limits.perTier} 项、规则文字 ${limits.text} 字。`);
  return result.data;
}
export function readRules(store: Store): SelectionRules {
  const raw = store.getKv(RULES_KEY)?.value;
  return raw ? checkRules(JSON.parse(raw)) : EMPTY_SELECTION_RULES;
}
export function activeRules(host: FeatureHost): SelectionRules {
  const rules = readRules(host.store);
  const profiles = new Set(host.profiles.filter(p => !p.hidden && p.runtime !== "remote").map(p => p.id));
  const active = (r: ModelRef) => profiles.has(r.profileId);
  const { A, B, C } = rules.tiers;
  return { text: rules.text, models: rules.models.filter(active), tiers: { A: A.filter(active), B: B.filter(active), C: C.filter(active) } };
}
export function modelRule(rules: SelectionRules, ref: ModelRef) {
  return rules.models.find(m => sameSelectionModel(m, ref))?.rule ?? "allowed";
}
export function assertModelAllowed(rules: SelectionRules, ref: ModelRef) {
  if (modelRule(rules, ref) === "blocked") throw new HostError("bad_request", `选型规则已禁用 ${ref.profileId}/${ref.model}，请选择其他型号。`);
}
