import { useState } from "react";
import type { AccountUsage, ChannelBalance, Id, ModelProfile, RemotePeerUsage, Session, Task } from "@amo-studio/protocol";
import type { CopyStatus } from "../remote/remote.js";
import { SESSION_LOOK, relativeTime, taskStatus } from "../lib/status.js";
import { readStored, writeStored } from "../lib/stored.js";
import { balanceText, money } from "../lib/balance.js";
import { UsageAccount, resetIn, useNow } from "../board/UsageFooter.js";

// 远程 (step 2, 2026-10-29) under the head of a copy of another computer's task. 2026-10-30 (the user): one line by
// default — the 远程 mark, where it runs and how its models are doing; the explanation folds out beneath, under the
// title (not under the mark). Open or folded is remembered for every copy.

const OPEN_KEY = "amo.remoteBannerOpen";

const readOpen = (): boolean => readStored(OPEN_KEY) === "1";

const writeOpen = (on: boolean): void => writeStored(OPEN_KEY, on ? "1" : "0");

/** The task's models there (those of its sessions, not subagents) and the status that most needs the person. */
export function remoteWatch(sessions: readonly Session[], profiles: readonly ModelProfile[]): { models: Array<{ id: Id; label: string }>; status: Session["status"] | null } {
  const live = sessions.filter((s) => !s.archivedAt && s.kind !== "sub");
  const models = [...new Set(live.map((s) => s.profileId))].flatMap((id) => {
    const label = profiles.find((p) => p.id === id)?.label;
    return label ? [{ id, label }] : [];
  });
  return { models, status: taskStatus(live) };
}

/**
 * 远程额度 (2026-11-06, the user: 被控端追踪了这个模型的额度，就直接显示被控端的信息): what A last read of a model's
 * quota (pushed by A, never asked for here). Nothing when A has no numbers for it — no 「未知」.
 */
export function remoteQuota(usage: RemotePeerUsage | undefined, profileId: Id): { usage?: AccountUsage; balance?: ChannelBalance } | null {
  const found = usage?.usage.find((x) => x.profileId === profileId);
  // A model's own weekly limit (Fable 每周…) stays out of this line (2026-11-13: shown only where 设置 → 额度 turns it on).
  const u = found ? { ...found, windows: found.windows.filter((w) => !w.model) } : undefined;
  const b = usage?.balances.find((x) => x.profileId === profileId);
  return u || b ? { ...(u ? { usage: u } : {}), ...(b ? { balance: b } : {}) } : null;
}

/**
 * The folded line's word on a model's quota (2026-11-06, the user: Claude 的 5 小时和周限额都要显示，用进度条): every
 * window with the left column's bar and how much is used (「5 小时 ▬▭ 37% · 每周 ▬▭ 12%」), or, without windows, the
 * balance (「余额 ¥88.10」). A narrow page drops the bars first, then clips (as the left column's folded line does).
 */
