import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { agentChip, agentRoute, agentWhat, atQuery, deliverySteps, matchTargets, mentionsIn, STATE_WORD, type MentionTarget } from "./coworkText.js";
import { Avatar, timeText, useDisplayName, useListed, usePeople, Who } from "./bits.js";
import { Markdown } from "./Markdown.js";
import { errorText, messageMenu } from "./Messages.js";
import { copyRef, openMenu, openStudio, RefsContext, studioWhere } from "./RefChips.js";
import { messageRef, subRef } from "./refs.js";
import type { CoworkData, Session } from "./session.js";
import type { CoworkAgent, CoworkDraft, CoworkEvent, CoworkListItem, CoworkSession, Message, Question } from "./shared.js";

// A 协作's conversation (2026-11-23, plans/cowork.md「人输入时看到的 agent 状态」, prototype A): its 群聊 or a 子会话 —
// people and the AIs they brought in, a 子会话 folded into a card where it was started, the cowork's events as lines,
// under each message of mine where it went to each AI @-ed (排队中 → 已送达 → 已回复), an AI's answer quoting what it
// answers (「↳ 回 美术小周」), my AIs' drafts only I see; new messages while I type or read further up do not move the
// list, a bar says how many came. The box to write in shows each AI's state in its @ list and, once one is @-ed, where
// the message will go.

export interface CoworkCtx {
  session: Session;
  cowork: CoworkListItem;
  data: CoworkData;
  me: string;
  /** Opens a 子会话's window. */
  openSub: (threadId: string) => void;
  /** Opens the 白板 (on a 子会话's card). */
  openBoard: (session?: string) => void;
  toast: (t: string) => void;
}
export const CoworkContext = createContext<CoworkCtx | null>(null);
export const useCowork = (): CoworkCtx => {
  const c = useContext(CoworkContext);
  if (!c) throw new Error("useCowork outside a 协作");
  return c;
};

export const agentOf = (cowork: { agents: CoworkAgent[] }, mark: string | undefined | null) => (mark ? (cowork.agents.find((a) => a.mark === mark) ?? null) : null);

/** A 子会话's state in words: 开着 / 等某人（等你, when it is me） / 已定. */
export function subState(s: CoworkSession, show: (n: string) => string, me?: string): { word: string; cls: string } {
  if (s.state === "done") return { word: "✓ 已定", cls: "done" };
  if (s.waitingOn) return { word: s.waitingOn === me ? "! 等你" : `! 等${show(s.waitingOn)}`, cls: "wait" };
  return { word: "◐ 开着", cls: "open" };
}

/** The cowork's events shown in its 群聊 as lines (the rest are messages there already, or only in 已定的事). */
const EVENT_IN_CHAT = new Set<CoworkEvent["kind"]>(["commit", "note", "paused", "goal", "option", "ended", "reopened", "board"]);

function eventLine(e: CoworkEvent, show: (n: string) => string, agent: CoworkAgent | null): ReactNode {
  const who = agent ? agent.name : show(e.actor);
  if (e.kind === "commit")
    return (
      <>
        {who} 推了提交 {e.data?.commit && <code>{e.data.commit.slice(0, 7)}</code>}
        {e.data?.files?.length ? (
          <>
            ，改了{" "}
            {e.data.files.slice(0, 3).map((f) => (
              <code key={f}>{f}</code>
            ))}
            {e.data.files.length > 3 ? ` 等 ${e.data.files.length} 个文件` : ""}
          </>
        ) : null}
        {e.text ? `：${e.text}` : ""}
      </>
    );
  if (e.kind === "paused") return <b>{e.text || "AI 之间已经连续往来 30 条，等人看一下"}</b>;
  if (e.kind === "goal") return `${who} 改了目标说明`;
  return `${who}：${e.text}`;
}

const EVENT_MARK: Partial<Record<CoworkEvent["kind"], string>> = { commit: "↑", paused: "!", goal: "✎", note: "·", board: "▦" };

/** Three or more 白板 events in a row fold into one line: the run row i is in (its start, its first event's id). */
const BOARD_FOLD_MIN = 3;
function boardRun(rows: Array<{ e?: CoworkEvent }>, i: number): { start: number; first: number; events: CoworkEvent[] } | null {
  if (rows[i]?.e?.kind !== "board") return null;
  let a = i;
  while (a > 0 && rows[a - 1]!.e?.kind === "board") a--;
  let b = i;
  while (b + 1 < rows.length && rows[b + 1]!.e?.kind === "board") b++;
  if (b - a + 1 < BOARD_FOLD_MIN) return null;
  const events = rows.slice(a, b + 1).map((r) => r.e!);
  return { start: a, first: events[0]!.id, events };
}

/** @-ed names stand out in the message (people by name, AIs by 「X 的 AI · 会话名」). */
const boldAts = (body: string, names: string[]) => [...names].sort((a, b) => b.length - a.length).reduce((s, n) => s.split(`@${n}`).join(`**@${n}**`), body);

/**
 * The messages of one thread of the 协作 (its 群聊 — with the cowork's events between them — or a 子会话). Kept at the
 * bottom while I am there and not typing; otherwise still, with 「有 N 条新消息」.
 */
