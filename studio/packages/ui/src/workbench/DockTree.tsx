import { useLayoutEffect, useRef, type DragEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { allPanes, MAX_DOCK_PANES, type DockAction, type DockLayout, type DockNode, type DockPane, type DockSplit, type WorkbenchTab } from "./dock.js";
import { WorkbenchIcon, type WorkbenchIconName } from "./WorkbenchIcon.js";

const dragType = "application/x-amo-workbench-tab";
interface TabDetails { name: string; icon: WorkbenchIconName }
interface DockTreeProps {
  layout: DockLayout;
  dispatch(action: DockAction): void;
  select(paneId: string, id?: string): void;
  close(paneId: string, id: string): void;
  details(tab: WorkbenchTab): TabDetails;
  render(tab: WorkbenchTab, visible: boolean, focused: boolean, paneId: string): ReactNode;
  add(paneId: string): ReactNode;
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
  const drag = useRef<{ start: number; ratio: number; size: number } | null>(null);
  const axis = node.direction === "horizontal" ? "x" : "y";
  const coord = (e: PointerEvent) => axis === "x" ? e.clientX : e.clientY;
  const change = (ratio: number) => dispatch({ type: "resize", splitId: node.id, ratio });
  return (
    <div className="wb-splitter" tabIndex={0} role="separator" aria-label="调整分屏大小" aria-orientation={axis === "x" ? "vertical" : "horizontal"} aria-valuemin={20} aria-valuemax={80} aria-valuenow={Math.round(node.ratio * 100)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const rect = e.currentTarget.parentElement?.getBoundingClientRect();
        const size = axis === "x" ? rect?.width : rect?.height;
        if (!size) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { start: coord(e), ratio: node.ratio, size };
      }}
      onPointerMove={(e) => {
        if (drag.current) change(drag.current.ratio + (coord(e) - drag.current.start) / drag.current.size);
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={() => change(0.5)}
      onKeyDown={(e) => {
        const arrows = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
        const direction = arrows.indexOf(e.key);
        if (direction < 0) return;
        e.preventDefault();
        change(node.ratio + (direction === 0 ? -0.05 : 0.05));
      }}
    />
  );
}

function DockLeaf({ pane, layout, dispatch, select, close, details, add, mount }: BranchProps & { pane: DockPane }) {
  const active = pane.id === layout.activePaneId;
  const canSplit = allPanes(layout.root).length < MAX_DOCK_PANES;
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
    <section className="wb-pane" data-active={active || undefined} data-testid="workbench-pane">
      <div className="wb-pane-chrome" onDragOver={allowDrop} onDrop={drop}>
        <div role="tablist" aria-label="工作台标签" className="wb-tab-strip">
          {pane.tabs.map((tab, i) => {
            const { name, icon } = details(tab);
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
                  <WorkbenchIcon name={icon} /><span>{name}</span>
                </button>
                <button type="button" className="wb-icon-button wb-tab-close" aria-label={`关闭标签 ${name}`} title={`关闭 ${name}`} onClick={() => close(pane.id, tab.id)}><WorkbenchIcon name="close" /></button>
              </div>
            );
          })}
        </div>
        {add(pane.id)}
        <div className="wb-pane-controls">
          <button type="button" className="wb-icon-button" disabled={!canSplit} aria-label="左右分屏" title="左右分屏" onClick={() => split("horizontal")}><WorkbenchIcon name="splitX" /></button>
          <button type="button" className="wb-icon-button" disabled={!canSplit} aria-label="上下分屏" title="上下分屏" onClick={() => split("vertical")}><WorkbenchIcon name="splitY" /></button>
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
