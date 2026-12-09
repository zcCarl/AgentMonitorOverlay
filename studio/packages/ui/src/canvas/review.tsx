import { useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { CALLOUT_DETAIL_MAX, ITEM_CARD, REVIEW_STATUSES, type CanvasCallout, type CanvasItem, type Id, type ReviewStatus, type Session } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Markdown } from "../lib/markdown.js";
import { DeleteButton } from "./DeleteButton.js";
import { relativeTime, SESSION_LOOK } from "../lib/status.js";
import { Modal } from "../lib/Modal.js";

// 画布审阅 (2026-10-27, plans/done/review-canvas.md): a review's items as cards, the agents' remarks and questions pinned to
// cards as bubbles, the window a question is answered in, and the sidebar's 沟通 list.

export const statusLabel = (s: ReviewStatus) => REVIEW_STATUSES.find((x) => x.id === s)?.label ?? s;
/** A mark beside each status word, so it never rests on colour alone. */
const STATUS_MARK: Record<ReviewStatus, string> = { todo: "○", confirmed: "✓", discuss: "?", parked: "–", done: "✓" };

/** A session's name cut to fit a line (a first message can be its title). */
const nameOf = (s: Session) => {
  const t = (s.title || "未命名会话").replace(/\s+/g, " ").trim();
  return t.length > 24 ? `${t.slice(0, 24)}…` : t;
};

/** A line of plain text from Markdown, for a card. */
const plain = (md: string) =>
  md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** What an item's sessions are doing: the one that laid it out handling an answer, or the sessions talking it over. */
export function itemActivity(item: CanvasItem, callouts: readonly CanvasCallout[], sessions: readonly Session[]): { text: string; dot: string; color: string } | null {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const threads = (item.threads ?? []).map((id) => byId.get(id)).filter((s): s is Session => !!s && !s.archivedAt);
  const waiting = threads.find((s) => s.status === "awaiting-answer" || s.status === "awaiting-approval" || s.status === "awaiting-review");
  if (waiting) return { text: `子对话${SESSION_LOOK[waiting.status].label}`, dot: SESSION_LOOK[waiting.status].dot, color: SESSION_LOOK[waiting.status].text };
  const poster = item.sessionId ? byId.get(item.sessionId) : undefined;
  if (poster?.status === "running" && callouts.some((c) => c.target === item.id && c.state === "answered")) return { text: "◐ 进行中 · 在处理你的回答", dot: SESSION_LOOK.running.dot, color: SESSION_LOOK.running.text };
  if (threads.some((s) => s.status === "running")) return { text: "◐ 子对话进行中", dot: SESSION_LOOK.running.dot, color: SESSION_LOOK.running.text };
  if (threads.length) return { text: `${threads.length} 个子对话`, dot: "var(--muted-dot)", color: "var(--text-dim)" };
  return null;
}

/** Which kind of bubble a card is highlighted with: an open question first, then an open remark. */
export function calloutFlags(callouts: readonly CanvasCallout[]): ReadonlyMap<Id, "question" | "note"> {
  const flags = new Map<Id, "question" | "note">();
  for (const c of callouts) {
    if (c.state !== "open") continue;
    if (c.kind === "question") flags.set(c.target, "question");
    else if (!flags.has(c.target)) flags.set(c.target, "note");
  }
  return flags;
}

