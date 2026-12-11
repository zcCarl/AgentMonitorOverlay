import { useState } from "react";
import { EMPTY_SELECTION_RULES, SELECTION_RULE_LIMITS, SELECTION_TIERS, sameSelectionModel, type ModelProfile, type ModelRef, type ModelRule, type ProfileChoices, type SelectionRules, type SelectionTier, type TierChoice } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";

const labels = { preferred: "推荐", allowed: "可用", blocked: "禁用" };
const modelKey = (m: ModelRef) => JSON.stringify([m.profileId, m.model]);
type Props = { link: HostLink; saved?: SelectionRules; profiles: ModelProfile[]; choices: ReadonlyMap<string, ProfileChoices | null> };

export function SelectionRulesEditor({ link, saved = EMPTY_SELECTION_RULES, profiles, choices }: Props) {
  const [draft, setDraft] = useState<SelectionRules | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const rules = draft ?? saved;
  const available = profiles.filter(p => !p.hidden && !p.unavailable && p.runtime !== "remote");
  const models = available.flatMap(p => (choices.get(p.id)?.models ?? []).map(m => ({ profileId: p.id, model: m.id, name: `${p.label} / ${m.id}`, efforts: m.efforts })));
  function change(next: SelectionRules) { setDraft(next); setMessage(""); }
  function classify(ref: ModelRef, rule: ModelRule) {
    change({ ...rules, models: [...rules.models.filter(r => !sameSelectionModel(r, ref)), { profileId: ref.profileId, model: ref.model, rule }] });
  }
  function updateTier(tier: SelectionTier, list: TierChoice[]) {
    change({ ...rules, tiers: { ...rules.tiers, [tier]: list } });
  }
  function unavailable(ref: ModelRef) {
    const profile = profiles.find(p => p.id === ref.profileId);
    if (!profile) return "渠道已删除";
    if (!available.includes(profile)) return "渠道不可用";
    if (choices.get(profile.id) && !models.some(m => sameSelectionModel(m, ref))) return "型号已移除";
    return "";
  }
  async function save() {
    setBusy(true);
    try {
      await call(link, "PUT /api/settings", {}, { selectionRules: rules });
      setDraft(null);
      setMessage("选型规则已保存。");
    } catch (e) { setMessage(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const missing = rules.models.filter(r => unavailable(r));
  return <fieldset className="flex min-w-0 flex-col gap-3 border-0 p-0" disabled={busy} data-testid="selection-rules">
    <legend className="mb-2 text-sm font-semibold">选型规则</legend>
    <div className="flex flex-col gap-1">
      {available.map(p => <details key={p.id}>
        <summary className="cursor-pointer text-sm">{p.label} · 型号分级</summary>
        <div className="mt-1 flex flex-col gap-1 pl-3">
          {!choices.get(p.id)?.models.length && <span className="settings-hint">暂无可列出的型号</span>}
          {models.filter(m => m.profileId === p.id).map(m => {
            const rule = rules.models.find(r => sameSelectionModel(r, m))?.rule;
            return <label key={m.model} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="break-all">{m.model}</span>
              <select className="chip small" aria-label={`${m.name} 的分级`} value={rule ?? ""} onChange={e => classify(m, e.target.value as ModelRule)}>
                {!rule && <option value="" disabled>可用 · 新型号，未归类</option>}
                {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>;
          })}
        </div>
      </details>)}
      {missing.map(r => <div key={modelKey(r)} className="flex flex-wrap items-center gap-2 text-sm">
        <span className="break-all">{r.profileId} / {r.model} · {labels[r.rule]} · {unavailable(r)}</span>
        <button type="button" className="link-btn" onClick={() => change({ ...rules, models: rules.models.filter(m => !sameSelectionModel(m, r)) })}>移除分级</button>
      </div>)}
    </div>
    {SELECTION_TIERS.map(tier => {
      const list = rules.tiers[tier];
      const options = models.filter(m => !list.some(r => sameSelectionModel(r, m)) && !rules.models.some(r => r.rule === "blocked" && sameSelectionModel(r, m)));
      function move(index: number, offset: number) {
        const next = [...list];
        next.splice(index + offset, 0, ...next.splice(index, 1));
        updateTier(tier, next);
      }
      return <section key={tier} aria-label={`${tier} 档选型`} className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2"><strong className="text-sm">{tier} 档</strong>
          <select className="field max-w-full" aria-label={`${tier} 档添加型号`} value="" disabled={!options.length || list.length >= SELECTION_RULE_LIMITS.perTier} onChange={e => {
            const m = options.find(m => modelKey(m) === e.target.value);
            if (m) updateTier(tier, [...list, { profileId: m.profileId, model: m.model }]);
          }}><option value="">添加型号…</option>{options.map(m => <option key={modelKey(m)} value={modelKey(m)}>{m.name}</option>)}</select>
        </div>
        {list.map((r, i) => {
          const m = models.find(m => sameSelectionModel(r, m));
          const blocked = rules.models.some(entry => sameSelectionModel(entry, r) && entry.rule === "blocked");
          return <div key={modelKey(r)} className="flex flex-wrap items-center gap-2 pl-2 text-sm">
            <span className="text-[var(--text-dim)]">{i ? `备选 ${i}` : "首选"}</span>
            <span className="min-w-0 break-all">{m?.name ?? `${r.profileId} / ${r.model}`}{unavailable(r) && `（${unavailable(r)}）`}{blocked && "（已禁用）"}</span>
            <select className="field" aria-label={`${tier} 档 ${r.model} 强度`} value={r.effort ?? ""} onChange={e => updateTier(tier, list.map((v,j) => i === j ? { ...r, effort: e.target.value || undefined } : v))}>
              <option value="">默认强度</option>
              {r.effort && !m?.efforts.includes(r.effort) && <option value={r.effort}>{r.effort}（不可用）</option>}
              {m?.efforts.map(v => <option key={v}>{v}</option>)}
            </select>
            <button type="button" className="quick-btn" title="上移" aria-label="上移" disabled={!i} onClick={() => move(i,-1)}>↑</button>
            <button type="button" className="quick-btn" title="下移" aria-label="下移" disabled={i === list.length-1} onClick={() => move(i,1)}>↓</button>
            <button type="button" className="quick-btn" title="删除" aria-label="删除" onClick={() => updateTier(tier, list.filter((_, j) => i !== j))}>✕</button>
          </div>;
        })}
      </section>;
    })}
    <label className="flex flex-col gap-1 text-sm">整体规则
      <textarea rows={3} className="side-textarea" maxLength={SELECTION_RULE_LIMITS.text} value={rules.text} onChange={e => change({ ...rules, text: e.target.value })} />
    </label>
    <div className="flex flex-wrap items-center gap-2"><button type="button" className="btn-ghost small" disabled={!draft} onClick={() => void save()}>保存选型规则</button><span role="status" className="settings-hint">{message}</span></div>
  </fieldset>;
}
