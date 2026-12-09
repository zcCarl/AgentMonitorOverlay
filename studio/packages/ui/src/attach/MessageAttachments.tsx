import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MessageImage } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { attachmentUrl } from "../lib/attachments.js";
import { call, copyText, HostApiError } from "../host/client.js";
import { lineSuffix } from "@amo-studio/protocol";
import { baseName, dirName, type FileRefItem } from "./refs.js";
import { IconFile } from "./icons.js";
import { FileLink, useFileLinks } from "../files/FileLinks.js";
import { showError } from "../lib/toast.js";

// What a person's message carries besides its text, as the transcript shows it: image thumbnails (click for a larger
// view) and chips of the referenced files.

/** The Host link, for loading attachment images in the transcript (provided by the conversation). */
export const AttachLink = createContext<HostLink | null>(null);

/** Pictures asked of a remote task's computer already in this window (by item and picture): asked once by themselves. */
const ASKED = new Set<string>();

/**
 * 补取 (2026-11-17, the user: 后来连上的控制端，对话里早先发过的文件读不到): in a remote task's conversation, a picture
 * that does not load here (fetching it when its message came did not work) is asked of the computer the task runs on —
 * once by itself as it shows, again with 再请求一次. While it comes, and when that computer cannot give it (gone there
 * too: it says so), its place says so. The message comes back with this computer's own copy of the picture.
 */
export function useRemoteImages(itemId: string | undefined) {
  const link = useContext(AttachLink);
  const task = useFileLinks()?.remoteTask;
  const [miss, setMiss] = useState<Record<string, string>>({});
  if (!task || !itemId || !link) return null;
  const ask = (key: string) => {
    setMiss((m) => ({ ...m, [key]: ASKING }));
    call(link, "POST /api/remote/tasks/:id/images", { id: task }, { itemId }).then(
      () =>
        setMiss((m) => {
          const { [key]: _, ...rest } = m;
          return rest;
        }),
      (err: unknown) => setMiss((m) => ({ ...m, [key]: err instanceof HostApiError ? err.message : String(err) })),
    );
  };
  const failed = (key: string) => {
    const once = `${itemId} ${key}`;
    if (!ASKED.has(once)) {
      ASKED.add(once);
      ask(key);
    } else setMiss((m) => (m[key] ? m : { ...m, [key]: "这台电脑上没有这个附件，暂时也取不到" }));
  };
  return { miss, ask, failed };
}

const ASKING = "";

/** A picture of a remote task that is not here: its name, and that it is coming or why it did not. */
export function MissingImage({ path, state, onAgain }: { path: string; state: string; onAgain(): void }) {
  return (
    <span className="msg-image-miss inline-flex flex-wrap items-center [gap:4px_8px] max-w-full whitespace-normal" title={path} data-testid="msg-image-miss" role={state ? "alert" : "status"}>
      <span className="file-chip inline-flex items-center gap-1.25 max-w-full h-6 [padding:0_8px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--chip)] [color:var(--text)] text-[12px] whitespace-nowrap overflow-hidden [&_svg]:flex-none [&_svg]:[color:var(--text-dim)] [button&]:cursor-pointer [button&]:[font-style:inherit] [button&]:[font-variant:inherit] [button&]:[font-weight:inherit] [button&]:[line-height:inherit] [button&]:[font-family:inherit] [button&]:text-[12px] [button&:hover]:[border-color:var(--border-strong)] [.msg-user_&]:max-w-full [.msg-user_&]:[background:color-mix(in_srgb,var(--panel)_55%,transparent)] [a.file-link&]:no-underline [a.file-link&:hover]:[border-color:var(--border-strong)]">
        <IconFile />
        <span className="file-chip-name [flex:0_1_auto] max-w-65 [font-family:var(--font-code)] text-[11.5px] overflow-hidden text-ellipsis [a.file-link.file-chip:hover_&]:underline [a.file-link.file-chip:hover_&]:[text-underline-offset:3px] [.attach-tray_.file-link:hover_&]:underline [.attach-tray_.file-link:hover_&]:[text-underline-offset:3px]">{baseName(path)}</span>
      </span>
      <span className="msg-image-miss-note min-w-0 [color:var(--text-dim)] text-[11.5px] wrap-anywhere [&:empty]:hidden">{state === ASKING ? "正在从运行任务的电脑获取附件…" : state}</span>
      {state !== ASKING && (
        <button type="button" className="link-btn" onClick={onAgain} data-testid="msg-image-again">
          再请求一次
        </button>
      )}
    </span>
  );
}

