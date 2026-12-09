import { useCallback, useEffect, useState, type ReactNode } from "react";

// The frame of layout A「IM 三栏」(2026-11-23, plans/cowork.md 第 8 条, prototype studio/out/relay-redesign/a-im.html):
// the icon rail on the far left (待处理 · 协作 · 聊天 · 传文件 · 成员; 说明 · 设置 · me at its foot) → the view's list →
// the main area → the 信息栏 on the right that folds away (a session's; later a 协作's). Up to 1100 px wide (the default
// window is 1080, and 960) it starts folded, as in the prototype; opened there it sits beside the main area, and under
// 1024 px over it. A 协作's 子会话 and 白板 do not take that place: they open as floating windows over the page
// (Floats.tsx; the user, 2026-11-23, plans/cowork.md 第 9 条). The parts here know nothing of sessions or chats, so 协作
// (step 3) builds on them as they are.

/** Where the right panel starts folded (the prototype: under 1100 px the 信息栏 is folded until asked for). */
export const NARROW_QUERY = "(max-width: 1100px)";

export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const mq = matchMedia(query);
    const change = () => setOn(mq.matches);
    change();
    mq.addEventListener("change", change);
    return () => mq.removeEventListener("change", change);
  }, [query]);
  return on;
}

/**
 * Whether a right panel is open. Wide, the choice is kept (localStorage, per `key`); narrow, it starts folded each time
 * and opening it there is not remembered — what was chosen on a wide window comes back when it is wide again.
 */
export function useSidePanel(key: string, defaultOpen = true): { open: boolean; setOpen: (v: boolean) => void; narrow: boolean } {
  const narrow = useMedia(NARROW_QUERY);
  const storeKey = `amo-relay.side.${key}`;
  const [pref, setPref] = useState(() => {
    try {
      const v = localStorage.getItem(storeKey);
      return v === null ? defaultOpen : v !== "0";
    } catch {
      return defaultOpen;
    }
  });
  const [narrowOpen, setNarrowOpen] = useState(false);
  useEffect(() => setNarrowOpen(false), [narrow]);
  const setOpen = useCallback(
    (v: boolean) => {
      if (narrow) return setNarrowOpen(v);
      setPref(v);
      try {
        localStorage.setItem(storeKey, v ? "1" : "0");
      } catch {
        // storage blocked: this window keeps it
      }
    },
    [narrow, storeKey],
  );
  return { open: narrow ? narrowOpen : pref, setOpen, narrow };
}

// ---- the icon rail

export function Rail({ children, foot }: { children: ReactNode; foot: ReactNode }) {
  return (
    <nav className="rail w-17 flex-none min-h-0 [background:var(--bg-nav)] [border-right:1px_solid_var(--border)] flex flex-col items-center [padding:10px_0] gap-0.5 overflow-y-auto overflow-x-hidden [scrollbar-width:none]" aria-label="页面">
      {children}
      <span className="rail-sep flex-1 min-h-2" />
      {foot}
    </nav>
  );
}

export function RailItem(props: { label: string; icon: ReactNode; current?: boolean; badge?: number; title?: string; onClick: () => void }) {
  return (
    <button type="button" className="rail-item relative flex-none w-14.5 h-auto [padding:7px_0_5px] border-0 [border-radius:var(--r-l)] flex flex-col items-center gap-0.5 [background:none] [color:var(--text-dim)] text-[11px] [line-height:1.3] [&_svg]:w-5 [&_svg]:h-5 [&_svg]:[stroke:currentColor] [&_svg]:[fill:none] [&_svg]:[stroke-width:1.6] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round] enabled:hover:border-0 enabled:hover:[background:var(--chip)] enabled:hover:[color:var(--text)] aria-[current=page]:[background:var(--selected)] aria-[current=page]:[color:var(--text)] aria-[current=page]:font-semibold [&[aria-current='page']:hover]:[background:var(--selected)] [&[aria-current='page']:hover]:[color:var(--text)] [&[aria-current='page']:hover]:font-semibold [&[aria-current='page']::before]:[content:''] [&[aria-current='page']::before]:absolute [&[aria-current='page']::before]:-left-1.25 [&[aria-current='page']::before]:top-2.5 [&[aria-current='page']::before]:bottom-2.5 [&[aria-current='page']::before]:w-0.75 [&[aria-current='page']::before]:[border-radius:2px] [&[aria-current='page']::before]:[background:var(--primary)]" aria-current={props.current ? "page" : undefined} title={props.title ?? props.label} onClick={props.onClick}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {props.icon}
      </svg>
      <span className="rail-label">{props.label}</span>
      {!!props.badge && <span className="badge min-w-4.5 [padding:0_5px] [border-radius:999px] [background:var(--attention)] [color:var(--on-attention)] text-[11px] font-bold leading-[17px] text-center flex-none [.rail-item_&]:absolute [.rail-item_&]:top-0.5 [.rail-item_&]:right-2 [.rail-item_&]:min-w-4 [.rail-item_&]:h-4 [.rail-item_&]:[padding:0_4px] [.rail-item_&]:text-[10px] [.rail-item_&]:leading-[16px] [&.quiet]:[background:var(--chip)] [&.quiet]:[color:var(--text-dim)]">{props.badge}</span>}
    </button>
  );
}