export function ItemCard({
  node,
  activity,
  flag,
  selected,
  handles,
  onOpen,
  onMouseDown,
  onContextMenu,
}: {
  node: CanvasItem;
  activity: ReturnType<typeof itemActivity>;
  flag?: "question" | "note";
  selected: boolean;
  handles?: ReactNode;
  onOpen(): void;
  onMouseDown(e: ReactMouseEvent): void;
  onContextMenu(e: ReactMouseEvent): void;
}) {
  const summary = node.conclusion ? `结论：${plain(node.conclusion)}` : node.body ? plain(node.body) : "";
  const size = node.size ?? ITEM_CARD;
  // Dragged to a size (2026-10-29): as many summary lines as fit under the head, the title and the activity line.
  const lines = node.size ? Math.floor((size.h - ITEM_FIXED - (activity ? ITEM_ACTIVITY : 0)) / ITEM_LINE) : null;
  return (
    <div
      className={`canvas-card absolute box-border [padding:10px_12px] [border-radius:var(--r-l)] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] flex flex-col gap-1.5 cursor-pointer select-none [box-shadow:0_1px_0_var(--shadow-soft)] hover:[border-color:var(--border-strong)] [&.selected]:[border-color:var(--primary)] [&.selected]:[box-shadow:0_0_0_1px_var(--primary),0_4px_14px_var(--shadow-soft)] [&.is-archived]:[background:var(--chip)] [&.is-archived]:[border-style:dashed] [&:not(amo-x)]:[&.is-archived]:[border-color:var(--border-strong)] [&:not(amo-x)]:[&.is-archived]:[box-shadow:none] data-[color=red]:[--mark:var(--mark-red)] data-[color=yellow]:[--mark:var(--mark-yellow)] data-[color=green]:[--mark:var(--mark-green)] data-[color=blue]:[--mark:var(--mark-blue)] [&:not(amo-x):not(amo-x)]:data-[color]:[border-color:var(--mark)] [&:not(amo-x):not(amo-x)]:data-[color]:[box-shadow:0_0_0_2px_var(--mark),0_4px_14px_var(--shadow-soft)] [&[data-color].selected]:[box-shadow:0_0_0_2px_var(--mark),0_0_0_4px_var(--primary)] [.canvas-viewport[data-linking]_&]:[cursor:crosshair] [&.link-target:hover]:[border-color:var(--primary)] [&:not(amo-x)]:[&.link-target:hover]:[box-shadow:0_0_0_2px_var(--primary)] [.canvas-viewport[data-connecting]_&]:[cursor:crosshair] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=question]:[border-color:var(--attention)] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=question]:[box-shadow:0_0_0_2px_var(--attention),0_4px_14px_var(--shadow-soft)] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=note]:[border-color:var(--primary)] [&:not(amo-x):not(amo-x):not(amo-x)]:data-[callout=note]:[box-shadow:0_0_0_1px_var(--primary),0_4px_14px_var(--shadow-soft)] canvas-item [&:not(amo-x)]:gap-1 [&:not(amo-x)]:[padding:8px_12px] data-[status=done]:[opacity:0.72] data-[status=parked]:[opacity:0.72]${selected ? " selected" : ""}`}
      style={{ left: node.pos.x, top: node.pos.y, width: size.w, height: size.h }}
      role="button"
      tabIndex={0}
      aria-label={`审阅条目 #${node.num} ${node.title}`}
      data-testid="canvas-item"
      data-node-id={node.id}
      data-group-id={node.groupId ?? ""}
      data-color={node.color}
      data-status={node.status}
      data-callout={flag}
      onMouseDown={onMouseDown}
      onContextMenu={onContextMenu}
      onDoubleClick={onOpen}
      onKeyDown={(e) => e.key === "Enter" && onOpen()}
    >
      <span className="item-head flex items-center justify-between gap-2 text-[12px] flex-none min-w-0">
        <span className="item-num [font-family:var(--font-code)] font-semibold [color:var(--text-dim)]">#{node.num}</span>
        <span className="item-status [padding:0_6px] [border-radius:var(--r-btn)] [border:1px_solid_var(--border-strong)] leading-[18px] [color:var(--text-dim)] whitespace-nowrap data-[status=confirmed]:[border-color:var(--running)] data-[status=confirmed]:[color:var(--running-text)] data-[status=discuss]:[border-color:var(--attention)] data-[status=discuss]:[color:var(--attention)] data-[status=done]:[background:var(--chip)]" data-status={node.status} data-testid="item-status">
          {STATUS_MARK[node.status]} {statusLabel(node.status)}
        </span>
      </span>
      <span className="canvas-card-title [font-family:var(--font-display)] font-semibold whitespace-nowrap overflow-hidden text-ellipsis [.canvas-card.is-archived_&]:[color:var(--text-dim)] [.canvas-ref.gone_&]:[color:var(--text-dim)] flex-none min-w-0" title={node.title}>
        {node.title}
      </span>
      {summary && (lines === null || lines > 0) && (
        <span className={node.conclusion ? "item-summary text-[12px] [color:var(--text-dim)] [line-height:1.45] [display:-webkit-box] [-webkit-line-clamp:2] [-webkit-box-orient:vertical] overflow-hidden [&.is-conclusion]:[color:var(--text)] is-conclusion" : "item-summary text-[12px] [color:var(--text-dim)] [line-height:1.45] [display:-webkit-box] [-webkit-line-clamp:2] [-webkit-box-orient:vertical] overflow-hidden [&.is-conclusion]:[color:var(--text)]"} title={summary} style={lines ? { WebkitLineClamp: lines } : undefined}>
          {summary}
        </span>
      )}
      {activity && (
        <span className="canvas-card-meta flex items-center gap-1.5 text-[12px] [color:var(--text-dim)] whitespace-nowrap overflow-hidden flex-none min-w-0 [&_>_span]:flex-none [&_>_span:last-child]:[flex:0_1_auto] [&_>_span:last-child]:min-w-0 [&_>_span:last-child]:overflow-hidden [&_>_span:last-child]:text-ellipsis item-activity mt-auto" data-testid="item-activity">
          <span className="dot [.wb-statusbar_.usage-toggle_&]:w-1.5 [.wb-statusbar_.usage-toggle_&]:h-1.5 w-1.75 h-1.75 [border-radius:50%] flex-none [.usage-toggle_&]:w-1.75 [.usage-toggle_&]:h-1.75 [.usage-toggle_&]:[background:var(--muted-dot)] [.usage-toggle_&.live]:[background:var(--running)] [.bar-btn.track_&]:[fill:none] [.bar-btn.track.on_&]:[fill:currentColor] [&:not(amo-x)]:[.remote-presence_&]:[background:var(--text-faint)] [&:not(amo-x)]:[.remote-presence-online_&]:[background:var(--running)] [&:not(amo-x):not(amo-x)]:[.remote-presence-lost_&]:[background:var(--attention)]" style={{ background: activity.dot }} />
          <span style={{ color: activity.color }}>{activity.text}</span>
        </span>
      )}
      {handles}
    </div>
  );
}

