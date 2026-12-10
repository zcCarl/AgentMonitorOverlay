import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { AccountUsage, ModelProfile, Session, UsageWindow } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { IconClock } from "../chat/icons.js";
import { useSettings } from "../settings/useSettings.js";
import { AntigravityIcon, isAntigravityProfile } from "../chat/AntigravityIcon.js";
import { balanceText, money, useBalance, useProfiles } from "../lib/balance.js";
import { quotaOf, shownWindows } from "../lib/quota.js";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";
import "./usage.css";

// Bottom of the left column: whether the Host runs, how much of the GPT and Claude subscriptions is used, and the
// balance of channels whose site tells it — the accounts 设置 → 额度 shows here. One line folded (the highest use of
// each account, each balance); click for every window with what is left and when it resets.

// Claude 多账号 (2026-11-03, the user): the Claude subscription shows one entry per account, each with 切换 (refused
// while a Claude session is at work). 2026-11-13 (the user, 方案 A of out/html/claude-usage-footer.html): folded, the
// account in use with what is left of it; open, every account as a card — the one in use tinted, without 切换 —, its
// windows side by side, its name at Claude and plan under the person's own name.

const STORED_KEY = "amo.usage";
const REFRESH_MS = 5 * 60_000;

function readSavedUsage(): AccountUsage[] {
  const v = readStoredJson(STORED_KEY);
  return Array.isArray(v) ? (v as AccountUsage[]) : [];
}

/** Time until a reset, to the minute: "34m", "1h 34m", "3d 2h 5m"; "已重置" once past. */
export function resetIn(iso: string, now = new Date()): string {
  const mins = Math.ceil((new Date(iso).getTime() - now.getTime()) / 60_000);
  if (mins <= 0) return "已重置";
  const d = Math.floor(mins / (24 * 60));
  const h = Math.floor((mins % (24 * 60)) / 60);
  const m = mins % 60;
  return [d ? `${d}d` : "", d || h ? `${h}h` : "", `${m}m`].filter(Boolean).join(" ");
}

/** One entry of the list: a profile, or one of the Claude subscription's accounts. */
const keyOf = (u: AccountUsage) => (u.account ? `${u.profileId}|${u.account.id}` : u.profileId);

/** Whether a Claude subscription session is at work (switching accounts waits for it; the Host checks too). */
const claudeBusy = (sessions: readonly Session[]) =>
  sessions.some((s) => s.runtime === "claude" && s.profileId === "claude-subscription" && !s.archivedAt && s.kind !== "sub" && (s.status === "running" || s.status === "awaiting-approval" || s.status === "awaiting-answer"));

/** The highest known use of an account (of `windows`, default all of them); null when it told no percentages. */
export const peak = (u: AccountUsage, windows: readonly UsageWindow[] = u.windows) => {
  const known = windows.flatMap((w) => (w.usedPercent === null ? [] : [w.usedPercent]));
  return known.length ? Math.max(...known) : null;
};

/** "剩 63%"; "剩 —" when the account did not say. */
const leftText = (used: number | null) => (used === null ? "剩 —" : `剩 ${Math.max(0, 100 - used)}%`);

