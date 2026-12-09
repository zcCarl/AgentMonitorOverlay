import type { SessionStatus } from "@amo-studio/protocol";
import { useLayoutEffect, useRef, useState, type DragEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { allPanes, MAX_DOCK_PANES, MIN_DOCK_PANE_WIDTH, MIN_SPLIT_RATIO, type DockAction, type DockLayout, type DockNode, type DockPane, type DockSplit, type WorkbenchTab } from "./dock.js";
import { Columns2, LayoutGrid, Rows2, X } from "lucide-react";
import { cn } from "../orca/lib/class-names.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../orca/components/ui/tooltip.js";
import { WorkbenchStatus } from "./WorkbenchStatus.js";
import { WorkbenchIcon, type WorkbenchIconName } from "./WorkbenchIcon.js";

const dragType = "application/x-amo-workbench-tab";
const MIN_PANE_HEIGHT = 220;
interface TabDetails { name: string; icon: WorkbenchIconName; status?: SessionStatus | null }
interface DockTreeProps {
  layout: DockLayout;
  dispatch(action: DockAction): void;
  select(paneId: string, id?: string): void;
  close(paneId: string, id: string): void;
  details(tab: WorkbenchTab): TabDetails;
  render(tab: WorkbenchTab, visible: boolean, focused: boolean, paneId: string): ReactNode;
  add(paneId: string): ReactNode;
  /** The panes along the window's top edge (dock.ts topPanes): their strips are the title row and drag the window. */
  titleRow?: { top: Set<string>; left: string; right: string };
  /** The window buttons' width at the top right corner: the pane there leaves it free. */
  cornerWidth?: number;
  /** Before the top left pane's tabs (the sidebar's toggle while the sidebar is hidden). */
  leading?: ReactNode;
}

export function DockTree(props: DockTreeProps) {
  const contents = useRef(new Map<string, HTMLDivElement>());
  const panels = allPanes(props.layout.root).flatMap((pane) => pane.tabs.map((tab) => ({
    pane, tab, visible: pane.activeId === tab.id, focused: pane.id === props.layout.activePaneId && pane.activeId === tab.id,
  })));
  for (const { tab } of panels) {
    if (contents.current.has(tab.id)) continue;
    const layer = document.createElement("div");
    layer.className = "wb-tab-content";
    contents.current.set(tab.id, layer);
  }
  useLayoutEffect(() => {
    const ids = new Set(panels.map(({ tab }) => tab.id));
    for (const id of contents.current.keys()) if (!ids.has(id)) contents.current.delete(id);
  }, [panels]);
  const mount = (id: string, host: HTMLDivElement | null) => {
    const content = contents.current.get(id);
    if (host && content && content.parentElement !== host) host.append(content);
  };
  return <>
    <DockBranch {...props} node={props.layout.root} mount={mount} />
    {panels.map(({ pane, tab, visible, focused }) => createPortal(
      <div className="wb-tab-content" onPointerDownCapture={() => { if (!focused) props.select(pane.id, tab.id); }} onFocusCapture={() => { if (!focused) props.select(pane.id, tab.id); }}>
        {props.render(tab, visible, focused, pane.id)}
      </div>,
      contents.current.get(tab.id)!,
      tab.id,
    ))}
  </>;
}

type BranchProps = DockTreeProps & { mount(id: string, host: HTMLDivElement | null): void };

function DockBranch(props: BranchProps & { node: DockNode }) {
  if (props.node.kind === "pane") return <DockLeaf {...props} pane={props.node} />;
  const { node } = props;
  return (
    <div className="wb-split flex flex-auto min-w-0 min-h-0 data-[direction=vertical]:flex-col" data-direction={node.direction}>
      <div className="wb-split-side flex flex-auto min-w-0 min-h-0 overflow-hidden grow [flex-shrink:1]" style={{ flexBasis: `${node.ratio * 100}%` }}><DockBranch {...props} node={node.first} /></div>
      <SplitHandle node={node} dispatch={props.dispatch} />
      <div className="wb-split-side flex flex-auto min-w-0 min-h-0 overflow-hidden grow [flex-shrink:1]" style={{ flexBasis: `${(1 - node.ratio) * 100}%` }}><DockBranch {...props} node={node.second} /></div>
    </div>
  );
}

function SplitHandle({ node, dispatch }: { node: DockSplit; dispatch: DockTreeProps["dispatch"] }) {
  const drag = useRef<{ start: number; ratio: number } | null>(null);
  const axis = node.direction === "horizontal" ? "x" : "y";
  const coord = (e: PointerEvent) => axis === "x" ? e.clientX : e.clientY;
  const length = (element: HTMLElement) => axis === "x" ? element.getBoundingClientRect().width : element.getBoundingClientRect().height;
  const trackSize = (handle: HTMLElement) => handle.parentElement ? length(handle.parentElement) - length(handle) : 0;
  const along = (child: DockNode): number => (child.kind === "split" && child.direction === node.direction ? along(child.first) + along(child.second) : 1);
  const least = axis === "x" ? MIN_DOCK_PANE_WIDTH : MIN_PANE_HEIGHT;
  const change = (handle: HTMLElement, ratio: number) => {
    const size = trackSize(handle);
    if (size <= 0) return;
    const gap = length(handle);
    // A perpendicular split still needs enough space for its widest or tallest descendant on this axis.
    const minimum = (child: DockNode): number => {
      if (child.kind === "pane") return least;
      const first = minimum(child.first);
      const second = minimum(child.second);
      // Keep the descendant's ratio while resizing its ancestor, even when one of its panes was already at the limit.
      return child.direction === node.direction ? gap + Math.max(first / child.ratio, second / (1 - child.ratio)) : Math.max(first, second);
    };
    const first = minimum(node.first);
    const second = minimum(node.second);
    const next = first + second > size ? first / (first + second) : Math.min(1 - second / size, Math.max(first / size, ratio));
    dispatch({ type: "resize", splitId: node.id, ratio: next });
  };
  return (
    <div className="wb-splitter [flex:0_0_5px] [cursor:col-resize] [touch-action:none] [.wb-split[data-direction='vertical']_>_&]:[cursor:row-resize] [flex-basis:1px] [background:var(--border)] relative z-4 [transition:background-color_150ms_ease] [&::after]:[content:''] [&::after]:absolute [&::after]:[inset:0_-3px] [.wb-split[data-direction='vertical']_>_&::after]:[inset:-3px_0] hover:[background:var(--ring)] focus-visible:[background:var(--ring)]" tabIndex={0} role="separator" aria-label="调整分屏大小" aria-orientation={axis === "x" ? "vertical" : "horizontal"} aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)} aria-valuemax={Math.round((1 - MIN_SPLIT_RATIO) * 100)} aria-valuenow={Math.round(node.ratio * 100)}
      onPointerDown={(e) => {
        if (e.button !== 0 || trackSize(e.currentTarget) <= 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { start: coord(e), ratio: node.ratio };
      }}
      onPointerMove={(e) => {
        const size = trackSize(e.currentTarget);
        if (drag.current && size > 0) change(e.currentTarget, drag.current.ratio + (coord(e) - drag.current.start) / size);
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={(e) => change(e.currentTarget, along(node.first) / (along(node.first) + along(node.second)))}
      onKeyDown={(e) => {
        const arrows = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
        const direction = arrows.indexOf(e.key);
        if (direction < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        change(e.currentTarget, node.ratio + (direction === 0 ? -0.05 : 0.05));
      }}
    />
  );
}

function DockLeaf({ pane, layout, dispatch, select, close, details, add, mount, titleRow, cornerWidth = 0, leading }: BranchProps & { pane: DockPane }) {
  const inTitleRow = !!titleRow?.top.has(pane.id);
  const corner = titleRow?.right === pane.id ? cornerWidth : 0;
  const active = pane.id === layout.activePaneId;
  const canSplit = allPanes(layout.root).length < MAX_DOCK_PANES;
  // A pane is split only while both halves keep room for a conversation and its composer (2026-12-08, the user: 分栏
  // 以后所有界面的适配要做好): 280 × 220 at the least.
  const box = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ width: Infinity, height: Infinity });
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const roomX = size.width >= 2 * MIN_DOCK_PANE_WIDTH;
  const roomY = size.height >= 2 * MIN_PANE_HEIGHT;
  const split = (direction: DockSplit["direction"]) => dispatch({ type: "split", paneId: pane.id, splitId: crypto.randomUUID(), newPaneId: crypto.randomUUID(), direction });
  const drop = (event: DragEvent, beforeId?: string) => {
    if (!event.dataTransfer.types.includes(dragType)) return;
    event.preventDefault();
    event.stopPropagation();
    const [fromPaneId, tabId] = event.dataTransfer.getData(dragType).split("\n");
    if (fromPaneId && tabId) dispatch({ type: "move", fromPaneId, toPaneId: pane.id, tabId, ...(beforeId ? { beforeId } : {}) });
  };
  const allowDrop = (event: DragEvent) => {
    if (event.dataTransfer.types.includes(dragType)) event.preventDefault();
  };
  const [dropAt, setDropAt] = useState<string | null>(null);
  const splitTitle = (room: boolean, what: string, cramped: string) => (!canSplit ? `最多 ${MAX_DOCK_PANES} 个分屏` : room ? what : cramped);
  return (
    <section ref={box} className="wb-pane flex flex-auto min-w-0 min-h-0 flex-col [container:pane_/_inline-size] relative flex min-h-0 min-w-0 flex-1 flex-col" data-active={active || undefined} data-unfocused-split-group={!active && layout.root.kind === "split" ? "" : undefined}
      data-narrow={size.width < 420 || undefined} data-testid="workbench-pane">
      {/* Orca's tab group header (tab-group/TabGroupHeaderStrip, tab-bar/tab-bar-surface, 2026-12-09): one 36px row on the
          pane surface, the tabs as pills in a sideways-scrolling strip, the new-tab ＋ right after them and the pane's
          own actions at the end. Along the window's top edge it is the title bar and drags the window. */}
      <div data-tab-group-strip-id={pane.id} className="wb-pane-chrome tab-group-canvas flex shrink-0 items-stretch border-b border-sidebar-border h-(--app-header-height)"
        data-orca="" data-terminal-focus-release-surface={inTitleRow ? "true" : undefined} onDragOver={allowDrop} onDrop={drop}>
        {titleRow?.left === pane.id && leading}
        <div className="@container/tab-strip group/tab-strip-row flex h-pill min-w-0 flex-1 items-stretch self-center">
         <div className="flex h-full min-w-0 flex-1 items-stretch overflow-hidden">
          {/* Sized to its tabs (w-max), so the ＋ follows the last one as Orca's does (tab-bar/strip/tab-bar-surface). */}
          <div className="group/tab-strip relative flex h-full min-h-0 w-max max-w-full">
          <div role="tablist" aria-label="工作台标签" data-tab-strip-scroller="" onWheel={(event) => { if (event.deltaY && !event.deltaX) event.currentTarget.scrollLeft += event.deltaY; }}
            className="terminal-tab-strip flex h-full min-w-0 max-w-full flex-1 items-center gap-tab-strip-gap overflow-x-auto overflow-y-hidden px-tab-strip-inset scrollbar-none">
            {pane.tabs.map((tab, i) => {
              const { name, icon, status } = details(tab);
              const shown = pane.activeId === tab.id;
              return (
                <div key={tab.id} className="wb-tab flex h-full flex-1 max-w-max min-w-[88px] items-center [&>*]:max-w-[220px]" data-tab-strip-slot={tab.id} data-active-tab-dock={shown ? "" : undefined}
                  data-selected={shown || undefined} draggable
                  onDragOver={(event) => { allowDrop(event); if (event.dataTransfer.types.includes(dragType)) setDropAt(tab.id); }}
                  onDragLeave={() => setDropAt((at) => (at === tab.id ? null : at))}
                  onDrop={(event) => { setDropAt(null); drop(event, tab.id); }}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData(dragType, `${pane.id}\n${tab.id}`);
                  }}>
                  <div role="tab" aria-selected={shown} aria-label={name} tabIndex={shown ? 0 : -1} title={name} onClick={() => select(pane.id, tab.id)}
                    data-view={tab.target.kind === "page" ? tab.target.view.kind : tab.target.kind}
                    onMouseDown={(event) => { if (event.button === 1) { event.preventDefault(); close(pane.id, tab.id); } }}
                    className={cn("w-full group relative flex items-center h-pill px-2 text-xs cursor-pointer select-none [-webkit-app-region:no-drag] rounded-md border border-transparent",
                      "focus:outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                      shown
                        ? "bg-pill-active-bg text-tab-active-foreground [[data-unfocused-split-group]_&]:bg-pill-active-bg-unfocused-group [[data-unfocused-split-group]_&]:text-pill-active-fg-unfocused-group"
                        : "bg-pill-bg text-tab-inactive-foreground hover:bg-pill-hover-bg hover:text-tab-active-foreground",
                      dropAt === tab.id && "before:absolute before:inset-y-1 before:-left-[3px] before:w-0.5 before:rounded-full before:bg-primary")}
                    onKeyDown={(event) => {
                      // Alt+← / Alt+→ are 后退 / 前进 (App), not a step along the strip.
                      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                      const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, Home: -i, End: pane.tabs.length - i - 1 };
                      const step = steps[event.key];
                      if (step === undefined) return;
                      event.preventDefault();
                      const next = (i + step + pane.tabs.length) % pane.tabs.length;
                      const target = pane.tabs[next]!;
                      select(pane.id, target.id);
                      event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
                    }}>
                    <span className="mr-1 inline-flex shrink-0 items-center gap-1">
                      {status !== undefined ? <WorkbenchStatus status={status} /> : <WorkbenchIcon name={icon} size={14} />}
                    </span>
                    <span className="tab-label min-w-0 flex-1 truncate mr-1">{name}</span>
                    <button type="button" aria-label={`关闭标签 ${name}`} title={`关闭 ${name}（Ctrl W）`}
                      onClick={(event) => { event.stopPropagation(); close(pane.id, tab.id); }}
                      className={cn("relative z-10 flex items-center justify-center w-4 h-4 rounded-sm shrink-0",
                        shown
                          ? "text-muted-foreground hover:text-foreground hover:bg-muted"
                          : "pointer-events-none opacity-0 text-muted-foreground group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100")}>
                      <X className="size-3" strokeWidth={2} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          </div>
          {add(pane.id)}
         </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-0.5 pr-1.5 pl-1 [-webkit-app-region:no-drag]">
          <PaneAction label="左右分屏" title={splitTitle(roomX, "左右分屏", "这个分屏太窄，再分就放不下对话了")} disabled={!canSplit || !roomX} onClick={() => split("horizontal")}><Columns2 className="size-3.5" /></PaneAction>
          <PaneAction label="上下分屏" title={splitTitle(roomY, "上下分屏", "这个分屏太矮，再分就放不下对话了")} disabled={!canSplit || !roomY} onClick={() => split("vertical")}><Rows2 className="size-3.5" /></PaneAction>
          {!pane.tabs.length && layout.root.kind === "split" && <PaneAction label="关闭空分屏" title="关闭空分屏" onClick={() => dispatch({ type: "remove-pane", paneId: pane.id })}><X className="size-3.5" /></PaneAction>}
        </div>
        {corner > 0 && <div className="window-controls-titlebar-spacer" style={{ width: corner }} />}
      </div>
      <div className="wb-pane-body flex flex-auto min-w-0 min-h-0 overflow-hidden relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background" onPointerDownCapture={() => { if (!active) select(pane.id); }} onFocusCapture={() => { if (!active) select(pane.id); }}>
        {pane.tabs.map((tab) => {
          const visible = pane.activeId === tab.id;
          // The Desk iframe keeps layout and document scroll while another tab is active.
          const kept = !visible && tab.target.kind === "page" && tab.target.view.kind === "desk";
          return <div key={tab.id} className={cn("wb-tab-panel flex flex-auto min-w-0 min-h-0 flex-col [&[hidden]]:hidden! [&:not(amo-x)]:[&_.task-head-inspector]:block [&_.task-head-inspector]:[padding:2px_2px_12px] [&_.task-head-inspector]:mb-1 [&_.task-head-inspector]:[border-bottom:1px_solid_var(--border)] [&_.task-head-inspector]:[background:none] [&_.task-session-meta_.meta-label]:[color:var(--muted-foreground)]", kept && "pointer-events-none invisible absolute inset-0")} role="tabpanel" aria-label={details(tab).name} hidden={!visible && !kept} inert={!visible} aria-hidden={!visible || undefined} ref={(element) => mount(tab.id, element)} />;
        })}
        {pane.tabs.length === 0 && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground" data-orca="">
            <LayoutGrid className="size-6 opacity-60" strokeWidth={1.5} aria-hidden="true" />
            <p className="max-w-[260px] text-[13px] leading-5">从左侧打开会话，或在这个分屏新建标签。</p>
          </div>
        )}
      </div>
    </section>
  );
}

/** Orca's pane-header icon buttons: the size of a pill, muted until hovered. */
function PaneAction({ label, title, disabled, onClick, children }: { label: string; title: string; disabled?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label} disabled={disabled} onClick={onClick}
          className="flex h-pill w-pill shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground disabled:pointer-events-none disabled:opacity-40 [-webkit-app-region:no-drag]">
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>{title}</TooltipContent>
    </Tooltip>
  );
}
