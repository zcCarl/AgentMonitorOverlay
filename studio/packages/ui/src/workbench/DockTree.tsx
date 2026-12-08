import type { SessionStatus } from "@amo-studio/protocol";
import { useLayoutEffect, useRef, useState, type DragEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { allPanes, MAX_DOCK_PANES, MIN_SPLIT_RATIO, type DockAction, type DockLayout, type DockNode, type DockPane, type DockSplit, type WorkbenchTab } from "./dock.js";
import { WorkbenchStatus } from "./WorkbenchStatus.js";
import { WorkbenchIcon, type WorkbenchIconName } from "./WorkbenchIcon.js";

const dragType = "application/x-amo-workbench-tab";
const MIN_PANE_WIDTH = 280;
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
    <div className="wb-split" data-direction={node.direction}>
      <div className="wb-split-side" style={{ flexBasis: `${node.ratio * 100}%` }}><DockBranch {...props} node={node.first} /></div>
      <SplitHandle node={node} dispatch={props.dispatch} />
      <div className="wb-split-side" style={{ flexBasis: `${(1 - node.ratio) * 100}%` }}><DockBranch {...props} node={node.second} /></div>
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
  const least = axis === "x" ? MIN_PANE_WIDTH : MIN_PANE_HEIGHT;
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
    <div className="wb-splitter" tabIndex={0} role="separator" aria-label="调整分屏大小" aria-orientation={axis === "x" ? "vertical" : "horizontal"} aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)} aria-valuemax={Math.round((1 - MIN_SPLIT_RATIO) * 100)} aria-valuenow={Math.round(node.ratio * 100)}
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
        if (direction < 0) return;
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
  const roomX = size.width >= 2 * MIN_PANE_WIDTH;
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
  return (
    <section ref={box} className="wb-pane" data-active={active || undefined} data-narrow={size.width < 420 || undefined} data-testid="workbench-pane">
      <div className={inTitleRow ? "wb-pane-chrome wb-title-row" : "wb-pane-chrome"} onDragOver={allowDrop} onDrop={drop} {...(corner ? { style: { paddingRight: corner + 6 } } : {})}>
        {titleRow?.left === pane.id && leading}
        <div role="tablist" aria-label="工作台标签" className="wb-tab-strip">
          {pane.tabs.map((tab, i) => {
            const { name, icon, status } = details(tab);
            const shown = pane.activeId === tab.id;
            return (
              <div className="wb-tab" key={tab.id} data-selected={shown || undefined} draggable
                onDragOver={allowDrop} onDrop={(e) => drop(e, tab.id)}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData(dragType, `${pane.id}\n${tab.id}`);
                }}>
                <button type="button" className="wb-tab-main" role="tab" aria-selected={shown} tabIndex={shown ? 0 : -1} title={name} onClick={() => select(pane.id, tab.id)}
                  onKeyDown={(event) => {
                    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, Home: -i, End: pane.tabs.length - i - 1 };
                    const step = steps[event.key];
                    if (step === undefined) return;
                    event.preventDefault();
                    const next = (i + step + pane.tabs.length) % pane.tabs.length;
                    const target = pane.tabs[next]!;
                    select(pane.id, target.id);
                    event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
                  }}>
                  {status !== undefined ? <WorkbenchStatus status={status} /> : <WorkbenchIcon name={icon} size={14} />}<span>{name}</span>
                </button>
                <button type="button" className="wb-icon-button wb-tab-close" aria-label={`关闭标签 ${name}`} title={`关闭 ${name}`} onClick={() => close(pane.id, tab.id)}><WorkbenchIcon name="close" size={12} /></button>
              </div>
            );
          })}
        </div>
        {add(pane.id)}
        <div className="wb-pane-controls">
          <button type="button" className="wb-icon-button" disabled={!canSplit || !roomX} aria-label="左右分屏" title={!canSplit ? `最多 ${MAX_DOCK_PANES} 个分屏` : roomX ? "左右分屏" : "这个分屏太窄，再分就放不下对话了"} onClick={() => split("horizontal")}><WorkbenchIcon name="splitX" /></button>
          <button type="button" className="wb-icon-button" disabled={!canSplit || !roomY} aria-label="上下分屏" title={!canSplit ? `最多 ${MAX_DOCK_PANES} 个分屏` : roomY ? "上下分屏" : "这个分屏太矮，再分就放不下对话了"} onClick={() => split("vertical")}><WorkbenchIcon name="splitY" /></button>
          {!pane.tabs.length && layout.root.kind === "split" && <button type="button" className="wb-icon-button" aria-label="关闭空分屏" title="关闭空分屏" onClick={() => dispatch({ type: "remove-pane", paneId: pane.id })}><WorkbenchIcon name="close" /></button>}
        </div>
      </div>
      <div className="wb-pane-body" onPointerDownCapture={() => { if (!active) select(pane.id); }} onFocusCapture={() => { if (!active) select(pane.id); }}>
        {pane.tabs.map((tab) => {
          const visible = pane.activeId === tab.id;
          return <div key={tab.id} className="wb-tab-panel" role="tabpanel" aria-label={details(tab).name} hidden={!visible} ref={(element) => mount(tab.id, element)} />;
        })}
        {pane.tabs.length === 0 && <div className="wb-empty-pane"><WorkbenchIcon name="overview" /><p>从左侧打开会话，或在这个分屏新建标签。</p></div>}
      </div>
    </section>
  );
}