/** The time now, again every 30 seconds (the countdowns go to the minute). */
export function useNow(on: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!on) return;
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export function UsageFooter({ link, live, sessions = [] }: { link: HostLink; live: boolean; sessions?: readonly Session[] }) {
  // A popover over the workbench's status bar (2026-12-09; it was the classic left column's footer, open or folded and
  // remembered): a click outside it or Esc closes it, as Orca's popovers do, so it never sits over 设置 or the nav.
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) setOpen(false); };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away, true); document.removeEventListener("keydown", esc); };
  }, [open]);
  const [usage, setUsage] = useState<AccountUsage[]>(readSavedUsage);
  const [loading, setLoading] = useState(false);
  const now = useNow(open);
  const settings = useSettings(link);
  const balances = (useProfiles(link) ?? []).filter((p) => p.balance && quotaOf(settings, p.id).footer);
  const shown = usage.filter((u) => quotaOf(settings, u.profileId).footer).map((u) => ({ ...u, windows: shownWindows(settings, u) }));
  const accounts = shown.filter((u) => u.account);
  const [switching, setSwitching] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const busy = claudeBusy(sessions);

  const load = useCallback(
    (refresh: boolean) => {
      if (!link.url) return;
      setLoading(refresh);
      call(link, "GET /api/usage", {}, undefined, refresh ? { refresh: "1" } : {})
        .then((list) => {
          // A plain read without numbers keeps the numbers known from before.
          setUsage((cur) => list.map((u) => (u.windows.length || refresh ? u : { ...(cur.find((c) => keyOf(c) === keyOf(u)) ?? u), ...(u.account ? { account: u.account } : {}) })));
          if (refresh) writeStoredJson(STORED_KEY, list);
        })
        .catch(() => undefined)
        .finally(() => setLoading(false));
    },
    [link],
  );

  useEffect(() => load(false), [load]);
  // Open: read the accounts now and every few minutes.
  useEffect(() => {
    if (!open) return;
    load(true);
    const t = setInterval(() => load(true), REFRESH_MS);
    return () => clearInterval(t);
  }, [open, load]);

  async function switchTo(u: AccountUsage) {
    if (!u.account) return;
    setSwitching(u.account.id);
    setSwitchError(null);
    try {
      await call(link, "PUT /api/claude-accounts/current", {}, { id: u.account.id });
      load(false);
    } catch (err) {
      setSwitchError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setSwitching(null);
    }
  }

  const toggle = () => setOpen((v) => !v);

  return (
    <div className={open ? "nav-footer [.wb-statusbar_&]:[position:static] [.wb-statusbar_&]:flex-row [.wb-statusbar_&]:min-w-0 [.wb-statusbar_&]:border-0 [.wb-statusbar_&]:[background:none] m-0 p-0 [border-top:1px_solid_var(--border)] flex flex-col [background:var(--bg-nav)] open" : "nav-footer [.wb-statusbar_&]:[position:static] [.wb-statusbar_&]:flex-row [.wb-statusbar_&]:min-w-0 [.wb-statusbar_&]:border-0 [.wb-statusbar_&]:[background:none] m-0 p-0 [border-top:1px_solid_var(--border)] flex flex-col [background:var(--bg-nav)]"} ref={box}>
      {open && (
        <div className="usage-list [.wb-statusbar_&]:absolute [.wb-statusbar_&]:[bottom:calc(100%_+_6px)] [.wb-statusbar_&]:left-2 [.wb-statusbar_&]:z-50 [.wb-statusbar_&]:[width:min(480px,calc(100vw_-_24px))] [.wb-statusbar_&]:[max-height:min(480px,65vh)] [.wb-statusbar_&]:[padding:8px_12px] [.wb-statusbar_&]:[border:1px_solid_var(--border)] [.wb-statusbar_&]:[border-radius:10px] [.wb-statusbar_&]:[background:var(--popover)] [.wb-statusbar_&]:[color:var(--popover-foreground)] [.wb-statusbar_&]:[box-shadow:0_10px_30px_rgb(0_0_0_/_14%)] [.wb-statusbar_&]:[animation:orca-pop-in_150ms_cubic-bezier(0.16,1,0.3,1)_both] flex flex-col [padding:6px_14px_4px] [max-height:50vh] overflow-y-auto [container-type:inline-size] [&:not(amo-x)]:[&_.link-btn]:p-0 [&_>_.link-btn]:self-start [&_>_.link-btn]:[margin:4px_0_6px]" data-testid="usage-list">
          {shown.length === 0 && balances.length === 0 && <span className="usage-note [&.error]:[color:var(--error-text)] text-[11px] [color:var(--text-faint)]">没有要显示的额度。在 设置 → 额度 里选。</span>}
          {shown.map((u) =>
            u.account ? (
              <AccountCard
                key={keyOf(u)}
                usage={u}
                now={now}
                action={
                  <button
                    type="button"
                    className="btn-ghost small usage-switch"
                    disabled={!!switching || busy}
                    title={busy ? "有 Claude 会话正在进行，等它结束（或停止）后再切换" : `切换到「${u.account.label}」：之后 Claude 订阅的会话都用这个账号`}
                    onClick={() => void switchTo(u)}
                    data-testid="usage-switch"
                  >
                    {switching === u.account.id ? "切换中…" : "切换"}
                  </button>
                }
              />
            ) : (
              <UsageAccount key={keyOf(u)} usage={u} now={now} />
            ),
          )}
          {accounts.length > 1 && busy && <span className="usage-note [&.error]:[color:var(--error-text)] text-[11px] [color:var(--text-faint)]">有 Claude 会话正在进行，结束（或停止）后才能切换。</span>}
          {switchError && (
            <span className="usage-note [&.error]:[color:var(--error-text)] text-[11px] [color:var(--text-faint)] error" role="alert">
              {switchError}
            </span>
          )}
          {balances.map((p) => (
            <BalanceAccount key={p.id} link={link} profile={p} />
          ))}
          <button type="button" className="link-btn" onClick={() => load(true)} disabled={loading}>
            {loading ? "正在读取…" : "刷新"}
          </button>
        </div>
      )}
      <button type="button" className="usage-toggle [.wb-statusbar_&]:flex-nowrap [.wb-statusbar_&]:gap-1.5 [.wb-statusbar_&]:w-auto [.wb-statusbar_&]:h-5 [.wb-statusbar_&]:[padding:0_4px] [.wb-statusbar_&]:[border-radius:4px] [.wb-statusbar_&]:[color:var(--muted-foreground)] [.wb-statusbar_&]:text-[12px] [.wb-statusbar_&]:whitespace-nowrap [.wb-statusbar_&:hover]:[background:var(--accent)] [.wb-statusbar_&:hover]:[color:var(--foreground)] [.wb-statusbar_&[aria-expanded='true']]:[background:var(--accent)] [.wb-statusbar_&[aria-expanded='true']]:[color:var(--foreground)] flex items-center gap-1.5 flex-wrap w-full [padding:9px_14px] border-0 bg-transparent [color:var(--text-faint)] [font-size:var(--fs-cap)] text-left cursor-pointer hover:[background:var(--chip)] [&:not(amo-x)]:hover:[color:var(--text-dim)]" aria-expanded={open} onClick={toggle} title={open ? "收起额度" : "展开额度：订阅用量和渠道余额"}>
        <span className={live ? "dot [.wb-statusbar_.usage-toggle_&]:w-1.5 [.wb-statusbar_.usage-toggle_&]:h-1.5 w-1.75 h-1.75 [border-radius:50%] flex-none [.usage-toggle_&]:w-1.75 [.usage-toggle_&]:h-1.75 [.usage-toggle_&]:[background:var(--muted-dot)] [.usage-toggle_&.live]:[background:var(--running)] [.bar-btn.track_&]:[fill:none] [.bar-btn.track.on_&]:[fill:currentColor] [&:not(amo-x)]:[.remote-presence_&]:[background:var(--text-faint)] [&:not(amo-x)]:[.remote-presence-online_&]:[background:var(--running)] [&:not(amo-x):not(amo-x)]:[.remote-presence-lost_&]:[background:var(--attention)] live" : "dot [.wb-statusbar_.usage-toggle_&]:w-1.5 [.wb-statusbar_.usage-toggle_&]:h-1.5 w-1.75 h-1.75 [border-radius:50%] flex-none [.usage-toggle_&]:w-1.75 [.usage-toggle_&]:h-1.75 [.usage-toggle_&]:[background:var(--muted-dot)] [.usage-toggle_&.live]:[background:var(--running)] [.bar-btn.track_&]:[fill:none] [.bar-btn.track.on_&]:[fill:currentColor] [&:not(amo-x)]:[.remote-presence_&]:[background:var(--text-faint)] [&:not(amo-x)]:[.remote-presence-online_&]:[background:var(--running)] [&:not(amo-x):not(amo-x)]:[.remote-presence-lost_&]:[background:var(--attention)]"} aria-hidden="true" />
        <span data-testid="host-status">{live ? "Host 运行中" : "Host 重新连接中…"}</span>
        <span className="usage-peaks [.wb-statusbar_&]:ml-1 [.wb-statusbar_&]:gap-1.5 [.wb-statusbar_&]:[font-family:inherit] [.wb-statusbar_&]:tabular-nums ml-auto flex gap-1.75 [font-family:var(--font-code)] min-w-0 overflow-hidden whitespace-nowrap [&_>_span_+_span::before]:[content:'·'] [&_>_span_+_span::before]:mr-1.75 [&_>_span_+_span::before]:[color:var(--text-faint)] [&_.hot]:[color:var(--error-text)]">
          {shown.filter((u) => !u.account || u.account.current).map((u) => {
            // What is left of the tightest window (2026-11-13, the user: 折叠后显示当前账号余量); every window in the tip.
            const p = peak(u);
            const tip = [u.account ? `${u.label} · ${u.account.label}` : u.label, ...u.windows.map((w) => `${w.label} ${leftText(w.usedPercent)}${w.resetsAt ? ` · ${resetIn(w.resetsAt)} 后重置` : ""}`)].join("\n");
            return (
              <span key={keyOf(u)} className={p !== null && p >= 80 ? "hot" : undefined} title={tip} data-testid="usage-peak">
                {u.label} {p === null ? "—" : `${p >= 80 ? "! " : ""}${leftText(p)}`}
              </span>
            );
          })}
          {balances.map((p) => (
            <BalancePeak key={p.id} link={link} profile={p} />
          ))}
        </span>
      </button>
    </div>
  );
}