/** The rail's line drawings (the prototype's), one per page; no decoration beyond telling them apart. */
export const ICONS = {
  queue: (
    <>
      <path d="M4 13h4l2 3h4l2-3h4" />
      <path d="M5 13l2-7h10l2 7v5H5z" />
    </>
  ),
  cowork: (
    <>
      <circle cx="8" cy="9" r="3" />
      <circle cx="16" cy="9" r="3" />
      <path d="M3 19c0-3 2.5-5 5-5s5 2 5 5" />
      <path d="M11 19c0-3 2.5-5 5-5s5 2 5 5" />
    </>
  ),
  chat: <path d="M4 5h16v11H9l-5 4z" />,
  transfers: (
    <>
      <path d="M7 4v13" />
      <path d="M3 13l4 4 4-4" />
      <path d="M17 20V7" />
      <path d="M13 11l4-4 4 4" />
    </>
  ),
  people: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c0-4 3.5-7 8-7s8 3 8 7" />
    </>
  ),
  tasks: (
    <>
      <path d="M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v6h-4z" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.5v.7" />
      <path d="M12 17h.01" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" />
    </>
  ),
};

// ---- the list column

export function ListPane(props: { title: string; actions?: ReactNode; search?: { value: string; onChange: (v: string) => void; placeholder: string }; children: ReactNode; foot?: ReactNode; label?: string }) {
  return (
    <aside className="list-pane [width:var(--list-w)] flex-none min-h-0 [background:var(--bg-nav)] [border-right:1px_solid_var(--border)] flex flex-col" aria-label={props.label ?? props.title}>
      <div className="list-head h-13 flex-none flex items-center gap-2 [padding:0_12px_0_16px] [&_h2]:m-0 [&_h2]:flex-1 [&_h2]:min-w-0 [&_h2]:[font-family:var(--font-display)] [&_h2]:[font-size:var(--fs-title)] [&_h2]:font-semibold">
        <h2>{props.title}</h2>
        {props.actions}
      </div>
      {props.search && <input className="list-search [input&]:flex-none [input&]:w-auto [input&]:[margin:0_12px_8px] [input&]:min-h-7.5 [input&]:h-7.5 [input&]:[padding:0_10px] [input&]:[border-radius:var(--r-btn)] [input&]:[font-size:var(--fs-sm)] [input&]:[background:var(--panel)]" type="search" value={props.search.value} onChange={(e) => props.search!.onChange(e.target.value)} placeholder={props.search.placeholder} aria-label={props.search.placeholder} />}
      <div className="list-body flex-1 min-h-0 overflow-y-auto [padding:0_8px_12px] flex flex-col gap-0.25 [scrollbar-width:thin]">{props.children}</div>
      {props.foot && <div className="list-foot flex-none p-2 [border-top:1px_solid_var(--border)] flex flex-col gap-1.5 [&:empty]:hidden">{props.foot}</div>}
    </aside>
  );
}

/** A section label in a list: 「群聊 · 2」 with a rule after it. */
export function ListSection({ title, count }: { title: string; count?: number }) {
  return (
    <div className="list-sec flex-none flex items-center gap-2 [margin:12px_8px_4px] text-[11px] [letter-spacing:0.1em] [color:var(--text-faint)] whitespace-nowrap [&::after]:[content:''] [&::after]:flex-1 [&::after]:h-0.25 [&::after]:[background:var(--border)] first:mt-0.5 [&_.count]:[letter-spacing:0] [.xfer-dir_&]:self-stretch [.xfer-dir_&]:[margin:0_6px_4px]">
      {title}
      {count != null && <span className="count"> · {count}</span>}
    </div>
  );
}

