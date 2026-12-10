import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "../orca/components/ui/button.js";
import { flushSync } from "react-dom";
import { fromMember, inTurn, itemKey, originLabel, originWord, splitLeadTalk, type DecisionRequest, type LeadTalk, type Session, type SessionItem, type SquadGiven, type SquadView } from "@amo-studio/protocol";
import { REVEAL_ITEM_EVENT } from "../chat/Transcript.js";
import { call, type HostLink } from "../host/client.js";
import { Markdown } from "../lib/markdown.js";
import { relativeTime } from "../lib/status.js";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";
import { revealRow } from "../task/revealRow.js";
import { answeredEvents, rowKey, talkRows, withTold, type TalkEvent, type TalkRow } from "./leadTalk.js";
import { OPEN_FEED_EVENT } from "./LeadWords.js";

// 小队动态 (R4-14 第 2 步, 2026-12-08, plans/done/lead-talk.md 「B」): one line over the 领队's conversation — what its 队员 last sent or
// it last wrote about them — that opens to a row per 事项, each with every message whole. 全部按时间看 is the conversation as it
// was before: every turn in its place.

const ALL = "amo.leadTalkAll";
const SEEN = "amo.leadTalkSeen";
const ROWS = 12;

const readMap = (key: string): Record<string, unknown> => {
  const v = readStoredJson(key);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
};
/** Kept per 领队, the last hundred of them. */
const keep = (key: string, leadId: string, value: unknown) => {
  const { [leadId]: _old, ...rest } = readMap(key);
  writeStoredJson(key, Object.fromEntries([...Object.entries(rest), [leadId, value]].slice(-100)));
};

export interface LeadTalkView {
  squad: SquadView;
  talk: LeadTalk;
  /** What the conversation shows now, with the 领队告诉你 cards. */
  shown: readonly SessionItem[];
  reading: boolean;
  setReading(reading: boolean): void;
  all: boolean;
  setAll(all: boolean): void;
}

/** A 领队's conversation told apart; null for any other session, and while no 队员 has written. */
export function useLeadTalk(squad: SquadView | undefined, session: Session | null, sessions: readonly Session[], items: readonly SessionItem[]): LeadTalkView | null {
  const leadId = squad?.lead.sessionId ?? "";
  const [reading, setReading] = useState(false);
  const [all, setAllState] = useState(() => readMap(ALL)[leadId] === true);
  useEffect(() => { setAllState(readMap(ALL)[leadId] === true); setReading(false); }, [leadId]);
  // By the ids alone: the 小队 and the sessions are new objects each time anything in Studio changes.
  const members = squad ? [...squad.sessions.map((p) => `${p.sessionId} ${p.role}`), ...sessions.filter((s) => s.startedBy === leadId).map((s) => s.id)].join(",") : "";
  const isMember = useMemo(() => (squad ? fromMember(squad, sessions) : null), [members]); // eslint-disable-line react-hooks/exhaustive-deps
  const running = !!session && inTurn(session.status);
  const talk = useMemo(() => (isMember ? splitLeadTalk(items, isMember, running) : null), [items, isMember, running]);

  const told = squad?.lead.told;
  const toldId = told?.map((t) => `${t.key} ${t.at}`).join("|") ?? "";
  const shown = useMemo(() => withTold(all || !talk ? items : talk.chat, told ?? []), [items, talk, all, toldId]); // eslint-disable-line react-hooks/exhaustive-deps -- the cards by content

  // Going to a row the chat does not have (a search hit, a 书签, 批注, 看这一轮): everything is shown first.
  const now = useRef({ talk, all });
  now.current = { talk, all };
  useEffect(() => {
    const onReveal = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (now.current.all || !now.current.talk?.hidden.has(id)) return;
      // Drawn at once, so that the Transcript can unfold it before whoever asked looks again.
      const again = () => window.dispatchEvent(new CustomEvent(REVEAL_ITEM_EVENT, { detail: id }));
      flushSync(() => setAllState(true));
      if (now.current.all) again();
      else requestAnimationFrame(() => requestAnimationFrame(again));
    };
    window.addEventListener(REVEAL_ITEM_EVENT, onReveal);
    return () => window.removeEventListener(REVEAL_ITEM_EVENT, onReveal);
  }, []);

  return useMemo(
    () =>
      squad && talk
        ? {
            squad,
            talk,
            shown,
            all, reading, setReading,
            setAll: (v) => {
              setAllState(v);
              keep(ALL, leadId, v);
            },
          }
        : null,
    [squad, talk, shown, toldId, all, leadId, reading],
  );
}

