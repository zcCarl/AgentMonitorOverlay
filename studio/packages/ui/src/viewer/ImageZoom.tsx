import { useEffect, useRef } from "react";
import { ImageView } from "./ImageView.js";

// 看大图 (2026-11-06): a picture of a rendered HTML or Markdown file shown enlarged over the page, instead of the viewer
// opening it in place of the page (the user clicked a screenshot in a report and could not get back). Esc, a click
// beside it or × closes it. 2026-11-11: the picture itself is the viewer's ImageView (fitted, wheel and buttons zoom,
// drag once larger, right-click 另存为…), as a picture file is shown.

export type ZoomedImage = {
  /** What the <img> loads. */
  url: string;
  /** Its name, shown at the top. */
  name: string;
  /** The file it is, when there is one: 在查看器中打开 / 在资源管理器中显示 act on it. */
  open?: () => void;
  reveal?: () => void;
};

export function ImageZoom({ image, onClose }: { image: ZoomedImage; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);

  // The keys reach this window only: the page's frame gave the focus away when it asked for the picture.
  useEffect(() => {
    box.current?.querySelector<HTMLElement>(".iv")?.focus();
    const onKey = (e: KeyboardEvent) => {
      // A menu open over the picture (右键) takes Esc first.
      if (e.key !== "Escape" || document.querySelector(".ctx-menu")) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div className="iz absolute inset-0 z-20 flex items-center justify-center overflow-hidden [background:rgba(10,12,14,0.82)] outline-none select-none" ref={box} role="dialog" aria-label={`看大图：${image.name}`} onClick={(e) => e.target === e.currentTarget && onClose()} data-testid="image-zoom">
      <div className="iz-bar absolute top-2 left-3 right-3 flex items-center gap-1.5 [padding:4px_6px_4px_10px] [border-radius:6px] [background:var(--panel-raised)] [color:var(--text)] [box-shadow:0_2px_10px_var(--shadow-soft)] z-1">
        <span className="iz-name flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [font-size:var(--fs-sm)] font-semibold" title={image.name}>
          {image.name}
        </span>
        {image.open && (
          <button type="button" className="btn-ghost small" onClick={image.open} data-testid="image-zoom-open">
            在查看器中打开
          </button>
        )}
        {image.reveal && (
          <button type="button" className="btn-ghost small" onClick={image.reveal} data-testid="image-zoom-reveal">
            在资源管理器中显示
          </button>
        )}
        <button type="button" className="btn-ghost [&.small]:[padding:0_9px] [&.small]:[font-size:var(--fs-cap)] [html_&]:text-[13px] small iz-x text-[16px] [line-height:1] px-2" aria-label="关闭" title="关闭（Esc）" onClick={onClose} data-testid="image-zoom-close">
          ×
        </button>
      </div>
      <ImageView key={image.url} url={image.url} name={image.name} className="iz-view [&:not(amo-x)]:absolute [&:not(amo-x)]:[inset:52px_0_30px_0] [&:not(amo-x)]:focus-visible:[box-shadow:none]" margin={24} imgTestId="image-zoom-img" onBackgroundClick={onClose} />
      <div className="iz-hint absolute bottom-2.5 left-0 right-0 text-center [color:rgba(255,255,255,0.7)] [font-size:var(--fs-sm)] pointer-events-none">Esc 或点旁边关闭 · 滚轮缩放 · 放大后拖动 · 右键另存为</div>
    </div>
  );
}