function QuotaInline({ usage, balance, from, now }: { usage?: AccountUsage; balance?: ChannelBalance; from: string; now: Date }) {
  const windows = usage?.windows ?? [];
  if (!windows.length && !balance) return null;
  return (
    <span className="remote-banner-quota inline-flex items-center gap-1.5 [font-family:var(--font-code)]" data-testid="remote-banner-quota">
      {windows.map((w) => {
        const used = w.usedPercent;
        const hot = used !== null && used >= 80;
        const title = `${from} 上的数据：${w.label}${used === null ? "用量未知" : `已用 ${used}%，剩 ${Math.max(0, 100 - used)}%`}${w.resetsAt ? `，${resetIn(w.resetsAt, now)} 后重置` : ""}`;
        return (
          <span key={w.label} className="remote-banner-win inline-flex items-center gap-1.25 [.remote-banner-win_+_&::before]:[content:'·'] [.remote-banner-win_+_&::before]:mr-0.25 [.remote-banner-win_+_&::before]:[color:var(--text-faint)]" title={title} data-testid="remote-banner-win">
            <span className="remote-banner-win-label [font-family:var(--font-ui)]">{w.label}</span>
            <span className="usage-bar [&_.hot]:[color:var(--error-text)] h-0.75 [border-radius:2px] [background:var(--chip)] overflow-hidden [&_span]:block [&_span]:h-full [&_span]:[background:var(--primary)] [&_span.hot]:[background:var(--error)] [.remote-banner-win_&]:flex-none [.remote-banner-win_&]:w-9 [.remote-banner-win_&]:h-1 [.remote-banner-win_&]:[background:color-mix(in_srgb,var(--text-faint)_30%,transparent)] @max-[760px]/remote-banner:[.remote-banner-win_&]:hidden" aria-hidden="true">
              {used !== null && <span className={hot ? "hot" : undefined} style={{ width: `${Math.min(100, used)}%` }} />}
            </span>
            <span className={hot ? "remote-banner-win-pct [color:var(--text)] [&.hot]:[color:var(--error-text)] hot" : "remote-banner-win-pct [color:var(--text)] [&.hot]:[color:var(--error-text)]"}>{used === null ? "—" : `${used}%`}</span>
          </span>
        );
      })}
      {!windows.length && balance && (
        <span className="remote-banner-win inline-flex items-center gap-1.25 [.remote-banner-win_+_&::before]:[content:'·'] [.remote-banner-win_+_&::before]:mr-0.25 [.remote-banner-win_+_&::before]:[color:var(--text-faint)]" title={`${from} 上的数据：${balanceText(balance)}`} data-testid="remote-banner-win">
          <span className="remote-banner-win-pct [color:var(--text)] [&.hot]:[color:var(--error-text)]">{balance.remaining !== null ? `余额 ${money(balance.remaining, balance.unit)}` : balanceText(balance)}</span>
        </span>
      )}
    </span>
  );
}

