import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Bookmark, CalendarClock, Copy, Minus, PanelTopOpen, Settings, Square, StickyNote, X } from "lucide-react";
import { SidebarToggleIcon } from "../orca/components/icons/SidebarToggleIcon.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../orca/components/ui/tooltip.js";
import { cn } from "../orca/lib/class-names.js";
import { scratchpadBridge } from "../scratchpad/bridge.js";
import { showToast } from "../lib/toast.js";
import { RemoteIcon } from "./BackButton.js";

// Studio's window chrome in Orca's shape (2026-12-09, plans/orca-ui.md stage 2): no title bar of its own. The left
// column's head is Orca's TitlebarLeftControls (the mark, the sidebar toggle, 后退/前进); the panes' tab strips along the
// top are the rest of the title row; the window buttons sit fixed at the top right corner (Orca's .window-controls).
// What AMO's old top bar carried goes where Orca keeps the like of it: 设置 and the small tools at the sidebar's
// foot (SidebarToolbar), 值守 / 远程 / 需要你 in the status bar (StatusBarSurface's segments and attention pill).

/** The window buttons' width, which the top right pane's strip leaves free (Orca: --window-controls-width). */
export const WINDOW_CONTROLS_WIDTH = 138;

function Hint({ label, side = "bottom", children }: { label: ReactNode; side?: "top" | "bottom" | "right"; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} sideOffset={6}>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Orca's TitlebarLeftControls: the mark, the sidebar toggle and, at the end, 后退 / 前进. */
export function TitlebarLeft({ mark, onToggleSidebar, sidebarOpen, nav, floating = false }: {
  mark: string;
  onToggleSidebar(): void;
  sidebarOpen: boolean;
  nav?: { canBack: boolean; canForward: boolean; go(dir: -1 | 1): void } | undefined;
  floating?: boolean;
}) {
  return (
    <div className={cn("flex h-full shrink-0 items-center", floating ? "w-max" : "w-full")}>
      <div className="flex h-full items-center">
        {/* Orca's .titlebar-logo box (16px, 10px in), without its invert: AMO's mark is in colour. */}
        <img src={mark} alt="" aria-hidden="true" data-testid="brand-mark" className={cn("ml-2.5 mr-1 shrink-0", mark.includes("/mascot/") ? "h-5" : "h-4")} />
        {sidebarOpen && <span className="titlebar-app-name"><span className="titlebar-app-name-main">AMO Studio</span></span>}
        <Hint label={sidebarOpen ? "收起左栏（Ctrl B）" : "展开左栏（Ctrl B）"}>
          <button type="button" className="sidebar-toggle [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.4] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round] inline-flex items-center gap-1.25 aria-pressed:[background:var(--tint)] aria-pressed:[border-color:var(--border-strong)]" onClick={onToggleSidebar} aria-label={sidebarOpen ? "收起工作台导航" : "展开工作台导航"} aria-expanded={sidebarOpen}>
            <SidebarToggleIcon side="left" size={16} />
          </button>
        </Hint>
      </div>
      {nav && (
        <div className={cn("flex items-center pl-2", floating ? "mr-2" : "ml-auto mr-3")} role="group" aria-label="后退和前进">
          <Hint label="后退（Alt+←）">
            <button type="button" className="sidebar-toggle [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.4] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round] inline-flex items-center gap-1.25 aria-pressed:[background:var(--tint)] aria-pressed:[border-color:var(--border-strong)] sidebar-toggle-compact" disabled={!nav.canBack} onClick={() => nav.go(-1)} aria-label="后退" data-testid="nav-back"><ArrowLeft size={12} /></button>
          </Hint>
          <Hint label="前进（Alt+→）">
            <button type="button" className="sidebar-toggle [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.4] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round] inline-flex items-center gap-1.25 aria-pressed:[background:var(--tint)] aria-pressed:[border-color:var(--border-strong)] sidebar-toggle-compact" disabled={!nav.canForward} onClick={() => nav.go(1)} aria-label="前进" data-testid="nav-forward"><ArrowRight size={12} /></button>
          </Hint>
        </div>
      )}
    </div>
  );
}

const footButton = "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-worktree-sidebar-foreground/8 hover:text-foreground aria-pressed:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/** Focus window on/off, mirrored from the Electron shell (absent in a plain browser). */
export interface FocusToggle { on: boolean; available: boolean; set(on: boolean): void }

export function useFocusToggle(): FocusToggle {
  const api = window.amo?.focus;
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!api) return;
    void api.get().then(setOn);
    return api.onChange(setOn);
  }, [api]);
  return { on, available: !!api, set: (next) => void api?.set(next) };
}

