import { useState } from "react";
import type { AttachmentsState } from "./useAttachments.js";
import { baseName } from "./refs.js";
import { IconClose, IconFile } from "./icons.js";
import { FileLink } from "../files/FileLinks.js";
import { Lightbox } from "./MessageAttachments.js";

/**
 * Above the composer's text: thumbnails of the images (a click shows one large, 2026-10-25) and chips of the referenced
 * files, each with a remove ×.
 */
export function AttachTray({ attach, disabled }: { attach: AttachmentsState; disabled?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  if (attach.empty && !attach.notice) return null;
  return (
    <div className="attach-tray [.draft-composer_&]:[padding:12px_16px_0] flex flex-wrap items-center gap-2 [padding:2px_12px_6px]" data-testid="attach-tray">
      {attach.images.map((img) => img.preview ? (
        <div
          key={img.key}
          className="attach-thumb relative w-14 h-14 flex-none overflow-hidden [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--panel-raised)] [&_img]:w-full [&_img]:h-full [&_img]:[object-fit:cover] [&_img]:block [&[data-state='uploading']_img]:[opacity:0.45] data-[state=failed]:[border-color:var(--error)] [&[data-state='failed']_img]:[opacity:0.35]"
          data-state={img.state}
          data-testid="attach-thumb"
          title={img.state === "failed" ? `上传失败：${img.error ?? ""}` : img.state === "uploading" ? "上传中…" : img.name}
        >
          <button type="button" className="attach-thumb-open block w-full h-full p-0 border-0 [background:none] [cursor:zoom-in]" aria-label={`查看大图 ${img.name}`} onClick={() => setOpen(img.preview)}>
            <img src={img.preview} alt={img.name} />
          </button>
          {img.state === "uploading" && <span className="attach-thumb-state absolute left-0 right-0 bottom-0 [padding:1px_0] text-center text-[10.5px] [color:var(--text)] [background:var(--overlay)] [.attach-thumb[data-state='failed']_&]:[color:var(--error-text)]">上传中</span>}
          {img.state === "failed" && <span className="attach-thumb-state absolute left-0 right-0 bottom-0 [padding:1px_0] text-center text-[10.5px] [color:var(--text)] [background:var(--overlay)] [.attach-thumb[data-state='failed']_&]:[color:var(--error-text)]">失败</span>}
          <button type="button" className="attach-x absolute top-0.75 right-0.75 w-4 h-4 p-0 inline-flex items-center justify-center cursor-pointer [border:1px_solid_var(--border)] [border-radius:50%] [background:var(--overlay-strong)] [color:var(--text)] hover:[border-color:var(--border-strong)] [&.is-inline]:[position:static] [&.is-inline]:border-0 [&.is-inline]:bg-transparent [&.is-inline]:[color:var(--text-faint)] [&.is-inline:hover]:[color:var(--text)]" aria-label={`移除 ${img.name}`} disabled={disabled} onClick={() => attach.removeImage(img.key)}>
            <IconClose />
          </button>
        </div>
      ) : (
        <span key={img.key} className="inline-flex items-center gap-1.25 max-w-full min-h-6 px-2 border rounded-md [border-color:var(--border)] [background:var(--chip)] text-xs" title={img.error ?? img.name} data-testid="attach-media" data-state={img.state}>
          <IconFile />
          <span className="truncate">{img.name}</span>
          {img.state === "uploading" && <span className="shrink-0 [color:var(--text-dim)]">上传中</span>}
          {img.state === "failed" && <span className="shrink-0 [color:var(--error-text)]">上传失败</span>}
          <button type="button" className="icon-btn shrink-0" aria-label={`移除 ${img.name}`} disabled={disabled} onClick={() => attach.removeImage(img.key)}><IconClose /></button>
        </span>
      ))}
      {attach.files.map((path) => {
        // A marked file (S12-D) shows its note too.
        const note = attach.refOf(path).note;
        return (
        <span key={path} className="file-chip inline-flex items-center gap-1.25 max-w-full h-6 [padding:0_8px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--chip)] [color:var(--text)] text-[12px] whitespace-nowrap overflow-hidden [&_svg]:flex-none [&_svg]:[color:var(--text-dim)] [button&]:cursor-pointer [button&]:[font-style:inherit] [button&]:[font-variant:inherit] [button&]:[font-weight:inherit] [button&]:[line-height:inherit] [button&]:[font-family:inherit] [button&]:text-[12px] [button&:hover]:[border-color:var(--border-strong)] [.msg-user_&]:max-w-full [.msg-user_&]:[background:color-mix(in_srgb,var(--panel)_55%,transparent)] [a.file-link&]:no-underline [a.file-link&:hover]:[border-color:var(--border-strong)]" data-testid="file-chip" title={note ? `${path}\n说明：${note}` : path}>
          <IconFile />
          <FileLink path={path}>
            <span className="file-chip-name [flex:0_1_auto] max-w-65 [font-family:var(--font-code)] text-[11.5px] overflow-hidden text-ellipsis [a.file-link.file-chip:hover_&]:underline [a.file-link.file-chip:hover_&]:[text-underline-offset:3px] [.attach-tray_.file-link:hover_&]:underline [.attach-tray_.file-link:hover_&]:[text-underline-offset:3px]">{baseName(path)}</span>
          </FileLink>
          {note && <span className="file-chip-note [flex:0_100_auto] min-w-0 max-w-80 overflow-hidden text-ellipsis [color:var(--text-dim)] text-[11.5px] [&::before]:[content:'·_'] [&::before]:[color:var(--text-faint)]">{note}</span>}
          <button type="button" className="attach-x absolute top-0.75 right-0.75 w-4 h-4 p-0 inline-flex items-center justify-center cursor-pointer [border:1px_solid_var(--border)] [border-radius:50%] [background:var(--overlay-strong)] [color:var(--text)] hover:[border-color:var(--border-strong)] [&.is-inline]:[position:static] [&.is-inline]:border-0 [&.is-inline]:bg-transparent [&.is-inline]:[color:var(--text-faint)] [&.is-inline:hover]:[color:var(--text)] is-inline" aria-label={`移除引用 ${baseName(path)}`} disabled={disabled} onClick={() => attach.removeFile(path)}>
            <IconClose />
          </button>
        </span>
        );
      })}
      {attach.notice && <span className="attach-notice text-[12px] [color:var(--attention)]">{attach.notice}</span>}
      {open && <Lightbox src={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