export function RemoteBanner({ task, copy, sessions, profiles, usage }: { task: Task; copy: CopyStatus; sessions: readonly Session[]; profiles: readonly ModelProfile[]; usage?: RemotePeerUsage }) {
  const [open, setOpenState] = useState(readOpen);
  const setOpen = (on: boolean) => {
    setOpenState(on);
    writeOpen(on);
  };
  const remote = task.remote!;
  const title = copy.state === "revoked" ? "授权已收回" : copy.state === "offline" ? copy.label : `在 ${copy.name} 上运行`;
  const detail =
    copy.state === "revoked"
      ? `${remote.reason && remote.reason !== "授权已收回" ? `${remote.reason}。` : `${copy.name} 收回了这个任务的授权。`}已经同步的记录还能看，不会再连回去。归档会清掉这台电脑上的副本。`
      : copy.state === "offline"
        ? `记录能看；现在不能发消息、不能审批，写好的消息留在输入框里。${copy.self ? "这台电脑连上团队服务器后" : `${copy.name} 回来后`}会自动重连，补齐这段时间的记录。`
        : `这是 ${remote.account} 的「${copy.name}」授权给这台电脑的任务：模型调用和命令都在那台电脑上。对话里的 HTML、Markdown 和图片可以点开看（从那台电脑取过来）；这台电脑发消息引出的那一轮里，agent 打开的查看包和 Review 在这里弹出来，可以看、批注；终端和其他操作要在那边用。`;
  const watch = copy.state === "revoked" ? null : remoteWatch(sessions, profiles);
  const look = watch?.status ? SESSION_LOOK[watch.status] : null;
  const quotas = (watch?.models ?? []).flatMap((m) => {
    const q = remoteQuota(usage, m.id);
    return q ? [{ ...m, ...q }] : [];
  });
  // Ticking for the reset times (the folded line's tooltips too).
  const now = useNow(quotas.length > 0);
  return (
    <div className={`remote-banner flex-none flex items-center gap-3 [margin:10px_24px_8px] [padding:9px_14px] [border-radius:10px] [border:1px_solid_var(--border)] [background:var(--panel)] text-[13px] [&.offline]:[border-style:dashed] [&.offline]:[border-color:var(--border-strong)] [&.offline]:[background:repeating-linear-gradient(135deg,var(--chip)_0_8px,var(--panel)_8px_16px)] [&.revoked]:[border-style:dashed] [&.revoked]:[border-color:var(--border-strong)] [&.revoked]:[background:repeating-linear-gradient(135deg,var(--chip)_0_8px,var(--panel)_8px_16px)] data-[state]:flex-col data-[state]:items-stretch data-[state]:gap-0 data-[state]:p-0 data-[state]:[container:remote-banner_/_inline-size] [&_.remote-banner-usage]:[max-height:none] [&_.remote-banner-usage]:overflow-visible [&_.remote-banner-usage]:[margin:0_14px_8px_60px] [&_.remote-banner-usage]:p-0 [&_.remote-banner-usage]:max-w-130 ${copy.state}${open ? " open" : ""}`} role="status" data-testid="remote-banner" data-state={copy.state}>
      <button type="button" className="remote-banner-head flex items-center gap-2.5 w-full min-w-0 [padding:7px_14px] border-0 [border-radius:10px] bg-transparent [color:var(--text)] [font:inherit] text-left cursor-pointer" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="remote-banner-toggle">
        <span className="remote-badge flex-none [padding:0_5px] [border-radius:var(--r-btn)] [border:1px_solid_var(--primary)] [color:var(--primary)] font-semibold text-[11px] leading-[16px] [letter-spacing:0.05em] [.card.remote-off_&]:[border-color:var(--text-faint)] [.card.remote-off_&]:[color:var(--text-faint)] [.remote-banner.offline_&]:[border-color:var(--text-faint)] [.remote-banner.offline_&]:[color:var(--text-faint)] [.remote-banner.revoked_&]:[border-color:var(--text-faint)] [.remote-banner.revoked_&]:[color:var(--text-faint)] [.meta-item_&]:mr-1.25 [.remote-banner-head_&]:w-9 [.remote-banner-head_&]:box-border [.remote-banner-head_&]:text-center [.vw-dir_&]:inline-block [.vw-dir_&]:mr-0.5 [.vw-dir_&]:[font-family:var(--font-ui,inherit)]">远程</span>
        <b className="remote-banner-title flex-none font-bold whitespace-nowrap">{title}</b>
        {watch && watch.models.length > 0 && (
          <span className="remote-banner-watch flex items-center gap-2.5 min-w-0 [color:var(--text-dim)] text-[12px]" data-testid="remote-banner-watch">
            <span className="remote-banner-models overflow-hidden text-ellipsis whitespace-nowrap flex items-center min-w-0">
              {watch.models.map((m, i) => {
                const q = quotas.find((x) => x.id === m.id);
                return (
                  <span key={m.id} className="remote-banner-model flex-none inline-flex items-center gap-2 whitespace-nowrap [.remote-banner-model_+_&]:ml-0.5">
                    {i > 0 && "、"}
                    <span className="remote-banner-model-name">{m.label}</span>
                    {q && <QuotaInline usage={q.usage} balance={q.balance} from={copy.name} now={now} />}
                  </span>
                );
              })}
            </span>
            {look && copy.state === "online" && (
              <span className="remote-banner-status flex-none inline-flex items-center gap-1.25 whitespace-nowrap" style={{ color: look.text }}>
                <span className="remote-banner-dot w-1.75 h-1.75 [border-radius:50%]" style={{ background: look.dot }} />
                {look.label}
              </span>
            )}
          </span>
        )}
        {copy.syncing && (
          <span className="remote-banner-sync inline-flex items-center gap-1.5 min-w-0 [color:var(--text-dim)] text-[12px] whitespace-nowrap overflow-hidden text-ellipsis [&_.starting-spin]:w-2.75 [&_.starting-spin]:h-2.75 [&_.starting-spin]:[border-width:1.5px] [&_.starting-spin]:flex-none" data-testid="remote-banner-sync">
            <span className="starting-spin" aria-hidden="true" />
            {copy.syncing}
          </span>
        )}
        <span className="remote-banner-more flex-none ml-auto [color:var(--text-faint)] text-[12px] whitespace-nowrap [.remote-banner-head:hover_&]:[color:var(--text)]">{open ? "收起说明" : "说明"}</span>
        <span className={`remote-banner-caret [.remote-banner-head:hover_&]:[color:var(--text)] flex-none [color:var(--text-faint)] text-[14px] [line-height:1] [transition:transform_0.15s] [&.open]:[transform:rotate(180deg)]${open ? " open" : ""}`} aria-hidden>
          ▾
        </span>
      </button>
      {open && (
        <p className="remote-banner-detail m-0 [padding:0_14px_9px_60px] [color:var(--text-dim)] [line-height:1.6]" data-testid="remote-banner-detail">
          {detail}
        </p>
      )}
      {open && quotas.length > 0 && (
        <div className="remote-banner-usage usage-list [.wb-statusbar_&]:absolute [.wb-statusbar_&]:[bottom:calc(100%_+_6px)] [.wb-statusbar_&]:left-2 [.wb-statusbar_&]:z-50 [.wb-statusbar_&]:[width:min(480px,calc(100vw_-_24px))] [.wb-statusbar_&]:[max-height:min(480px,65vh)] [.wb-statusbar_&]:[padding:8px_12px] [.wb-statusbar_&]:[border:1px_solid_var(--border)] [.wb-statusbar_&]:[border-radius:10px] [.wb-statusbar_&]:[background:var(--popover)] [.wb-statusbar_&]:[color:var(--popover-foreground)] [.wb-statusbar_&]:[box-shadow:0_10px_30px_rgb(0_0_0_/_14%)] [.wb-statusbar_&]:[animation:orca-pop-in_150ms_cubic-bezier(0.16,1,0.3,1)_both] flex flex-col [padding:6px_14px_4px] [max-height:50vh] overflow-y-auto [container-type:inline-size] [&:not(amo-x)]:[&_.link-btn]:p-0 [&_>_.link-btn]:self-start [&_>_.link-btn]:[margin:4px_0_6px]" data-testid="remote-banner-usage">
          {quotas.map((q) => (
            <RemoteQuota key={q.id} label={q.label} usage={q.usage} balance={q.balance} from={copy.name} now={now} />
          ))}
        </div>
      )}
    </div>
  );
}

