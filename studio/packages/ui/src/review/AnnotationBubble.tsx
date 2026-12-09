import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { Annotation } from "@amo-studio/protocol";
import type { SelectionAnchor } from "../lib/selection.js";
import { FloatBox } from "./FloatBox.js";

// Annotating in place (after the ChatGPT app): selecting text in a reply shows a small bar by the selection
// (批注 / 引用); 批注 turns it into a bubble to write the note in, right there. Clicking an annotated passage opens the
// same bubble to change or delete its note. Both live inside the conversation's scroller, so they move with the text.

/** Where, in the scroller's content, a selection or a block sits. */
export interface ContentRect {
  top: number;
  bottom: number;
  left: number;
  width: number;
}

/** A viewport rect in the scroller's content coordinates. */
export function contentRect(scroller: HTMLElement, rect: DOMRect): ContentRect {
  const box = scroller.getBoundingClientRect();
  return { top: rect.top - box.top + scroller.scrollTop, bottom: rect.bottom - box.top + scroller.scrollTop, left: rect.left - box.left + scroller.scrollLeft, width: rect.width };
}

/** Below the passage, centred on it and kept inside the scroller; above it when there is no room below. */
function usePlacement(scroller: RefObject<HTMLElement | null>, at: ContentRect, width: number): { style: CSSProperties; ref: RefObject<HTMLDivElement | null>; above: boolean } {
  const ref = useRef<HTMLDivElement>(null);
  const [above, setAbove] = useState(false);
  const el = scroller.current;
  const inner = el ? el.clientWidth : 800;
  const left = Math.max(8, Math.min(at.left + at.width / 2 - width / 2, inner - width - 8));
  useLayoutEffect(() => {
    const s = scroller.current;
    const h = ref.current?.offsetHeight ?? 0;
    if (!s) return;
    const roomBelow = s.scrollTop + s.clientHeight - at.bottom;
    setAbove(roomBelow < h + 12 && at.top - s.scrollTop > h + 12);
  }, [scroller, at.top, at.bottom]);
  const style: CSSProperties = { left, width, ...(above ? { top: at.top - 6, transform: "translateY(-100%)" } : { top: at.bottom + 6 }) };
  return { style, ref, above };
}

export function SelectionBar({
  scroller,
  at,
  canQuote,
  onAnnotate,
  onQuote,
  onCopy,
  onBookmark,
}: {
  scroller: RefObject<HTMLElement | null>;
  at: ContentRect;
  canQuote: boolean;
  onAnnotate(): void;
  onQuote(): void;
  /** 复制 (2026-10-19, in place of the right-click menu): the bar stays, saying 已复制 a moment. */
  onCopy?(): void;
  /** 书签 (2026-10-19): keeps the passage under the session's topic. */
  onBookmark?(): void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(t);
  }, [copied]);
  const { style, ref } = usePlacement(scroller, at, 132 + (onBookmark ? 54 : 0) + (onCopy ? 64 : 0));
  return (
    <div ref={ref} className="sel-bar absolute z-15 flex gap-0.5 p-0.75 [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--menu-bg)] [box-shadow:0_6px_18px_var(--shadow)] [animation:toast-in_0.12s_ease-out] [&_button]:flex-1 [&_button]:h-6.5 [&_button]:[padding:0_10px] [&_button]:border-0 [&_button]:[border-radius:var(--r-m)] [&_button]:bg-transparent [&_button]:[color:var(--text)] [&_button]:[font-style:inherit] [&_button]:[font-variant:inherit] [&_button]:[font-weight:inherit] [&_button]:[line-height:inherit] [&_button]:[font-family:inherit] [&_button]:[font-size:var(--fs-cap)] [&_button]:cursor-pointer [&_button]:whitespace-nowrap [&_button:hover:not(:disabled)]:[background:var(--menu-hover)] [&_button:disabled]:[color:var(--text-faint)] [&_button:disabled]:cursor-default" style={style} role="toolbar" aria-label="选中的文字" data-testid="selection-bar" onMouseDown={(e) => e.preventDefault()}>
      <button type="button" onClick={onAnnotate}>
        批注
      </button>
      <button type="button" disabled={!canQuote} onClick={onQuote}>
        引用
      </button>
      {onCopy && (
        <button
          type="button"
          onClick={() => {
            onCopy();
            setCopied(true);
          }}
          title="复制选中的文字"
          data-testid="selection-copy"
        >
          {copied ? "已复制" : "复制"}
        </button>
      )}
      {onBookmark && (
        <button type="button" onClick={onBookmark} title="加到这个专题的书签" data-testid="selection-bookmark">
          书签
        </button>
      )}
    </div>
  );
}

export type BubbleTarget = { kind: "new"; anchor: SelectionAnchor; at: ContentRect } | { kind: "edit"; annotation: Annotation; at: ContentRect };