/**
 * Orca's SidebarToolbar: one row under the list, 设置 on the left, the small tools on the right (书签, 便签, Focus).
 * `inline`: the same buttons for the status bar while the sidebar is hidden.
 */
export function SidebarToolbar({ onSettings, onMarks, focus, settingsDot = false, inline = false }: {
  onSettings(): void;
  onMarks?: (() => void) | undefined;
  focus: FocusToggle;
  /** Orca's update dot on the settings entry (an update the platform found). */
  settingsDot?: boolean;
  inline?: boolean;
}) {
  const scratchpad = scratchpadBridge();
  const tools = <>
    {onMarks && <Hint label="书签：按专题记下的文件和对话片段（Ctrl+Shift+M）" side="top">
      <button type="button" className={footButton} onClick={onMarks} aria-label="书签" data-testid="topbar-marks"><Bookmark className="size-3.5" /></button>
    </Hint>}
    {scratchpad && <Hint label="便签（单独的小程序，也可以用它的全局快捷键）" side="top">
      <button type="button" className={footButton} aria-label="便签" data-testid="open-scratchpad"
        onClick={() => void scratchpad.open().catch((err: unknown) => showToast({ text: err instanceof Error ? err.message : String(err), error: true }))}><StickyNote className="size-3.5" /></button>
    </Hint>}
    {focus.available && <Hint label={focus.on ? "Focus 已开：桌面角落的悬浮窗，只列需要你处理的会话。点击关闭" : "打开 Focus：桌面角落的悬浮窗，只列需要你处理的会话"} side="top">
      <button type="button" className={cn(footButton, focus.on && "bg-worktree-sidebar-foreground/8 text-foreground")} aria-pressed={focus.on} aria-label="Focus"
        onClick={() => focus.set(!focus.on)} data-testid="focus-toggle"><PanelTopOpen className="size-3.5" /></button>
    </Hint>}
  </>;
  const settings = (
    <Hint label="设置" side="top">
      <button type="button" className={cn(footButton, "relative w-auto gap-1.5 px-1.5 text-xs font-medium")} onClick={onSettings} aria-label="设置" data-testid="open-settings">
        <Settings className="size-3.5" />{!inline && <span>设置</span>}
        {settingsDot && <span aria-hidden="true" className="absolute top-0.5 left-3.5 size-1.5 rounded-full bg-primary ring-1 ring-worktree-sidebar" />}
      </button>
    </Hint>
  );
  if (inline) return <div className="flex items-center gap-0.5">{settings}{tools}</div>;
  return (
    <div className="mt-auto shrink-0">
      <div className="flex items-center justify-between border-t border-worktree-sidebar-border px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1">{settings}</div>
        <div className="flex items-center gap-1">{tools}</div>
      </div>
    </div>
  );
}