/** A review item's card around its summary: padding, the head and the title with their gaps; the activity line; a summary line. */
const ITEM_FIXED = 66;
const ITEM_ACTIVITY = 21;
const ITEM_LINE = 17.4;
/** The smallest a review item's card may be dragged to: its head, title and activity still fit. */
export const ITEM_MIN = { w: 160, h: 88 };

/** Bubbles shown on one card before the rest fold into "+N". */
const SHOWN_PER_CARD = 2;
const ORDER = (c: CanvasCallout) => (c.state === "open" ? (c.kind === "question" ? 0 : 1) : 2);

/**
 * The bubbles on the canvas: above each card's top-right corner, open questions first. `anchor` is a card's (or
 * group's) box by the callout's target; a target no longer on the canvas shows only in the sidebar.
 */
export function CalloutLayer({
  callouts,
  sessions,
  anchor,
  onOpen,
  onClose,
  onMore,
}: {
  callouts: readonly CanvasCallout[];
  sessions: readonly Session[];
  anchor(target: Id): { x: number; y: number; w: number; h: number } | null;
  onOpen(c: CanvasCallout): void;
  onClose(c: CanvasCallout): void;
  onMore(): void;
}) {
  const byTarget = new Map<Id, CanvasCallout[]>();
  for (const c of callouts) if (c.state !== "closed") byTarget.set(c.target, [...(byTarget.get(c.target) ?? []), c]);
  const busy = new Set(sessions.filter((s) => s.status === "running").map((s) => s.id));
  return (
    <>
      {[...byTarget].map(([target, list]) => {
        const r = anchor(target);
        if (!r) return null;
        const sorted = [...list].sort((a, b) => ORDER(a) - ORDER(b) || a.createdAt.localeCompare(b.createdAt));
        const shown = sorted.slice(0, SHOWN_PER_CARD);
        return (
          <div key={target} className="callout-stack absolute [width:max-content] max-w-65 [transform:translateY(-100%)] flex flex-col items-start gap-1 z-3 cursor-default" style={{ left: r.x + r.w - 28, top: r.y - 6 }} onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} data-testid="callout-stack">
            {sorted.length > SHOWN_PER_CARD && (
              <button type="button" className="callout box-border [width:max-content] max-w-65 flex items-start gap-1 [padding:6px_8px] [border-radius:10px_10px_10px_2px] [border:1px_solid_var(--border-strong)] [background:var(--panel-float)] [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12px] text-left [box-shadow:0_4px_14px_var(--shadow)] cursor-pointer [&_button]:[font:inherit] [&_button]:[color:inherit] [&_button]:[background:none] [&_button]:border-0 [&:not(amo-x)]:[&_button]:p-0 [&_button]:text-left [&_button]:cursor-pointer callout-more [&:not(amo-x)]:[padding:2px_8px] [border-radius:999px] [color:var(--text-dim)]" onClick={onMore} title="在侧栏「沟通」里看全部">
                +{sorted.length - SHOWN_PER_CARD}
              </button>
            )}
            {[...shown].reverse().map((c) => (
              <Bubble key={c.id} callout={c} working={!!c.sessionId && busy.has(c.sessionId)} onOpen={() => onOpen(c)} onClose={() => onClose(c)} />
            ))}
          </div>
        );
      })}
    </>
  );
}