export function CoworkMessages(props: { threadId: string; messages: Message[] | null; error: string | null; questions?: Question[]; typing: boolean; empty: string; after?: ReactNode; withEvents?: boolean }) {
  const { cowork, data, me } = useCowork();
  const show = useDisplayName();
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const lastTop = useRef(0);
  const seen = useRef(0);
  const [fresh, setFresh] = useState(0);
  const list = props.messages ?? [];
  const bySeq = useMemo(() => new Map(list.map((m) => [m.seq, m])), [list]);

  // What happened in order: the thread's messages, and (群聊) the cowork's events by time.
  const rows = useMemo(() => {
    const out: Array<{ at: number; m?: Message; e?: CoworkEvent }> = list.map((m) => ({ at: m.createdAt, m }));
    if (props.withEvents) for (const e of data.events) if (EVENT_IN_CHAT.has(e.kind) && (!e.data?.threadId || e.data.threadId === props.threadId)) out.push({ at: e.at, e });
    // (an event made by a message — 「AI 之间已经连续往来 30 条」 — has its time: it comes after it)
    return out.sort((a, b) => a.at - b.at || (a.e ? 1 : 0) - (b.e ? 1 : 0) || (a.m?.seq ?? 0) - (b.m?.seq ?? 0));
  }, [list, data.events, props.withEvents, props.threadId]);

  const toBottom = () => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setFresh(0);
  };
  useLayoutEffect(() => {
    const n = rows.length;
    const added = n - seen.current;
    const first = seen.current === 0;
    seen.current = n;
    // (all of it in sight: nothing to tell)
    const fits = !!box.current && box.current.scrollHeight <= box.current.clientHeight + 1;
    if (first || fits || (added > 0 && atBottom.current && !props.typing)) toBottom();
    else if (added > 0) setFresh((f) => f + added);
  }, [rows.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // Kept at the bottom while I am there and not typing, also when the list grows or its box shrinks with no new row
  // (a 子会话's card filling in, a draft, the tabs above the box): no scroll event says so, and it was left a bit up.
  const inner = useRef<HTMLDivElement>(null);
  const typing = useRef(props.typing);
  typing.current = props.typing;
  useEffect(() => {
    const el = box.current;
    if (!el || !inner.current) return;
    const ro = new ResizeObserver(() => {
      if (atBottom.current && !typing.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    ro.observe(inner.current);
    return () => ro.disconnect();
  }, []);
  // Done typing, at the bottom: catch up.
  useEffect(() => {
    if (!props.typing && atBottom.current && fresh) toBottom();
  }, [props.typing]); // eslint-disable-line react-hooks/exhaustive-deps

  const round = useRef<Question[]>([]);
  round.current = props.questions ?? [];
  const [unfolded, setUnfolded] = useState<Set<number>>(() => new Set());
  return (
    <div className="cw-messages-wrap relative flex-1 min-h-0 flex flex-col">
      <div
        className="messages flex-1 overflow-y-auto flex flex-col [padding:10px_20px_16px] [.cw-sub_&]:[padding:12px_14px] cw-messages flex-1 min-h-0"
        ref={box}
        onScroll={(e) => {
          // Only my scrolling up leaves the bottom: a scroll event comes late, and the list may have grown since
          // (a card filling in) without my having moved.
          const el = e.currentTarget;
          const up = el.scrollTop < lastTop.current - 1;
          lastTop.current = el.scrollTop;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) atBottom.current = true;
          else if (up) atBottom.current = false;
          if (atBottom.current && fresh) setFresh(0);
        }}
      >
        <div className="cw-messages-inner flex flex-col flex-none" ref={inner}>
          {props.error && <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&:not(amo-x)]:[&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] error [.notice&]:[border-color:var(--error-border)] [.strip&:hover:not(:disabled)]:[background:var(--error-bg)]">{props.error}</div>}
          {!props.messages && !props.error && <div className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal center">加载中…</div>}
          {props.messages && !rows.length && <div className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal center">{props.empty}</div>}
          {rows.map((r, i) => {
            if (r.e) {
              // A run of 白板 changes folds into one line (open it to see each), so the 群聊 stays a conversation.
              const run = boardRun(rows, i);
              if (run && !unfolded.has(run.first)) {
                if (run.start !== i) return null;
                const who = [...new Set(run.events.map((e) => agentOf(cowork, e.agent)?.name ?? show(e.actor)))];
                return (
                  <button key={`f${run.first}`} type="button" className="event [padding:1px_12px] [border-radius:999px] [background:var(--chip)] [color:var(--text-faint)] [font-size:var(--fs-cap)] [max-width:90%] text-center [margin:10px_0_0_42px] self-start [&.cw-fold]:block [&.cw-fold]:h-auto [&:not(amo-x)]:[&.cw-fold]:border-0 [&.cw-fold]:whitespace-nowrap [&.cw-fold]:overflow-hidden [&.cw-fold]:text-ellipsis [&.cw-fold]:cursor-pointer [&.cw-fold]:[font-style:inherit] [&.cw-fold]:[font-variant:inherit] [&.cw-fold]:[font-weight:inherit] [&.cw-fold]:[line-height:inherit] [&.cw-fold]:[font-family:inherit] [&.cw-fold]:[font-size:var(--fs-cap)] [&.cw-fold:hover]:[color:var(--text)] cw-event inline-flex items-center gap-1.5 flex-wrap justify-center [&_code]:[font-family:var(--font-code)] [&_code]:text-[11px] [&.kind-paused]:[background:var(--attention-bg)] [&.kind-paused]:[color:var(--text)] [&.kind-paused]:[border:1px_solid_var(--attention-border)] kind-board cw-fold" onClick={() => setUnfolded((u) => new Set(u).add(run.first))} title="展开每一处">
                    <span className="cw-event-mark font-bold [color:var(--text-dim)] [.event.cw-fold_&]:mr-1.5" aria-hidden="true">
                      ▦
                    </span>
                    白板上 {run.events.length} 处改动（{who.slice(0, 3).join("、")}
                    {who.length > 3 ? " 等" : ""}）· 最近：{run.events.at(-1)!.text} · {timeText(run.events.at(-1)!.at)} · 展开
                  </button>
                );
              }
              const agent = agentOf(cowork, r.e.agent);
              return (
                <div key={`e${r.e.id}`} className={`event [padding:1px_12px] [border-radius:999px] [background:var(--chip)] [color:var(--text-faint)] [font-size:var(--fs-cap)] [max-width:90%] text-center [margin:10px_0_0_42px] self-start [&.cw-fold]:block [&.cw-fold]:h-auto [&:not(amo-x)]:[&.cw-fold]:border-0 [&.cw-fold]:whitespace-nowrap [&.cw-fold]:overflow-hidden [&.cw-fold]:text-ellipsis [&.cw-fold]:cursor-pointer [&.cw-fold]:[font-style:inherit] [&.cw-fold]:[font-variant:inherit] [&.cw-fold]:[font-weight:inherit] [&.cw-fold]:[line-height:inherit] [&.cw-fold]:[font-family:inherit] [&.cw-fold]:[font-size:var(--fs-cap)] [&.cw-fold:hover]:[color:var(--text)] cw-event inline-flex items-center gap-1.5 flex-wrap justify-center [&_code]:[font-family:var(--font-code)] [&_code]:text-[11px] [&.kind-paused]:[background:var(--attention-bg)] [&.kind-paused]:[color:var(--text)] [&.kind-paused]:[border:1px_solid_var(--attention-border)] kind-${r.e.kind}`} title={new Date(r.e.at).toLocaleString()}>
                  <span className="cw-event-mark font-bold [color:var(--text-dim)] [.event.cw-fold_&]:mr-1.5" aria-hidden="true">
                    {EVENT_MARK[r.e.kind] ?? "·"}
                  </span>
                  {eventLine(r.e, show, agent)} · {timeText(r.e.at)}
                  {run && run.start === i && (
                    <button type="button" className="link tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5" onClick={() => setUnfolded((u) => (u.delete(run.first), new Set(u)))}>
                      收起
                    </button>
                  )}
                </div>
              );
            }
            const m = r.m!;
            if (m.questions?.length && m.kind !== "reply") round.current = m.questions;
            if (m.kind === "event" && m.session) return <SessionCard key={m.seq} threadId={m.session} at={m.createdAt} by={m.author} via={m.via} />;
            if (m.kind === "event")
              return (
                <div key={m.seq} className="event [padding:1px_12px] [border-radius:999px] [background:var(--chip)] [color:var(--text-faint)] [font-size:var(--fs-cap)] [max-width:90%] text-center [margin:10px_0_0_42px] self-start [&.cw-fold]:block [&.cw-fold]:h-auto [&.cw-fold]:border-0 [&.cw-fold]:whitespace-nowrap [&.cw-fold]:overflow-hidden [&.cw-fold]:text-ellipsis [&.cw-fold]:cursor-pointer [&.cw-fold]:[font-style:inherit] [&.cw-fold]:[font-variant:inherit] [&.cw-fold]:[font-weight:inherit] [&.cw-fold]:[line-height:inherit] [&.cw-fold]:[font-family:inherit] [&.cw-fold]:[font-size:var(--fs-cap)] [&.cw-fold:hover]:[color:var(--text)]" title={new Date(m.createdAt).toLocaleString()}>
                  {agentOf(cowork, m.via.kind === "ai" ? m.via.conv : null)?.name ?? show(m.author)} {m.body} · {timeText(m.createdAt)}
                </div>
              );
            const prev = rows[i - 1]?.m;
            return <CoworkMessage key={m.seq} m={m} prev={prev} replied={m.replyTo ? bySeq.get(m.replyTo) : undefined} me={me} questions={round.current} />;
          })}
          {props.after}
        </div>
      </div>
      {fresh > 0 && (
        <button type="button" className="cw-fresh absolute [left:50%] bottom-2.5 [transform:translateX(-50%)] z-5 border-0 [border-radius:999px] [padding:4px_14px] [background:var(--primary)] [color:var(--on-primary)] font-semibold text-[12px] [box-shadow:0_4px_14px_var(--shadow)] cursor-pointer h-auto whitespace-nowrap" onClick={toBottom}>
          有 {fresh} 条新消息 ↓
        </button>
      )}
    </div>
  );
}

const CONTINUES_MS = 5 * 60_000;

function CoworkMessage({ m, prev, replied, me, questions }: { m: Message; prev: Message | undefined; replied: Message | undefined; me: string; questions: Question[] }) {
  const { cowork } = useCowork();
  const refs = useContext(RefsContext);
  // Right click: 复制引用 (#seq with the 协作), and 在 Studio 里打开 for my AI's; a click on my AI's name the same menu.
  const menu = () => messageMenu(m, me, refs, (x) => ({ text: messageRef(x.seq, { cowork }), what: `这条消息（#${x.seq}）` }));
  const mineAi = m.via.kind === "ai" && !!studioWhere(m.via.conv, m.author, me, refs?.device ?? null);
  const show = useDisplayName();
  const ai = m.via.kind === "ai";
  const agent = ai ? agentOf(cowork, m.via.kind === "ai" ? m.via.conv : null) : null;
  const mine = m.author === me && !ai;
  const continues = !!prev && prev.author === m.author && prev.kind === "text" && m.kind === "text" && prev.via.kind === m.via.kind && (prev.via.kind !== "ai" || m.via.kind !== "ai" || prev.via.conv === m.via.conv) && !m.replyTo && m.createdAt - prev.createdAt < CONTINUES_MS;
  const byId = new Map(questions.map((q) => [q.id, q]));
  const atNames = [...(m.mentions ?? []), ...(m.agentMentions ?? []).map((k) => agentOf(cowork, k)?.name ?? "")].filter(Boolean);
  const repliedWho = replied ? `${show(replied.author)}${replied.via.kind === "ai" ? " 的 AI" : ""}` : null;
  return (
    <article id={`msg-${m.seq}`} data-seq={m.seq} className={`msg flex flex-row items-start gap-2.5 pt-2.5 [&.mine]:flex-row [&.mine]:items-start [&.mine]:gap-2.5 [&.mine]:pt-2.5 [&:not(amo-x)]:[&.continues]:pt-0.5 ${mine ? "mine" : "theirs"} kind-${m.kind} ${continues ? "continues" : ""} ${ai ? "by-ai" : ""}`} onContextMenu={(e) => openMenu(e, menu())}>
      <div className="msg-av flex-none w-8">{!continues && (ai ? <span className="avatar inline-grid [place-items:center] flex-none w-7 h-7 [border-radius:50%] [color:#fff] font-semibold text-[13px] [&.small]:w-5 [&.small]:h-5 [&.small]:text-[11px] [img&]:[object-fit:cover] [img&]:[background:var(--chip)] [&:not(amo-x)]:[&.big]:w-18 [&:not(amo-x)]:[&.big]:h-18 [&:not(amo-x)]:[&.big]:text-[30px] [.face_&]:[box-shadow:0_0_0_2px_var(--bg-header)] [.rail_.me-chip_&]:w-8 [.rail_.me-chip_&]:h-8 [.rail_.me-chip_&]:text-[13px] [&:not(amo-x)]:[.list-row-av_&]:w-8.5 [&:not(amo-x)]:[.list-row-av_&]:h-8.5 [&:not(amo-x)]:[.list-row-av_&]:text-[13px] [&.sq]:[border-radius:8px] [&.group]:[background:var(--muted-dot)] [&.group]:[color:#fff] [&:not(amo-x)]:[.msg-av_&]:w-8 [&:not(amo-x)]:[.msg-av_&]:h-8 [&:not(amo-x)]:[.msg-av_&]:text-[13px] [&.ai]:[border-radius:8px] [&:not(amo-x)]:[&.ai]:[background:var(--ai-bg)] [&:not(amo-x)]:[&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:[font-family:var(--font-code)] [&:not(amo-x):not(amo-x)]:[&.ai]:text-[11px] [&.ai]:font-semibold [&:not(amo-x)]:[.person-head_&.big]:w-11 [&:not(amo-x)]:[.person-head_&.big]:h-11 [&:not(amo-x)]:[.person-head_&.big]:text-[17px] [&:not(amo-x):not(amo-x)]:[.group-box_&]:w-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:h-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:text-[12px] [.bd-viewers_&]:-mr-1 [.bd-viewers_&]:[border:2px_solid_var(--panel)] ai" title={agent?.name ?? `${m.author} 的 AI`}>AI</span> : <Avatar name={m.author} />)}</div>
      <div className="msg-col flex-1 min-w-0 flex flex-col items-start">
        <div className="msg-head [.msg.continues_&]:hidden flex items-center [font-size:var(--fs-sm)] [&_b]:font-semibold [&_.tm]:[color:var(--text-faint)] [&_.tm]:text-[11px] [&_.tm]:[font-family:var(--font-code)] gap-2 mb-0.75">
          {mineAi ? (
            <button type="button" className="msg-name h-auto p-0 [background:none] [font-style:inherit] [font-variant:inherit] [font-size:inherit] [line-height:inherit] [font-family:inherit] font-semibold [color:inherit] cursor-pointer [border-width:medium] [border-style:none] [border-color:currentcolor] [border-bottom-width:1px] [border-bottom-style:dashed] [border-bottom-color:var(--text-faint)] [border-radius:0] hover:[color:var(--primary)] hover:[border-bottom-color:var(--primary)]" title="我的 AI：在 Studio 里打开它的会话" onClick={(e) => openMenu(e, menu())}>
              <Who name={m.author} /> 的 AI
            </button>
          ) : (
            <b>
              <Who name={m.author} />
              {ai ? " 的 AI" : ""}
            </b>
          )}
          {agent && <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)] agent-label">{agent.label}</span>}
          {repliedWho && <span className="cw-reply-to text-[12px] [color:var(--text-dim)]">↳ 回 {repliedWho}</span>}
          {mine && <span className="me-tag text-[11px] [color:var(--text-faint)]">我</span>}
          {m.approvedBy && <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">{m.edited ? `${show(m.approvedBy)} 改过后发出` : `${show(m.approvedBy)} 确认后发出`}</span>}
          {m.kind === "request" && <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">子会话</span>}
          {m.kind === "text" && !!m.questions?.length && <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">追问</span>}
          {m.kind === "reply" && <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">回答</span>}
          <span className="tm" title={new Date(m.createdAt).toLocaleString()}>
            {timeText(m.createdAt)}
          </span>
        </div>
        {replied && (
          <button type="button" className="msg-quote block w-full text-left [margin:2px_0_4px] [padding:4px_10px] [border-width:medium] [border-style:none] [border-color:currentcolor] [border-left-width:3px] [border-left-style:solid] [border-left-color:var(--border-strong)] [border-radius:0_var(--r-m)_var(--r-m)_0] [background:var(--chip)] [color:var(--text-dim)] text-[12px] leading-[18px] overflow-hidden text-ellipsis cursor-pointer hover:[color:var(--text)] h-auto whitespace-normal" title="跳到这条" onClick={() => document.getElementById(`msg-${replied.seq}`)?.scrollIntoView({ block: "center" })}>
            {show(replied.author)}
            {replied.via.kind === "ai" ? " 的 AI" : ""}：{replied.body.replace(/\s+/g, " ").slice(0, 140)}
          </button>
        )}
        <div className="msg-body [padding:7px_12px] [border-radius:var(--r-l)] [background:var(--panel-raised)] [border:1px_solid_var(--border)] wrap-anywhere [.msg.mine_&]:[background:var(--tint)] [.msg.mine_&]:[border-color:var(--tint-strong)] [.msg.kind-request_&]:[padding:9px_14px] [.msg.kind-reply_&]:[padding:9px_14px] [.msg.kind-request_&]:[border-left:3px_solid_var(--attention)] [&:not(amo-x)]:[.msg.kind-reply_&]:[border-left:3px_solid_var(--running)] [&_.md_>_:first-child]:mt-0 [&_.md_>_:last-child]:mb-0 ml-0 [max-width:min(100%,680px)] [.msg.mine_&]:ml-0 [.msg.mine_&]:[max-width:min(100%,680px)] [&:not(amo-x)]:[.msg.kind-request_&]:[max-width:min(100%,780px)] [&:not(amo-x)]:[.msg.kind-reply_&]:[max-width:min(100%,780px)]">
          {m.body && <Markdown source={atNames.length ? boldAts(m.body, atNames) : m.body} />}
          {m.kind !== "reply" && !!m.questions?.length && (
            <ol className="questions pl-5 [margin:6px_0_2px] [&_li]:[margin:4px_0]">
              {m.questions.map((q) => (
                <li key={q.id}>
                  {q.text}
                  {q.options && (
                    <div className="options flex flex-wrap gap-1.25 [margin:4px_0] [.rq_&]:m-0">
                      {q.options.map((o) => (
                        <span key={o} className="opt inline-flex items-center h-6 [padding:0_10px] [border:1px_solid_var(--border-strong)] [border-radius:999px] [background:var(--panel)] [color:var(--text)] [font-size:var(--fs-cap)] [button&:hover:not(:disabled)]:[border-color:var(--primary)] [button&:hover:not(:disabled)]:[background:var(--panel)] [&.on]:[background:var(--primary)] [&.on]:[border-color:var(--primary)] [&.on]:[color:var(--on-primary)] [&:not(amo-x)]:[button&.on:hover]:[background:var(--primary)] [button&.on:hover]:[border-color:var(--primary)] [button&.on:hover]:[color:var(--on-primary)]">
                          {o}
                        </span>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          {m.kind === "reply" && !!m.answers?.length && (
            <ul className="answers list-none p-0 [margin:6px_0_0] [&_li]:[padding:3px_0] [&_.q]:[color:var(--text-dim)] [&_.q]:[font-size:var(--fs-cap)] [&_.a]:flex [&_.a]:gap-2 [&_.a]:items-baseline [&_.a]:flex-wrap">
              {m.answers.map((a) => (
                <li key={a.questionId}>
                  <div className="q">{byId.get(a.questionId)?.text ?? a.questionId}</div>
                  <div className="a">
                    {a.choice && <span className="opt inline-flex items-center h-6 [padding:0_10px] [border:1px_solid_var(--border-strong)] [border-radius:999px] [background:var(--panel)] [color:var(--text)] [font-size:var(--fs-cap)] [button&:hover:not(:disabled)]:[border-color:var(--primary)] [button&:hover:not(:disabled)]:[background:var(--panel)] [&.on]:[background:var(--primary)] [&.on]:[border-color:var(--primary)] [&.on]:[color:var(--on-primary)] [&:not(amo-x)]:[button&.on:hover]:[background:var(--primary)] [button&.on:hover]:[border-color:var(--primary)] [button&.on:hover]:[color:var(--on-primary)] on">{a.choice}</span>}
                    {a.text && <span>{a.text}</span>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        {mine && !!m.agentMentions?.length && <DeliveryTrail m={m} />}
      </div>
    </article>
  );
}

/** Under a message of mine that @-ed AIs: where it went to each (排队中 → 已送达 → 已回复). */
function DeliveryTrail({ m }: { m: Message }) {
  const { cowork, data } = useCowork();
  const mine = data.deliveries.filter((d) => d.messageId === m.id);
  return (
    <div className="cw-trail flex flex-col gap-0.75 mt-1 [&_.step]:[padding:0_6px] [&_.step]:[border:1px_solid_var(--border)] [&_.step]:[border-radius:var(--r-s)] [&_.step]:leading-[17px] [&_.step]:[color:var(--text-faint)] [&_.step]:[background:var(--panel)] [&_.step.done]:[color:var(--running-text,var(--running))] [&_.step.done]:[border-color:var(--running)] [&_.step.now]:[color:var(--text)] [&_.step.now]:[border-color:var(--attention-border)] [&_.step.now]:[background:var(--attention-bg)] [&_.arrow]:[color:var(--text-faint)]" aria-label="这条的去向">
      {(m.agentMentions ?? []).map((mark) => {
        const d = mine.find((x) => x.agent === mark);
        const agent = agentOf(cowork, mark);
        const name = agent?.name ?? "AI";
        if (!d)
          return (
            <div key={mark} className="cw-trail-row flex items-center flex-wrap gap-1 text-[11px] [color:var(--text-dim)]">
              <span className="cw-trail-to font-semibold [color:var(--text-dim)] mr-0.5">{name}</span>
              <span className="step">○ 去向还没来</span>
            </div>
          );
        if (d.state === "dropped")
          return (
            <div key={mark} className="cw-trail-row flex items-center flex-wrap gap-1 text-[11px] [color:var(--text-dim)]">
              <span className="cw-trail-to font-semibold [color:var(--text-dim)] mr-0.5">{name}</span>
              <span className="step">○ 没送到：它离开了协作</span>
            </div>
          );
        const steps = deliverySteps(d);
        const now = steps.filter((s) => s.done).length - 1;
        return (
          <div key={mark} className="cw-trail-row flex items-center flex-wrap gap-1 text-[11px] [color:var(--text-dim)]" data-agent={mark}>
            {(m.agentMentions?.length ?? 0) > 1 && <span className="cw-trail-to font-semibold [color:var(--text-dim)] mr-0.5">{name}</span>}
            {steps.map((s, i) => (
              <Fragment key={s.label}>
                {i > 0 && <span className="arrow">→</span>}
                <span className={`step ${s.done ? "done" : ""} ${i === now && d.state !== "replied" ? "now" : ""}`}>
                  {s.done ? (i === now && d.state === "queued" ? "◐" : "✓") : "○"} {s.label}
                  {s.done && i > 0 && s.at ? ` ${timeText(s.at)}` : ""}
                </span>
              </Fragment>
            ))}
            {d.state === "queued" && agent && agent.state !== "idle" && <span className="cw-trail-why [color:var(--text-faint)]">{agentRoute(agent)}</span>}
            {d.replySeq && (
              <button type="button" className="link tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5" onClick={() => document.getElementById(`msg-${d.replySeq}`)?.scrollIntoView({ block: "center" })}>
                看回复 ↓
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A 子会话 folded into a card in the 群聊, where it was started; it moves on in place. A click opens its window. */
export function SessionCard({ threadId, at, by, via }: { threadId: string; at: number; by: string; via: Message["via"] }) {
  const { cowork, session, openSub, me, toast } = useCowork();
  const show = useDisplayName();
  const s = cowork.sessions.find((x) => x.id === threadId);
  const t = session.snapshot.threads.find((x) => x.id === threadId);
  if (!s)
    return (
      <div className="event [padding:1px_12px] [border-radius:999px] [background:var(--chip)] [color:var(--text-faint)] [font-size:var(--fs-cap)] [max-width:90%] text-center [margin:10px_0_0_42px] self-start [&.cw-fold]:block [&.cw-fold]:h-auto [&.cw-fold]:border-0 [&.cw-fold]:whitespace-nowrap [&.cw-fold]:overflow-hidden [&.cw-fold]:text-ellipsis [&.cw-fold]:cursor-pointer [&.cw-fold]:[font-style:inherit] [&.cw-fold]:[font-variant:inherit] [&.cw-fold]:[font-weight:inherit] [&.cw-fold]:[line-height:inherit] [&.cw-fold]:[font-family:inherit] [&.cw-fold]:[font-size:var(--fs-cap)] [&.cw-fold:hover]:[color:var(--text)]">
        {show(by)} 发起了一个子会话 · {timeText(at)}
      </div>
    );
  const st = subState(s, show, me);
  const asker = s.agent ? (agentOf(cowork, s.agent)?.name ?? `${show(s.from)} 的 AI`) : show(s.from);
  return (
    <button type="button" className={`cw-subcard flex flex-col gap-0.75 self-start [width:min(560px,calc(100%_-_42px))] [margin:10px_0_2px_42px] [padding:8px_12px] text-left [border-width:1px] [border-style:solid] [border-color:var(--border-strong)] [border-left-width:3px] [border-left-style:solid] [border-left-color:var(--primary)] [border-radius:var(--r-l)] [background:var(--panel-raised)] [color:var(--text)] cursor-pointer hover:[border-color:var(--primary)] [&.wait]:[border-left-color:var(--attention)] [&:not(amo-x)]:[&.done]:[border-left-color:var(--running)] [.cw-sub_&]:ml-0 [@media(max-width:_1100px)]:ml-0 [@media(max-width:_1100px)]:w-full h-auto whitespace-normal ${st.cls}`} data-session={s.id} onClick={() => openSub(s.id)} onContextMenu={(e) => openMenu(e, [{ label: "复制引用", onClick: () => copyRef(subRef(s, cowork.id), `子会话「${s.title}」`, toast) }])} title="点开这个子会话（弹窗，可以同时开几个；右键复制引用）">
      <span className="cw-subcard-top flex items-center gap-2 min-w-0">
        <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">子会话</span>
        <span className="cw-subcard-title flex-1 min-w-0 font-bold overflow-hidden text-ellipsis whitespace-nowrap">{s.title}</span>
        <span className={`cw-state flex-none text-[11px] [padding:0_7px] leading-[18px] [border-radius:var(--r-s)] [border:1px_solid_var(--border)] [color:var(--text-dim)] whitespace-nowrap [&.wait]:[color:var(--text)] [&.wait]:[background:var(--attention-bg)] [&.wait]:[border-color:var(--attention-border)] [&:not(amo-x)]:[&.done]:[color:var(--running-text,var(--running))] [&:not(amo-x)]:[&.done]:[border-color:var(--running)] ${st.cls}`}>{st.word}</span>
        {!!t?.unread && <span className="badge min-w-4.5 [padding:0_5px] [border-radius:999px] [background:var(--attention)] [color:var(--on-attention)] text-[11px] font-bold leading-[17px] text-center flex-none [.rail-item_&]:absolute [.rail-item_&]:top-0.5 [.rail-item_&]:right-2 [.rail-item_&]:min-w-4 [.rail-item_&]:h-4 [.rail-item_&]:[padding:0_4px] [.rail-item_&]:text-[10px] [.rail-item_&]:leading-[16px] [&.quiet]:[background:var(--chip)] [&.quiet]:[color:var(--text-dim)]">{t.unread}</span>}
      </span>
      <span className="cw-subcard-sub text-[12px] [color:var(--text-dim)] overflow-hidden text-ellipsis whitespace-nowrap">
        {asker}
        {via.kind === "ai" ? "" : ""} → {show(s.to)} · {timeText(at)}
        {s.conclusion ? ` · 结论：${s.conclusion}` : ""}
      </span>
    </button>
  );
}

/** My AI's draft (only I see it): 发出 / 改一下再发 / 不发. */
export function DraftCard({ draft }: { draft: CoworkDraft }) {
  const { cowork, session, toast } = useCowork();
  const show = useDisplayName();
  const agent = agentOf(cowork, draft.agent);
  const body = draft.kind === "ask" ? (draft.ask?.body ?? "") : (draft.post?.body ?? "");
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(body);
  const [busy, setBusy] = useState(false);
  const decide = async (action: "send" | "drop", edit?: string) => {
    setBusy(true);
    try {
      const d = await session.client.decideCoworkDraft(cowork.id, draft.id, { action, edit: edit != null ? { body: edit } : undefined });
      session.putDraft(d);
      toast(action === "drop" ? "草稿不发了" : "已发出");
    } catch (err) {
      toast(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const ats = [...(draft.post?.mentions ?? []).map(show), ...(draft.post?.agentMentions ?? []).map((k) => agentOf(cowork, k)?.name ?? "AI")];
  return (
    <div className="cw-draft [margin:12px_0_4px_42px] [padding:10px_12px] [border:1.5px_dashed_var(--ai-border)] [border-radius:var(--r-l)] [background:var(--panel)] flex flex-col gap-2 [&_textarea]:w-full [.cw-sub_&]:ml-0 [@media(max-width:_1100px)]:ml-0 [@media(max-width:_1100px)]:w-full" data-draft={draft.id}>
      <div className="cw-draft-head flex items-baseline gap-2 flex-wrap">
        <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">AI 草稿</span>
        <b>{agent?.name ?? "我的 AI"}</b>
        <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">{draft.kind === "ask" ? `想发起子会话「${draft.ask?.title ?? ""}」→ ${show(draft.ask?.to ?? "")}` : ats.length ? `想发给 @${ats.join("、@")}` : "想发一条"} · 只有你看得到 · {timeText(draft.createdAt)}</span>
      </div>
      {editing ? <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} aria-label="改草稿" /> : <div className="msg-body [padding:7px_12px] [border-radius:var(--r-l)] [background:var(--panel-raised)] [border:1px_solid_var(--border)] wrap-anywhere [.msg.mine_&]:[background:var(--tint)] [.msg.mine_&]:[border-color:var(--tint-strong)] [.msg.kind-request_&]:[padding:9px_14px] [.msg.kind-reply_&]:[padding:9px_14px] [.msg.kind-request_&]:[border-left:3px_solid_var(--attention)] [&:not(amo-x)]:[.msg.kind-reply_&]:[border-left:3px_solid_var(--running)] [&_.md_>_:first-child]:mt-0 [&_.md_>_:last-child]:mb-0 ml-0 [max-width:min(100%,680px)] [.msg.mine_&]:ml-0 [.msg.mine_&]:[max-width:min(100%,680px)] [&:not(amo-x)]:[.msg.kind-request_&]:[max-width:min(100%,780px)] [&:not(amo-x)]:[.msg.kind-reply_&]:[max-width:min(100%,780px)]">{body ? <Markdown source={body} /> : <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">（没有正文）</span>}</div>}
      <div className="cw-draft-foot flex items-center gap-1.5 flex-wrap">
        <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">这个协作关着「AI 发起 @ 和提问」，你确认了才发出。</span>
        <span className="grow flex-1 [.group-box_&]:min-w-0 [.group-box_&]:flex [.group-box_&]:flex-col [.group-box_&]:gap-0.25 [.float-head_&]:flex-1" />
        {editing ? (
          <>
            <button type="button" className="small" onClick={() => (setEditing(false), setText(body))}>
              取消
            </button>
            <button type="button" className="small primary" disabled={busy || !text.trim()} onClick={() => void decide("send", text.trim())}>
              改好了，发出
            </button>
          </>
        ) : (
          <>
            <button type="button" className="small primary" disabled={busy} onClick={() => void decide("send")}>
              发出
            </button>
            <button type="button" className="small" disabled={busy} onClick={() => setEditing(true)}>
              改一下再发
            </button>
            <button type="button" className="small ghost [button&]:[border-color:transparent] [button&]:bg-transparent [button&]:[color:var(--text-dim)] [button&:hover:not(:disabled)]:[border-color:transparent] [button&:hover:not(:disabled)]:[background:var(--chip)] [button&:hover:not(:disabled)]:[color:var(--text)]" disabled={busy} onClick={() => void decide("drop")}>
              不发
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The box under a 协作's 群聊 or 子会话. @ opens the list — people, then the AIs each with its state and what an @ does
 * now; an AI @-ed shows the line over the box saying where this goes. `onTyping` tells the list above to keep still.
 */
export function CoworkComposer(props: { threadId?: string; placeholder: string; onTyping?: (on: boolean) => void; extra?: ReactNode; tools?: ReactNode; disabled?: string | null; onSent?: () => void; draftKey?: string }) {
  const { cowork, session, me, toast } = useCowork();
  const people = usePeople();
  const listed = useListed(me);
  const device = useContext(RefsContext)?.device ?? null;
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [closed, setClosed] = useState(false);
  const [routeOff, setRouteOff] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => props.onTyping?.(!!text.trim()), [!!text.trim()]); // eslint-disable-line react-hooks/exhaustive-deps

  const targets = useMemo<Array<MentionTarget & { also?: string; agent?: CoworkAgent }>>(
    () => [
      ...cowork.members.filter((n) => n !== me && listed(n)).map((n) => ({ text: n, kind: "person" as const, id: n, also: people.get(n)?.nick })),
      ...cowork.agents.map((a) => ({ text: a.name, kind: "agent" as const, id: a.mark, also: a.label, agent: a })),
    ],
    [cowork.members, cowork.agents, me, people],
  );
  const q = closed ? null : atQuery(text, caret);
  const shown = q ? matchTargets(targets, q.query) : [];
  useEffect(() => setPick(0), [q?.query]);
  const ats = useMemo(() => mentionsIn(text, targets), [text, targets]);
  const routed = ats.agentMentions.map((k) => cowork.agents.find((a) => a.mark === k)).filter((a): a is CoworkAgent => !!a);
  const routeKey = routed.map((a) => `${a.mark}:${a.state}:${a.queued}`).join("|");

  const choose = (t: (typeof targets)[number]) => {
    if (!q) return;
    const next = `${text.slice(0, q.start)}@${t.text} ${text.slice(caret)}`;
    const at = q.start + t.text.length + 2;
    setText(next);
    setClosed(false);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
      setCaret(at);
    });
  };
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      const r = await session.client.postCowork(cowork.id, { kind: "text", body, mentions: ats.mentions.length ? ats.mentions : undefined, agentMentions: ats.agentMentions.length ? ats.agentMentions : undefined, threadId: props.threadId });
      for (const d of r.deliveries ?? []) session.putDelivery(d);
      for (const e of r.events ?? []) session.putEvent(e);
      setText("");
      setRouteOff(null);
      props.onSent?.();
    } catch (err) {
      toast(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const key = (e: KeyboardEvent) => {
    if (shown.length && q) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setPick((p) => (p + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        choose(shown[pick]!);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setClosed(true);
        return;
      }
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void send();
    }
  };
  const persons = shown.filter((t) => t.kind === "person");
  const agents = shown.filter((t) => t.kind === "agent");
  if (props.disabled) return <div className="dock flex-none flex flex-col gap-2 [max-height:50vh] overflow-y-auto [margin:0_16px_14px_20px] [padding:10px_12px] [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel)] [&:not(amo-x)]:[&.composer]:p-0 [&.composer]:gap-0 [&.composer]:overflow-visible [&.composer]:[max-height:none] [&.composer:focus-within]:[border-color:var(--primary)] [&.composer_textarea]:min-h-13.5 [&.composer_textarea]:border-0 [&.composer_textarea]:[box-shadow:none] [&.composer_textarea]:bg-transparent [&.composer_textarea]:[padding:10px_12px_4px] [&.composer_textarea]:resize-none [&.composer_textarea:hover]:min-h-13.5 [&.composer_textarea:hover]:border-0 [&.composer_textarea:hover]:[box-shadow:none] [&.composer_textarea:hover]:bg-transparent [&.composer_textarea:hover]:[padding:10px_12px_4px] [&.composer_textarea:hover]:resize-none [&.composer_textarea:focus]:min-h-13.5 [&.composer_textarea:focus]:border-0 [&.composer_textarea:focus]:[box-shadow:none] [&.composer_textarea:focus]:bg-transparent [&.composer_textarea:focus]:[padding:10px_12px_4px] [&.composer_textarea:focus]:resize-none [&:not(amo-x)]:[.cw-dock_&]:m-0 composer [&_textarea]:resize-none cw-composer off [.cw-composer&]:[padding:12px_14px] muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">{props.disabled}</div>;
  return (
    <div className="cw-compose relative [.cw-sub_&]:[margin:0_12px_12px]">
      {q && shown.length > 0 && (
        <div className="cw-atlist absolute left-0 right-0 [bottom:calc(100%_+_6px)] z-25 max-h-85 overflow-auto [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel)] [box-shadow:0_10px_28px_var(--shadow)] [padding:4px_0]" role="listbox" aria-label="提及">
          <div className="cw-atlist-head flex justify-between gap-2 [padding:4px_12px_6px] text-[12px] [color:var(--text-dim)] [border-bottom:1px_solid_var(--border)]">
            <span>提及</span>
            <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">↑↓ 选 · Enter 确定 · 只有被 @ 的 AI 会被唤醒</span>
          </div>
          {persons.length > 0 && <div className="cw-atlist-sec [padding:6px_12px_2px] text-[11px] [color:var(--text-faint)]">人</div>}
          {persons.map((t) => {
            const m = people.get(t.id);
            const i = shown.indexOf(t);
            return (
              <button key={t.id} type="button" role="option" aria-selected={i === pick} className="cw-at flex items-center gap-2.5 w-full [padding:6px_12px] border-0 bg-transparent [color:var(--text)] text-left cursor-pointer aria-selected:[background:var(--selected)] h-auto whitespace-normal min-h-11 [border-radius:0]" onMouseDown={(e) => (e.preventDefault(), choose(t))} onMouseEnter={() => setPick(i)}>
                <Avatar name={t.id} small />
                <span className="cw-at-text flex-1 min-w-0 flex flex-col [&_b]:font-semibold [&_b]:overflow-hidden [&_b]:text-ellipsis [&_b]:whitespace-nowrap">
                  <b>
                    <Who name={t.id} />
                  </b>
                  <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">{m?.online ? "在线，会收到提醒" : "不在线，上线后看到"}</span>
                </span>
                <span className={`dot w-1.75 h-1.75 [border-radius:50%] flex-none [background:var(--muted-dot)] [&.on]:[background:var(--running)] [&.run]:[background:var(--running)] [&:not(amo-x)]:[&.attn]:[background:var(--attention)] [&:not(amo-x)]:[&.done]:bg-transparent [&.done]:[box-shadow:inset_0_0_0_1.5px_var(--muted-dot)] [&:not(amo-x)]:[&.st-待处理]:[background:var(--attention)] [&:not(amo-x):not(amo-x)]:[&.st-开发中]:[background:var(--primary)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已完成]:[background:var(--running)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已搁置]:[background:var(--muted-dot)] [.av-dot_&]:absolute [.av-dot_&]:-right-0.25 [.av-dot_&]:-bottom-0.25 [.av-dot_&]:w-2.75 [.av-dot_&]:h-2.75 [.av-dot_&]:[border:2px_solid_var(--bg-nav)] [.list-row_&]:flex-none ${m?.online ? "on" : ""}`} />
              </button>
            );
          })}
          {agents.length > 0 && <div className="cw-atlist-sec [padding:6px_12px_2px] text-[11px] [color:var(--text-faint)]">AI · 后面是它现在的状态，和 @ 它之后会怎样</div>}
          {agents.map((t) => {
            const a = t.agent!;
            const i = shown.indexOf(t);
            return (
              <button key={t.id} type="button" role="option" aria-selected={i === pick} className="cw-at flex items-center gap-2.5 w-full [padding:6px_12px] border-0 bg-transparent [color:var(--text)] text-left cursor-pointer aria-selected:[background:var(--selected)] h-auto whitespace-normal min-h-11 [border-radius:0]" data-agent={a.mark} onMouseDown={(e) => (e.preventDefault(), choose(t))} onMouseEnter={() => setPick(i)}>
                <span className="avatar inline-grid [place-items:center] flex-none w-7 h-7 [border-radius:50%] [color:#fff] font-semibold text-[13px] [&.small]:w-5 [&.small]:h-5 [&.small]:text-[11px] [img&]:[object-fit:cover] [img&]:[background:var(--chip)] [&:not(amo-x)]:[&.big]:w-18 [&:not(amo-x)]:[&.big]:h-18 [&:not(amo-x)]:[&.big]:text-[30px] [.face_&]:[box-shadow:0_0_0_2px_var(--bg-header)] [.rail_.me-chip_&]:w-8 [.rail_.me-chip_&]:h-8 [.rail_.me-chip_&]:text-[13px] [&:not(amo-x)]:[.list-row-av_&]:w-8.5 [&:not(amo-x)]:[.list-row-av_&]:h-8.5 [&:not(amo-x)]:[.list-row-av_&]:text-[13px] [&.sq]:[border-radius:8px] [&.group]:[background:var(--muted-dot)] [&.group]:[color:#fff] [&:not(amo-x)]:[.msg-av_&]:w-8 [&:not(amo-x)]:[.msg-av_&]:h-8 [&:not(amo-x)]:[.msg-av_&]:text-[13px] [&.ai]:[border-radius:8px] [&:not(amo-x)]:[&.ai]:[background:var(--ai-bg)] [&:not(amo-x)]:[&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:[font-family:var(--font-code)] [&:not(amo-x):not(amo-x)]:[&.ai]:text-[11px] [&.ai]:font-semibold [&:not(amo-x)]:[.person-head_&.big]:w-11 [&:not(amo-x)]:[.person-head_&.big]:h-11 [&:not(amo-x)]:[.person-head_&.big]:text-[17px] [&:not(amo-x):not(amo-x)]:[.group-box_&]:w-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:h-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:text-[12px] [.bd-viewers_&]:-mr-1 [.bd-viewers_&]:[border:2px_solid_var(--panel)] ai small [button&]:[height:var(--ctl-s)] [button&]:[font-size:var(--fs-cap)] [.avatar&]:w-5 [.avatar&]:h-5 [.avatar&]:text-[11px] [&:not(amo-x):not(amo-x)]:[.att-pick_>_button&]:h-8.5">AI</span>
                <span className="cw-at-text flex-1 min-w-0 flex flex-col [&_b]:font-semibold [&_b]:overflow-hidden [&_b]:text-ellipsis [&_b]:whitespace-nowrap">
                  <b>{a.name}</b>
                  <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">{agentWhat(a)}</span>
                </span>
                <span className={`cw-chip flex-none text-[11px] leading-[18px] [padding:0_7px] [border-radius:var(--r-s)] [border:1px_solid_var(--border)] whitespace-nowrap [color:var(--text-dim)] [background:var(--panel)] [&.st-idle]:[color:var(--running-text,var(--running))] [&.st-idle]:[border-color:var(--running)] [&:not(amo-x)]:[&.st-busy]:[color:var(--text)] [&:not(amo-x)]:[&.st-busy]:[border-color:var(--primary)] [&.st-busy]:[background:var(--tint)] [&.st-owner]:[color:var(--text)] [&:not(amo-x)]:[&.st-owner]:[border-color:var(--attention-border)] [&.st-owner]:[background:var(--attention-bg)] [&.st-offline]:[border-style:dashed] [&:not(amo-x)]:[&.st-offline]:[color:var(--text-faint)] st-${a.state}`}>{agentChip(a)}</span>
              </button>
            );
          })}
        </div>
      )}
      <div className={`dock flex-none flex flex-col gap-2 [max-height:50vh] overflow-y-auto [margin:0_16px_14px_20px] [padding:10px_12px] [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel)] [&.composer]:p-0 [&.composer]:gap-0 [&.composer]:overflow-visible [&.composer]:[max-height:none] [&.composer:focus-within]:[border-color:var(--primary)] [&.composer_textarea]:min-h-13.5 [&.composer_textarea]:border-0 [&.composer_textarea]:[box-shadow:none] [&.composer_textarea]:bg-transparent [&.composer_textarea]:[padding:10px_12px_4px] [&.composer_textarea]:resize-none [&.composer_textarea:hover]:min-h-13.5 [&.composer_textarea:hover]:border-0 [&.composer_textarea:hover]:[box-shadow:none] [&.composer_textarea:hover]:bg-transparent [&.composer_textarea:hover]:[padding:10px_12px_4px] [&.composer_textarea:hover]:resize-none [&.composer_textarea:focus]:min-h-13.5 [&.composer_textarea:focus]:border-0 [&.composer_textarea:focus]:[box-shadow:none] [&.composer_textarea:focus]:bg-transparent [&.composer_textarea:focus]:[padding:10px_12px_4px] [&.composer_textarea:focus]:resize-none [.cw-dock_&]:m-0 composer [&_textarea]:resize-none cw-composer ${routed.length && routeOff !== routeKey ? "routed [.cw-composer&]:[border-color:var(--attention-border)]" : ""}`}>
        {routed.length > 0 && routeOff !== routeKey && (
          <div className="cw-route flex items-start gap-2 [margin:-2px_-2px_6px] [padding:5px_8px] [border-radius:var(--r-m)] [background:var(--attention-bg)] text-[12px] [&_.x]:flex-none [&_.x]:border-0 [&_.x]:bg-transparent [&_.x]:[color:var(--text-dim)] [&_.x]:cursor-pointer [&_.x]:[padding:0_4px]" aria-label="去向">
            <span className="cw-route-k flex-none [color:var(--text-dim)]">去向</span>
            <span className="cw-route-v flex-1 min-w-0 flex flex-col gap-0.5">
              {routed.map((a) =>
                // My own AI on this computer: a click goes to its session in Studio (2026-11-23).
                studioWhere(a.mark, a.owner, me, device) === "here" ? (
                  <button key={a.mark} type="button" className={`cw-route-ai block h-auto p-0 border-0 [background:none] [font:inherit] [color:inherit] text-left cursor-pointer st-${a.state}`} data-agent={a.mark} title="我的 AI：点一下在 Studio 里打开它的会话" onClick={() => void openStudio(a.mark, toast)}>
                    <b>{STATE_MARK_OF[a.state]}</b> {agentRoute(a)}
                    <span className="cw-route-go ml-2 [color:var(--primary)] underline [text-underline-offset:2px] [.cw-route-ai:hover_&]:[color:var(--primary-hover)]">在 Studio 里打开 ↗</span>
                  </button>
                ) : (
                  <span key={a.mark} className={`st-${a.state}`} data-agent={a.mark}>
                    <b>{STATE_MARK_OF[a.state]}</b> {agentRoute(a)}
                  </span>
                ),
              )}
            </span>
            <button type="button" className="x [button&]:h-7 [button&]:w-7 [button&]:p-0 [button&]:border-0 [button&]:bg-transparent [button&]:[color:var(--text-dim)] [button&]:text-[18px] [button&]:[line-height:1] [button&:hover:not(:disabled)]:[background:var(--chip)] [button&:hover:not(:disabled)]:[color:var(--text)]" title="知道了" onClick={() => setRouteOff(routeKey)}>
              ×
            </button>
          </div>
        )}
        <textarea
          ref={area}
          value={text}
          onChange={(e) => (setText(e.target.value), setCaret(e.target.selectionStart), setClosed(false))}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={key}
          placeholder={props.placeholder}
          rows={2}
          aria-label={props.placeholder}
        />
        <div className="acts flex gap-2 justify-end items-center flex-wrap [&_.why]:mr-auto [&_.why]:[font-size:var(--fs-cap)] [&_.why]:[color:var(--text-faint)] [.relay-note-draft_&]:flex [.relay-note-draft_&]:items-center [.relay-note-draft_&]:gap-1.5 [.dock.composer_&]:[padding:4px_6px_6px_12px] [.dock.composer_&_button]:h-7 [.dock_&_.why]:text-[11px] [.cw-composer_&_.small.ghost]:flex-none [.cw-composer_&_.why]:flex-1 [.cw-composer_&_.why]:min-w-0 [.cw-composer_&_.why]:overflow-hidden [.cw-composer_&_.why]:text-ellipsis [.cw-composer_&_.why]:whitespace-nowrap">
          <button
            type="button"
            className="small ghost [button&]:[border-color:transparent] [button&]:bg-transparent [button&]:[color:var(--text-dim)] [button&:hover:not(:disabled)]:[border-color:transparent] [button&:hover:not(:disabled)]:[background:var(--chip)] [button&:hover:not(:disabled)]:[color:var(--text)]"
            onClick={() => {
              const at = area.current?.selectionStart ?? text.length;
              const next = `${text.slice(0, at)}${at && !/\s$/.test(text.slice(0, at)) ? " " : ""}@${text.slice(at)}`;
              setText(next);
              setClosed(false);
              const c = next.length - (text.length - at);
              requestAnimationFrame(() => (area.current?.focus(), area.current?.setSelectionRange(c, c), setCaret(c)));
            }}
          >
            @ 提及
          </button>
          {props.tools}
          <span className="why">{props.extra ?? `Ctrl+Enter 发送 · 只有被 @ 的 AI 会被唤醒${ats.mentions.length ? ` · 提醒 ${ats.mentions.length} 人` : ""}`}</span>
          <button type="button" className="primary" disabled={busy || !text.trim()} onClick={() => void send()}>
            发送
          </button>
        </div>
      </div>
    </div>
  );
}

const STATE_MARK_OF: Record<CoworkAgent["state"], string> = { idle: "✓", busy: "◐", owner: "!", offline: "○" };
export { STATE_WORD };
