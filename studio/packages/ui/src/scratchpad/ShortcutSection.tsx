import { useEffect, useState, type KeyboardEvent } from "react";
import { DEFAULT_SCRATCHPAD_SHORTCUT } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { scratchpadBridge, type ShortcutStatus } from "./bridge.js";
import { shortcutFromKey, shortcutLabel } from "./logic.js";

// 设置 → 便签: the global shortcut that shows and hides the scratchpad window. It is kept in the Host settings; the
// app registers it and says here whether that worked (another program may hold the key).

export function ShortcutSection({ link, shortcut }: { link: HostLink; shortcut: string }) {
  const bridge = scratchpadBridge();
  const [capturing, setCapturing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<ShortcutStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    bridge
      ?.shortcutStatus?.()
      .then((s) => !cancelled && setStatus(s))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening of 设置
  }, []);

  async function save(next: string) {
    setBusy(true);
    setError(null);
    try {
      await call(link, "PUT /api/settings", {}, { scratchpadShortcut: next });
      if (!bridge?.applyShortcut) return;
      const result = await bridge.applyShortcut();
      setStatus(result);
      // The key is held elsewhere and the previous one still works: keep the setting on what works (the message stays).
      if (result.error && result.active && result.active !== next) await call(link, "PUT /api/settings", {}, { scratchpadShortcut: result.active });
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Tab") return;
    e.preventDefault();
    // Esc leaves the field without closing 设置.
    e.stopPropagation();
    if (e.key === "Escape") {
      e.currentTarget.blur();
      return;
    }
    const got = shortcutFromKey(e);
    if ("pending" in got) return;
    if ("invalid" in got) {
      setError("需要 Ctrl、Alt 或 Win 加一个键，或者单独的 F1–F24");
      return;
    }
    e.currentTarget.blur();
    if (got.shortcut !== shortcut) void save(got.shortcut);
  }

  const line = error
    ? { text: error, alert: true }
    : !bridge
      ? { text: "快捷键只在 Studio 应用里生效。", alert: false }
      : status?.error
        ? { text: status.error, alert: true }
        : status && status.wanted === shortcut
          ? { text: status.active ? `已生效：${shortcutLabel(status.active)}` : "快捷键已关闭，可以点标题栏的「便签」打开。", alert: false }
          : null;

  return (
    <section className="settings-section flex flex-col gap-2 pt-3 [border-top:1px_solid_var(--border)] [.settings-page_>_&:first-child]:[border-top:none] [.settings-page_>_&:first-child]:pt-0 [.models-detail_>_&:first-of-type]:[border-top:none] [.models-detail_>_&:first-of-type]:pt-0 [.channel-page_>_&:first-child]:[border-top:none] [.channel-page_>_&:first-child]:pt-0 [&_>_.chips]:justify-start" aria-label="便签">
      <span className="settings-heading [font-family:var(--font-display)] font-bold">便签</span>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">便签是一个置顶的小窗，所有任务共用，可以粘贴图片。在任何程序里按快捷键都能唤出或隐藏它。</span>
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
        <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">快捷键</span>
        <input
          className="field [html.dark_&]:[background:color-mix(in_srgb,var(--input)_30%,transparent)] [html_&:focus-visible]:[border-color:var(--ring)] [html_&:focus]:[border-color:var(--ring)] pad-shortcut [font-family:var(--font-code)] cursor-pointer [caret-color:transparent] focus:[border-color:var(--primary)] focus:[background:var(--tint)]"
          readOnly
          value={capturing ? "请按下新的组合键…" : shortcutLabel(shortcut)}
          aria-label="便签快捷键"
          data-testid="scratchpad-shortcut"
          disabled={busy}
          onFocus={() => {
            setCapturing(true);
            setError(null);
          }}
          onBlur={() => setCapturing(false)}
          onKeyDown={onKey}
        />
        <button type="button" className="btn-ghost small" disabled={busy || shortcut === DEFAULT_SCRATCHPAD_SHORTCUT} onClick={() => void save(DEFAULT_SCRATCHPAD_SHORTCUT)}>
          恢复默认
        </button>
        <button type="button" className="btn-ghost small" disabled={busy || !shortcut} onClick={() => void save("")}>
          关闭
        </button>
      </div>
      {line && (
        <span className={line.alert ? "form-error" : "settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]"} role={line.alert ? "alert" : "status"} data-testid="scratchpad-shortcut-status">
          {line.text}
        </span>
      )}
    </section>
  );
}
