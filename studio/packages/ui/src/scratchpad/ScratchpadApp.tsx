import { useEffect, useRef, useState } from "react";
import { call, copyRich, type HostLink, type NotesAbout } from "../host/client.js";
import { useHostState } from "../host/useHostState.js";
import { attachmentUrl, imagesOf } from "../lib/attachments.js";
import { scratchpadBridge } from "./bridge.js";
import { clipboardText, pageFromKey, shortcutLabel } from "./logic.js";
import { inNotesProgram, notesCall } from "../notes/api.js";
import { PadImages, PadImageViewer } from "./PadImages.js";
import { SAVE_LABELS, useScratchpad } from "./useScratchpad.js";

// The scratchpad window (loaded with #scratchpad; after old AMO's ScratchpadApp): numbered pages, Alt+1…9 to switch,
// text that saves as you type, pasted or dropped images under it. Esc or × hides the window; 复制 (or Ctrl+Enter)
// copies the page (line breaks as the settings say) and hides it, as old AMO did. The page count is in the settings.
// 2026-10-23 (the 便签 program): one tone, short rules under the head and over the foot, the keys written by what they
// do, an empty page listing them, and a one-time notice after the pages came over from Studio.

/** The scratchpad's mark, as on the title bar's 便签 button. */
export function ScratchpadIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="pad-mark flex-none [fill:none] [stroke:var(--primary)] [stroke-width:1.3] [stroke-linejoin:round] [stroke-linecap:round]" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 2.5h10a.5.5 0 0 1 .5.5v6.3L9.3 13.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5Z" />
      <path d="M13.5 9.3H10a.7.7 0 0 0-.7.7v3.5M5 5.5h6M5 8h3.5" />
    </svg>
  );
}

/** The window's name, with its mark. */
function PadName() {
  return (
    <span className="pad-name inline-flex items-center gap-1.5 [font-family:var(--font-display)] font-bold [font-size:var(--fs-sm)] [letter-spacing:var(--ls-label)]">
      <ScratchpadIcon />
      便签
    </span>
  );
}

export function ScratchpadApp() {
  const host = useHostState();
  if (host.kind !== "ready") {
    return (
      <div className="pad-root h-full flex flex-col [background:var(--panel)] [border:1px_solid_var(--border-strong)] [color:var(--text)]">
        <header className="pad-head flex items-center gap-2.5 h-9 [padding:0_8px_0_16px] [-webkit-app-region:drag] select-none [&_button]:[-webkit-app-region:no-drag] [.ns-root_>_&]:pl-5.5 [&:not(amo-x)]:[.ns-dialog_>_&]:pl-4.5">
          <PadName />
        </header>
        <div className="pad-empty flex-1 flex items-center justify-center [font-size:var(--fs-sm)] [color:var(--text-dim)]">{host.kind === "connecting" ? "正在连接 Host…" : host.reason}</div>
      </div>
    );
  }
  return <ScratchpadWindow link={host.link} />;
}

