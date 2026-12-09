import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { Avatar, Who } from "./bits.js";
import { TASK_STATUSES, type TaskStatus } from "./shared.js";

// The parts every dialog is made of (2026-10-27, after 「很丑，尽量少用下拉菜单」): a modal in three bands — head, body,
// foot with buttons of one height — fields whose label and hint share a line, and choices as buttons to click (people,
// task states, a task) instead of drop-downs.

export function Dialog(props: { title: ReactNode; onClose: () => void; children: ReactNode; foot?: ReactNode; wide?: boolean; className?: string; bare?: boolean; sub?: ReactNode }) {
  const { onClose } = props;
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="overlay fixed inset-0 flex items-start justify-center [padding:70px_16px_16px] z-50 [background:rgba(10,12,14,0.42)] pt-15 [-webkit-app-region:no-drag]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`dialog max-w-full [max-height:calc(100vh_-_100px)] [border:1px_solid_var(--border-strong)] [background:var(--panel)] [box-shadow:0_14px_36px_var(--shadow)] [&.viewer]:[width:min(1200px,calc(100vw_-_32px))] [&.viewer]:[height:calc(100vh_-_96px)] [&.viewer]:p-0 [&.viewer]:gap-0 [&.viewer]:overflow-hidden [&:not(amo-x)]:[&.help]:w-190 p-0 gap-0 w-140 [border-radius:10px] overflow-hidden flex flex-col [&:not(amo-x)]:[&.wide]:w-175 [&:not(amo-x):not(amo-x)]:[&.settings-dialog]:[width:min(840px,calc(100vw_-_32px))] [&:not(amo-x)]:[&.settings-dialog]:[height:min(660px,calc(100vh_-_90px))] [&.settings-dialog]:[max-height:none] ${props.wide ? "wide" : ""} ${props.className ?? ""}`} role="dialog" aria-label={typeof props.title === "string" ? props.title : undefined}>
        <div className="dialog-head flex [.dialog.viewer_&]:[border-bottom:1px_solid_var(--border)] [.dialog.viewer_&]:[background:var(--bg-header)] [.dialog.viewer_&_b]:[font-size:var(--fs-title)] [.float-panel_>_&]:cursor-move [.float-panel_>_&]:select-none [.float-panel_>_&]:[touch-action:none] [.float-panel[data-full]_>_&]:cursor-default [padding:16px_20px_12px_22px] items-start gap-3 m-0 [border-bottom:1px_solid_var(--divider)] [&_b]:[font-family:var(--font-display)] [&_b]:text-[18px] [&_b]:font-bold [&_b]:flex-none [.dialog.viewer_&]:items-center [.dialog.viewer_&]:[padding:10px_16px]">
          <div className="dialog-titles flex-1 min-w-0 flex flex-col gap-0.75 [&_b]:[font-family:var(--font-display)] [&_b]:text-[18px] [&_b]:font-bold [&_b]:flex-none">
            <b>{props.title}</b>
            {props.sub && <span className="dialog-sub [font-size:var(--fs-cap)] [color:var(--text-faint)]">{props.sub}</span>}
          </div>
          <button type="button" className="x [button&]:h-7 [button&]:w-7 [button&]:p-0 [button&]:border-0 [button&]:bg-transparent [button&]:[color:var(--text-dim)] [button&]:text-[18px] [button&]:[line-height:1] [button&:hover:not(:disabled)]:[background:var(--chip)] [button&:hover:not(:disabled)]:[color:var(--text)]" onClick={onClose} title="关闭 (Esc)">
            ×
          </button>
        </div>
        {props.bare ? props.children : <div className="dialog-body [padding:16px_22px_20px] flex flex-col gap-4 overflow-y-auto min-h-0">{props.children}</div>}
        {props.foot && <div className="dialog-foot m-0 [padding:12px_22px] [border-top:1px_solid_var(--divider)] [background:var(--bg-header)] flex items-center gap-2 justify-end [&_button]:h-8 [&_button]:min-w-19">{props.foot}</div>}
      </div>
    </div>
  );
}

