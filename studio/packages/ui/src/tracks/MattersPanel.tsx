import { useEffect, useMemo, useState } from "react";
import type { DecisionRequest, Session, SessionItem, TeamThread } from "@amo-studio/protocol";
import { matterMark, sessionMatters, type Matter } from "./matters.js";

// 事项清单 (2026-11-15, plans/collab-framework.md; behind 设置 → 测试功能 → 脉络): beside the conversation, the small
// loops the session in front has going — whom it asked through 中转 and for how long, which sub-session runs, what
// waits for the person — and the ones that ended. A click goes to where it stands: the row in this conversation, or
// the session that works on it.

/** How many ended matters show before 「再看 N 件」. */
const ENDED_SHOWN = 5;

export function MattersPanel({ session, sessions, threads, items, decisions, onReveal, onOpen }: {
  session: Session;
  sessions: readonly Session[];
  threads: readonly TeamThread[];
  items: readonly SessionItem[];
  decisions: readonly DecisionRequest[];
  /** Shows a row of this conversation. */
  onReveal(itemId: string): void;
  /** Goes to another session of the task. */
  onOpen(sessionId: string): void;
}) {
  // 「等了 N 分钟」 moves on while nothing else changes.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const matters = useMemo(() => sessionMatters({ session, sessions, threads, items, decisions, now }), [session, sessions, threads, items, decisions, now]);
  const [all, setAll] = useState(false);
  const open = matters.filter((m) => m.open);
  const ended = matters.filter((m) => !m.open);
  const go = (m: Matter) => (m.itemId ? onReveal(m.itemId) : m.sessionId ? onOpen(m.sessionId) : undefined);
  const row = (m: Matter) => {
    const reach = m.itemId ? "点一下看对话里的这一条" : m.sessionId ? "点一下去这个会话" : "";
    return (
      <button key={m.key} type="button" className={`matter flex items-start gap-2 w-full [padding:6px_8px] [border:1px_solid_var(--border)] [border-radius:8px] [background:var(--panel)] [color:inherit] [font:inherit] text-left cursor-pointer enabled:hover:[border-color:var(--text-dim)] disabled:cursor-default [&.you]:[border-color:var(--attention-border)] [&.you]:[background:var(--attention-bg)] [&.failed]:[border-color:var(--attention-border)] [&.failed]:[background:var(--attention-bg)] [&:not(amo-x)]:[&.done]:bg-transparent ${m.state}`} disabled={!reach} title={[m.title, m.note, reach].filter(Boolean).join("\n")} onClick={() => go(m)} data-testid="matter" data-kind={m.kind} data-state={m.state}>
        <span className="matter-mark flex-none w-3.5 font-bold leading-[18px] text-center [color:var(--text-dim)] [.matter.you_&]:[color:var(--attention)] [.matter.failed_&]:[color:var(--attention)]" aria-hidden="true">
          {matterMark(m.state)}
        </span>
        <span className="matter-text flex flex-col min-w-0">
          <span className="matter-title text-[13px] leading-[18px] overflow-hidden text-ellipsis [display:-webkit-box] [-webkit-line-clamp:2] [-webkit-box-orient:vertical] wrap-anywhere [.matter.done_&]:[color:var(--text-dim)]">{m.title}</span>
          <span className="matter-note text-[12px] leading-[17px] [color:var(--text-dim)] wrap-anywhere">{m.note}</span>
        </span>
      </button>
    );
  };
  return (
    <section className="mail-panel flex flex-col gap-2 mb-3.5 matters-panel [&:not(amo-x)]:gap-1.5" aria-label="这个会话的事项" data-testid="matters-panel">
      <div className="anno-head flex items-baseline gap-2">
        <span className="anno-title font-semibold [font-size:var(--fs-sm)]">还开着的事</span>
        <span className="anno-count text-[12px] [color:var(--text-dim)]" data-testid="matters-open-count">
          {open.length}
        </span>
      </div>
      {open.length ? open.map(row) : <span className="matters-empty text-[12px] leading-[18px] [color:var(--text-dim)]">这个会话现在没有在等的事：没有发出去等回复的中转，没有在跑的子会话，也没有等你点的审批。</span>}
      {ended.length > 0 && (
        <>
          <div className="anno-head flex items-baseline gap-2 matters-ended-head mt-1.5">
            <span className="anno-title font-semibold [font-size:var(--fs-sm)]">已结束的事</span>
            <span className="anno-count text-[12px] [color:var(--text-dim)]">{ended.length}</span>
          </div>
          {(all ? ended : ended.slice(0, ENDED_SHOWN)).map(row)}
          {ended.length > ENDED_SHOWN && (
            <button type="button" className="btn-ghost small matters-more self-start" onClick={() => setAll(!all)} data-testid="matters-more">
              {all ? "收起" : `再看 ${ended.length - ENDED_SHOWN} 件`}
            </button>
          )}
        </>
      )}
    </section>
  );
}
