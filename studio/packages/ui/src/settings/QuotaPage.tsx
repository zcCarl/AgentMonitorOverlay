import { useEffect, useState } from "react";
import type { AccountUsage, ModelProfile, QuotaDisplay, StudioSettings } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Mark } from "../chat/pickers.js";
import { balanceText, useBalance, useProfiles } from "../lib/balance.js";
import { quotaOf } from "../lib/quota.js";
import { AntigravityConnect } from "./AntigravityConnect.js";

// 设置 → 额度 (2026-10-15): every account whose quota Studio can follow — the subscriptions' use (GPT, Claude) and the
// balance of channels whose site tells it (设置 → 模型) — and where each shows: the bottom of the left column, Focus.

export function QuotaPage({ link, settings }: { link: HostLink; settings: StudioSettings | null }) {
  const profiles = useProfiles(link);
  const [usage, setUsage] = useState<AccountUsage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    call(link, "GET /api/usage")
      .then((value) => { if (active) setUsage(value); })
      .catch(() => { if (active) setUsage([]); });
    return () => { active = false; };
  }, [link, profiles]);

  async function save(profileId: string, next: QuotaDisplay) {
    setError(null);
    try {
      await call(link, "PUT /api/settings", {}, { quotaDisplay: { [profileId]: next } });
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    }
  }

  const rows = (profiles ?? []).filter((p) => p.balance || usage?.some((u) => u.profileId === p.id));
  return (
    <section className="settings-section flex flex-col gap-2 pt-3 [border-top:1px_solid_var(--border)] [.settings-page_>_&:first-child]:[border-top:none] [.settings-page_>_&:first-child]:pt-0 [.models-detail_>_&:first-of-type]:[border-top:none] [.models-detail_>_&:first-of-type]:pt-0 [.channel-page_>_&:first-child]:[border-top:none] [.channel-page_>_&:first-child]:pt-0 [&_>_.chips]:justify-start" aria-label="额度">
      <span className="settings-heading [font-family:var(--font-display)] font-bold">额度</span>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">这里可以看 GPT、Claude 和 Antigravity 的订阅用量，以及渠道余额。点开左下角的额度，查看剩余用量和重置时间。</span>
      {profiles && usage && rows.length === 0 && <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">还没有能跟踪的额度。</span>}
      <div className="quota-list flex flex-col">
        {rows.map((p) => (
          <QuotaRow
            key={p.id}
            link={link}
            profile={p}
            usage={usage?.find((u) => u.profileId === p.id)}
            models={[...new Set((usage ?? []).filter((u) => u.profileId === p.id).flatMap((u) => u.windows.flatMap((w) => (w.model ? [w.model] : []))))]}
            display={quotaOf(settings, p.id)}
            onChange={(d) => void save(p.id, d)}
          />
        ))}
      </div>
      {profiles && <AntigravityConnect link={link} profiles={profiles} />}
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </section>
  );
}

function usageText(u: AccountUsage, display: QuotaDisplay): string {
  const parts = u.windows.filter((w) => display.modelWeekly || !w.model).flatMap((w) => (w.usedPercent === null ? [] : [`${w.label} 剩 ${Math.max(0, 100 - w.usedPercent)}%`]));
  return parts.length ? parts.join(" · ") : (u.note ?? "还没有读到用量");
}

/** `models`: the models with a weekly limit of their own on this account (Fable…): a switch to show them (2026-11-13, off by default). */
function QuotaRow({ link, profile, usage, models, display, onChange }: { link: HostLink; profile: ModelProfile; usage: AccountUsage | undefined; models: string[]; display: QuotaDisplay; onChange(d: QuotaDisplay): void }) {
  const { balance } = useBalance(link, profile);
  const now = usage ? usageText(usage, display) : balance ? balanceText(balance) : profile.balance ? "正在查询…" : "—";
  return (
    <div className="quota-row flex items-center gap-2.5 [padding:10px_0] [border-bottom:1px_solid_var(--border)] last:[border-bottom:0]" data-testid="quota-row" data-id={profile.id}>
      <Mark profile={profile} small />
      <span className="quota-name flex flex-col flex-1 min-w-0">
        <b>{profile.label}</b>
        <span className="channel-sub text-[12px] [color:var(--text-dim)] overflow-hidden text-ellipsis whitespace-nowrap" title={now}>
          {usage ? "订阅用量" : "余额"} · {now}
        </span>
      </span>
      <label className="channel-hide inline-flex items-center gap-1.25 text-[12.5px] [color:var(--text-dim)] cursor-pointer whitespace-nowrap [&_input]:m-0 [&_input]:[accent-color:var(--primary)]">
        <input type="checkbox" checked={display.footer} onChange={(e) => onChange({ ...display, footer: e.target.checked })} aria-label={`在左下角显示 ${profile.label} 的额度`} data-testid="quota-footer" />
        左下角
      </label>
      {models.length > 0 && (
        <label className="channel-hide inline-flex items-center gap-1.25 text-[12.5px] [color:var(--text-dim)] cursor-pointer whitespace-nowrap [&_input]:m-0 [&_input]:[accent-color:var(--primary)]" title={`${models.join("、")} 有自己单独的每周额度；勾上后左下角和这里都显示它`}>
          <input type="checkbox" checked={!!display.modelWeekly} onChange={(e) => onChange({ ...display, modelWeekly: e.target.checked })} aria-label={`显示 ${profile.label} 的 ${models.join("、")} 每周额度`} data-testid="quota-model-weekly" />
          {models.join("、")} 每周
        </label>
      )}
      {/* Focus no longer shows 额度 (2026-10-29 evening, the user); the setting's `focus` stays in the data, unused. */}
    </div>
  );
}