const segment = "inline-flex h-5 shrink-0 items-center gap-1.5 rounded px-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/** Orca's StatusBarSurface: 24px on the shell frame; usage on the left, the segments, the attention pill at the end. */
export function StatusBar({ usage, leading, duty, remote, needs, onNeeds }: {
  usage: ReactNode;
  /** The sidebar's tools while the sidebar is hidden. */
  leading?: ReactNode;
  duty?: { on: number; total: number; running: boolean; open(): void } | undefined;
  remote?: { shown: boolean; label: string; waiting: boolean; sync?: { done: number; total: number }; current: boolean; open(): void } | undefined;
  needs: number;
  onNeeds(): void;
}) {
  return (
    // Not clipped (Orca clips its bar): the usage list opens above it. data-orca on Orca's own parts only: the usage
    // line is AMO's (UsageFooter), styled for the bar in workbench.css.
    <div data-orca-status-bar="" className="wb-statusbar relative flex h-6 min-h-[24px] shrink-0 items-center gap-4 whitespace-nowrap bg-shell-frame px-3.5 text-xs select-none">
      {leading && <div data-orca="" className="-ml-2 flex items-center">{leading}</div>}
      <div className="flex min-w-0 items-center">{usage}</div>
      <div data-orca="" className="-mx-1 flex min-w-0 items-center self-stretch overflow-x-auto scrollbar-none">
        <div className="flex w-max items-center gap-3 px-1">
          {duty && duty.total > 0 && (
            <Hint label={duty.running ? "值守：有一项正在运行。点开看每一项上次做了什么、下次什么时候" : "值守：到点自动做事的项。点开看每一项上次做了什么、下次什么时候"} side="top">
              <button type="button" className={cn(segment, duty.on > 0 && "text-foreground")} onClick={duty.open} data-testid="topbar-duty" data-on={duty.on > 0 || undefined}>
                <CalendarClock className={cn("size-3", duty.running && "animate-pulse text-primary")} />
                值守{duty.running ? " ◐" : ""} {duty.on > 0 ? `${duty.on} 项开着` : "都关着"}
              </button>
            </Hint>
          )}
          {remote?.shown && (
            <Hint label={remote.sync ? "远程：正在补同步离开这段时间别的电脑上的进展" : remote.waiting ? "远程：有配对请求、任务请求或对方的回复等你看" : "远程：你的其他设备、授权给它们的任务、在别的设备上跑的任务"} side="top">
              <button type="button" className={cn(segment, "relative", remote.current && "bg-accent text-foreground")} aria-current={remote.current ? "page" : undefined}
                onClick={remote.open} data-testid="topbar-remote" data-syncing={remote.sync ? "" : undefined}>
                <RemoteIcon />
                {remote.label}
                {remote.sync && (
                  <span className="ml-1 inline-block h-1 w-10 overflow-hidden rounded-full bg-muted" aria-hidden="true" data-testid="topbar-remote-sync">
                    <span className="block h-full bg-primary transition-[width]" style={{ width: `${Math.round((remote.sync.done / Math.max(1, remote.sync.total)) * 100)}%` }} />
                  </span>
                )}
                {remote.waiting && <span className="size-1.5 rounded-full bg-amber-500" aria-label="有请求或回复等你看" data-testid="topbar-remote-dot" />}
              </button>
            </Hint>
          )}
        </div>
      </div>
      <div data-orca="" className="ml-auto flex shrink-0 items-center gap-2">
        {needs > 0 && (
          <button type="button" onClick={onNeeds} data-testid="needs-you"
            className="inline-flex h-[18px] items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/12 px-2 text-[11px] font-medium text-amber-700 transition-colors hover:bg-amber-500/20 dark:text-amber-300">
            <span className="size-1.5 rounded-full bg-amber-500" aria-hidden="true" />
            需要你 {needs}
          </button>
        )}
      </div>
    </div>
  );
}

/** Orca's .window-controls: fixed at the top right, 46px buttons, a red close. Nothing in a plain browser. */
export function OrcaWindowControls({ closeTitle = "关闭" }: { closeTitle?: string }) {
  const api = window.amo?.windowControls;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!api) return;
    void api.isMaximized().then(setMaximized);
    return api.onMaximized(setMaximized);
  }, [api]);
  if (!api) return null;
  return (
    <div className="window-controls" role="group" aria-label="窗口" data-testid="win-controls">
      <button type="button" className="window-controls-btn" aria-label="最小化" title="最小化" onClick={api.minimize}><Minus size={14} strokeWidth={1.5} /></button>
      <button type="button" className="window-controls-btn" aria-label={maximized ? "还原" : "最大化"} title={maximized ? "还原" : "最大化"} onClick={api.toggleMaximize}>
        {maximized ? <Copy size={12} strokeWidth={1.5} className="-scale-x-100" /> : <Square size={12} strokeWidth={1.5} />}
      </button>
      <button type="button" className="window-controls-btn window-controls-close" aria-label="关闭" title={closeTitle} onClick={api.close}><X size={15} strokeWidth={1.5} /></button>
    </div>
  );
}