function Bubble({ callout: c, working, onOpen, onClose }: { callout: CanvasCallout; working: boolean; onOpen(): void; onClose(): void }) {
  if (c.state === "answered") {
    return (
      <span className="callout box-border [width:max-content] max-w-65 flex items-start gap-1 [padding:6px_8px] [border-radius:10px_10px_10px_2px] [border:1px_solid_var(--border-strong)] [background:var(--panel-float)] [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12px] text-left [box-shadow:0_4px_14px_var(--shadow)] cursor-pointer [&_button]:[font:inherit] [&_button]:[color:inherit] [&_button]:[background:none] [&_button]:border-0 [&:not(amo-x)]:[&_button]:p-0 [&_button]:text-left [&_button]:cursor-pointer callout-answered [&:not(amo-x)]:[padding:2px_6px] [border-radius:999px] [color:var(--text-dim)]" data-testid="callout-answered" title={`${c.kind === "question" ? "问" : "说明"}：${c.text}\n答：${c.answer?.text ?? ""}`}>
        <button type="button" className="callout-body min-w-0" onClick={onOpen}>
          {working ? "◐ AI 处理中" : "✓ 已回答"}
        </button>
        <button type="button" className="callout-x flex-none w-4 leading-[16px] text-center! [color:var(--text-dim)]! [border-radius:4px]! hover:[background:var(--chip)]! hover:[color:var(--text)]!" aria-label="收起" title="收起" onClick={onClose}>
          ×
        </button>
      </span>
    );
  }
  if (c.kind === "question") {
    return (
      <button type="button" className="callout box-border [width:max-content] max-w-65 flex items-start gap-1 [padding:6px_8px] [border-radius:10px_10px_10px_2px] [border:1px_solid_var(--border-strong)] [background:var(--panel-float)] [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12px] text-left [box-shadow:0_4px_14px_var(--shadow)] cursor-pointer [&_button]:[font:inherit] [&_button]:[color:inherit] [&:not(amo-x)]:[&_button]:[background:none] [&_button]:border-0 [&_button]:p-0 [&_button]:text-left [&_button]:cursor-pointer callout-question flex-col [&:not(amo-x)]:gap-0.5 [&:not(amo-x)]:[border-color:var(--attention)] [&:not(amo-x)]:[background:var(--attention-bg)]" onClick={onOpen} data-testid="callout-question" title="点开回答">
        <span className="callout-tag font-semibold [color:var(--attention)]">? 待你确认</span>
        <span className="callout-text [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical] overflow-hidden [line-height:1.45] [.callout-question_&]:[-webkit-line-clamp:2]">{c.text}</span>
      </button>
    );
  }
  return (
    <span className="callout box-border [width:max-content] max-w-65 flex items-start gap-1 [padding:6px_8px] [border-radius:10px_10px_10px_2px] [border:1px_solid_var(--border-strong)] [background:var(--panel-float)] [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12px] text-left [box-shadow:0_4px_14px_var(--shadow)] cursor-pointer [&_button]:[font:inherit] [&_button]:[color:inherit] [&_button]:[background:none] [&_button]:border-0 [&_button]:p-0 [&_button]:text-left [&_button]:cursor-pointer callout-note [&:not(amo-x)]:[border-color:var(--primary)]" data-testid="callout-note">
      <button type="button" className="callout-body min-w-0" onClick={onOpen} title="点开看全文或回一句">
        <span className="callout-text [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical] overflow-hidden [line-height:1.45] [.callout-question_&]:[-webkit-line-clamp:2]">{c.text}</span>
      </button>
      <button type="button" className="callout-x flex-none w-4 leading-[16px] text-center! [color:var(--text-dim)]! [border-radius:4px]! hover:[background:var(--chip)]! hover:[color:var(--text)]!" aria-label="收起说明" title="知道了，收起" onClick={onClose}>
        ×
      </button>
    </span>
  );
}