/**
 * A panel over the page that is not modal (2026-11-05, the user: 审核的窗口会遮挡后面的内容，也无法拖拽): no backdrop, so
 * what is behind stays readable and clickable; moved by its head, sized by its left edge and its corner, 铺满 / 还原.
 * It opens on the right part of the window, the conversation still showing on the left. Esc closes it unless something
 * inside took the key (a note being written).
 */
export function FloatPanel(props: { title: ReactNode; onClose: () => void; children: ReactNode; className?: string; label?: string }) {
  const { onClose } = props;
  const first = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const left = Math.max(16, Math.round(w * 0.3));
    return { x: left, y: 48, w: Math.max(480, w - left - 16), h: Math.max(320, h - 64) };
  };
  const [rect, setRect] = useState(first);
  const [full, setFull] = useState(false);
  const drag = useRef<{ kind: "move" | "left" | "corner"; x: number; y: number; r: typeof rect } | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const start = (kind: "move" | "left" | "corner") => (e: RPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || full) return;
    // Buttons in the head stay buttons.
    if (kind === "move" && (e.target as HTMLElement).closest("button, select, input, a")) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { kind, x: e.clientX, y: e.clientY, r: rect };
  };
  const move = (e: RPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    const W = window.innerWidth;
    const H = window.innerHeight;
    if (d.kind === "move") setRect({ ...d.r, x: Math.min(Math.max(d.r.x + dx, 80 - d.r.w), W - 80), y: Math.min(Math.max(d.r.y + dy, 0), H - 40) });
    else if (d.kind === "left") {
      const w = Math.max(420, d.r.w - dx);
      setRect({ ...d.r, x: d.r.x + d.r.w - w, w });
    } else setRect({ ...d.r, w: Math.max(420, d.r.w + dx), h: Math.max(260, d.r.h + dy) });
  };
  const end = () => (drag.current = null);
  const style = full ? { left: 8, top: 8, width: "calc(100vw - 16px)", height: "calc(100vh - 16px)" } : { left: rect.x, top: rect.y, width: rect.w, height: rect.h };
  return (
    <div className={`dialog max-w-full [max-height:calc(100vh_-_100px)] [border:1px_solid_var(--border-strong)] [background:var(--panel)] [box-shadow:0_14px_36px_var(--shadow)] [&.viewer]:[width:min(1200px,calc(100vw_-_32px))] [&.viewer]:[height:calc(100vh_-_96px)] [&.viewer]:p-0 [&.viewer]:gap-0 [&.viewer]:overflow-hidden [&:not(amo-x)]:[&.help]:w-190 p-0 gap-0 w-140 [border-radius:10px] overflow-hidden flex flex-col [&:not(amo-x)]:[&.wide]:w-175 [&:not(amo-x):not(amo-x)]:[&.settings-dialog]:[width:min(840px,calc(100vw_-_32px))] [&:not(amo-x)]:[&.settings-dialog]:[height:min(660px,calc(100vh_-_90px))] [&.settings-dialog]:[max-height:none] float-panel fixed z-50 [&:not(amo-x)]:[max-width:none] [max-height:none] [box-shadow:0_18px_48px_var(--shadow),0_0_0_1px_var(--border-strong)] ${props.className ?? ""}`} role="dialog" aria-label={props.label ?? (typeof props.title === "string" ? props.title : undefined)} style={style} data-full={full ? "" : undefined}>
      <div className="dialog-head flex [.dialog.viewer_&]:[border-bottom:1px_solid_var(--border)] [.dialog.viewer_&]:[background:var(--bg-header)] [.dialog.viewer_&_b]:[font-size:var(--fs-title)] [.float-panel_>_&]:cursor-move [.float-panel_>_&]:select-none [.float-panel_>_&]:[touch-action:none] [.float-panel[data-full]_>_&]:cursor-default [padding:16px_20px_12px_22px] items-start gap-3 m-0 [border-bottom:1px_solid_var(--divider)] [&_b]:[font-family:var(--font-display)] [&_b]:text-[18px] [&_b]:font-bold [&_b]:flex-none [.dialog.viewer_&]:items-center [.dialog.viewer_&]:[padding:10px_16px]" title={full ? undefined : "按住拖动"} onPointerDown={start("move")} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onDoubleClick={(e) => !(e.target as HTMLElement).closest("button, select, input, a") && setFull(!full)}>
        <div className="dialog-titles flex-1 min-w-0 flex flex-col gap-0.75 [&_b]:[font-family:var(--font-display)] [&_b]:text-[18px] [&_b]:font-bold [&_b]:flex-none">
          <b>{props.title}</b>
        </div>
        <button type="button" className="small" onClick={() => setFull(!full)} title={full ? "回到原来的大小和位置" : "铺满窗口（双击标题栏也行）"}>
          {full ? "还原" : "铺满"}
        </button>
        <button type="button" className="x [button&]:h-7 [button&]:w-7 [button&]:p-0 [button&]:border-0 [button&]:bg-transparent [button&]:[color:var(--text-dim)] [button&]:text-[18px] [button&]:[line-height:1] [button&:hover:not(:disabled)]:[background:var(--chip)] [button&:hover:not(:disabled)]:[color:var(--text)]" onClick={onClose} title="关闭 (Esc)">
          ×
        </button>
      </div>
      {props.children}
      {!full && (
        <>
          <span className="float-panel-left absolute left-0 top-0 bottom-0 w-1.5 [cursor:ew-resize] [touch-action:none]" aria-hidden="true" title="拖动调整宽度" onPointerDown={start("left")} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
          <span className="float-panel-corner absolute right-0 bottom-0 w-4 h-4 [cursor:nwse-resize] [touch-action:none] [background:linear-gradient(135deg,transparent_50%,var(--border-strong)_50%,var(--border-strong)_58%,transparent_58%,transparent_70%,var(--border-strong)_70%,var(--border-strong)_78%,transparent_78%)]" aria-hidden="true" title="拖动调整大小" onPointerDown={start("corner")} onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
        </>
      )}
    </div>
  );
}