/** One model's quota as A read it, in the left column's form, saying whose numbers they are and how old. */
function RemoteQuota({ label, usage, balance, from, now }: { label: string; usage?: AccountUsage; balance?: ChannelBalance; from: string; now: Date }) {
  const whose = (at: string | null) => `${from} 上的数据${at ? ` · ${relativeTime(at, now)}更新` : ""}`;
  return (
    <>
      {usage && <UsageAccount usage={{ ...usage, label, note: `${whose(usage.updatedAt)}${usage.note ? `（${usage.note}）` : ""}` }} now={now} />}
      {balance && (
        <div className="usage-acct grid [grid-template-columns:70px_minmax(0,1fr)] gap-x-2.5 items-start [padding:9px_0] [.usage-acct_+_&]:[border-top:1px_solid_var(--divider)] @max-[235px]:[grid-template-columns:minmax(0,1fr)] @max-[235px]:gap-y-1 [.remote-banner-usage_&]:[grid-template-columns:130px_minmax(0,1fr)]" data-testid="usage-balance">
          <b className="usage-acct-name text-[12.5px] font-semibold [color:var(--text)] overflow-hidden text-ellipsis whitespace-nowrap leading-[18px] [.usage-acct.other_&]:font-medium [.usage-acct.other_&]:[color:var(--text-dim)]">{label}</b>
          <div className="usage-acct-body flex flex-col gap-1.25 min-w-0">
            <div className="usage-win-line [.usage-acct_&]:leading-[18px] flex items-center gap-2 [font-size:var(--fs-cap)] [color:var(--text-dim)]">
              <span>{balanceText(balance)}</span>
            </div>
            <span className="usage-note [&.error]:[color:var(--error-text)] text-[11px] [color:var(--text-faint)]">{whose(balance.checkedAt)}</span>
          </div>
        </div>
      )}
    </>
  );
}