/**
 * The window a bubble opens in: the question (or remark), the agent's detail, answer choices and a text box. Sending
 * gives the answer to the session that asked; the bubble then folds to 「已回答」. A question the agent marked deep
 * offers the conversation first.
 */
export function CalloutDialog({ link, callout: c, where, author, onOpenSession, onClose }: { link: HostLink; callout: CanvasCallout; where: string; author: Session | undefined; onOpenSession?(): void; onClose(): void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await run();
      onClose();
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  };
  const send = () => text.trim() && void act(() => call(link, "POST /api/callouts/:id/answer", { id: c.id }, { text: text.trim() }));
  const putAway = () => void act(() => call(link, "POST /api/callouts/:id/close", { id: c.id }));
  const question = c.kind === "question";
  const gone = !author || !!author.archivedAt;
  const answered = c.state === "answered" && c.answer;
  return (
    <Modal className="callout-dialog" label={question ? "画布上的问题" : "画布上的说明"} testId="callout-dialog" onClose={onClose}>
      <span className="modal-title">
        {question ? "问题" : "说明"} · {where}
      </span>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">
        {author ? `来自会话「${nameOf(author)}」` : c.sessionId ? "写它的会话已经不在了" : "人写的"} · {relativeTime(c.createdAt)}
      </span>
      {c.deep && c.state === "open" && (
        <span className="callout-deep [padding:6px_10px] [border-radius:8px] [border:1px_solid_var(--attention-border)] [background:var(--attention-bg)] [color:var(--note-text)] text-[12.5px]" role="note">
          AI 觉得这个问题比较复杂，建议到对话里看它的解释再回答。
        </span>
      )}
      <div className="callout-dialog-text [font-family:var(--font-display)] text-[15px] font-semibold [line-height:1.5] whitespace-pre-wrap wrap-anywhere">{c.text}</div>
      {c.detail && (
        <div className="callout-dialog-detail [max-height:40vh] overflow-y-auto [padding:8px_12px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--bg)] text-[13px]">
          <Markdown source={c.detail} />
        </div>
      )}
      {answered && (
        <div className="callout-dialog-answer flex flex-col gap-1 [padding:8px_10px] [border-radius:8px] [background:var(--chip)] text-[13px] whitespace-pre-wrap" data-testid="callout-dialog-answer">
          <span className="side-subheading text-[12px] [color:var(--text-dim)] mt-1.5">你的回答 · {relativeTime(c.answer!.at)}</span>
          <span>{c.answer!.text}</span>
          <span className="side-note text-[12px] [color:var(--text-dim)]">{c.answer!.sent === "none" ? "会话已不在，回答没有发出去（AI 下次读画布时能看到）" : "已发给会话"}</span>
        </div>
      )}
      {question && !answered && c.options?.length ? (
        <div className="callout-options flex flex-wrap gap-1.5 [&_.is-picked]:[border-color:var(--primary)] [&_.is-picked]:[color:var(--text)] [&_.is-picked]:[background:var(--chip)]" role="group" aria-label="可选的回答">
          {c.options.map((o) => (
            <button key={o} type="button" className={text === o ? "btn-ghost small is-picked" : "btn-ghost small"} aria-pressed={text === o} onClick={() => setText(o)}>
              {o}
            </button>
          ))}
        </div>
      ) : null}
      <textarea
        className="side-textarea [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] text-[13px] [resize:vertical]"
        aria-label={question ? "你的回答" : "回一句"}
        placeholder={answered ? "再补充一句（也会发给会话）" : question ? (c.options?.length ? "选一个，或写你的回答" : "写你的回答") : "回一句（会发给写这条说明的会话）；不用回就收起"}
        value={text}
        rows={question && !answered ? 4 : 2}
        maxLength={CALLOUT_DETAIL_MAX}
        autoFocus={!c.deep}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            send();
          }
        }}
      />
      {gone && c.sessionId && <span className="side-note text-[12px] [color:var(--text-dim)]">写它的会话已经不在了：回答只会留在画布上。</span>}
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      <div className="description-dialog-actions flex items-center gap-2">
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">Ctrl+Enter 发送 · Esc 稍后</span>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        {onOpenSession && (
          <button type="button" className={c.deep && c.state === "open" ? "btn-primary" : "btn-ghost"} onClick={onOpenSession} data-testid="callout-open-session">
            去对话里看
          </button>
        )}
        <button type="button" className="btn-ghost" disabled={busy} onClick={putAway} data-testid="callout-close">
          收起
        </button>
        <button type="button" className={c.deep && c.state === "open" ? "btn-ghost" : "btn-primary"} disabled={busy || !text.trim()} onClick={send} data-testid="callout-send">
          {answered ? "补充" : question ? "发送回答" : "回复"}
        </button>
      </div>
    </Modal>
  );
}