/** A labelled field: the label and an optional hint on one line, the control under them. */
export function Field({ label, hint, children, wide = true }: { label: ReactNode; hint?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`field ${wide ? "" : "half"}`}>
      <div className="field-label flex items-baseline gap-2.5 [font-size:var(--fs-sm)] font-semibold [color:var(--text)]">
        <span>{label}</span>
        {hint && <span className="field-hint font-normal [font-size:var(--fs-cap)] [color:var(--text-faint)]">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

/** One of a few choices, as buttons. */
export function Pick<T extends string>({ options, value, onChange, label }: { options: Array<{ value: T; label: ReactNode; title?: string }>; value: T; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="pick flex flex-wrap gap-1.5 [&_button]:h-8 [&_button]:[padding:0_12px] [&_button]:[border-radius:var(--r-l)] [&_button]:[color:var(--text-dim)] [&_button]:inline-flex [&_button]:items-center [&_button]:gap-1.75 [&_button:hover:not(:disabled)]:[color:var(--text)] [&_button.on]:[border-color:var(--primary)] [&_button.on]:[background:var(--tint)] [&_button.on]:[color:var(--text)] [&_button.on]:font-semibold [&_button.on]:[box-shadow:inset_0_0_0_1px_var(--primary)] [&_button.on:hover]:[border-color:var(--primary)] [&_button.on:hover]:[background:var(--tint)] [&_button.on:hover]:[color:var(--text)] [&_button.on:hover]:font-semibold [&_button.on:hover]:[box-shadow:inset_0_0_0_1px_var(--primary)] [.viewer-title_&_button]:h-6.5 [.viewer-title_&_button]:[padding:0_9px] [.viewer-title_&_button]:[font-size:var(--fs-cap)] [.viewer-title_&_button]:[font-family:var(--font-ui)]" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? "on" : ""} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Whom: the team as avatars to click. */
export function PersonPick({ people, value, onChange, me, label = "人" }: { people: string[]; value: string; onChange: (name: string) => void; me?: string; label?: string }) {
  return (
    <Pick
      label={label}
      value={value}
      onChange={onChange}
      options={people.map((p) => ({
        value: p,
        label: (
          <>
            <Avatar name={p} small />
            <Who name={p} />
            {p === me ? <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">（我）</span> : null}
          </>
        ),
      }))}
    />
  );
}

/** A task's state, each with its colour. */
export function StatusPick({ value, onChange }: { value: TaskStatus; onChange: (s: TaskStatus) => void }) {
  return (
    <Pick
      label="状态"
      value={value}
      onChange={onChange}
      options={TASK_STATUSES.map((s) => ({
        value: s,
        label: (
          <>
            <span className={`dot w-1.75 h-1.75 [border-radius:50%] flex-none [background:var(--muted-dot)] [&.on]:[background:var(--running)] [&.run]:[background:var(--running)] [&:not(amo-x)]:[&.attn]:[background:var(--attention)] [&:not(amo-x)]:[&.done]:bg-transparent [&.done]:[box-shadow:inset_0_0_0_1.5px_var(--muted-dot)] [&:not(amo-x)]:[&.st-待处理]:[background:var(--attention)] [&:not(amo-x):not(amo-x)]:[&.st-开发中]:[background:var(--primary)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已完成]:[background:var(--running)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已搁置]:[background:var(--muted-dot)] [.av-dot_&]:absolute [.av-dot_&]:-right-0.25 [.av-dot_&]:-bottom-0.25 [.av-dot_&]:w-2.75 [.av-dot_&]:h-2.75 [.av-dot_&]:[border:2px_solid_var(--bg-nav)] [.list-row_&]:flex-none st-${s}`} />
            {s}
          </>
        ),
      }))}
    />
  );
}

/** A tick with its words. */
export function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="check-row flex gap-2 items-start [font-size:var(--fs-sm)] [color:var(--text-dim)] cursor-pointer min-w-0 [&_input]:mt-0.75 [.xfer-person-head_&]:[font-size:var(--fs-cap)]">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

/** A button that opens a small menu under it; a click outside or on an item closes it. */
export function Menu({ label, title, items }: { label: ReactNode; title?: string; items: Array<{ label: ReactNode; onClick: () => void; hint?: string } | null> }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [open]);
  return (
    <div className="menu-box relative [.topbar.own_&]:[-webkit-app-region:no-drag]" ref={box}>
      <button type="button" className="tb-btn [border-color:transparent] bg-transparent [color:var(--text-dim)] [padding:0_8px] enabled:hover:[background:var(--chip)] enabled:hover:[color:var(--text)]" aria-expanded={open} title={title} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && (
        <div className="menu absolute right-0 [top:calc(100%_+_4px)] z-40 min-w-45 p-1 [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--menu-bg)] [box-shadow:0_12px_32px_var(--shadow)] flex flex-col [&_button]:border-0 [&_button]:[background:none] [&_button]:text-left [&_button]:justify-start [&_button]:h-7.5 [&_button:hover:not(:disabled)]:[background:var(--menu-hover)] [-webkit-app-region:no-drag]" role="menu">
          {items.map((it, i) =>
            it ? (
              <button
                key={i}
                type="button"
                role="menuitem"
                title={it.hint}
                onClick={() => {
                  setOpen(false);
                  it.onClick();
                }}
              >
                {it.label}
              </button>
            ) : (
              <div key={i} className="menu-sep h-0.25 [background:var(--border)] [margin:4px_2px]" />
            ),
          )}
        </div>
      )}
    </div>
  );
}