/**
 * 2026-11-12: a right click on a picture of the message opens the conversation's file menu (FileLinks) with 复制图片 /
 * 另存为… first — before, nothing answered it, while the file links of a reply had their menu. A picture not kept here
 * (no attachment: a remote task's not fetched yet) is a chip of its path, a file link where it exists.
 */
export function MessageImages({ images, itemId }: { images: readonly MessageImage[]; /** The message's, for 补取 in a remote task (2026-11-17). */ itemId?: string }) {
  const link = useContext(AttachLink);
  const files = useFileLinks();
  const remote = useRemoteImages(itemId);
  const [open, setOpen] = useState<string | null>(null);
  if (!images.length) return null;
  const src = (img: MessageImage) => (img.id && link ? attachmentUrl(link, img.id) : null);
  return (
    <div className="msg-images flex flex-wrap gap-1.5" data-testid="msg-images">
      {images.map((img, i) => {
        const url = src(img);
        // By the picture as this computer has it: the message that comes back names this computer's copy.
        const key = `${i}:${img.id ?? img.path}`;
        const missing = remote?.miss[key];
        if (url && remote && missing !== undefined) return <MissingImage key={key} path={img.path} state={missing} onAgain={() => remote.ask(key)} />;
        if (img.mime && !img.mime.startsWith("image/")) {
          return <MediaChip key={key} file={img} url={url} onMissing={remote ? () => remote.failed(key) : undefined} />;
        }
        const chip = (
          <span className="file-chip inline-flex items-center gap-1.25 max-w-full h-6 [padding:0_8px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--chip)] [color:var(--text)] text-[12px] whitespace-nowrap overflow-hidden [&_svg]:flex-none [&_svg]:[color:var(--text-dim)] [button&]:cursor-pointer [button&]:[font-style:inherit] [button&]:[font-variant:inherit] [button&]:[font-weight:inherit] [button&]:[line-height:inherit] [button&]:[font-family:inherit] [button&]:text-[12px] [button&:hover]:[border-color:var(--border-strong)] [.msg-user_&]:max-w-full [.msg-user_&]:[background:color-mix(in_srgb,var(--panel)_55%,transparent)] [a.file-link&]:no-underline [a.file-link&:hover]:[border-color:var(--border-strong)]" title={img.path}>
            <IconFile />
            <span className="file-chip-name [flex:0_1_auto] max-w-65 [font-family:var(--font-code)] text-[11.5px] overflow-hidden text-ellipsis [a.file-link.file-chip:hover_&]:underline [a.file-link.file-chip:hover_&]:[text-underline-offset:3px] [.attach-tray_.file-link:hover_&]:underline [.attach-tray_.file-link:hover_&]:[text-underline-offset:3px]">{baseName(img.path)}</span>
          </span>
        );
        return url ? (
          <button
            key={`${img.path}-${i}`}
            type="button"
            className="msg-image p-0 border-0 [background:none] [cursor:zoom-in] [border-radius:var(--r-m)] [&_img]:block [&_img]:max-w-60 [&_img]:max-h-40 [&_img]:min-w-10 [&_img]:min-h-10 [&_img]:[object-fit:contain] [&_img]:[border-radius:var(--r-m)] [&_img]:[border:1px_solid_var(--chat-hairline)] [&_img]:[background:var(--panel)] [.pr-images_&_img]:max-w-40 [.pr-images_&_img]:max-h-27.5"
            title={files ? "查看大图 · 右键更多" : "查看大图"}
            onClick={() => setOpen(url)}
            onContextMenu={(e) => {
              if (!files) return;
              e.preventDefault();
              e.stopPropagation();
              files.menu(e, { file: { path: img.path } }, { url, name: baseName(img.path), img: e.currentTarget.querySelector("img"), attachment: true });
            }}
            data-testid="msg-image"
          >
            <img src={url} alt={baseName(img.path)} loading="lazy" onError={remote ? () => remote.failed(key) : undefined} />
          </button>
        ) : (
          <FileLink key={`${img.path}-${i}`} path={img.path} className="file-chip inline-flex items-center gap-1.25 max-w-full h-6 [padding:0_8px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--chip)] [color:var(--text)] text-[12px] whitespace-nowrap overflow-hidden [&_svg]:flex-none [&_svg]:[color:var(--text-dim)] [button&]:cursor-pointer [button&]:[font-style:inherit] [button&]:[font-variant:inherit] [button&]:[font-weight:inherit] [button&]:[line-height:inherit] [button&]:[font-family:inherit] [button&]:text-[12px] [button&:hover]:[border-color:var(--border-strong)] [.msg-user_&]:max-w-full [.msg-user_&]:[background:color-mix(in_srgb,var(--panel)_55%,transparent)] [a.file-link&]:no-underline [a.file-link&:hover]:[border-color:var(--border-strong)]" testId="msg-image-file" fallback={chip}>
            <IconFile />
            <span className="file-chip-name [flex:0_1_auto] max-w-65 [font-family:var(--font-code)] text-[11.5px] overflow-hidden text-ellipsis [a.file-link.file-chip:hover_&]:underline [a.file-link.file-chip:hover_&]:[text-underline-offset:3px] [.attach-tray_.file-link:hover_&]:underline [.attach-tray_.file-link:hover_&]:[text-underline-offset:3px]">{baseName(img.path)}</span>
          </FileLink>
        );
      })}
      {open && <Lightbox src={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function MediaChip({ file, url, onMissing }: { file: MessageImage; url: string | null; onMissing?(): void }) {
  const basename = baseName(file.path);
  const prefix = file.id ? `${file.id}-` : "";
  const name = prefix && basename.startsWith(prefix) ? basename.slice(prefix.length) : basename;
  const style = "inline-flex min-w-0 max-w-full items-center gap-1.5 px-2 py-1 text-xs rounded-md border [border-color:var(--border)] [background:var(--chip)] [color:var(--text)]";
  const content = <><IconFile /><span className="truncate">{name}</span></>;
  async function save() {
    if (!url || !window.amo?.saveFile) return;
    try {
      const res = await window.amo.saveFile({ name, url });
      if (res.error) throw new Error(res.error);
    } catch (err) {
      if (onMissing) onMissing();
      else showError(err instanceof Error ? err.message : String(err));
    }
  }
  if (!url) return <FileLink path={file.path} className={style} testId="msg-media" fallback={<span className={style}>{content}</span>}>{content}</FileLink>;
  if (!window.amo?.saveFile) return <a className={style} href={url} target="_blank" rel="noopener noreferrer" download={name} data-testid="msg-media">{content}</a>;
  return <button className={style} type="button" title={`另存为 ${name}`} data-testid="msg-media" onClick={() => void save()}>{content}</button>;
}

/**
 * Referenced files: name first (with a marked range), then a marked file's note (S12-D) or the folder dimmed. In a
 * conversation with file links (stage 12) a click opens the quick look at the marked line; otherwise, or while the
 * file is not found, a click copies the path.
 */
export function MessageFiles({ files }: { files: readonly (string | FileRefItem)[] }) {
  const [copied, setCopied] = useState<string | null>(null);
  if (!files.length) return null;
  return (
    <div className="msg-files [.msg-text_+_&]:block [.msg-text_+_&]:mt-2 [.msg-images_+_&]:block [.msg-images_+_&]:mt-2 flex flex-wrap gap-1.5 whitespace-normal" data-testid="msg-files">
      {files.map((file) => {
        const ref = typeof file === "string" ? { path: file } : file;
        const path = ref.path;
        const lines = lineSuffix(ref.startLine, ref.endLine);
        const tip = `${path}${lines}${ref.note ? `\n说明：${ref.note}` : ""}`;
        const body = (label: string, extra: boolean) => (
          <>
            <IconFile />
            <span className="file-chip-name [flex:0_1_auto] max-w-65 [font-family:var(--font-code)] text-[11.5px] overflow-hidden text-ellipsis [a.file-link.file-chip:hover_&]:underline [a.file-link.file-chip:hover_&]:[text-underline-offset:3px] [.attach-tray_.file-link:hover_&]:underline [.attach-tray_.file-link:hover_&]:[text-underline-offset:3px]">{label}</span>
            {extra && ref.note && <span className="file-chip-note [flex:0_100_auto] min-w-0 max-w-80 overflow-hidden text-ellipsis [color:var(--text-dim)] text-[11.5px] [&::before]:[content:'·_'] [&::before]:[color:var(--text-faint)]">{ref.note}</span>}
            {extra && !ref.note && dirName(path) && <span className="file-chip-dir [flex:0_100_auto] min-w-0 overflow-hidden text-ellipsis [color:var(--text-faint)] text-[11px] [direction:rtl] text-left">{dirName(path)}</span>}
          </>
        );
        return (
          <FileLink
            key={`${path}${lines}`}
            path={path}
            line={ref.startLine ?? undefined}
            className="file-chip inline-flex items-center gap-1.25 max-w-full h-6 [padding:0_8px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--chip)] [color:var(--text)] text-[12px] whitespace-nowrap overflow-hidden [&_svg]:flex-none [&_svg]:[color:var(--text-dim)] [button&]:cursor-pointer [button&]:[font-style:inherit] [button&]:[font-variant:inherit] [button&]:[font-weight:inherit] [button&]:[line-height:inherit] [button&]:[font-family:inherit] [button&]:text-[12px] [button&:hover]:[border-color:var(--border-strong)] [.msg-user_&]:max-w-full [.msg-user_&]:[background:color-mix(in_srgb,var(--panel)_55%,transparent)] [a.file-link&]:no-underline [a.file-link&:hover]:[border-color:var(--border-strong)]"
            testId="msg-file"
            fallback={
              <button
                type="button"
                className="file-chip inline-flex items-center gap-1.25 max-w-full h-6 [padding:0_8px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--chip)] [color:var(--text)] text-[12px] whitespace-nowrap overflow-hidden [&_svg]:flex-none [&_svg]:[color:var(--text-dim)] [button&]:cursor-pointer [button&]:[font-style:inherit] [button&]:[font-variant:inherit] [button&]:[font-weight:inherit] [button&]:[line-height:inherit] [button&]:[font-family:inherit] [button&]:text-[12px] [button&:hover]:[border-color:var(--border-strong)] [.msg-user_&]:max-w-full [.msg-user_&]:[background:color-mix(in_srgb,var(--panel)_55%,transparent)] [a.file-link&]:no-underline [a.file-link&:hover]:[border-color:var(--border-strong)]"
                data-testid="msg-file"
                title={`${tip}\n点击复制路径`}
                onClick={() => {
                  void copyText(path);
                  setCopied(path);
                  setTimeout(() => setCopied((c) => (c === path ? null : c)), 1200);
                }}
              >
                {body(copied === path ? "已复制路径" : `${baseName(path)}${lines}`, copied !== path)}
              </button>
            }
          >
            {body(`${baseName(path)}${lines}`, true)}
          </FileLink>
        );
      })}
    </div>
  );
}

/** A large view over everything; Esc or a click closes it. */
export function Lightbox({ src, onClose }: { src: string; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    const dialog = box.current;
    dialog?.focus({ preventScroll: true });
    return () => {
      const focused = document.activeElement;
      if (previous instanceof HTMLElement && previous.isConnected && (focused === document.body || dialog?.contains(focused))) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);
  // Older turns use content-visibility, which can make a fixed child follow the turn instead of the window.
  return createPortal(
    <div className="lightbox fixed inset-0 z-200 flex items-center justify-center overflow-hidden overscroll-contain outline-none [background:rgba(20,18,15,0.72)] [cursor:zoom-out] [&_img]:[max-width:92vw] [&_img]:[max-height:90vh] [&_img]:[border-radius:var(--r-m)] [&_img]:[box-shadow:0_14px_36px_var(--shadow)] [&_img]:[background:var(--panel)]" ref={box} role="dialog" aria-modal="true" aria-label="查看图片" tabIndex={-1} data-testid="lightbox" onClick={onClose} onKeyDown={(e) => {
      if (e.key !== "Escape" && e.key !== "Tab") return;
      e.stopPropagation();
      e.preventDefault();
      if (e.key === "Escape") onClose();
    }}>
      <img src={src} alt="" />
    </div>,
    document.body,
  );
}
