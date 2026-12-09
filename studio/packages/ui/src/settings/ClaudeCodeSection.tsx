import { useEffect, useState } from "react";
import type { ClaudeCodeStatus } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";

// 设置 → 模型 → a channel on Claude Code (2026-10-24): which Claude Code its sessions run on. The portable Studio ships
// none: the person installs Claude Code, and until then Claude 订阅, GLM and every Claude 方案 channel are unavailable.

const SOURCE: Record<NonNullable<ClaudeCodeStatus["source"]>, string> = {
  installed: "本机安装的",
  bundled: "SDK 附带的（源码运行）",
  env: "AMO_STUDIO_CLAUDE 指定的",
};

export function ClaudeCodeSection({ link }: { link: HostLink }) {
  const [status, setStatus] = useState<ClaudeCodeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    call(link, "GET /api/claude-code")
      .then(setStatus)
      .catch(() => undefined);
  }, [link]);

  async function check() {
    setBusy(true);
    setMessage(null);
    try {
      const s = await call(link, "POST /api/claude-code/check");
      setStatus(s);
      setMessage({ text: s.path ? "已找到 Claude Code，Claude 相关的渠道可以用了" : "还是没有找到", error: !s.path });
    } catch (err) {
      setMessage({ text: err instanceof HostApiError ? err.message : String(err), error: true });
    } finally {
      setBusy(false);
    }
  }

  if (!status) return null;
  return (
    <div className="claude-code-section flex flex-col gap-2 [&_code]:[font-family:var(--font-mono,monospace)] [&_code]:[font-size:0.92em]" data-testid="claude-code-section" data-found={status.path ? "1" : "0"}>
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
        <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">Claude Code 客户端</span>
        <span className={`credential-state text-[12px] [color:var(--text-dim)] [&.saved]:[color:var(--running-text)]${status.path ? " saved" : ""}`} data-testid="claude-code-state">
          {status.path ? `${SOURCE[status.source!]}${status.version ? ` · 版本 ${status.version}` : ""}` : "没有找到"}
        </span>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <button type="button" className="btn-ghost small" disabled={busy} onClick={() => void check()} data-testid="claude-code-check">
          {busy ? "检测中…" : "重新检测"}
        </button>
      </div>
      {status.path && (
        <code className="login-dir min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [font-family:var(--font-code)] text-[12px] [color:var(--text-dim)] [.claude-account-sub_&]:min-w-0 [.claude-account-sub_&]:overflow-hidden [.claude-account-sub_&]:text-ellipsis [.claude-account-sub_&]:whitespace-nowrap [.claude-account-sub_&]:max-w-full" title={status.path}>
          {status.path}
        </code>
      )}
      {!status.path && (
        <span className="form-error" role="alert">
          Claude 订阅、智谱 GLM 和所有「Claude 方案」的第三方渠道都要用 Claude Code 运行，现在都不能用。
        </span>
      )}
      {!status.path && (
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">
          安装：在 PowerShell 里运行 <code>irm https://claude.ai/install.ps1 | iex</code>（或 <code>npm i -g @anthropic-ai/claude-code</code>），装好后点「重新检测」，不用重启 Studio。
        </span>
      )}
      {status.outdated && (
        <span className="form-error">
          版本比 Studio 用的 SDK（Claude Code {status.sdkVersion}）旧，有些功能可能不正常：在终端运行 <code>claude update</code> 后点「重新检测」。
        </span>
      )}
      {message && (
        <span className={message.error ? "form-error" : "settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]"} role={message.error ? "alert" : "status"}>
          {message.text}
        </span>
      )}
    </div>
  );
}
