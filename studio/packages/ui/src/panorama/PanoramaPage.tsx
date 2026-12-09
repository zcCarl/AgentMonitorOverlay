import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ITEM_LABEL, needsYou, toPanorama, type ItemStatus, type PanoramaData, type PanoramaDoc, type PanoramaInput, type PanoramaItem } from "./datalayer.js";
import { DEFAULT_THEME, type PanoramaTheme } from "./themes.js";
import type { EngineProbe, PanoramaEngine } from "./engine.js";
import { readStored } from "../lib/stored.js";

// 全景 (设置 → 测试功能, 2026-11-01): a topic's tasks as lanes on a tilted map (the userlayer), drawn only from the
// datalayer (datalayer.ts), never from Studio's state directly. The map itself (engine.ts, deck.gl) is loaded on first
// use; when WebGL cannot start the page shows the same data as a plain list instead of a blank area.
//
// The same page runs outside Studio as the preview (preview.tsx, studio/plans/later/userlayer/panorama-preview.html) on a
// snapshot of real data: everything it shows comes in through its props, handed straight to the datalayer (the only
// part that knows AMO's types), and what it asks of AMO goes out through onOpenTask.

const SYM: Record<ItemStatus, string> = { needs_you: "!", working: "◐", waiting: "○", settled: "✓", parked: "–" };
/** The popup is this wide; the map keeps that much clear on the right when it frames something. */
const WIN_W = 380;

declare global {
  interface Window {
    /** For the e2e test: where nodes are on screen and whether the camera is still moving (it clicks with the mouse). */
    __panorama?: EngineProbe;
  }
}

