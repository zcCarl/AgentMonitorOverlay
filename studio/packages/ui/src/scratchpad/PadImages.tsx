import { useEffect } from "react";
import type { HostLink } from "../host/client.js";
import { attachmentUrl } from "../lib/attachments.js";

/**
 * A page's images as a strip of thumbnails under the text; click one for the large view, × takes it off the page, 复制
 * puts that one picture alone on the clipboard (2026-10-30: WeChat takes either the text or the picture of one paste —
 * with both, the text — so a picture for it goes by itself).
 */
export function PadImages({ link, ids, onOpen, onRemove, onCopy }: { link: HostLink; ids: readonly string[]; onOpen(id: string): void; onRemove?(id: string): void; onCopy?(id: string): void }) {
  if (!ids.length) return null;
  return (
    <div className="pad-images flex gap-1.5 [padding:4px_16px_10px] overflow-x-auto flex-nowrap [.scratchpad_&]:p-0 [.scratchpad_&]:flex-wrap" data-testid="pad-images">
      {ids.map((id, i) => (
        <div key={id} className="pad-thumb relative flex-none" data-testid="pad-image">
          <button type="button" className="pad-thumb-open block w-16 h-12 p-0 [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--chip)] overflow-hidden [cursor:zoom-in] hover:[border-color:var(--border-strong)] [&_img]:w-full [&_img]:h-full [&_img]:[object-fit:cover] [&_img]:block [.scratchpad_&]:w-13 [.scratchpad_&]:h-10" onClick={() => onOpen(id)} aria-label={`看大图 ${i + 1}`} title="看大图">
            <img src={attachmentUrl(link, id)} alt={`图片 ${i + 1}`} draggable={false} />
          </button>
          {onRemove && (
            <button type="button" className="pad-thumb-remove absolute -top-1.25 -right-1.25 w-4 h-4 p-0 [border:1px_solid_var(--border-strong)] [border-radius:50%] [background:var(--panel)] [color:var(--text)] text-[11px] [line-height:1] cursor-pointer opacity-0 [.pad-thumb:hover_&]:opacity-100 focus-visible:opacity-100" onClick={() => onRemove(id)} aria-label={`移除图片 ${i + 1}`} title="从这一页移除">
              ×
            </button>
          )}
          {onCopy && (
            <button type="button" className="pad-thumb-copy absolute left-0.75 bottom-0.75 h-4 [padding:0_4px] [border:1px_solid_var(--border-strong)] [border-radius:4px] [background:var(--panel)] [color:var(--text)] text-[10px] leading-[14px] cursor-pointer opacity-0 [.pad-thumb:hover_&]:opacity-100 focus-visible:opacity-100" onClick={() => onCopy(id)} aria-label={`复制图片 ${i + 1}`} title="只复制这张图片（粘到微信这类一次只收一样的地方）" data-testid="pad-image-copy">
              复制
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** The large view of one image; a click anywhere or Esc closes it. */
export function PadImageViewer({ link, id, onClose }: { link: HostLink; id: string; onClose(): void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Esc closes the picture, not the window or dialog behind it.
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="pad-viewer fixed inset-0 z-60 flex items-center justify-center p-4 [background:var(--overlay-strong)] [cursor:zoom-out] [&_img]:max-w-full [&_img]:max-h-full [&_img]:[object-fit:contain] [&_img]:[border:1px_solid_var(--border-strong)] [&_img]:[box-shadow:0_14px_36px_var(--shadow)] [&_img]:[background:var(--panel)]" role="dialog" aria-label="大图" data-testid="pad-viewer" onClick={onClose}>
      <img src={attachmentUrl(link, id)} alt="大图" />
    </div>
  );
}
