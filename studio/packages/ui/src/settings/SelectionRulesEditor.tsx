import { useState } from "react";
import { EMPTY_SELECTION_RULES, SELECTION_RULE_LIMITS, SELECTION_TIERS, sameSelectionModel, type ModelProfile, type ModelRef, type ModelRule, type ProfileChoices, type SelectionRules, type SelectionTier, type TierChoice } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";

import { ArrowDown, ArrowUp, Trash2, type LucideIcon } from "lucide-react";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "../orca/components/ui/accordion.js";
import { Badge } from "../orca/components/ui/badge.js";
import { Button } from "../orca/components/ui/button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../orca/components/ui/select.js";
import { Textarea } from "../orca/components/ui/textarea.js";
import { ToggleGroup, ToggleGroupItem } from "../orca/components/ui/toggle-group.js";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../orca/components/ui/tooltip.js";

function IconAction({ label, icon: Icon, disabled, onClick }: { label: string; icon: LucideIcon; disabled?: boolean; onClick(): void }) {
  return <Tooltip><TooltipTrigger asChild>
    <Button type="button" variant="ghost" size="icon-toolbar" aria-label={label} disabled={disabled} onClick={onClick}
      className={Icon === Trash2 ? "text-muted-foreground hover:text-destructive" : "text-muted-foreground"}>
      <Icon className="size-3.5" />
    </Button>
  </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
}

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
    if (!profile) return "渠道已不存在";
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
  return <TooltipProvider><fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0 text-foreground" disabled={busy} data-testid="selection-rules">
    <legend className="mb-2 p-0 text-sm font-semibold">选型规则</legend>
    <Accordion type="multiple" className="min-w-0 rounded-md border border-border bg-card px-3">
      {available.map(p => <AccordionItem key={p.id} value={p.id} className="border-border last:border-b-0">
        <AccordionTrigger className="py-2 text-sm font-medium">{p.label} · 型号分级</AccordionTrigger>
        <AccordionContent className="pb-2">
          {!choices.get(p.id)?.models.length && <span className="text-xs text-muted-foreground">暂无可列出的型号</span>}
          {models.filter(m => m.profileId === p.id).map(m => {
            const rule = rules.models.find(r => sameSelectionModel(r, m))?.rule;
            return <div key={m.model} className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 py-1">
              <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                <span className="break-all">{m.model}</span>
                {!rule && <Badge variant="secondary">新型号，未归类</Badge>}
              </span>
              <ToggleGroup type="single" variant="segmented-pill" value={rule ?? ""} aria-label={`${m.name} 的分级`}
                onValueChange={value => { if (value) classify(m, value as ModelRule); }}>
                {(Object.keys(labels) as ModelRule[]).map(value => <ToggleGroupItem key={value} value={value}
                  className={value === "blocked" ? "hover:text-destructive data-[state=on]:bg-destructive/10 data-[state=on]:text-destructive" : undefined}>{labels[value]}</ToggleGroupItem>)}
              </ToggleGroup>
            </div>;
          })}
        </AccordionContent>
      </AccordionItem>)}
    </Accordion>
    {missing.map(r => <div key={modelKey(r)} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <span className="break-all">{r.profileId} / {r.model} · {labels[r.rule]}</span>
      <Badge variant="outline">{unavailable(r)}</Badge>
      <Button type="button" size="xs" variant="ghost" onClick={() => change({ ...rules, models: rules.models.filter(m => !sameSelectionModel(m, r)) })}>移除分级</Button>
    </div>)}
    <div className="min-w-0 divide-y divide-border rounded-md border border-border bg-card px-3">
      {SELECTION_TIERS.map(tier => {
        const list = rules.tiers[tier];
        const options = models.filter(m => !list.some(r => sameSelectionModel(r, m)) && !rules.models.some(r => r.rule === "blocked" && sameSelectionModel(r, m)));
        function move(index: number, offset: number) {
          const next = [...list];
          next.splice(index + offset, 0, ...next.splice(index, 1));
          updateTier(tier, next);
        }
        return <section key={tier} aria-label={`${tier} 档选型`} className="min-w-0 space-y-1 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-sm font-medium">{tier} 档</strong>
            <Select value="" disabled={!options.length || list.length >= SELECTION_RULE_LIMITS.perTier} onValueChange={value => {
              const m = options.find(m => modelKey(m) === value);
              if (m) updateTier(tier, [...list, { profileId: m.profileId, model: m.model }]);
            }}>
              <SelectTrigger size="xs" aria-label={`${tier} 档添加型号`}><SelectValue placeholder="添加型号" /></SelectTrigger>
              <SelectContent position="popper" align="end">{options.map(m => <SelectItem key={modelKey(m)} value={modelKey(m)} className="break-all">{m.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {list.map((r, i) => {
            const m = models.find(m => sameSelectionModel(r, m));
            const blocked = rules.models.some(entry => sameSelectionModel(entry, r) && entry.rule === "blocked");
            const missingReason = unavailable(r);
            return <div key={modelKey(r)} className="flex min-w-0 flex-wrap items-center gap-2 py-1 text-sm">
              <Badge variant={i ? "outline" : "secondary"}>{i ? `备选 ${i}` : "首选"}</Badge>
              <span className="min-w-0 flex-auto break-all">{m?.name ?? `${r.profileId} / ${r.model}`}</span>
              {missingReason && <Badge variant="outline">{missingReason}</Badge>}
              {blocked && <Badge variant="destructive">已禁用</Badge>}
              <div className="ml-auto flex max-w-full flex-wrap items-center gap-1">
                <Select value={r.effort ? `effort:${r.effort}` : "default:"} onValueChange={value => updateTier(tier, list.map((v,j) => i === j ? { ...r, effort: value === "default:" ? undefined : value.slice(7) } : v))}>
                  <SelectTrigger size="xs" aria-label={`${tier} 档 ${r.model} 强度`}><SelectValue placeholder="默认强度" /></SelectTrigger>
                  <SelectContent position="popper"><SelectItem value="default:">默认强度</SelectItem>
                    {r.effort && !m?.efforts.includes(r.effort) && <SelectItem value={`effort:${r.effort}`}>{r.effort}（不可用）</SelectItem>}
                    {m?.efforts.map(v => <SelectItem key={v} value={`effort:${v}`}>{v}</SelectItem>)}
                  </SelectContent>
                </Select>
                <IconAction icon={ArrowUp} label="上移" disabled={!i} onClick={() => move(i,-1)} />
                <IconAction icon={ArrowDown} label="下移" disabled={i === list.length-1} onClick={() => move(i,1)} />
                <IconAction icon={Trash2} label="删除" onClick={() => updateTier(tier, list.filter((_,j) => i !== j))} />
              </div>
            </div>;
          })}
        </section>;
      })}
    </div>
    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">整体规则
      <Textarea rows={2} className="box-border min-h-14 w-full resize-y text-sm font-normal" maxLength={SELECTION_RULE_LIMITS.text} value={rules.text} onChange={e => change({ ...rules, text: e.target.value })} />
    </label>
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" disabled={!draft} onClick={() => void save()}>保存选型规则</Button>
      <span role="status" className="text-xs text-muted-foreground">{message}</span>
    </div>
  </fieldset></TooltipProvider>;
}
