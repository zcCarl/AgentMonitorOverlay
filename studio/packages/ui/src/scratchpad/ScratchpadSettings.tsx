import { useState } from "react";
import { SCRATCHPAD_MAX_PAGES, type StudioSettings } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { scratchpadBridge } from "./bridge.js";
import { ScratchpadEntry } from "./ScratchpadEntry.js";
import { ShortcutSection } from "./ShortcutSection.js";
import { NotesLinkSection } from "./NotesLinkSection.js";
import { useScratchpad } from "./useScratchpad.js";

// 设置 → 便签 (S14-B): the global shortcut, the page count (moved here from the window) and how 复制 breaks lines. In a
// plain browser, where there is no scratchpad window, the page itself is edited here too. In the Studio app (2026-10-23)
// the 便签 is its own program and this page only says whether it runs and opens it or its settings.

const NEWLINE_CHOICES = [
  { safe: false, label: "常规换行", hint: "保留原来的分行（去掉行尾空格和末尾空行）。粘贴到 Studio 的输入框、文档、聊天软件都按原样分行。" },
  { safe: true, label: "安全换行", hint: "把多行合成一行，用空格连接。只在要粘贴进终端里的 CLI、怕一换行就被发出去时才需要。" },
] as const;

export function ScratchpadSettings({ link, settings }: { link: HostLink; settings: StudioSettings | null }) {
  // In the Studio app the 便签 is a program of its own (2026-10-23): its settings live there.
  const bridge = scratchpadBridge();
  if (bridge?.notesStatus) return <NotesLinkSection bridge={bridge} />;
  return (
    <>
      <ShortcutSection link={link} shortcut={settings?.scratchpadShortcut ?? ""} />
      <PagesSection link={link} />
      <NewlinesSection link={link} safe={settings?.scratchpadSafeNewlines ?? false} />
      {!scratchpadBridge() && <ScratchpadEntry link={link} />}
    </>
  );
}

function PagesSection({ link }: { link: HostLink }) {
  const pad = useScratchpad(link);
  const count = pad.doc?.pages.length ?? 0;
  const kept = pad.doc?.keptPages ?? [];
  return (
    <section className="settings-section flex flex-col gap-2 pt-3 [border-top:1px_solid_var(--border)] [.settings-page_>_&:first-child]:[border-top:none] [.settings-page_>_&:first-child]:pt-0 [.models-detail_>_&:first-of-type]:[border-top:none] [.models-detail_>_&:first-of-type]:pt-0 [.channel-page_>_&:first-child]:[border-top:none] [.channel-page_>_&:first-child]:pt-0 [&_>_.chips]:justify-start" aria-label="便签页数">
      <span className="settings-heading [font-family:var(--font-display)] font-bold">页数</span>
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
        <span className="pad-count inline-flex items-center gap-1.5 [font-size:var(--fs-sm)] [color:var(--text)] whitespace-nowrap">
          <button type="button" className="pad-step w-5 h-5 p-0 [border:1px_solid_var(--border)] [border-radius:var(--r-s)] [background:var(--panel)] [color:var(--text)] text-[12px] [line-height:1] cursor-pointer disabled:[opacity:0.4] disabled:cursor-default" aria-label="减少页数" disabled={!pad.doc || count <= 1} onClick={() => pad.setPageCount(count - 1)}>
            −
          </button>
          <span className="pad-count-value [min-width:1.5em] text-center [font-family:var(--font-code)]" data-testid="pad-page-count">
            {pad.doc ? count : "…"}
          </span>
          <button type="button" className="pad-step w-5 h-5 p-0 [border:1px_solid_var(--border)] [border-radius:var(--r-s)] [background:var(--panel)] [color:var(--text)] text-[12px] [line-height:1] cursor-pointer disabled:[opacity:0.4] disabled:cursor-default" aria-label="增加页数" disabled={!pad.doc || count >= SCRATCHPAD_MAX_PAGES} onClick={() => pad.setPageCount(count + 1)}>
            +
          </button>
        </span>
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">最多 {SCRATCHPAD_MAX_PAGES} 页，便签窗口里用 Alt+1…9 切换。</span>
      </div>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">减少页数不会删掉内容：藏起来的页还留着，再增加页数就能看到。</span>
      {kept.length > 0 && (
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]" data-testid="pad-kept-pages">
          第 {kept.join("、")} 页还有内容，现在藏着。
        </span>
      )}
      {pad.state === "error" && pad.error && (
        <span className="form-error" role="alert">
          {pad.error}
        </span>
      )}
    </section>
  );
}

function NewlinesSection({ link, safe }: { link: HostLink; safe: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose(next: boolean) {
    if (next === safe) return;
    setBusy(true);
    setError(null);
    try {
      await call(link, "PUT /api/settings", {}, { scratchpadSafeNewlines: next });
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="settings-section flex flex-col gap-2 pt-3 [border-top:1px_solid_var(--border)] [.settings-page_>_&:first-child]:[border-top:none] [.settings-page_>_&:first-child]:pt-0 [.models-detail_>_&:first-of-type]:[border-top:none] [.models-detail_>_&:first-of-type]:pt-0 [.channel-page_>_&:first-child]:[border-top:none] [.channel-page_>_&:first-child]:pt-0 [&_>_.chips]:justify-start" aria-label="便签复制">
      <span className="settings-heading [font-family:var(--font-display)] font-bold">复制</span>
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
        <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">复制时的换行</span>
        <div role="radiogroup" aria-label="复制时的换行" className="chips">
          {NEWLINE_CHOICES.map((c) => (
            <button
              key={c.label}
              type="button"
              role="radio"
              className="chip"
              aria-checked={safe === c.safe}
              aria-pressed={safe === c.safe}
              title={c.hint}
              disabled={busy}
              onClick={() => void choose(c.safe)}
              data-testid={c.safe ? "pad-newlines-safe" : "pad-newlines-normal"}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">{NEWLINE_CHOICES.find((c) => c.safe === safe)!.hint}便签窗口的「复制」按这里的设置。</span>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </section>
  );
}
