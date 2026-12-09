import { useCallback, useEffect, useState } from "react";
import { shortcutLabel } from "./logic.js";
import type { NotesStatus, ScratchpadBridge } from "./bridge.js";

// 设置 → 便签 inside Studio (2026-10-23): the 便签 is a program of its own, installed with Studio. Restarting Studio does
// not close it and its settings are its own; here is only whether it runs and the way to it.

export function NotesLinkSection({ bridge }: { bridge: ScratchpadBridge }) {
  const [status, setStatus] = useState<NotesStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(() => {
    void bridge
      .notesStatus?.()
      .then(setStatus)
      .catch(() => setStatus({ running: false }));
  }, [bridge]);
  useEffect(read, [read]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      read();
    }
  }

  const running = status?.running ?? false;
  return (
    <section className="settings-section flex flex-col gap-2 pt-3 [border-top:1px_solid_var(--border)] [.settings-page_>_&:first-child]:[border-top:none] [.settings-page_>_&:first-child]:pt-0 [.models-detail_>_&:first-of-type]:[border-top:none] [.models-detail_>_&:first-of-type]:pt-0 [.channel-page_>_&:first-child]:[border-top:none] [.channel-page_>_&:first-child]:pt-0 [&_>_.chips]:justify-start" aria-label="便签" data-testid="notes-link">
      <span className="settings-heading [font-family:var(--font-display)] font-bold">便签</span>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">便签是独立的小程序，跟 Studio 一起安装。Studio 重启不会关掉它，它的设置也在它自己那里（托盘图标右键 → 设置…）。</span>
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
        <span className={`notes-dot w-2 h-2 [border-radius:50%] [background:var(--text-faint)] [&.on]:[background:var(--running)]${running ? " on" : ""}`} aria-hidden="true" />
        <span data-testid="notes-link-state">{status === null ? "正在查看…" : running ? "运行中" : "没有在运行"}</span>
        {running && status?.active && <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">· 快捷键 {shortcutLabel(status.active)}</span>}
      </div>
      {status?.error && (
        <span className="form-error" role="alert">
          {status.error}
        </span>
      )}
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
        {running ? (
          <button type="button" className="btn-primary small" disabled={busy} onClick={() => void act(() => bridge.open())}>
            显示便签
          </button>
        ) : (
          <button type="button" className="btn-primary small" disabled={busy || status === null} onClick={() => void act(() => bridge.startNotes?.() ?? bridge.open())} data-testid="notes-start">
            启动便签
          </button>
        )}
        <button type="button" className="btn-ghost small" disabled={busy} onClick={() => void act(() => bridge.openNotesSettings?.() ?? Promise.resolve())}>
          打开便签设置
        </button>
      </div>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">顶栏的「便签」按钮也一样：开着就呼出，没开就先启动再呼出。</span>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </section>
  );
}
