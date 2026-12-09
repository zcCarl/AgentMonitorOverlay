import { useState } from "react";
import type { RemoteTaskRequest } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { relativeTime } from "../lib/status.js";
import { StatusWord } from "./StatusWord.js";

/**
 * 远程 step 4 (2026-10-29): another of the person's computers asks this one to run a task — something to deal with, as a
 * pairing request is. Allowing needs a project and a model picked, so 「去处理」 opens 远程; 拒绝 is right here. Since
 * 安全 (2026-10-29) also a task another account's device created here, waiting for a yes (its project and model picked).
 */
export function FocusTaskRequest({ link, request }: { link: HostLink; request: RemoteTaskRequest }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function refuse() {
    setBusy(true);
    setError(null);
    try {
      await call(link, "POST /api/remote/task-requests/:id/refuse", { id: request.id }, {});
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  }
  return (
    <div className="focus-entry [--tone:var(--border-strong)] [background:var(--panel)] [border-width:1px] [border-style:solid] [border-color:var(--border)] [border-left-width:3px] [border-left-style:solid] [border-left-color:var(--tone)] [border-radius:3px] data-[tone=att]:[--tone:var(--attention)] data-[tone=run]:[--tone:var(--running)] data-[tone=done]:[--tone:var(--running)] data-[tone=wait]:[--tone:var(--muted-dot)] data-[tone=bad]:[--tone:var(--error)] [&:not(amo-x)]:data-[interrupted]:[--tone:var(--error)] open" data-tone="att" data-testid="focus-task-request">
      <div className="focus-row w-full flex items-center gap-2.5 [padding:7px_10px_7px_8px] border-0 [border-radius:0] bg-transparent [color:var(--text)] cursor-pointer text-left hover:[background:var(--panel-raised)] [.focus-row-line_>_&]:flex-1 [.focus-row-line_>_&]:min-w-0 [.focus-history_&:disabled]:cursor-default [.focus-history_&:disabled]:[opacity:0.6] [.focus-history_&:disabled:hover]:bg-transparent [&.is-static]:cursor-default [&.is-static:hover]:bg-transparent is-static">
        <StatusWord tone="att" word={request.preset ? "确认" : "请求"} />
        <span className="focus-row-text flex-1 min-w-0 flex flex-col">
          <span className="focus-title whitespace-nowrap overflow-hidden text-ellipsis font-medium">
            {request.preset ? "远程任务等你确认" : "任务请求"} · {request.name}
          </span>
          <span className="focus-sub text-[12px] whitespace-nowrap overflow-hidden text-ellipsis [.focus-group_&]:[color:var(--text-dim)] [.focus-history_&]:[color:var(--text-dim)] [&.focus-wrap]:whitespace-normal [&.focus-wrap]:[color:var(--text-dim)]">
            {request.preset ? "想在这台电脑上跑" : "请这台电脑跑"}「{request.title}」· {relativeTime(request.createdAt)}
          </span>
        </span>
      </div>
      <div className="focus-detail [padding:0_10px_10px_10px] flex flex-col gap-2">
        <span className="focus-sub text-[12px] whitespace-nowrap overflow-hidden text-ellipsis [.focus-group_&]:[color:var(--text-dim)] [.focus-history_&]:[color:var(--text-dim)] [&.focus-wrap]:whitespace-normal [&.focus-wrap]:[color:var(--text-dim)] focus-wrap">
          {request.preset ? `${request.name} 已经选好项目和模型；在「远程」里看过后点「同意并开始」，这台电脑才建任务开跑，并授权给 ${request.name}。` : `同意时选项目、专题和模型（只能选远端允许的模型），这台电脑建任务开跑，并授权给 ${request.name}。`}
        </span>
        {error && <span className="focus-error text-[12px] [color:var(--error-text)]">{error}</span>}
        <div className="focus-actions flex gap-2 flex-wrap">
          <button type="button" className="focus-approve h-7 [padding:0_12px] [border-radius:3px] [border:1px_solid_var(--attention)] [background:var(--attention)] [color:var(--on-attention)] font-semibold cursor-pointer disabled:[opacity:0.6] disabled:cursor-default" onClick={() => void window.amo?.openInWorkbench?.({ settings: "remote" })} data-testid="focus-task-request-open">
            去处理
          </button>
          <button type="button" className="focus-btn h-7 [padding:0_12px] [border-radius:3px] [border:1px_solid_var(--border-strong)] [background:var(--panel)] [color:var(--text)] cursor-pointer hover:[background:var(--chip)]" disabled={busy} onClick={() => void refuse()} data-testid="focus-task-request-refuse">
            拒绝
          </button>
        </div>
      </div>
    </div>
  );
}