/** Its first line, without the heads Studio writes over a report. */
const oneLine = (text: string) => text.replace(/^【[^】\n]*】[^\n]*\n+/, "").replace(/^(交接了|卡住了)(?:（handoff_submit）)?：\n+/, "$1：").replace(/[#*`>]/g, "").split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? "";

const eventMark = (e: TalkEvent): { mark: string; tone: string } =>
  e.kind !== "wrote" ? { mark: "›", tone: "rest" } : e.origin?.kind === "report" ? (e.origin.state === "failed" ? { mark: "✕", tone: "bad" } : e.origin.state === "stopped" ? { mark: "○", tone: "rest" } : { mark: "✓", tone: "done" }) : { mark: "?", tone: "rest" };

/** `name`: the row's 队员, which a message of a 事项 is named by (R5-8: 「R2 · 旧数据迁移 结果 #5」, not its session's title). */
const eventLabel = (e: TalkEvent, name: string): string =>
  e.kind === "given"
    ? "领队交代"
    : e.kind === "told"
      ? "领队告诉你"
      : e.kind === "reply"
        ? "领队的回复"
        : e.kind === "answered"
          ? "你回答了它的问题（直接给了它，领队没被叫醒）"
          : `${e.origin ? (e.origin.sessionId ? `${name} ${originWord(e.origin)}` : originLabel(e.origin)) : "队员"}${e.read === false ? "（领队还没读到）" : ""}`;

export function LeadFeed({ link, view, sessions, onJump }: { link: HostLink; view: LeadTalkView; sessions: readonly Session[]; onJump(sessionId: string): void }) {
  const { squad, talk, all, setAll } = view;
  const leadId = squad.lead.sessionId;
  const rows = useMemo(() => talkRows(talk, squad, sessions, squad.lead.told), [talk, squad, sessions]);
  const { reading: open, setReading: setOpen } = view;
  useEffect(() => { const reveal = () => setOpen(false); window.addEventListener(REVEAL_ITEM_EVENT, reveal); return () => window.removeEventListener(REVEAL_ITEM_EVENT, reveal); }, []);
  useEffect(() => { const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) setOpen(false); }; window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key); }, []);
  const [row, setRow] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  // What came since it was last opened; the first time, what is there already is not new.
  const [seen, setSeen] = useState<string>(() => (typeof readMap(SEEN)[leadId] === "string" ? (readMap(SEEN)[leadId] as string) : ""));
  const latest = rows[0];
  const newest = latest?.at ?? "";
  useEffect(() => {
    if (newest && (open || !seen) && newest > seen) {
      setSeen(newest);
      keep(SEEN, leadId, newest);
    }
  }, [open, newest, seen, leadId]);
  // What was new as it was opened stays marked until it is closed.
  const [since, setSince] = useState(seen);
  const toggle = () => {
    if (!open) setSince(seen);
    setOpen(!open);
  };
  // (What the 领队 told the person is in the chat itself.)
  const fresh = seen ? rows.filter((r) => r.at > seen && r.events.some((e) => e.kind !== "told")).length : 0;
  const box = useRef<HTMLDivElement>(null);
  // From a 领队告诉你 card or 小结: at that 事项.
  const rowsNow = useRef(rows);
  rowsNow.current = rows;
  const begin = useRef(() => undefined as void);
  begin.current = () => setSince(seen);
  useEffect(() => {
    const onOpen = (e: Event) => {
      const to = (e as CustomEvent<{ leadId: string; rows: string[]; item?: string }>).detail;
      if (to.leadId !== leadId) return;
      begin.current();
      setOpen(true);
      setMore(true);
      setRow((rowsNow.current.find((r) => to.rows.includes(r.key)) ?? rowsNow.current.find((r) => to.item && itemKey(r.name) === to.item))?.key ?? null);
    };
    window.addEventListener(OPEN_FEED_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_FEED_EVENT, onOpen);
  }, [leadId]);

  const last = latest?.events.at(-1);
  const shown = more ? rows : rows.slice(0, ROWS);
  return (
    <div className="lead-feed" data-reading={open || undefined} ref={box} data-testid="lead-feed">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2" role="group" aria-label="阅读方式">
        <Button variant={!open && !all ? "secondary" : "ghost"} size="xs" aria-pressed={!open && !all} onClick={() => { setOpen(false); setAll(false); }} data-testid="lead-chat-tab">聊天</Button>
        <Button variant={open ? "secondary" : "ghost"} size="xs" aria-expanded={open} onClick={toggle} data-testid="lead-feed-toggle">动态{fresh ? ` · ${fresh} 件新的` : ""}</Button>
        <Button className="ml-auto" variant={all ? "secondary" : "ghost"} size="xs" aria-pressed={all} onClick={() => { setOpen(false); setAll(!all); }} data-testid="lead-feed-all">{all ? "只看聊天" : "全部按时间看"}</Button>
      </div>
      {open && (
        <div className="lead-feed-drop" data-testid="lead-feed-drop">
          {!shown.length && <p className="p-4 text-sm text-muted-foreground">还没有队员往来。之后交代、回报和回复会按事项显示在这里。</p>}
          {shown.map((r) => (
            <FeedRow
              key={r.key}
              link={link}
              squad={squad}
              r={r}
              fresh={!!since && r.at > since}
              open={row === r.key}
              onOpen={() => setRow(row === r.key ? null : r.key)}
              onTurn={(itemId) => {
                setOpen(false);
                setAll(true);
                window.setTimeout(() => revealRow(itemId, 12), 60);
              }}
              onJump={(id) => {
                setOpen(false);
                onJump(id);
              }}
            />
          ))}
          {shown.length < rows.length && (
            <button type="button" className="lead-more" onClick={() => setMore(true)} data-testid="lead-feed-more">
              还有 {rows.length - shown.length} 件更早的
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function FeedRow({ link, squad, r, fresh, open, onOpen, onTurn, onJump }: { link: HostLink; squad: SquadView; r: TalkRow; fresh: boolean; open: boolean; onOpen(): void; onTurn(itemId: string): void; onJump(sessionId: string): void }) {
  // What the 领队 told it is in that session's own rows: read once the row is opened.
  const [retry, setRetry] = useState(0);
  const [given, setGiven] = useState<SquadGiven[] | "failed" | null>(null);
  useEffect(() => {
    if (!open || !r.sessionId) return;
    let live = true;
    call(link, "GET /api/desk/members/:sessionId/given", { sessionId: r.sessionId }).then(
      (list) => live && setGiven(list),
      () => live && setGiven("failed"),
    );
    return () => {
      live = false;
    };
  }, [open, r.sessionId, r.at, link, retry]);
  // The cards it put to the person itself (R5-8): the 领队 never heard the answers, so they are shown here.
  const [cards, setCards] = useState<DecisionRequest[]>([]);
  useEffect(() => {
    if (!open || !r.sessionId) return;
    let live = true;
    call(link, "GET /api/decisions", {}, undefined, { sessionId: r.sessionId }).then(
      (list) => live && setCards(list),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [open, r.sessionId, r.at, link, retry]);
  // A long one opens at what came last, not at what it was told at first.
  const body = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (!open) placed.current = false;
    if (!open || placed.current || (r.sessionId && given === null)) return;
    placed.current = true;
    const drop = body.current?.closest<HTMLElement>(".lead-feed-drop");
    const to = [...(body.current?.querySelectorAll<HTMLElement>('[data-kind="wrote"]') ?? [])].at(-1);
    if (!drop || !to || to.offsetTop + to.offsetHeight < drop.clientHeight) return;
    const head = body.current!.previousElementSibling as HTMLElement;
    drop.scrollTop += to.getBoundingClientRect().top - drop.getBoundingClientRect().top - head.offsetHeight - 4;
  }, [open, given, r.sessionId]);
  const last = r.events.at(-1);
  const wrote = r.events.findLast((e) => e.kind === "wrote");
  const { mark, tone } = r.running ? { mark: "●", tone: "run" } : wrote ? eventMark(wrote) : { mark: "›", tone: "rest" };
  const events = [...r.events, ...answeredEvents(cards, squad, r), ...(Array.isArray(given) && r.sessionId ? given.filter((g) => rowKey(squad, r.sessionId!, g.at) === r.key).map((g): TalkEvent => ({ id: g.id, at: g.at, kind: "given", text: g.text })) : [])].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <section className="lead-feed-item" data-testid="lead-feed-row" data-open={open || undefined}>
      <button type="button" className="lead-feed-head" aria-expanded={open} onClick={onOpen}>
        <span className={`sq-stand ${tone}`}>
          <span className="sq-mark" aria-hidden="true">
            {mark}
          </span>
        </span>
        <span className="lead-feed-name">{r.name}</span>
        {fresh && <span className="lead-feed-new">新</span>}
        <span className="lead-feed-text">{r.running ? "领队正在处理…" : open ? "" : last ? `${last.kind === "reply" || last.kind === "told" ? "领队：" : ""}${oneLine(last.text)}` : ""}</span>
        <span className="sq-time">{relativeTime(r.at)}</span>
      </button>
      {open && (
        <div className="lead-feed-body" ref={body}>
          {(given === "failed" || (!r.sessionId && wrote)) && <p className="lead-feed-note">这个队员的会话读不到了（可能删掉了），领队交代它的话看「全部按时间看」。{given === "failed" && <Button variant="outline" size="xs" onClick={() => setRetry(n => n + 1)}>重试</Button>}</p>}
          {events.map((e) => (
            <article key={e.id} className={`lead-feed-event ${e.kind}`} data-testid="lead-feed-event" data-kind={e.kind}>
              <div className="lead-feed-who">
                <b>{eventLabel(e, r.name)}</b>
                <span className="sq-time">{new Date(e.at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                {e.itemId && e.kind === "reply" && (
                  <button type="button" className="link-btn" onClick={() => onTurn(e.itemId!)} title="到「全部按时间看」里的这一轮：思考、工具调用都在" data-testid="lead-feed-turn">
                    看这一轮的完整过程
                  </button>
                )}
              </div>
              <Markdown source={e.text} />
            </article>
          ))}
          {r.sessionId && (
            <button type="button" className="link-btn" onClick={() => onJump(r.sessionId!)} data-testid="lead-feed-open-session">
              看这个队员自己的对话
            </button>
          )}
        </div>
      )}
    </section>
  );
}
