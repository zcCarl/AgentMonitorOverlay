import { useEffect, useState, type ReactNode } from "react";
import { inAmo } from "../lib/where.js";

// The windows have no system title bar (the workbench since stage 9; 书签, the 画布小窗, Git Review and the viewer since
// 2026-10-29, the user: all in AMO's style): a row of the page is the title bar — it drags the window (`.titlebar`,
// shell.css), its buttons and fields stay clickable — and ends with these buttons. In a plain browser (no
// window.amo.windowControls) there is nothing to draw: the browser has its own.

/** The page draws the window's title bar (Electron with the window buttons). */
export function ownTitleBar(): boolean {
  return !!window.amo?.windowControls;
}

/** The program's mark at the left of a title bar: AMO Studio's, or the AMO Reviewer's when it runs alone. */
export function appMark(): string {
  return inAmo() ? "./icon.svg" : "./reviewer.svg";
}

/** The mark at the start of a title bar (nothing in a plain browser, where the page has no title bar). */
export function TitleMark() {
  if (!ownTitleBar()) return null;
  return <img className="titlebar-mark [.plan-win-bar_&]:w-4.5 [.plan-win-bar_&]:h-4.5 w-5.5 h-5.5 block flex-none [.canvas-mini-bar_&]:w-4.5 [.canvas-mini-bar_&]:h-4.5 [.canvas-mini-bar_&]:mr-0.5" src={appMark()} alt="" aria-hidden="true" />;
}

/**
 * Minimise, maximise / restore and close, in the page's own style. `maximize={false}`: a small window (the 画布小窗) has
 * no maximise button. `closeTitle`: what × does, when it is not just closing the window (the workbench hides).
 * `pin`: a 置顶 button left of 最小化, always in the same place (2026-10-31, 问题 #3: the viewer and Git Review).
 */
export function WindowControls({ maximize = true, closeTitle = "关闭", pin = false }: { maximize?: boolean; closeTitle?: string; pin?: boolean }) {
  const api = window.amo?.windowControls;
  const [maximized, setMaximized] = useState(false);
  const [onTop, setOnTop] = useState(false);
  useEffect(() => {
    if (!api || !maximize) return;
    void api.isMaximized().then(setMaximized);
    return api.onMaximized(setMaximized);
  }, [api, maximize]);
  useEffect(() => {
    if (pin) void api?.onTop?.().then(setOnTop);
  }, [api, pin]);
  if (!api) return null;
  return (
    <div className="win-controls [.plan-win-bar_>_&]:ml-0.5 self-stretch flex ml-1 [border-left:1px_solid_var(--border)] [.titlebar_>_&]:flex-none [.canvas-mini-bar_>_&]:ml-0.5 [.mk-head_>_&]:h-11.5 [&:not(amo-x)]:[.mk-head_>_&]:ml-0 [.mk-head_>_&]:[border-left:none]" role="group" aria-label="窗口" data-testid="win-controls">
      {pin && api.onTop && (
        <button
          type="button"
          className="win-btn [.plan-win-bar_&]:w-10 w-11.5 h-full grid [place-items:center] border-0 bg-transparent [color:var(--text-dim)] cursor-pointer [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1] [&_svg]:[shape-rendering:crispEdges] hover:[background:var(--chip)] hover:[color:var(--text)] [&.close:hover]:[background:var(--error)] [&.close:hover]:[color:#fff] [&.pin_svg]:[shape-rendering:auto] [&.pin_svg]:[stroke-linejoin:round] [&.pin_.fill]:[fill:none] [&.pin_.fill]:[stroke:none] [&.pin[aria-pressed='true']]:[color:var(--primary)] [&.pin[aria-pressed='true']_.fill]:[fill:currentColor] [.canvas-mini-bar_&]:w-10 pin"
          aria-pressed={onTop}
          aria-label="置顶"
          title={onTop ? "已置顶：这个窗口一直在其他窗口上面。点一下取消" : "置顶：让这个窗口一直在其他窗口上面"}
          onClick={() => void api.onTop?.(!onTop).then(setOnTop)}
          data-testid="win-pin"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path className="fill" d="M6 2.5h4l-.6 4.2 2.1 2.3H4.5l2.1-2.3Z" />
            <path d="M6 2.5h4l-.6 4.2 2.1 2.3H4.5l2.1-2.3ZM8 9v4.5" />
          </svg>
        </button>
      )}
      <button type="button" className="win-btn [.plan-win-bar_&]:w-10 w-11.5 h-full grid [place-items:center] border-0 bg-transparent [color:var(--text-dim)] cursor-pointer [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1] [&_svg]:[shape-rendering:crispEdges] hover:[background:var(--chip)] hover:[color:var(--text)] [&.close:hover]:[background:var(--error)] [&.close:hover]:[color:#fff] [&.pin_svg]:[shape-rendering:auto] [&.pin_svg]:[stroke-linejoin:round] [&.pin_.fill]:[fill:none] [&.pin_.fill]:[stroke:none] [&.pin[aria-pressed='true']]:[color:var(--primary)] [&.pin[aria-pressed='true']_.fill]:[fill:currentColor] [.canvas-mini-bar_&]:w-10" aria-label="最小化" title="最小化" onClick={api.minimize}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0.5 5.5 H9.5" />
        </svg>
      </button>
      {maximize && (
        <button type="button" className="win-btn [.plan-win-bar_&]:w-10 w-11.5 h-full grid [place-items:center] border-0 bg-transparent [color:var(--text-dim)] cursor-pointer [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1] [&_svg]:[shape-rendering:crispEdges] hover:[background:var(--chip)] hover:[color:var(--text)] [&.close:hover]:[background:var(--error)] [&.close:hover]:[color:#fff] [&.pin_svg]:[shape-rendering:auto] [&.pin_svg]:[stroke-linejoin:round] [&.pin_.fill]:[fill:none] [&.pin_.fill]:[stroke:none] [&.pin[aria-pressed='true']]:[color:var(--primary)] [&.pin[aria-pressed='true']_.fill]:[fill:currentColor] [.canvas-mini-bar_&]:w-10" aria-label={maximized ? "还原" : "最大化"} title={maximized ? "还原" : "最大化"} onClick={api.toggleMaximize}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            {maximized ? <path d="M2.5 2.5 V0.5 H9.5 V7.5 H7.5 M0.5 2.5 H7.5 V9.5 H0.5 Z" /> : <path d="M0.5 0.5 H9.5 V9.5 H0.5 Z" />}
          </svg>
        </button>
      )}
      <button type="button" className="win-btn [.plan-win-bar_&]:w-10 w-11.5 h-full grid [place-items:center] border-0 bg-transparent [color:var(--text-dim)] cursor-pointer [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1] [&_svg]:[shape-rendering:crispEdges] hover:[background:var(--chip)] hover:[color:var(--text)] [&.close:hover]:[background:var(--error)] [&.close:hover]:[color:#fff] [&.pin_svg]:[shape-rendering:auto] [&.pin_svg]:[stroke-linejoin:round] [&.pin_.fill]:[fill:none] [&.pin_.fill]:[stroke:none] [&.pin[aria-pressed='true']]:[color:var(--primary)] [&.pin[aria-pressed='true']_.fill]:[fill:currentColor] [.canvas-mini-bar_&]:w-10 close" aria-label="关闭" title={closeTitle} onClick={api.close}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0.5 0.5 L9.5 9.5 M9.5 0.5 L0.5 9.5" />
        </svg>
      </button>
    </div>
  );
}