export function AnnotationBubble({
  scroller,
  target,
  onSave,
  onDelete,
  onClose,
  keepInView = false,
}: {
  scroller: RefObject<HTMLElement | null>;
  target: BubbleTarget;
  /** Resolves true once saved (the bubble then closes). */
  onSave(note: string): Promise<boolean>;
  onDelete?(): void;
  onClose(): void;
  /**
   * A short conversation (the 会话弹窗 over 脉络的楼, 2026-11-16): when it fits neither below nor above the passage, the
   * conversation is scrolled when it opens so that it is seen whole below (its own quote says what it is about).
   */
  keepInView?: boolean;
}) {
  const initial = target.kind === "edit" ? target.annotation.note : "";
  const quote = target.kind === "edit" ? target.annotation.quote : target.anchor.quote;
  const [note, setNote] = useState(initial);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const { style, ref, above } = usePlacement(scroller, target.at, 340);
  useLayoutEffect(() => {
    const s = scroller.current;
    const h = ref.current?.offsetHeight ?? 0;
    if (!keepInView || !s || !h) return;
    // As usePlacement decides: above when it fits there and not below — then nothing to do.
    const roomBelow = s.scrollTop + s.clientHeight - target.at.bottom;
    if (roomBelow >= h + 12 || target.at.top - s.scrollTop > h + 12) return;
    const over = target.at.bottom + 6 + h + 8 - (s.scrollTop + s.clientHeight);
    // Never so far that its own top goes out of sight.
    s.scrollTop += Math.max(0, Math.min(over, target.at.bottom + 6 - s.scrollTop));
  }, []);
  // Moved by its head (2026-10-20), to see the text it covers while writing; it still scrolls with the conversation.
  // Sized by its corner too (2026-10-31, 问题 #2): FloatBox, shared with Reviewer's comment boxes.
  const left = typeof style.left === "number" ? style.left : 0;
  const inner = scroller.current?.clientWidth ?? 800;
  useEffect(() => {
    input.current?.focus();
    input.current?.setSelectionRange(initial.length, initial.length);
  }, [initial]);
  // A click elsewhere closes it while nothing was written (a draft is not thrown away by a stray click).
  const dirty = note.trim() !== initial.trim();
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !dirty) onClose();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [dirty, onClose, ref]);

  async function save() {
    const text = note.trim();
    if (!text || busy) return;
    if (target.kind === "edit" && text === initial.trim()) return onClose();
    setBusy(true);
    const ok = await onSave(text).catch(() => false);
    setBusy(false);
    if (ok) onClose();
  }

  return (
    <FloatBox
      boxRef={ref}
      className="anno-bubble [&_textarea]:w-full [&_textarea]:min-h-16 [&_textarea]:resize-none [&_textarea]:[padding:6px_8px] [&_textarea]:[border:1px_solid_var(--border-strong)] [&_textarea]:[border-radius:var(--r-m)] [&_textarea]:[background:var(--bg)] [&_textarea]:[color:var(--text)] [&_textarea]:[font-style:inherit] [&_textarea]:[font-variant:inherit] [&_textarea]:[font-weight:inherit] [&_textarea]:[font-family:inherit] [&_textarea]:[font-size:var(--fs-sm)] [&_textarea]:[line-height:var(--lh)] [&_textarea:focus]:outline-none [&_textarea:focus]:[border-color:var(--primary)]"
      style={style}
      width={340}
      fromBottom={above}
      bounds={{ left, inner }}
      resetKey={target}
      title={target.kind === "edit" ? "修改批注" : "添加批注"}
      label={target.kind === "edit" ? "修改批注" : "添加批注"}
      testId="annotation-bubble"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          void save();
        }
      }}
    >
      <blockquote className="anno-bubble-quote m-0 [padding:2px_0_2px_8px] [border-left:3px_solid_var(--attention)] [color:var(--text-dim)] [font-size:var(--fs-cap)] [line-height:1.5] [display:-webkit-box] [-webkit-line-clamp:2] [-webkit-box-orient:vertical] overflow-hidden wrap-anywhere" title={quote}>
        {quote}
      </blockquote>
      <textarea ref={input} value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="对这段的意见或问题（Ctrl+Enter 保存）" aria-label="批注内容" />
      <div className="anno-bubble-actions flex items-center gap-1.5 [&_.link-btn.danger]:[color:var(--error-text)]">
        {target.kind === "edit" && onDelete && (
          <button type="button" className="link-btn danger" disabled={busy} onClick={onDelete}>
            删除
          </button>
        )}
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <button type="button" className="btn-ghost small" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary small" disabled={busy || !note.trim()} onClick={() => void save()}>
          保存
        </button>
      </div>
    </FloatBox>
  );
}