function ScratchpadWindow({ link }: { link: HostLink }) {
  const pad = useScratchpad(link);
  const bridge = scratchpadBridge();
  const area = useRef<HTMLTextAreaElement | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // The show / hide shortcut as bound now, for the empty page's list (it follows the settings).
  const [shortcut, setShortcut] = useState<string | null>(null);
  // The 便签 program after the pages came over from Studio: said once, until closed.
  const [imported, setImported] = useState(false);
  const notes = inNotesProgram();
  // 关于便签 (2026-10-30): from the title bar's right-click menu, under the title bar until closed.
  const [about, setAbout] = useState<NotesAbout | null>(null);
  const aboutRef = useRef(about);
  aboutRef.current = about;
  useEffect(() => {
    const api = window.amo?.notes;
    return api?.onAbout?.(() => void api.aboutInfo?.().then(setAbout).catch(() => undefined));
  }, []);
  const { doc } = pad;
  const active = doc?.activePage ?? 0;

  // Switching pages puts the caret in the page, like old AMO.
  useEffect(() => {
    const t = setTimeout(() => area.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [active]);

  useEffect(() => {
    const read = () =>
      void call(link, "GET /api/settings")
        .then((s) => setShortcut(s.scratchpadShortcut))
        .catch(() => undefined);
    read();
    // Changed in the settings while this window stays open: read again when it comes back.
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [link]);

  useEffect(() => {
    if (!notes) return;
    void notesCall(link, "GET", "")
      .then((info) => setImported(!!info.settings.importedAt && !info.settings.importNoticeSeen))
      .catch(() => undefined);
  }, [link, notes]);

  const padRef = useRef(pad);
  padRef.current = pad;
  const copyRef = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        // Esc puts 关于 away first.
        if (aboutRef.current) return setAbout(null);
        scratchpadBridge()?.hide?.();
        return;
      }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        void copyRef.current();
        return;
      }
      const page = pageFromKey(e, padRef.current.doc?.pages.length ?? 0);
      if (page !== null) {
        e.preventDefault();
        padRef.current.setActive(page);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!doc) {
    return (
      <div className="pad-root h-full flex flex-col [background:var(--panel)] [border:1px_solid_var(--border-strong)] [color:var(--text)]">
        <header className="pad-head flex items-center gap-2.5 h-9 [padding:0_8px_0_16px] [-webkit-app-region:drag] select-none [&_button]:[-webkit-app-region:no-drag] [.ns-root_>_&]:pl-5.5 [&:not(amo-x)]:[.ns-dialog_>_&]:pl-4.5">
          <PadName />
        </header>
        <div className="pad-empty flex-1 flex items-center justify-center [font-size:var(--fs-sm)] [color:var(--text-dim)]">正在读取…</div>
      </div>
    );
  }

  const text = pad.textOf(active);
  const images = doc.pages[active]?.attachments ?? [];

  function paste(data: DataTransfer | null, event: { preventDefault(): void }) {
    const files = imagesOf(data);
    if (!files.length) return;
    event.preventDefault();
    void pad.addImages(active, files);
  }

  async function copy() {
    if (!/\S/.test(text) && !images.length) {
      setNote("这一页是空的");
      area.current?.focus();
      return;
    }
    // The setting as it is now (it may have changed in 设置 since this window opened); lines kept if it cannot be read.
    const safe = await call(link, "GET /api/settings")
      .then((s) => s.scratchpadSafeNewlines)
      .catch(() => false);
    // The page's pictures go along (2026-10-30, the user: pasting gave only the text).
    const pics = await picturesOf(images);
    await copyRich(/\S/.test(text) ? clipboardText(text, safe) : "", pics);
    const what = pics.length ? (/\S/.test(text) ? `已复制文字和 ${pics.length} 张图片` : `已复制 ${pics.length} 张图片`) : "已复制";
    setNote(`${what}${safe && /\S/.test(text) ? "（安全换行）" : ""}`);
    bridge?.hide?.();
  }
  copyRef.current = copy;

  /** One picture alone (the thumbnail's 复制); the window stays, to copy the next. */
  async function copyImage(id: string) {
    const [pic] = await picturesOf([id]);
    if (!pic) return setNote("这张图片读不到了");
    await copyRich("", [pic]);
    setNote("已复制这张图片");
  }

  function picturesOf(ids: readonly string[]): Promise<Uint8Array<ArrayBuffer>[]> {
    return Promise.all(
      ids.map((id) =>
        fetch(attachmentUrl(link, id))
          .then((r) => (r.ok ? r.arrayBuffer() : null))
          .then((b) => (b ? new Uint8Array(b) : null))
          .catch(() => null),
      ),
    ).then((list) => list.filter((b): b is Uint8Array<ArrayBuffer> => !!b));
  }

  function clear() {
    const el = area.current;
    if (!el) return;
    // Through the editor, so Ctrl+Z brings it back.
    el.focus();
    el.select();
    if (!document.execCommand("delete")) pad.setText(active, "");
    setNote("已清空，Ctrl+Z 可以撤销");
  }

  const empty = !text && !images.length;
  const status = pad.state === "error" ? (pad.error ?? SAVE_LABELS.error) : (note ?? SAVE_LABELS[pad.state]);
  const kept = doc.keptPages.length ? `第 ${doc.keptPages.join("、")} 页还有内容，在${notes ? "便签设置" : "设置 → 便签"}里增加页数就能看到` : "";
  const hotkey = shortcut ? shortcutLabel(shortcut).split(" + ").join(" ") : "";
  const closeImported = () => {
    setImported(false);
    void notesCall(link, "PATCH", "/settings", { importNoticeSeen: true }).catch(() => undefined);
  };

  return (
    <div
      className="pad-root h-full flex flex-col [background:var(--panel)] [border:1px_solid_var(--border-strong)] [color:var(--text)]"
      onDragOver={(e) => {
        if ([...e.dataTransfer.types].includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        // Never let a dropped file open in the window; images join the page, anything else is ignored.
        if ([...e.dataTransfer.types].includes("Files")) e.preventDefault();
        paste(e.dataTransfer, e);
      }}
    >
      <header className="pad-head flex items-center gap-2.5 h-9 [padding:0_8px_0_16px] [-webkit-app-region:drag] select-none [&_button]:[-webkit-app-region:no-drag] [.ns-root_>_&]:pl-5.5 [&:not(amo-x)]:[.ns-dialog_>_&]:pl-4.5">
        <PadName />
        <nav className="pad-pages flex gap-0.5" aria-label="便签页">
          {doc.pages.map((p, i) => (
            <button
              key={i}
              type="button"
              className="pad-page relative w-5.5 h-5.5 p-0 [border:1px_solid_transparent] [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] [font-family:var(--font-code)] text-[12px] cursor-pointer hover:[background:var(--chip)] aria-pressed:[background:var(--selected)] aria-pressed:[border-color:var(--border-strong)] aria-pressed:[color:var(--text)] aria-pressed:font-semibold [&[data-filled]::after]:[content:''] [&[data-filled]::after]:absolute [&[data-filled]::after]:[left:50%] [&[data-filled]::after]:bottom-0.5 [&[data-filled]::after]:w-0.75 [&[data-filled]::after]:h-0.75 [&[data-filled]::after]:[margin-left:-1.5px] [&[data-filled]::after]:[border-radius:50%] [&[data-filled]::after]:[background:var(--attention)]"
              aria-pressed={i === active}
              aria-label={`第 ${i + 1} 页`}
              title={`第 ${i + 1} 页（Alt+${i + 1}）`}
              data-filled={p.text.trim() || p.attachments.length ? "" : undefined}
              data-testid="pad-page"
              onClick={() => (i === active ? area.current?.focus() : pad.setActive(i))}
            >
              {i + 1}
            </button>
          ))}
        </nav>
        <span className="pad-hint [font-family:var(--font-code)] text-[10.5px] [color:var(--text-faint)]">Alt 1–{doc.pages.length}</span>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        {bridge && (
          <button type="button" className="pad-icon inline-flex items-center justify-center gap-1 min-w-6.5 h-6.5 [padding:0_4px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] text-[17px] [line-height:1] cursor-pointer hover:[background:var(--chip)] hover:[color:var(--text)] [.pad-notice_&]:text-[14px] pad-hide" aria-label="隐藏便签" title="隐藏（Esc）" onClick={() => bridge.hide?.()}>
            <kbd className="pad-key [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [color:var(--text-faint)] font-normal [.pad-copy_&]:[border-color:color-mix(in_srgb,var(--text)_30%,transparent)] [.pad-copy_&]:[color:var(--text-dim)] [.pad-keys_&]:min-w-13.5 [.pad-keys_&]:text-center [.pad-keys_&]:leading-[16px]">Esc</kbd>×
          </button>
        )}
      </header>
      <div className="pad-rule flex-none h-0.25 [margin:0_16px] [background:var(--border)] [.ns-root_>_&]:[margin:0_22px] [&:not(amo-x)]:[.ns-dialog_>_&]:[margin:0_18px]" aria-hidden="true" />
      {about && (
        <div className="pad-notice flex-none flex items-center gap-2 [margin:10px_16px_0] [padding:4px_4px_4px_10px] [border-radius:var(--r-m)] [background:var(--tint)] [font-size:var(--fs-cap)] [color:var(--text)] [&_span]:flex-1 pad-about" role="status" data-testid="pad-about">
          <span>
            <b>AMO 便签</b> {about.version ? `版本 ${about.version}` : "版本读不到"}
            {about.dev ? "（开发版）" : ""}
            {about.viaStudio ? ` · 没有单独安装，随 AMO Studio ${about.viaStudio} 运行` : ""}
          </span>
          <button type="button" className="pad-icon inline-flex items-center justify-center gap-1 min-w-6.5 h-6.5 [padding:0_4px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] text-[17px] [line-height:1] cursor-pointer hover:[background:var(--chip)] hover:[color:var(--text)] [.pad-notice_&]:text-[14px]" aria-label="关闭关于" title="关闭（Esc）" onClick={() => setAbout(null)}>
            ×
          </button>
        </div>
      )}
      {imported && (
        <div className="pad-notice flex-none flex items-center gap-2 [margin:10px_16px_0] [padding:4px_4px_4px_10px] [border-radius:var(--r-m)] [background:var(--tint)] [font-size:var(--fs-cap)] [color:var(--text)] [&_span]:flex-1" role="status" data-testid="pad-imported">
          <span>已从 AMO Studio 搬过来原来的便签内容和图片，Studio 里的旧数据还留着。</span>
          <button type="button" className="pad-icon inline-flex items-center justify-center gap-1 min-w-6.5 h-6.5 [padding:0_4px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] text-[17px] [line-height:1] cursor-pointer hover:[background:var(--chip)] hover:[color:var(--text)] [.pad-notice_&]:text-[14px]" aria-label="知道了" title="知道了" onClick={closeImported}>
            ×
          </button>
        </div>
      )}
      <div className="pad-body relative flex-1 min-h-0 flex">
        <textarea
          ref={area}
          className="pad-text flex-1 min-h-0 [padding:12px_16px_8px] border-0 outline-none resize-none bg-transparent [color:var(--text)] [font-family:var(--font-ui)] [font-size:var(--fs-body)] [line-height:1.7] focus-visible:outline-none placeholder:[color:var(--text-faint)] [&::selection]:[background:var(--selection)]"
          aria-label="便签内容"
          spellCheck={false}
          placeholder="随手记下要回复的要点。"
          value={text}
          onChange={(e) => {
            setNote(null);
            pad.setText(active, e.target.value);
          }}
          onPaste={(e) => paste(e.clipboardData, e)}
        />
        {empty && (
          <ul className="pad-keys absolute left-4 right-4 top-11.5 m-0 p-0 list-none flex flex-col gap-1.25 [font-size:var(--fs-cap)] [color:var(--text-faint)] pointer-events-none [&_li]:flex [&_li]:items-center [&_li]:gap-2.5" aria-label="按键" data-testid="pad-keys">
            <li>
              <kbd className="pad-key [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [color:var(--text-faint)] font-normal [.pad-copy_&]:[border-color:color-mix(in_srgb,var(--text)_30%,transparent)] [.pad-copy_&]:[color:var(--text-dim)] [.pad-keys_&]:min-w-13.5 [.pad-keys_&]:text-center [.pad-keys_&]:leading-[16px]">Ctrl V</kbd>粘贴或拖入图片，跟这一页放在一起
            </li>
            <li>
              <kbd className="pad-key [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [color:var(--text-faint)] font-normal [.pad-copy_&]:[border-color:color-mix(in_srgb,var(--text)_30%,transparent)] [.pad-copy_&]:[color:var(--text-dim)] [.pad-keys_&]:min-w-13.5 [.pad-keys_&]:text-center [.pad-keys_&]:leading-[16px]">Ctrl ↵</kbd>复制这一页并隐藏
            </li>
            <li>
              <kbd className="pad-key [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [color:var(--text-faint)] font-normal [.pad-copy_&]:[border-color:color-mix(in_srgb,var(--text)_30%,transparent)] [.pad-copy_&]:[color:var(--text-dim)] [.pad-keys_&]:min-w-13.5 [.pad-keys_&]:text-center [.pad-keys_&]:leading-[16px]">Alt 1–{doc.pages.length}</kbd>换页
            </li>
            <li>
              <kbd className="pad-key [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [color:var(--text-faint)] font-normal [.pad-copy_&]:[border-color:color-mix(in_srgb,var(--text)_30%,transparent)] [.pad-copy_&]:[color:var(--text-dim)] [.pad-keys_&]:min-w-13.5 [.pad-keys_&]:text-center [.pad-keys_&]:leading-[16px]">Esc</kbd>隐藏{hotkey ? `；${hotkey} 随时叫回来` : ""}
            </li>
          </ul>
        )}
      </div>
      <PadImages link={link} ids={images} onOpen={setViewing} onRemove={(id) => pad.removeImage(active, id)} onCopy={(id) => void copyImage(id)} />
      <div className="pad-rule flex-none h-0.25 [margin:0_16px] [background:var(--border)] [.ns-root_>_&]:[margin:0_22px] [&:not(amo-x)]:[.ns-dialog_>_&]:[margin:0_18px]" aria-hidden="true" />
      <footer className="pad-foot flex items-center gap-1.5 h-10 [padding:0_10px_0_16px]">
        <span className="pad-status min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [font-size:var(--fs-cap)] [color:var(--text-dim)]" data-testid="pad-status" title={kept || status}>
          {empty ? "空白页" : `${text.length} 字`}
          {status ? ` · ${status}` : ""}
        </span>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <button type="button" className="btn-ghost small" onClick={clear} disabled={empty}>
          清空
        </button>
        <button type="button" className="btn-ghost enabled:hover:[background:var(--panel-raised)] [&.primary]:[color:var(--primary)] [&.dim]:[color:var(--text-dim)] [&.soft-danger:hover:not(:disabled)]:[background:var(--danger-soft-bg)] [&.soft-danger:hover:not(:disabled)]:[border-color:var(--danger-soft-text)] [&.soft-danger:hover:not(:disabled)]:[color:var(--danger-soft-text)] [&.danger]:[color:var(--error)] [&.danger:hover:not(:disabled)]:[border-color:var(--error)] [html_&]:font-medium [html_&]:[border-color:var(--border)] [html_&]:[background:var(--background)] [html_&:hover:not(:disabled)]:[background:var(--accent)] [html_&:hover:not(:disabled)]:[border-color:color-mix(in_srgb,var(--muted-foreground)_35%,transparent)] [html.dark_&]:[border-color:var(--input)] [html.dark_&]:[background:color-mix(in_srgb,var(--input)_30%,transparent)] [html.dark_&:hover:not(:disabled)]:[background:color-mix(in_srgb,var(--input)_50%,transparent)] [html_&:focus-visible]:[border-color:var(--ring)] small pad-copy inline-flex items-center gap-1.5 [border-color:var(--border-strong)] [background:var(--selected)] [color:var(--text)] font-semibold [&:not(amo-x)]:enabled:hover:[background:color-mix(in_srgb,var(--selected)_80%,var(--text)_8%)]" aria-label="复制" onClick={() => void copy()} disabled={empty} title="复制这一页并隐藏（Ctrl+Enter）">
          复制<kbd className="pad-key [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [color:var(--text-faint)] font-normal [.pad-copy_&]:[border-color:color-mix(in_srgb,var(--text)_30%,transparent)] [.pad-copy_&]:[color:var(--text-dim)] [.pad-keys_&]:min-w-13.5 [.pad-keys_&]:text-center [.pad-keys_&]:leading-[16px]">Ctrl ↵</kbd>
        </button>
      </footer>
      {viewing && <PadImageViewer link={link} id={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