/**
 * 侧栏「沟通」: how far the review is, then the questions waiting, the remarks, and what was answered lately. A row
 * centres its card (a question opens too).
 */
export function TalkTab({ items, callouts, nameOf, onFocus }: { items: readonly CanvasItem[]; callouts: readonly CanvasCallout[]; nameOf(target: Id): string; onFocus(c: CanvasCallout): void }) {
  const open = callouts.filter((c) => c.state === "open");
  const questions = open.filter((c) => c.kind === "question");
  const notes = open.filter((c) => c.kind === "note");
  const answered = callouts.filter((c) => c.state === "answered");
  const closed = callouts.filter((c) => c.state === "closed");
  const counts = REVIEW_STATUSES.map((s) => [s, items.filter((i) => i.status === s.id).length] as const).filter(([, n]) => n > 0);
  const row = (c: CanvasCallout) => (
    <button key={c.id} type="button" className={`talk-row flex flex-col gap-0.75 w-full [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12.5px] text-left cursor-pointer hover:[border-color:var(--border-strong)] [&.kind-question.is-open]:[border-color:var(--attention)] [&.is-closed]:[opacity:0.65] [.talk-closed_&]:mb-1.5 is-${c.state} kind-${c.kind}`} onClick={() => onFocus(c)} data-testid="talk-row">
      <span className="talk-on text-[11.5px] [color:var(--text-dim)] whitespace-nowrap overflow-hidden text-ellipsis">
        {c.state === "answered" ? "✓ " : c.kind === "question" ? "? " : ""}
        {nameOf(c.target)}
      </span>
      <span className="talk-text [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical] overflow-hidden wrap-anywhere">{c.text}</span>
      {c.answer && <span className="talk-answer [color:var(--running-text)] wrap-anywhere">答：{c.answer.text}</span>}
    </button>
  );
  return (
    <div className="side-section flex flex-col gap-2.5 [.canvas-detail_&]:gap-2.25 talk-tab [&:not(amo-x)]:gap-2" role="group" aria-label="沟通">
      {items.length > 0 && (
        <div className="talk-progress flex flex-col gap-1 [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] text-[12.5px]" data-testid="talk-progress">
          <span className="side-subheading text-[12px] [color:var(--text-dim)] mt-1.5">审阅 {items.length} 条</span>
          <span>{counts.map(([s, n]) => `${STATUS_MARK[s.id]} ${s.label} ${n}`).join(" · ")}</span>
        </div>
      )}
      {!callouts.length && <span className="anno-empty text-[12.5px] [color:var(--text-dim)]">AI 在卡片上写的说明和问题会列在这里。让它用 canvas_items_post 把审阅铺到画布上，用 canvas_callout 在卡片上提问。</span>}
      {questions.length > 0 && <span className="side-subheading text-[12px] [color:var(--text-dim)] mt-1.5">待你确认 {questions.length}</span>}
      {questions.map(row)}
      {notes.length > 0 && <span className="side-subheading text-[12px] [color:var(--text-dim)] mt-1.5">说明 {notes.length}</span>}
      {notes.map(row)}
      {answered.length > 0 && <span className="side-subheading text-[12px] [color:var(--text-dim)] mt-1.5">已回答，等 AI 处理 {answered.length}</span>}
      {answered.map(row)}
      {closed.length > 0 && (
        <details className="talk-closed [&_summary]:cursor-pointer [&_summary]:text-[12px] [&_summary]:[color:var(--text-dim)] [&_summary]:mb-1.5">
          <summary>已收起 {closed.length}</summary>
          {closed.map(row)}
        </details>
      )}
    </div>
  );
}