/**
 * A row of a list (a chat, a person, later a 协作): picture, title with its time, a line under it, an unread count.
 * `extra` sits over the row's right end on hover (归档 and the like).
 */
export function ListRow(props: { avatar?: ReactNode; title: ReactNode; time?: ReactNode; sub?: ReactNode; badge?: number; badgeQuiet?: boolean; dot?: "on" | "off"; current?: boolean; unread?: boolean; className?: string; label?: string; onClick: () => void; extra?: ReactNode }) {
  return (
    <div className={`list-row-wrap relative flex-none ${props.className ?? ""}`}>
      <button type="button" className={`list-row w-full h-auto flex gap-2.5 items-center p-2 border-0 [border-radius:var(--r-l)] bg-transparent text-left whitespace-normal enabled:hover:border-0 enabled:hover:[background:var(--chip)] [&[aria-current='true']]:[background:var(--selected)] [&[aria-current='true']:hover]:[background:var(--selected)] [.chat-row.kid_&]:[padding:5px_8px_5px_52px] [&:not(amo-x)]:[.chat-row.archived_&]:pl-2 ${props.unread ? "unread" : ""}`} aria-current={props.current ? "true" : undefined} aria-label={props.label} onClick={props.onClick}>
        {props.avatar && <span className="list-row-av flex-none inline-flex">{props.avatar}</span>}
        <span className="list-row-text flex-1 min-w-0 flex flex-col gap-0.25">
          <span className="list-row-top flex items-center gap-1.5 min-w-0 [font-size:var(--fs-sm)] font-semibold [.chat-row.kid_&]:font-medium">
            <span className="list-row-title flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{props.title}</span>
            {props.time != null && <span className="list-row-time flex-none text-[11px] font-normal [color:var(--text-faint)] [.list-row-wrap:hover_&]:invisible">{props.time}</span>}
          </span>
          {(props.sub != null || !!props.badge || props.dot) && (
            <span className="list-row-sub flex items-center gap-1.5 min-w-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">
              <span className="list-row-subtext flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [.list-row.unread_&]:[color:var(--text)]">{props.sub}</span>
              {!!props.badge && <span className={`badge min-w-4.5 [padding:0_5px] [border-radius:999px] [background:var(--attention)] [color:var(--on-attention)] text-[11px] font-bold leading-[17px] text-center flex-none [.rail-item_&]:absolute [.rail-item_&]:top-0.5 [.rail-item_&]:right-2 [.rail-item_&]:min-w-4 [.rail-item_&]:h-4 [.rail-item_&]:[padding:0_4px] [.rail-item_&]:text-[10px] [.rail-item_&]:leading-[16px] [&.quiet]:[background:var(--chip)] [&.quiet]:[color:var(--text-dim)] ${props.badgeQuiet ? "quiet" : ""}`}>{props.badge}</span>}
              {props.dot && <span className={`dot w-1.75 h-1.75 [border-radius:50%] flex-none [background:var(--muted-dot)] [&.on]:[background:var(--running)] [&.run]:[background:var(--running)] [&:not(amo-x)]:[&.attn]:[background:var(--attention)] [&:not(amo-x)]:[&.done]:bg-transparent [&.done]:[box-shadow:inset_0_0_0_1.5px_var(--muted-dot)] [&:not(amo-x)]:[&.st-待处理]:[background:var(--attention)] [&:not(amo-x):not(amo-x)]:[&.st-开发中]:[background:var(--primary)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已完成]:[background:var(--running)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已搁置]:[background:var(--muted-dot)] [.av-dot_&]:absolute [.av-dot_&]:-right-0.25 [.av-dot_&]:-bottom-0.25 [.av-dot_&]:w-2.75 [.av-dot_&]:h-2.75 [.av-dot_&]:[border:2px_solid_var(--bg-nav)] [.list-row_&]:flex-none ${props.dot === "on" ? "on" : ""}`} title={props.dot === "on" ? "在线" : "不在线"} />}
            </span>
          )}
        </span>
      </button>
      {props.extra && <span className="list-row-extra absolute right-2 top-1.75 hidden [.list-row-wrap:hover_&]:inline-flex focus-within:inline-flex">{props.extra}</span>}
    </div>
  );
}