/** WebGL2 is what deck.gl 9 needs; asked once on a throwaway canvas, which is let go at once. */
function webglAvailable(): boolean {
  // For checking the list without breaking WebGL (e2e): localStorage amo.panorama.noWebgl = "1".
  if (readStored("amo.panorama.noWebgl") === "1") return false;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function timeText(iso: string): string {
  const d = new Date(iso);
  const hm = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  return d.toDateString() === new Date().toDateString() ? `今天 ${hm}` : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${hm}`;
}

export function PanoramaPage({
  topic,
  tasks,
  sessions,
  profiles,
  checklist,
  dependencies,
  topics,
  workspaces,
  docs,
  reviews,
  extra,
  loose,
  now,
  theme = DEFAULT_THEME,
  looks,
  onLook,
  onOpenTask,
}: Omit<PanoramaInput, "now"> & Required<Pick<PanoramaInput, "profiles" | "checklist" | "dependencies">> & {
  /** Its looks (the preview tries variants of them); Studio's default when left out. */
  theme?: PanoramaTheme;
  /** The time the data is from (the preview's snapshot); now when left out. */
  now?: string;
  /** Studio (11-04): the looks to switch between in the corner, the current one being `theme`'s. */
  looks?: readonly { id: string; label: string }[];
  onLook?(id: string): void;
  /** What AMO does for 全景: open a task (on a session). */
  onOpenTask(taskId: string, sessionId?: string): void;
}) {
  const data = useMemo(
    () => toPanorama({ topic, tasks, sessions, profiles, checklist, dependencies, topics, workspaces, docs, reviews, extra, loose, now: now ?? new Date().toISOString() }),
    [topic, tasks, sessions, profiles, checklist, dependencies, topics, workspaces, docs, reviews, extra, loose, now],
  );
  const dataRef = useRef<PanoramaData>(data);
  dataRef.current = data;
  const need = useMemo(() => needsYou(data), [data]);
  const [mode, setMode] = useState<"loading" | "map" | "list">(() => (webglAvailable() ? "loading" : "list"));
  const [sel, setSel] = useState<string | null>(null);
  // Runs of rounds opened by a click (look `fold`): the page's, not the data's.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const mapRef = useRef<HTMLDivElement>(null);
  const readoutRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<PanoramaEngine | null>(null);

  // The map: made once per page (the view gives each topic its own page), torn down when the page goes.
  useEffect(() => {
    if (mode === "list") return;
    let gone = false;
    let ready = false;
    let engine: PanoramaEngine | null = null;
    const fail = () => {
      clearTimeout(slow);
      engine?.destroy();
      engineRef.current = null;
      if (!gone) setMode("list");
    };
    // A map that has not drawn after 15 s (the graphics device never came up) gives way to the list.
    const slow = window.setTimeout(() => !ready && fail(), 15_000);
    import("./engine.js")
      .then(({ PanoramaEngine }) => {
        if (gone || !mapRef.current) return;
        engine = new PanoramaEngine(mapRef.current, theme, dataRef.current, {
          onPick: (id) => setSel(id),
          onFold: (key) =>
            setOpen((cur) => {
              const next = new Set(cur);
              if (!next.delete(key)) next.add(key);
              return next;
            }),
          onReady: () => {
            ready = true;
            clearTimeout(slow);
            if (!gone) setMode("map");
          },
          onError: fail,
          // Straight into the element: the readout changes with every camera step, not worth a React render.
          onView: (line) => {
            if (readoutRef.current) readoutRef.current.textContent = line;
          },
        });
        engine.setInset(WIN_W + 18);
        engineRef.current = engine;
        window.__panorama = engine.probe();
      })
      .catch(fail);
    return () => {
      gone = true;
      clearTimeout(slow);
      engine?.destroy();
      engineRef.current = null;
      delete window.__panorama;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per page; data goes in through setData below
  }, [mode === "list"]);

  useEffect(() => engineRef.current?.setData(data), [data]);
  useEffect(() => engineRef.current?.setOpen(open), [open]);

  // A selection that no longer exists (the session was archived away, the task left the topic) closes its popup. 0.3:
  // a document on a topic's shelf is selected the same way.
  const item = sel ? data.items.find((i) => i.id === sel) : undefined;
  const doc = sel && !item ? data.docs.find((d) => d.id === sel) : undefined;
  useEffect(() => {
    if (sel && !item && !doc) setSel(null);
  }, [sel, item, doc]);

  // The selection drives the map: its ring and bright sign, and the camera flies to it.
  useEffect(() => engineRef.current?.select(sel, !!sel), [sel]);

  const nextNeed = () => {
    if (!need.length) return;
    const cur = need.findIndex((n) => n.id === sel);
    setSel(need[(cur + 1) % need.length]!.id);
  };

  useEffect(() => {
    if (!sel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable]")) return;
      setSel(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sel]);

  const lane = item?.lane ? data.lanes.find((l) => l.id === item.lane) : undefined;
  const curNeed = need.findIndex((n) => n.id === sel);
  const nSessions = data.items.filter((i) => i.type === "session").length;
  const topicOf = (id: string) => data.topics.find((t) => t.id === id);
  // Where an item stands, for its popup: its task, or its topic's spine or board.
  const where = (it: PanoramaItem) => {
    const l = it.lane ? data.lanes.find((x) => x.id === it.lane) : undefined;
    if (l) return l.title;
    return `${topicOf(it.topic)?.title ?? ""} · ${it.type === "session" ? "主控（专题自己的会话）" : "公告板"}`;
  };
  const nextOrNull = (id: string) => (need.length > 1 || (need.length === 1 && need[0]!.id !== id) ? nextNeed : null);

  return (
    <div className="panorama" data-theme={theme.id} data-mode={mode} style={theme.css as CSSProperties} data-testid="panorama">
      {mode === "list" ? (
        <PanoramaList data={data} onOpenTask={onOpenTask} />
      ) : (
        <>
          <div className="pn-bg" />
          <div className="pn-map" ref={mapRef} data-testid="panorama-map" />
          <div className="pn-fx" />
          <div className="pn-fx2" />
          <div className="pn-hud absolute z-5 box-border pn-title [background:var(--pn-panel)] [border:1px_solid_var(--pn-ln)] [border-radius:3px] [backdrop-filter:blur(18px)_saturate(1.25)] [-webkit-backdrop-filter:blur(18px)_saturate(1.25)] [box-shadow:0_18px_50px_rgba(0,0,0,.22),inset_0_1px_0_rgba(255,255,255,.07)] left-4 top-3.5 flex flex-col [padding:10px_14px] max-w-80 pointer-events-none">
            <span className="pn-k text-[9.5px] [letter-spacing:.42em] [color:var(--pn-tx3)]">{data.topics.length > 1 ? `全景 · ${data.topics.length} 个专题` : "全景 · 专题"}</span>
            <span className="pn-ttl [font-weight:200] text-[22px] [letter-spacing:.16em] [color:#fff] [line-height:1.3] whitespace-nowrap overflow-hidden text-ellipsis" title={data.topics.map((t) => t.title).join("\n")}>
              {data.topics.length > 1 ? "全部专题" : (data.topics[0]?.title ?? data.context.title)}
            </span>
            <span className="pn-row text-[11.5px] [color:var(--pn-tx2)]">
              {data.lanes.length} 个任务 · {nSessions} 个会话
              {data.projects.length > data.topics.length ? ` · ${data.projects.length} 个项目` : ""}
            </span>
          </div>
          <div className="pn-hud absolute z-5 box-border pn-readout left-4 bottom-3.5 text-[10.5px] [letter-spacing:.22em] [color:var(--pn-tx3)] whitespace-pre pointer-events-none tabular-nums [&:empty]:hidden" ref={readoutRef} aria-hidden="true" />
          <div className="pn-hud absolute z-5 box-border pn-tr right-4 top-3.5">
            <button type="button" className={`pn-need [border-radius:3px] [backdrop-filter:blur(18px)_saturate(1.25)] [-webkit-backdrop-filter:blur(18px)_saturate(1.25)] [box-shadow:0_18px_50px_rgba(0,0,0,.22),inset_0_1px_0_rgba(255,255,255,.07)] relative flex flex-col items-end gap-0.25 text-right [padding:9px_16px_8px] [background:var(--pn-need-bg)] [border-width:1px] [border-style:solid] [border-color:var(--pn-need-soft)] [color:var(--pn-need)] [&::after]:[content:''] [&::after]:absolute [&::after]:-left-0.25 [&::after]:-top-0.25 [&::after]:w-3.5 [&::after]:h-0.25 [&::after]:[background:var(--pn-need)] [&_.big]:[font-weight:300] [&_.big]:text-[19px] [&_.big]:[letter-spacing:.16em] [&_.big]:whitespace-nowrap [&_.sub]:text-[11px] [&_.sub]:[letter-spacing:.06em] [&_.sub]:[color:var(--pn-need-tx)] [&_.sub]:max-w-60 [&_.sub]:whitespace-nowrap [&_.sub]:overflow-hidden [&_.sub]:text-ellipsis [&.none]:[border-color:var(--pn-ln2)] [&.none]:[color:var(--pn-tx)] [&.none]:[background:var(--pn-panel)] [&.none]:cursor-default [&.none::after]:[background:var(--pn-ln2)] [&.none_.sub]:[color:var(--pn-tx3)] [&:not(.none):hover]:[border-color:var(--pn-need)]${need.length ? "" : " none"}`} onClick={nextNeed} data-testid="panorama-need">
              <span className="big">{need.length ? `! ${need.length} 件等你` : "✓ 没有等你的事"}</span>
              <span className="sub">{need.length ? (curNeed >= 0 ? `第 ${curNeed + 1}/${need.length} 件 · 再点下一件` : `先看：${need[0]!.short}`) : "会话都不在等你"}</span>
            </button>
          </div>
          <div className="pn-hud absolute z-5 box-border pn-br [&_button]:[background:var(--pn-panel)] [&_button]:[border:1px_solid_var(--pn-ln)] [&_button]:[backdrop-filter:blur(18px)_saturate(1.25)] [&_button]:[-webkit-backdrop-filter:blur(18px)_saturate(1.25)] [&_button]:[box-shadow:0_18px_50px_rgba(0,0,0,.22),inset_0_1px_0_rgba(255,255,255,.07)] right-4 bottom-3.5 flex gap-1.5 [&_button]:min-w-7.5 [&_button]:h-7 [&_button]:[padding:0_10px] [&_button]:text-[12.5px] [&_button]:[color:var(--pn-tx2)] [&_button]:[letter-spacing:.12em] [&_button]:[border-radius:2px] [&_button:hover]:[border-color:var(--pn-ln2)] [&_button:hover]:[color:#fff]">
            {looks && onLook && looks.length > 1 && (
              <span className="pn-looks flex mr-2 [&_button]:[border-radius:0] [&_button_+_button]:[border-left:none] [&_button:first-child]:[border-radius:2px_0_0_2px] [&_button:last-child]:[border-radius:0_2px_2px_0] [&_button[aria-pressed='true']]:[color:#fff] [&_button[aria-pressed='true']]:[border-color:var(--pn-ln2)] [&_button[aria-pressed='true']]:[background:rgba(175,200,220,.16)]" role="group" aria-label="样式">
                {looks.map((l) => (
                  <button key={l.id} type="button" aria-pressed={l.id === theme.id} onClick={() => onLook(l.id)} title={`换成${l.label}样式（记在本机）`}>
                    {l.label}
                  </button>
                ))}
              </span>
            )}
            <button type="button" onClick={() => engineRef.current?.zoomBy(1)} title="放大" aria-label="放大">
              +
            </button>
            <button type="button" onClick={() => engineRef.current?.zoomBy(-1)} title="缩小" aria-label="缩小">
              −
            </button>
            <button type="button" onClick={() => engineRef.current?.flyHome()} title={data.topics.length > 1 ? "看全部（双击空白处也行）" : "看整个专题（双击空白处也行）"}>
              重置视角
            </button>
          </div>
          {mode === "loading" && <div className="pn-loading absolute [left:50%] [top:50%] [transform:translate(-50%,-50%)] z-4 [color:var(--pn-tx3)] [letter-spacing:.3em] text-[12px] pointer-events-none">正在画全景…</div>}
          {!data.lanes.length && <div className="pn-loading absolute [left:50%] [top:50%] [transform:translate(-50%,-50%)] z-4 [color:var(--pn-tx3)] [letter-spacing:.3em] text-[12px] pointer-events-none">{data.topics.length > 1 ? "这些专题还没有任务。" : "这个专题还没有任务。"}</div>}
          {item && item.type === "session" && (lane || !item.lane) && (
            <PanoramaWindow
              item={item}
              from={item.forkFrom ? data.items.find((i) => i.id === item.forkFrom) : undefined}
              laneTitle={where(item)}
              next={nextOrNull(item.id)}
              onOpenTask={item.ref.taskId ? () => onOpenTask(item.ref.taskId, item.ref.sessionId) : null}
              onClose={() => setSel(null)}
            />
          )}
          {item && item.type !== "session" && (
            <PointWindow
              item={item}
              of={item.of ? data.items.find((i) => i.id === item.of) : undefined}
              where={where(item)}
              next={nextOrNull(item.id)}
              onOpenTask={item.ref.taskId ? () => onOpenTask(item.ref.taskId, item.ref.sessionId || undefined) : null}
              onClose={() => setSel(null)}
            />
          )}
          {doc && <DocWindow doc={doc} topic={topicOf(doc.topic)?.title ?? ""} projects={data.projects.filter((x) => x.topic === doc.topic).map((x) => x.title)} onClose={() => setSel(null)} />}
        </>
      )}
    </div>
  );
}

/** The popup of a node: the least to know what it is, and the way to its task. */
function PanoramaWindow({ item, from, laneTitle, next, onOpenTask, onClose }: { item: PanoramaItem; from: PanoramaItem | undefined; laneTitle: string; next: (() => void) | null; onOpenTask: (() => void) | null; onClose(): void }) {
  // A branch says which round it came from (0: from another branch).
  const forkRound = item.forkFrom ? (from?.round ?? 0) : undefined;
  const need = item.status === "needs_you";
  return (
    <div className={`pn-win [border:1px_solid_var(--pn-ln)] [border-radius:3px] [box-shadow:0_18px_50px_rgba(0,0,0,.22),inset_0_1px_0_rgba(255,255,255,.07)] absolute right-4 top-24 z-7 [max-height:calc(100%_-_150px)] overflow-auto box-border [background:var(--pn-win)] [backdrop-filter:blur(26px)_saturate(1.3)] [-webkit-backdrop-filter:blur(26px)_saturate(1.3)] text-[13.5px] [line-height:1.7] [scrollbar-width:thin] [animation:pnUnroll_.5s_cubic-bezier(.22,.8,.2,1)_both] [&.need]:[border-color:rgba(255,198,135,.42)]${need ? " need" : ""}`} role="dialog" aria-label={`#${item.num} ${item.title}`} data-testid="panorama-window" style={{ width: WIN_W }}>
      <div className="pn-bar sticky top-0 flex items-center gap-2.5 [padding:8px_10px_7px_14px] text-[12px] [letter-spacing:.1em] [color:var(--pn-tx2)] [background:var(--pn-bar)] [border-bottom:1px_solid_var(--pn-ln)]">
        <span>#{item.num} · {item.round !== null ? `第 ${item.round} 轮` : item.ref.how === "fork" ? "分支会话" : "分支"}</span>
        <span className="pn-st [padding:0_8px] [border:1px_solid_currentColor] text-[11.5px] whitespace-nowrap [color:var(--pn-set)] [letter-spacing:.04em] [.pn-win.need_&]:[color:var(--pn-need)]">
          {SYM[item.status]} {item.ref.statusLabel}
        </span>
        <button type="button" className="pn-x [all:unset] ml-auto cursor-pointer text-[12px] [padding:2px_6px] whitespace-nowrap [color:var(--pn-tx3)] hover:[color:#fff]" onClick={onClose} title="Esc">
          ✕ 关闭
        </button>
      </div>
      <div className="pn-in [padding:12px_16px_16px] [&_h2]:[margin:0_0_8px] [&_h2]:[font-weight:300] [&_h2]:text-[19px] [&_h2]:[line-height:1.45] [&_h2]:[letter-spacing:.03em] [&_h2]:[color:#fff] [&_h2]:wrap-anywhere">
        <h2>{item.title}</h2>
        <div className="pn-meta grid [grid-template-columns:44px_1fr] [gap:2px_10px] text-[12.5px] [color:var(--pn-tx2)] [&_span:nth-child(odd)]:[color:var(--pn-tx3)] [&_span]:wrap-anywhere">
          <span>{item.lane ? "任务" : "专题"}</span>
          <span>{laneTitle}</span>
          {forkRound !== undefined && (
            <>
              <span>来自</span>
              <span>{forkRound ? `第 ${forkRound} 轮${item.ref.how === "fork" ? "分出的分支会话" : "开的会话"}` : "另一条分支"}</span>
            </>
          )}
          <span>状态</span>
          <span>{item.summary}</span>
          {item.ref.model && (
            <>
              <span>模型</span>
              <span>{item.ref.model}</span>
            </>
          )}
          <span>开始</span>
          <span>{timeText(item.at)}</span>
        </div>
        <div className="pn-acts flex gap-2 flex-wrap mt-3.5">
          {onOpenTask && (
            <button type="button" className="pn-btn [padding:4px_14px] text-[12.5px] bg-transparent [border:1px_solid_var(--pn-ln2)] [border-radius:2px] [color:var(--pn-tx)] [letter-spacing:.08em] hover:[border-color:#fff] hover:[color:#fff] [&.primary]:[background:rgba(236,246,252,.92)] [&.primary]:[color:#0f161c] [&.primary]:[border-color:transparent] [&.primary:hover]:[background:#fff] [&.primary:hover]:[color:#0f161c] [&.nx]:ml-auto [&:not(amo-x)]:[&.nx]:[border-color:rgba(255,198,135,.5)] [&:not(amo-x)]:[&.nx]:[color:#ffd8ad] primary" onClick={onOpenTask} data-testid="panorama-open-task">
              打开任务
            </button>
          )}
          {next && (
            <button type="button" className="pn-btn [padding:4px_14px] text-[12.5px] bg-transparent [border:1px_solid_var(--pn-ln2)] [border-radius:2px] [color:var(--pn-tx)] [letter-spacing:.08em] hover:[border-color:#fff] hover:[color:#fff] [&.primary]:[background:rgba(236,246,252,.92)] [&.primary]:[color:#0f161c] [&.primary]:[border-color:transparent] [&.primary:hover]:[background:#fff] [&.primary:hover]:[color:#0f161c] [&.nx]:ml-auto [&:not(amo-x)]:[&.nx]:[border-color:rgba(255,198,135,.5)] [&:not(amo-x)]:[&.nx]:[color:#ffd8ad] nx" onClick={next}>
              下一件等你的 →
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** 0.3: the popup of a point (决定、问题、发现、便签): what it says, where it came from, and the way to its session. */
function PointWindow({ item, of, where, next, onOpenTask, onClose }: { item: PanoramaItem; of: PanoramaItem | undefined; where: string; next: (() => void) | null; onOpenTask: (() => void) | null; onClose(): void }) {
  const need = item.status === "needs_you";
  return (
    <div className={`pn-win [border:1px_solid_var(--pn-ln)] [border-radius:3px] [box-shadow:0_18px_50px_rgba(0,0,0,.22),inset_0_1px_0_rgba(255,255,255,.07)] absolute right-4 top-24 z-7 [max-height:calc(100%_-_150px)] overflow-auto box-border [background:var(--pn-win)] [backdrop-filter:blur(26px)_saturate(1.3)] [-webkit-backdrop-filter:blur(26px)_saturate(1.3)] text-[13.5px] [line-height:1.7] [scrollbar-width:thin] [animation:pnUnroll_.5s_cubic-bezier(.22,.8,.2,1)_both] [&.need]:[border-color:rgba(255,198,135,.42)]${need ? " need" : ""}`} role="dialog" aria-label={`${ITEM_LABEL[item.type]} ${item.title}`} data-testid="panorama-point" style={{ width: WIN_W }}>
      <div className="pn-bar sticky top-0 flex items-center gap-2.5 [padding:8px_10px_7px_14px] text-[12px] [letter-spacing:.1em] [color:var(--pn-tx2)] [background:var(--pn-bar)] [border-bottom:1px_solid_var(--pn-ln)]">
        <span>{ITEM_LABEL[item.type]}</span>
        <span className="pn-st [padding:0_8px] [border:1px_solid_currentColor] text-[11.5px] whitespace-nowrap [color:var(--pn-set)] [letter-spacing:.04em] [.pn-win.need_&]:[color:var(--pn-need)]">
          {SYM[item.status]} {need ? "等你" : item.summary}
        </span>
        <button type="button" className="pn-x [all:unset] ml-auto cursor-pointer text-[12px] [padding:2px_6px] whitespace-nowrap [color:var(--pn-tx3)] hover:[color:#fff]" onClick={onClose} title="Esc">
          ✕ 关闭
        </button>
      </div>
      <div className="pn-in [padding:12px_16px_16px] [&_h2]:[margin:0_0_8px] [&_h2]:[font-weight:300] [&_h2]:text-[19px] [&_h2]:[line-height:1.45] [&_h2]:[letter-spacing:.03em] [&_h2]:[color:#fff] [&_h2]:wrap-anywhere">
        <h2>{item.title}</h2>
        {item.body && <p className="pn-body [margin:0_0_10px] text-[13px] [line-height:1.6] [color:var(--pn-tx)] whitespace-pre-wrap">{item.body}</p>}
        <div className="pn-meta grid [grid-template-columns:44px_1fr] [gap:2px_10px] text-[12.5px] [color:var(--pn-tx2)] [&_span:nth-child(odd)]:[color:var(--pn-tx3)] [&_span]:wrap-anywhere">
          <span>在</span>
          <span>{where}</span>
          {of && (
            <>
              <span>来自</span>
              <span>{of.round !== null ? `第 ${of.round} 轮 · ${of.title}` : of.title}</span>
            </>
          )}
          <span>时间</span>
          <span>{timeText(item.at)}</span>
        </div>
        <div className="pn-acts flex gap-2 flex-wrap mt-3.5">
          {onOpenTask && (
            <button type="button" className="pn-btn [padding:4px_14px] text-[12.5px] bg-transparent [border:1px_solid_var(--pn-ln2)] [border-radius:2px] [color:var(--pn-tx)] [letter-spacing:.08em] hover:[border-color:#fff] hover:[color:#fff] [&.primary]:[background:rgba(236,246,252,.92)] [&.primary]:[color:#0f161c] [&.primary]:[border-color:transparent] [&.primary:hover]:[background:#fff] [&.primary:hover]:[color:#0f161c] [&.nx]:ml-auto [&:not(amo-x)]:[&.nx]:[border-color:rgba(255,198,135,.5)] [&:not(amo-x)]:[&.nx]:[color:#ffd8ad] primary" onClick={onOpenTask}>
              打开会话
            </button>
          )}
          {next && (
            <button type="button" className="pn-btn [padding:4px_14px] text-[12.5px] bg-transparent [border:1px_solid_var(--pn-ln2)] [border-radius:2px] [color:var(--pn-tx)] [letter-spacing:.08em] hover:[border-color:#fff] hover:[color:#fff] [&.primary]:[background:rgba(236,246,252,.92)] [&.primary]:[color:#0f161c] [&.primary]:[border-color:transparent] [&.primary:hover]:[background:#fff] [&.primary:hover]:[color:#0f161c] [&.nx]:ml-auto [&:not(amo-x)]:[&.nx]:[border-color:rgba(255,198,135,.5)] [&:not(amo-x)]:[&.nx]:[color:#ffd8ad] nx" onClick={next}>
              下一件等你的 →
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** 0.3: the popup of a document on a topic's shelf: its first lines (the preview has no way to open it in full yet). */
function DocWindow({ doc, topic, projects, onClose }: { doc: PanoramaDoc; topic: string; projects: string[]; onClose(): void }) {
  return (
    <div className="pn-win [border:1px_solid_var(--pn-ln)] [border-radius:3px] [box-shadow:0_18px_50px_rgba(0,0,0,.22),inset_0_1px_0_rgba(255,255,255,.07)] absolute right-4 top-24 z-7 [max-height:calc(100%_-_150px)] overflow-auto box-border [background:var(--pn-win)] [backdrop-filter:blur(26px)_saturate(1.3)] [-webkit-backdrop-filter:blur(26px)_saturate(1.3)] text-[13.5px] [line-height:1.7] [scrollbar-width:thin] [animation:pnUnroll_.5s_cubic-bezier(.22,.8,.2,1)_both] [&.need]:[border-color:rgba(255,198,135,.42)]" role="dialog" aria-label={doc.title} data-testid="panorama-doc" style={{ width: WIN_W }}>
      <div className="pn-bar sticky top-0 flex items-center gap-2.5 [padding:8px_10px_7px_14px] text-[12px] [letter-spacing:.1em] [color:var(--pn-tx2)] [background:var(--pn-bar)] [border-bottom:1px_solid_var(--pn-ln)]">
        <span>{doc.kind === "spec" ? "专题规范" : "专题文档"}</span>
        <span className="pn-st [padding:0_8px] [border:1px_solid_currentColor] text-[11.5px] whitespace-nowrap [color:var(--pn-set)] [letter-spacing:.04em] [.pn-win.need_&]:[color:var(--pn-need)]">更新 {timeText(doc.updatedAt)}</span>
        <button type="button" className="pn-x [all:unset] ml-auto cursor-pointer text-[12px] [padding:2px_6px] whitespace-nowrap [color:var(--pn-tx3)] hover:[color:#fff]" onClick={onClose} title="Esc">
          ✕ 关闭
        </button>
      </div>
      <div className="pn-in [padding:12px_16px_16px] [&_h2]:[margin:0_0_8px] [&_h2]:[font-weight:300] [&_h2]:text-[19px] [&_h2]:[line-height:1.45] [&_h2]:[letter-spacing:.03em] [&_h2]:[color:#fff] [&_h2]:wrap-anywhere">
        <h2>{doc.title}</h2>
        <p className="pn-body [margin:0_0_10px] text-[13px] [line-height:1.6] [color:var(--pn-tx)] whitespace-pre-wrap">{doc.summary || "快照里没带正文，只有标题。"}</p>
        <div className="pn-meta grid [grid-template-columns:44px_1fr] [gap:2px_10px] text-[12.5px] [color:var(--pn-tx2)] [&_span:nth-child(odd)]:[color:var(--pn-tx3)] [&_span]:wrap-anywhere">
          <span>专题</span>
          <span>{topic}</span>
          {doc.kind === "spec" && projects.length > 0 && (
            <>
              <span>适用</span>
              <span>{projects.join("、")}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Without WebGL: the same data as a list (tasks, their sessions, what waits for you first). */
function PanoramaList({ data, onOpenTask }: { data: PanoramaData; onOpenTask(taskId: string, sessionId?: string): void }) {
  const need = needsYou(data);
  return (
    <div className="pn-list absolute inset-0 overflow-auto [padding:18px_22px] [background:var(--pn-bg)] [&_section]:mb-3.5 [&:not(amo-x)]:[&_h3]:[margin:0_0_4px] [&_h3]:font-normal [&_h3]:text-[14px] [&_h3]:[letter-spacing:.08em] [&_h3]:[color:var(--pn-tx)]" data-testid="panorama-list">
      <p className="pn-list-note [margin:0_0_12px] [color:var(--pn-tx3)] text-[12.5px]">这台电脑上画不了全景（WebGL 没有启动），先用列表看。</p>
      {need.length > 0 && (
        <section>
          <h3>! {need.length} 件等你</h3>
          {need.map((i) => (
            <button key={i.id} type="button" className="pn-li [all:unset] cursor-pointer block [padding:3px_8px] text-[13px] [color:var(--pn-tx2)] [border-left:1px_solid_var(--pn-ln)] hover:[color:#fff] hover:[border-left-color:var(--pn-ln2)] [&.need]:[color:var(--pn-need)] [&.need]:[border-left-color:var(--pn-need-soft)] [&.lane]:border-0 [&.lane]:p-0 [&.lane]:text-[14px] [&:not(amo-x)]:[&.lane]:[color:var(--pn-tx)] [&:not(amo-x):not(amo-x)]:[&_.dim]:[color:var(--pn-tx3)] need" onClick={() => onOpenTask(i.ref.taskId, i.ref.sessionId)}>
              <span>! {i.summary}</span> {i.title} <span className="dim">· {data.lanes.find((l) => l.id === i.lane)?.title}</span>
            </button>
          ))}
        </section>
      )}
      {data.lanes.map((l) => (
        <section key={l.id}>
          <h3>
            <button type="button" className="pn-li [all:unset] cursor-pointer block [padding:3px_8px] text-[13px] [color:var(--pn-tx2)] [border-left:1px_solid_var(--pn-ln)] hover:[color:#fff] hover:[border-left-color:var(--pn-ln2)] [&.need]:[color:var(--pn-need)] [&.need]:[border-left-color:var(--pn-need-soft)] [&.lane]:border-0 [&.lane]:p-0 [&.lane]:text-[14px] [&:not(amo-x)]:[&.lane]:[color:var(--pn-tx)] [&:not(amo-x):not(amo-x)]:[&_.dim]:[color:var(--pn-tx3)] lane" onClick={() => onOpenTask(l.ref.taskId)}>
              {l.title}
            </button>
          </h3>
          {data.items
            .filter((i) => i.lane === l.id)
            .map((i) => (
              <button key={i.id} type="button" className={`pn-li [all:unset] cursor-pointer block [padding:3px_8px] text-[13px] [color:var(--pn-tx2)] [border-left:1px_solid_var(--pn-ln)] hover:[color:#fff] hover:[border-left-color:var(--pn-ln2)] [&.need]:[color:var(--pn-need)] [&.need]:[border-left-color:var(--pn-need-soft)] [&.lane]:border-0 [&.lane]:p-0 [&.lane]:text-[14px] [&:not(amo-x)]:[&.lane]:[color:var(--pn-tx)] [&:not(amo-x):not(amo-x)]:[&_.dim]:[color:var(--pn-tx3)]${i.status === "needs_you" ? " need" : ""}`} onClick={() => onOpenTask(i.ref.taskId, i.ref.sessionId)}>
                <span>{SYM[i.status]}</span> {i.title} <span className="dim">· {i.summary}</span>
              </button>
            ))}
        </section>
      ))}
      {!data.lanes.length && <p className="pn-list-note [margin:0_0_12px] [color:var(--pn-tx3)] text-[12.5px]">这个专题还没有任务。</p>}
    </div>
  );
}