/**
 * One of the Claude subscription's accounts in the open list (方案 A, 2026-11-13): the person's name for it and, under
 * it, its name and plan at Claude; its windows side by side — the bar, what is left, when it resets. The one in use is
 * tinted and says so instead of `action` (切换).
 */
function AccountCard({ usage: u, now, action }: { usage: AccountUsage; now: Date; action: ReactNode }) {
  const a = u.account!;
  const who = [a.name && a.name !== a.label ? a.name : null, a.plan].filter(Boolean).join(" · ");
  return (
    <div className={a.current ? "usage-card flex flex-col gap-0.5 [padding:7px_8px_8px] [margin:3px_0] [border-radius:7px] [border:1px_solid_var(--divider)] [&.current]:[background:var(--selected)] [&.current]:[border-color:transparent] [&.current]:[box-shadow:inset_3px_0_0_var(--primary)] current" : "usage-card flex flex-col gap-0.5 [padding:7px_8px_8px] [margin:3px_0] [border-radius:7px] [border:1px_solid_var(--divider)] [&.current]:[background:var(--selected)] [&.current]:[border-color:transparent] [&.current]:[box-shadow:inset_3px_0_0_var(--primary)]"} data-testid="usage-account" data-account={a.id} data-current={a.current ? "1" : "0"}>
      <div className="usage-card-head flex items-center gap-1.5 min-w-0 leading-[20px] [&_.usage-switch]:ml-auto [&_.usage-switch]:flex-none">
        <b className="usage-card-name text-[12.5px] font-semibold [color:var(--text)] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" title={a.email ? `${a.label} · ${a.email}` : a.label}>
          {a.label}
        </b>
        {a.current ? <span className="usage-card-tag ml-auto flex-none text-[11px] [color:var(--primary)] whitespace-nowrap">✓ 正在使用</span> : action}
      </div>
      {who && (
        <span className="usage-card-who text-[11px] [color:var(--text-faint)] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" title={[a.name, a.email, a.plan].filter(Boolean).join(" · ")} data-testid="usage-account-who">
          {who}
        </span>
      )}
      {u.windows.length > 0 && (
        <div className="usage-card-grid grid gap-2 mt-1" style={{ gridTemplateColumns: `repeat(${u.windows.length}, minmax(0, 1fr))` }}>
          {u.windows.map((w) => {
            const used = w.usedPercent;
            const hot = used !== null && used >= 80;
            return (
              <div key={w.label} className="usage-cell flex flex-col gap-0.75 min-w-0" data-testid="usage-window">
                <span className="usage-cell-label text-[10.5px] [color:var(--text-dim)] overflow-hidden text-ellipsis whitespace-nowrap" title={w.label}>
                  {w.label}
                </span>
                <div className="usage-bar [&_.hot]:[color:var(--error-text)] h-0.75 [border-radius:2px] [background:var(--chip)] overflow-hidden [&_span]:block [&_span]:h-full [&_span]:[background:var(--primary)] [&_span.hot]:[background:var(--error)] [.remote-banner-win_&]:flex-none [.remote-banner-win_&]:w-9 [.remote-banner-win_&]:h-1 [.remote-banner-win_&]:[background:color-mix(in_srgb,var(--text-faint)_30%,transparent)] @max-[760px]/remote-banner:[.remote-banner-win_&]:hidden" aria-label={used === null ? `${w.label} 用量未知` : `${w.label} 已用 ${used}%`}>
                  {used !== null && <span className={hot ? "hot" : undefined} style={{ width: `${Math.min(100, used)}%` }} />}
                </div>
                <span className={hot ? "usage-cell-left [font-family:var(--font-code)] text-[11.5px] [color:var(--text)] whitespace-nowrap [&.hot]:[color:var(--error-text)] hot" : "usage-cell-left [font-family:var(--font-code)] text-[11.5px] [color:var(--text)] whitespace-nowrap [&.hot]:[color:var(--error-text)]"} title={used === null ? "账号没有告诉用了多少" : `已用 ${used}%`}>
                  {hot ? "! " : ""}
                  {leftText(used)}
                </span>
                {w.resetsAt && (
                  <span className="usage-cell-reset [font-family:var(--font-code)] text-[10.5px] [color:var(--text-faint)] whitespace-nowrap" title={`${new Date(w.resetsAt).toLocaleString()} 重置`} data-testid="usage-reset">
                    {resetIn(w.resetsAt, now)}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
      {u.note && <span className="usage-note [&.error]:[color:var(--error-text)] text-[11px] [color:var(--text-faint)]">{u.note}</span>}
    </div>
  );
}

/** One subscription account in the open list: its windows (what is left, when it resets); `action`: 切换. Also the 远程 line's (RemoteBanner). */
export function UsageAccount({ usage: u, now, action }: { usage: AccountUsage; now: Date; action?: ReactNode }) {
  const other = !!u.account && !u.account.current;
  const antigravity = isAntigravityProfile(u.profileId);
  return (
    <div className={other ? "usage-acct grid [grid-template-columns:70px_minmax(0,1fr)] gap-x-2.5 items-start [padding:9px_0] [.usage-acct_+_&]:[border-top:1px_solid_var(--divider)] @max-[235px]:[grid-template-columns:minmax(0,1fr)] @max-[235px]:gap-y-1 [.remote-banner-usage_&]:[grid-template-columns:130px_minmax(0,1fr)] other" : "usage-acct grid [grid-template-columns:70px_minmax(0,1fr)] gap-x-2.5 items-start [padding:9px_0] [.usage-acct_+_&]:[border-top:1px_solid_var(--divider)] @max-[235px]:[grid-template-columns:minmax(0,1fr)] @max-[235px]:gap-y-1 [.remote-banner-usage_&]:[grid-template-columns:130px_minmax(0,1fr)]"} data-testid="usage-account" data-account={u.account?.id} data-current={u.account ? (u.account.current ? "1" : "0") : undefined}>
      <b className="usage-acct-name text-[12.5px] font-semibold [color:var(--text)] overflow-hidden text-ellipsis whitespace-nowrap leading-[18px] [.usage-acct.other_&]:font-medium [.usage-acct.other_&]:[color:var(--text-dim)]" title={u.account ? `${u.label} · ${u.account.label}` : u.label}>
        {antigravity ? <span className="flex min-w-0 items-center gap-1"><AntigravityIcon small /><span className="truncate">{u.label.replace(/^Antigravity · /, "")}</span></span> : other ? u.account!.label : u.label}
      </b>
      <div className="usage-acct-body flex flex-col gap-1.25 min-w-0">
        {u.account && (
          <div className="usage-win-line [.usage-acct_&]:leading-[18px] flex items-center gap-2 [font-size:var(--fs-cap)] [color:var(--text-dim)] usage-acct-who [color:var(--text-dim)]">
            <span className="usage-acct-label min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" title={u.account.label}>
              {u.account.current ? `✓ 正在使用 · ${u.account.label}` : "○ 未使用"}
            </span>
            {action}
          </div>
        )}
        {u.windows.map((w) => {
          const used = w.usedPercent;
          return (
            <div key={w.label} className="usage-win flex flex-col gap-0.75" data-testid="usage-window">
              <div className="usage-win-line [.usage-acct_&]:leading-[18px] flex items-center gap-2 [font-size:var(--fs-cap)] [color:var(--text-dim)]">
                <span>{w.label}</span>
                <span className="usage-left ml-auto [font-family:var(--font-code)] [color:var(--text)]" title={used === null ? "账号没有告诉用了多少" : `已用 ${used}%`}>
                  {used === null ? "剩 —" : `剩 ${Math.max(0, 100 - used)}%`}
                </span>
                {w.resetsAt && (
                  <span className="usage-reset inline-flex items-center gap-0.75 min-w-18 justify-end [font-family:var(--font-code)] [color:var(--text-dim)] [&_svg]:flex-none [&_svg]:w-3 [&_svg]:h-3" title={`${new Date(w.resetsAt).toLocaleString()} 重置`} data-testid="usage-reset">
                    <IconClock />
                    {Date.parse(w.resetsAt) <= now.getTime() ? "已重置" : `${resetIn(w.resetsAt, now)} 后重置`}
                  </span>
                )}
              </div>
              <div className="usage-bar [&_.hot]:[color:var(--error-text)] h-0.75 [border-radius:2px] [background:var(--chip)] overflow-hidden [&_span]:block [&_span]:h-full [&_span]:[background:var(--primary)] [&_span.hot]:[background:var(--error)] [.remote-banner-win_&]:flex-none [.remote-banner-win_&]:w-9 [.remote-banner-win_&]:h-1 [.remote-banner-win_&]:[background:color-mix(in_srgb,var(--text-faint)_30%,transparent)] @max-[760px]/remote-banner:[.remote-banner-win_&]:hidden" aria-label={used === null ? `${w.label} 用量未知` : `${w.label} 已用 ${used}%`}>
                {used !== null && <span className={used >= 80 ? "hot" : undefined} style={{ width: `${Math.min(100, used)}%` }} />}
              </div>
            </div>
          );
        })}
        {u.note && <span className="usage-note [&.error]:[color:var(--error-text)] text-[11px] [color:var(--text-faint)]">{u.note}</span>}
      </div>
    </div>
  );
}

/** A channel's balance in the open list. */
function BalanceAccount({ link, profile }: { link: HostLink; profile: ModelProfile }) {
  const { balance, loading, refresh } = useBalance(link, profile);
  return (
    <div className="usage-acct grid [grid-template-columns:70px_minmax(0,1fr)] gap-x-2.5 items-start [padding:9px_0] [.usage-acct_+_&]:[border-top:1px_solid_var(--divider)] @max-[235px]:[grid-template-columns:minmax(0,1fr)] @max-[235px]:gap-y-1 [.remote-banner-usage_&]:[grid-template-columns:130px_minmax(0,1fr)]" data-testid="usage-balance">
      <b className="usage-acct-name text-[12.5px] font-semibold [color:var(--text)] overflow-hidden text-ellipsis whitespace-nowrap leading-[18px] [.usage-acct.other_&]:font-medium [.usage-acct.other_&]:[color:var(--text-dim)]">{profile.label}</b>
      <div className="usage-win-line [.usage-acct_&]:leading-[18px] flex items-center gap-2 [font-size:var(--fs-cap)] [color:var(--text-dim)]">
        <span className={balance && !balance.ok ? "usage-note [&.error]:[color:var(--error-text)] text-[11px] [color:var(--text-faint)]" : undefined}>{loading && !balance ? "正在查询…" : balance ? balanceText(balance) : "—"}</span>
        <button type="button" className="link-btn usage-query ml-auto" onClick={refresh} disabled={loading}>
          查询
        </button>
      </div>
    </div>
  );
}

/** A channel's balance in the folded line: "DeepSeek ¥88.10". */
function BalancePeak({ link, profile }: { link: HostLink; profile: ModelProfile }) {
  const { balance } = useBalance(link, profile);
  return (
    <span title={balance ? balanceText(balance) : undefined}>
      {profile.label} {balance?.ok ? money(balance.remaining ?? balance.used, balance.unit) : "—"}
    </span>
  );
}
