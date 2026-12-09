import { useEffect, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import { readStored, writeStored } from "./stored.js";

// A column whose width the person drags (2026-10-15: the left column and the task page's session list), kept on this
// machine. The handle is a zero-width item after the column, so it never scrolls with the column's content.

function saved(key: string, def: number, min: number, max: number): number {
  const v = Number(readStored(key));
  return v >= min ? Math.min(v, max) : def;
}

/** `fromLeft`: the handle is on the column's left edge (a right-hand column, 2026-10-29 the canvas sidebar): dragging left widens it. */
export function useDragWidth(key: string, def: number, min: number, max: number, fromLeft = false): { width: number; handle: (label: string) => ReactElement } {
  const [width, setWidth] = useState(() => saved(key, def, min, max));
  const keep = (w: number) => writeStored(key, String(Math.round(w)));
  const start = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    // The pointer is the handle's until it is let go (2026-11-16, the user: 脉络开启之后，如果我拖拽 sessionlist 的宽度，会
    // 卡住): over an iframe — the building beside the session list, an HTML viewer — its moves went to that page and
    // never reached the window's listeners, so the column stopped following. shell.css also takes iframes out of the
    // pointer's way while a column is dragged.
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // a pointer already gone: the window's listeners below still work outside iframes
    }
    const startX = e.clientX;
    const startW = width;
    let w = startW;
    // At most one width per frame: each one lays the page out again (2026-10-15: dragging felt slow).
    let frame = 0;
    document.body.classList.add("col-resizing");
    const move = (ev: PointerEvent) => {
      w = Math.max(min, Math.min(max, startW + (fromLeft ? startX - ev.clientX : ev.clientX - startX)));
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        setWidth(w);
      });
    };
    const up = () => {
      cancelAnimationFrame(frame);
      setWidth(w);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("col-resizing");
      keep(w);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const handle = (label: string) => (
    <div className="col-resize-gap relative [flex:0_0_0] w-0 z-3">
      <div
        className="col-resize [[data-app-left-column]_+_.col-resize-gap_>_&]:-left-1.5 absolute top-0 bottom-0 -left-0.75 w-1.5 [cursor:col-resize] hover:[background:var(--resize)] active:[background:var(--resize)]"
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-valuenow={Math.round(width)}
        title="拖动调整宽度，双击恢复默认"
        onPointerDown={start}
        onDoubleClick={() => {
          setWidth(def);
          keep(def);
        }}
        data-testid="col-resize"
      />
    </div>
  );
  return { width, handle };
}