/** A filter row (全部 / 收到的 / 等你确认…): a name and a count. */
export function FilterRow({ label, count, current, hot, onClick }: { label: ReactNode; count?: number; current: boolean; hot?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="filter-row flex-none w-full h-9 flex items-center justify-between gap-2 [padding:0_10px] border-0 [border-radius:var(--r-l)] bg-transparent [font-size:var(--fs-sm)] font-semibold text-left enabled:hover:border-0 enabled:hover:[background:var(--chip)] [&[aria-current='true']]:[background:var(--selected)] [&[aria-current='true']:hover]:[background:var(--selected)] [&_.name]:flex-1 [&_.name]:min-w-0 [&_.name]:flex [&_.name]:items-center [&_.name]:gap-2 [&_.name]:overflow-hidden [&_.name]:text-ellipsis [&_.name]:whitespace-nowrap [&:not(amo-x)]:[&_.count]:flex-none [&:not(amo-x)]:[&_.count]:min-w-4.5 [&_.count]:h-4.5 [&_.count]:[padding:0_5px] [&_.count]:[border-radius:9px] [&:not(amo-x)]:[&_.count]:[background:var(--chip)] [&_.count]:[color:var(--text-dim)] [&_.count]:text-[11px] [&_.count]:font-semibold [&_.count]:leading-[18px] [&_.count]:text-center [&:not(amo-x)]:[&_.count.hot]:[background:var(--attention)] [&_.count.hot]:[color:var(--on-attention)]" aria-current={current ? "true" : undefined} onClick={onClick}>
      <span className="name">{label}</span>
      {count != null && <span className={`count ${hot && count ? "hot [.help-part&_h3]:[color:var(--primary)]" : ""}`}>{count}</span>}
    </button>
  );
}

// ---- the right panel: the 信息栏

export function SidePanel(props: { title: ReactNode; sub?: ReactNode; onClose: () => void; closeLabel?: string; children: ReactNode; label: string; className?: string }) {
  return (
    <aside className={`side-panel [width:var(--info-w)] flex-none min-h-0 [border-left:1px_solid_var(--border)] [background:var(--bg-header)] flex flex-col [@media(max-width:_1023px)]:[.view_&]:absolute [@media(max-width:_1023px)]:[.view_&]:top-0 [@media(max-width:_1023px)]:[.view_&]:right-0 [@media(max-width:_1023px)]:[.view_&]:bottom-0 [@media(max-width:_1023px)]:[.view_&]:z-20 [@media(max-width:_1023px)]:[.view_&]:[box-shadow:-8px_0_24px_var(--shadow)] ${props.className ?? ""}`} aria-label={props.label}>
      <div className="side-head flex-none min-h-13 flex items-center gap-2 [padding:8px_8px_8px_16px] [border-bottom:1px_solid_var(--border)] [&_h3]:m-0 [&_h3]:[font-size:var(--fs-sm)] [&_h3]:font-semibold">
        <div className="side-titles flex-1 min-w-0">
          <h3>{props.title}</h3>
          {props.sub && <div className="side-sub [font-size:var(--fs-cap)] [color:var(--text-dim)]">{props.sub}</div>}
        </div>
        <button type="button" className="small ghost [button&]:[border-color:transparent] [button&]:bg-transparent [button&]:[color:var(--text-dim)] [button&:hover:not(:disabled)]:[border-color:transparent] [button&:hover:not(:disabled)]:[background:var(--chip)] [button&:hover:not(:disabled)]:[color:var(--text)]" onClick={props.onClose} title={`收起${props.label}`} aria-label={`收起${props.label}`}>
          {props.closeLabel ?? "收起 ›"}
        </button>
      </div>
      <div className="side-body flex-1 min-h-0 overflow-y-auto [padding:4px_0_16px] [scrollbar-width:thin]">{props.children}</div>
    </aside>
  );
}

/** A block of the right panel: a small label (with a count and an action), then its content. */
export function SideBlock({ title, count, action, children }: { title: string; count?: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="side-blk [padding:10px_16px] [border-bottom:1px_solid_var(--divider)] [&_h4]:[margin:0_0_6px] [&_h4]:flex [&_h4]:items-center [&_h4]:gap-1.5 [&_h4]:text-[11px] [&_h4]:font-medium [&_h4]:[letter-spacing:0.1em] [&_h4]:[color:var(--text-faint)] [&_h4_.n]:[letter-spacing:0] [&_h4_.n]:[color:var(--text-dim)] [.cw-info_&]:gap-1.5" aria-label={title}>
      <h4>
        {title}
        {count != null && <span className="n">{count}</span>}
        {action && <span className="side-blk-act ml-auto [letter-spacing:0]">{action}</span>}
      </h4>
      {children}
    </section>
  );
}