/**
 * A narrow title bar of its own, for a window whose page has no head yet (正在连接、读取中、出错): the window's name and
 * its buttons, so it can still be moved and closed. Nothing in a plain browser.
 */
export function TitleBar({ title, maximize = true, children }: { title: string; maximize?: boolean; children?: ReactNode }) {
  if (!ownTitleBar()) return null;
  return (
    <header className="titlebar [-webkit-app-region:drag] select-none [&_:is(button,input,select,textarea,a,label,[title],[role='button'],[contenteditable])]:[-webkit-app-region:no-drag] [&:has(_>_.win-controls)]:pt-0 [&:has(_>_.win-controls)]:pb-0 [&:has(_>_.win-controls)]:pr-0 [&:has(_>_.win-controls)]:[min-height:var(--titlebar-h,44px)] [.mk-head&:has(_>_.win-controls)]:min-h-0 win-titlebar flex-none flex items-center gap-2.5 pl-3.5 [border-bottom:1px_solid_var(--border)] [background:var(--bg-header)] [--titlebar-h:40px]" data-testid="win-titlebar">
      <TitleMark />
      <span className="titlebar-name min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [font-family:var(--font-display)] font-semibold [font-size:var(--fs-title)]">{title}</span>
      {children}
      <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
      <WindowControls maximize={maximize} />
    </header>
  );
}

/** A window's placeholder (正在连接 Host…, 项目不存在…) under its narrow title bar. */
export function WindowPlaceholder({ title, maximize = true, children, testId }: { title: string; maximize?: boolean; children: ReactNode; testId?: string }) {
  return (
    <div className="win-placeholder h-full flex flex-col [background:var(--bg)] [&_>_:not(.win-titlebar)]:flex-1 [&_>_:not(.win-titlebar)]:min-h-0">
      <TitleBar title={title} maximize={maximize} />
      <div className="placeholder [padding:32px_24px] [color:var(--text-dim)] flex flex-col gap-3 items-start [.remote-modal_>_&]:flex-1 [.remote-modal_>_&]:min-h-0 [.remote-modal_>_&]:overflow-y-auto [.remote-modal_>_&]:pr-1" data-testid={testId}>
        {children}
      </div>
    </div>
  );
}