/** 详情 of a review item: status buttons, the whole text, its sources, conclusion and the sessions on it. */
export function ItemDetail({
  item,
  sessions,
  callouts,
  activity,
  onStatus,
  onDiscuss,
  onOpenSession,
  onFocus,
  onDelete,
}: {
  item: CanvasItem;
  sessions: readonly Session[];
  callouts: readonly CanvasCallout[];
  activity: ReturnType<typeof itemActivity>;
  onStatus(status: ReviewStatus): void;
  onDiscuss(): void;
  onOpenSession(sessionId: Id): void;
  onFocus(c: CanvasCallout): void;
  onDelete(): void;
}) {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const poster = item.sessionId ? byId.get(item.sessionId) : undefined;
  const mine = callouts.filter((c) => c.target === item.id && c.state !== "closed");
  return (
    <div className="side-section flex flex-col gap-2.5 [.canvas-detail_&]:gap-2.25 item-detail [&_.btn-ghost]:max-w-full [&_.btn-ghost]:overflow-hidden [&_.btn-ghost]:text-ellipsis [&_.btn-ghost]:whitespace-nowrap [&_.btn-primary]:max-w-full [&_.btn-primary]:overflow-hidden [&_.btn-primary]:text-ellipsis [&_.btn-primary]:whitespace-nowrap" role="group" aria-label="审阅条目">
      <span className="side-heading [font-family:var(--font-display)] font-bold [font-size:var(--fs-title)] wrap-anywhere [.canvas-detail_&]:pr-6.5 [.canvas-detail_&]:text-[15px] [.canvas-detail_&]:[line-height:1.4]">
        #{item.num} {item.title}
      </span>
      <div className="item-status-row flex flex-wrap gap-0.5 p-0.75 [border-radius:9px] [background:var(--chip)]" role="group" aria-label="状态">
        {REVIEW_STATUSES.map((s) => (
          <button key={s.id} type="button" className="side-tab flex-auto h-7 [padding:0_6px] whitespace-nowrap border-0 [border-radius:7px] bg-transparent [color:var(--text-dim)] text-[12.5px] cursor-pointer aria-selected:[background:var(--border)] aria-selected:[color:var(--text)] [.side-tabs.small_&]:h-6 [.side-tabs.small_&]:[padding:0_12px] aria-pressed:[background:var(--border)] aria-pressed:[color:var(--text)] [.item-status-row_&]:flex-auto [.item-status-row_&]:h-6.5" aria-pressed={item.status === s.id} onClick={() => item.status !== s.id && onStatus(s.id)} data-testid={`item-status-${s.id}`}>
            {STATUS_MARK[s.id]} {s.label}
          </button>
        ))}
      </div>
      {activity && (
        <span className="side-note text-[12px] [color:var(--text-dim)]" style={{ color: activity.color }}>
          {activity.text}
        </span>
      )}
      {item.conclusion && (
        <div className="item-conclusion [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--running)]">
          <span className="side-subheading text-[12px] [color:var(--text-dim)] mt-1.5">结论</span>
          <Markdown source={item.conclusion} />
        </div>
      )}
      {item.body ? <Markdown source={item.body} /> : <span className="side-note text-[12px] [color:var(--text-dim)]">没有正文。</span>}
      {item.refs?.length ? (
        <div className="item-refs flex flex-col gap-1 [&_code]:text-[12px] [&_code]:wrap-anywhere">
          <span className="side-subheading text-[12px] [color:var(--text-dim)] mt-1.5">涉及</span>
          {item.refs.map((r) => (
            <code key={r}>{r}</code>
          ))}
        </div>
      ) : null}
      {mine.length > 0 && (
        <div className="item-callouts flex flex-col gap-1.5">
          <span className="side-subheading text-[12px] [color:var(--text-dim)] mt-1.5">卡片上的说明和问题</span>
          {mine.map((c) => (
            <button key={c.id} type="button" className={`talk-row flex flex-col gap-0.75 w-full [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12.5px] text-left cursor-pointer hover:[border-color:var(--border-strong)] [&.kind-question.is-open]:[border-color:var(--attention)] [&.is-closed]:[opacity:0.65] [.talk-closed_&]:mb-1.5 is-${c.state} kind-${c.kind}`} onClick={() => onFocus(c)}>
              <span className="talk-text [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical] overflow-hidden wrap-anywhere">
                {c.state === "answered" ? "✓ " : c.kind === "question" ? "? " : ""}
                {c.text}
              </span>
              {c.answer && <span className="talk-answer [color:var(--running-text)] wrap-anywhere">答：{c.answer.text}</span>}
            </button>
          ))}
        </div>
      )}
      <span className="side-subheading text-[12px] [color:var(--text-dim)] mt-1.5">会话</span>
      {poster && (
        <button type="button" className="btn-ghost small" onClick={() => onOpenSession(poster.id)} disabled={!poster.taskId}>
          打开铺这份审阅的会话「{nameOf(poster)}」
        </button>
      )}
      {(item.threads ?? []).map((id) => {
        const s = byId.get(id);
        return (
          <button key={id} type="button" className="btn-ghost small" disabled={!s?.taskId} onClick={() => onOpenSession(id)} data-testid="item-thread">
            子对话「{s ? nameOf(s) : "已不在"}」{s ? ` · ${SESSION_LOOK[s.status].label}` : ""}
          </button>
        );
      })}
      <button type="button" className="btn-primary small" onClick={onDiscuss} data-testid="item-discuss">
        就这条展开聊（新会话）
      </button>
      <span className="side-note text-[12px] [color:var(--text-dim)]">新会话开在铺这份审阅的任务里，先读这一条；聊出结论后它会写回这张卡片，主会话的上下文不会被撑大。</span>
      <DeleteButton onClick={onDelete}>删除这条</DeleteButton>
    </div>
  );
}
