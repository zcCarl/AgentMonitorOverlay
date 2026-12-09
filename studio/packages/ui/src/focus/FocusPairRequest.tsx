import { useState } from "react";
import type { RemoteIncomingRequest } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { relativeTime } from "../lib/status.js";
import { StatusWord } from "./StatusWord.js";

/**
 * 远程 (2026-10-29, the person): a pairing request is something to deal with on Focus, like an approval — 允许 / 拒绝
 * in place, or 「在「远程」里看」 to open 远程 (设置 → 远程 until 10-29, a page until that evening, a dialog since). It leaves the list once answered (here, there, or on another of this
 * account's computers).
 */
export function FocusPairRequest({ link, request }: { link: HostLink; request: RemoteIncomingRequest }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function answer(allow: boolean) {
    setBusy(true);
    setError(null);
    try {
      await call(link, "POST /api/remote/requests/:id/answer", { id: request.id }, { allow });
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  }
  return (
    <div className="focus-entry [--tone:var(--border-strong)] [background:var(--panel)] [border-width:1px] [border-style:solid] [border-color:var(--border)] [border-left-width:3px] [border-left-style:solid] [border-left-color:var(--tone)] [border-radius:3px] data-[tone=att]:[--tone:var(--attention)] data-[tone=run]:[--tone:var(--running)] data-[tone=done]:[--tone:var(--running)] data-[tone=wait]:[--tone:var(--muted-dot)] data-[tone=bad]:[--tone:var(--error)] [&:not(amo-x)]:data-[interrupted]:[--tone:var(--error)] open" data-tone="att" data-testid="focus-pair-request">
      <div className="focus-row w-full flex items-center gap-2.5 [padding:7px_10px_7px_8px] border-0 [border-radius:0] bg-transparent [color:var(--text)] cursor-pointer text-left hover:[background:var(--panel-raised)] [.focus-row-line_>_&]:flex-1 [.focus-row-line_>_&]:min-w-0 [.focus-history_&:disabled]:cursor-default [.focus-history_&:disabled]:[opacity:0.6] [.focus-history_&:disabled:hover]:bg-transparent [&.is-static]:cursor-default [&.is-static:hover]:bg-transparent is-static">
        <StatusWord tone="att" word="配对" />
        <span className="focus-row-text flex-1 min-w-0 flex flex-col">
          <span className="focus-title whitespace-nowrap overflow-hidden text-ellipsis font-medium">配对请求 · {request.account}（{request.name}）</span>
          <span className="focus-sub text-[12px] whitespace-nowrap overflow-hidden text-ellipsis [.focus-group_&]:[color:var(--text-dim)] [.focus-history_&]:[color:var(--text-dim)] [&.focus-wrap]:whitespace-normal [&.focus-wrap]:[color:var(--text-dim)]">想和这台电脑配对 · {relativeTime(request.createdAt)}</span>
        </span>
      </div>
      <div className="focus-detail [padding:0_10px_10px_10px] flex flex-col gap-2">
        <span className="focus-sub text-[12px] whitespace-nowrap overflow-hidden text-ellipsis [.focus-group_&]:[color:var(--text-dim)] [.focus-history_&]:[color:var(--text-dim)] [&.focus-wrap]:whitespace-normal [&.focus-wrap]:[color:var(--text-dim)] focus-wrap">只在这是你自己的另一台电脑时允许：以后它能用这台电脑上的模型账号跑任务。</span>
        {error && <span className="focus-error text-[12px] [color:var(--error-text)]">{error}</span>}
        <div className="focus-actions flex gap-2 flex-wrap">
          <button type="button" className="focus-approve h-7 [padding:0_12px] [border-radius:3px] [border:1px_solid_var(--attention)] [background:var(--attention)] [color:var(--on-attention)] font-semibold cursor-pointer disabled:[opacity:0.6] disabled:cursor-default" disabled={busy} onClick={() => void answer(true)} data-testid="focus-pair-allow">
            允许
          </button>
          <button type="button" className="focus-btn h-7 [padding:0_12px] [border-radius:3px] [border:1px_solid_var(--border-strong)] [background:var(--panel)] [color:var(--text)] cursor-pointer hover:[background:var(--chip)]" disabled={busy} onClick={() => void answer(false)} data-testid="focus-pair-refuse">
            拒绝
          </button>
          <button type="button" className="focus-btn h-7 [padding:0_12px] [border-radius:3px] [border:1px_solid_var(--border-strong)] [background:var(--panel)] [color:var(--text)] cursor-pointer hover:[background:var(--chip)]" onClick={() => void window.amo?.openInWorkbench?.({ settings: "remote" })} data-testid="focus-pair-settings">
            在「远程」里看
          </button>
        </div>
      </div>
    </div>
  );
}
