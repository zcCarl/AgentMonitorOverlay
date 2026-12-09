import { useEffect, useState, type ReactNode } from "react";
import type { Session } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { relativeTime, SESSION_LOOK, type StatusLook } from "../lib/status.js";
import { FocusDetail, TO_REVIEW } from "./FocusEntry.js";
import { sessionWord, StatusWord } from "./StatusWord.js";
import { ranFor } from "./pins.js";

// 进行中 with subagents (方案 D, 2026-10-21) and 置顶 (the same day). A session counts as working while it runs or
// while subagents of its own still do; 「◐ 等待」 says it waits for them (a hollow dot until 2026-10-29). Its running subagents fold to「▸ N」 next
// to it and open to a row each (a click opens that subagent). A pinned task's session stays at the top with its
// detail always open.

/** Waiting for its subagents: the session itself is not running, some of its subagents are. */
export const WAITING_SUBS: StatusLook = { label: "等子 agent", dot: "var(--running)", text: "var(--running-text)" };

type GoTo = (sessionId: string, taskId: string | null | undefined) => void;

/** A row's status word: 完成待审核, waiting for its subagents (`ring`), or the session's own status. */
function rowWord(session: Session, look: StatusLook, ring: boolean) {
  return sessionWord(session.status, { toReview: look === TO_REVIEW, waitsSubs: ring });
}

export function PinButton({ pinned, onToggle }: { pinned: boolean; onToggle(): void }) {
  return (
    <button
      type="button"
      className={pinned ? "focus-pin flex-none w-6 h-6 grid [place-items:center] p-0 border-0 [border-radius:3px] bg-transparent [color:var(--text-dim)] cursor-pointer opacity-0 [.focus-entry:hover_&]:opacity-100 focus-visible:opacity-100 [&.on]:opacity-100 hover:[background:var(--selected)] hover:[color:var(--text)] [&.on]:[color:var(--running)] on" : "focus-pin flex-none w-6 h-6 grid [place-items:center] p-0 border-0 [border-radius:3px] bg-transparent [color:var(--text-dim)] cursor-pointer opacity-0 [.focus-entry:hover_&]:opacity-100 focus-visible:opacity-100 [&.on]:opacity-100 hover:[background:var(--selected)] hover:[color:var(--text)] [&.on]:[color:var(--running)]"}
      aria-pressed={pinned}
      aria-label={pinned ? "取消置顶" : "置顶"}
      title={pinned ? "取消置顶" : "置顶：一直放在 Focus 最上面，详情展开"}
      onClick={onToggle}
      data-testid="focus-pin"
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <circle cx="8" cy="6" r="3.6" fill={pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 9.8V14.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </button>
  );
}

function SubsToggle({ count, open, onToggle }: { count: number; open: boolean; onToggle(): void }) {
  return (
    <button
      type="button"
      className="focus-subs-toggle flex-none h-5.5 [padding:0_7px] [border:1px_solid_var(--border-strong)] [border-radius:3px] bg-transparent [color:var(--text)] text-[11.5px] cursor-pointer hover:[background:var(--selected)]"
      aria-expanded={open}
      title={open ? "收起" : `${count} 个子 agent 或委派会话在跑，展开看`}
      onClick={onToggle}
      data-testid="focus-subs-toggle"
    >
      {open ? "▾" : "▸"} {count}
    </button>
  );
}

/** Ticks while shown, for the「已跑」 times. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export function SubRows({ subs, goTo }: { subs: readonly Session[]; goTo: GoTo }) {
  const now = useNow(true);
  return (
    <div className="focus-subs flex flex-col [padding:0_6px_6px_22px]" data-testid="focus-subs">
      {subs.map((sub) => (
        <button key={sub.id} type="button" className="focus-sub-row flex items-center gap-2 [padding:4px_8px] [border-width:medium] [border-style:none] [border-color:currentcolor] [border-left-width:1px] [border-left-style:solid] [border-left-color:var(--border)] [border-radius:0_3px_3px_0] bg-transparent [color:var(--text)] text-[12px] text-left cursor-pointer hover:[background:var(--selected)]" onClick={() => goTo(sub.id, sub.taskId)} title={sub.kind === "sub" ? "在工作台打开这个子 agent" : "在工作台打开这个委派会话（它开的会话）"} data-testid="focus-sub-row" data-delegated={sub.kind !== "sub" || undefined}>
          <StatusWord tone="run" />
          {sub.kind !== "sub" && (
            <svg className="focus-sub-kind flex-none [fill:none] [stroke:var(--text-faint)] [stroke-width:1.6] [stroke-linecap:round] [stroke-linejoin:round]" width="11" height="11" viewBox="0 0 16 16" aria-label="委派会话">
              <path d="M3.5 3v3.5A2.5 2.5 0 0 0 6 9h7" />
              <path d="M10.5 6.5 13 9l-2.5 2.5" />
            </svg>
          )}
          <span className="focus-sub-name flex-1 min-w-0 whitespace-nowrap overflow-hidden text-ellipsis">{sub.title || (sub.kind === "sub" ? "子 agent" : "委派会话")}</span>
          {/* A running subagent's session last changed when it started (or was resumed). */}
          <span className="focus-time text-[11px] [color:var(--text-dim)] flex-none">{ranFor(sub.updatedAt, now)}</span>
        </button>
      ))}
    </div>
  );
}

/** One session's row with its subagent toggle and pin, and its subagents when opened. */
export function Row({
  session,
  title,
  line,
  look,
  ring,
  subs,
  subsOpen,
  onToggleSubs,
  pinned,
  onPin,
  goTo,
  word: override,
  extra,
}: {
  session: Session;
  word?: ReturnType<typeof rowWord>;
  extra?: ReactNode;
  title: string;
  line: ReactNode;
  look: StatusLook;
  ring: boolean;
  subs: readonly Session[];
  subsOpen: boolean;
  onToggleSubs(): void;
  pinned: boolean;
  onPin?: (() => void) | undefined;
  goTo: GoTo;
}) {
  const { tone, word } = override ?? rowWord(session, look, ring);
  return (
    <>
      <div className="focus-row-line flex items-center gap-0.5">
        <button type="button" className="focus-row w-full flex items-center gap-2.5 [padding:7px_10px_7px_8px] border-0 [border-radius:0] bg-transparent [color:var(--text)] cursor-pointer text-left hover:[background:var(--panel-raised)] [.focus-row-line_>_&]:flex-1 [.focus-row-line_>_&]:min-w-0 [.focus-history_&:disabled]:cursor-default [.focus-history_&:disabled]:[opacity:0.6] [.focus-history_&:disabled:hover]:bg-transparent [&.is-static]:cursor-default [&.is-static:hover]:bg-transparent" onClick={() => goTo(session.id, session.taskId)} title="在工作台打开">
          <StatusWord tone={tone} word={word} />
          <span className="focus-row-text flex-1 min-w-0 flex flex-col">
            <span className="focus-title whitespace-nowrap overflow-hidden text-ellipsis font-medium">{title}</span>
            <span className="focus-sub text-[12px] whitespace-nowrap overflow-hidden text-ellipsis [.focus-group_&]:[color:var(--text-dim)] [.focus-history_&]:[color:var(--text-dim)] [&.focus-wrap]:whitespace-normal [&.focus-wrap]:[color:var(--text-dim)]" style={{ color: look.text }}>
              {line}
            </span>
          </span>
          <span className="focus-time text-[11px] [color:var(--text-dim)] flex-none">{relativeTime(session.updatedAt)}</span>
        </button>
        {subs.length > 0 && <SubsToggle count={subs.length} open={subsOpen} onToggle={onToggleSubs} />}
        {onPin && <PinButton pinned={pinned} onToggle={onPin} />}
        {extra}
      </div>
      {subsOpen && subs.length > 0 && <SubRows subs={subs} goTo={goTo} />}
    </>
  );
}

/** A 进行中 entry: the session runs, or waits for its subagents. */
export function WorkingEntry({
  session,
  title,
  brief,
  subs,
  subsOpen,
  onToggleSubs,
  onPin,
  goTo,
}: {
  session: Session;
  title: string;
  brief: string;
  subs: readonly Session[];
  subsOpen: boolean;
  onToggleSubs(): void;
  onPin?: (() => void) | undefined;
  goTo: GoTo;
}) {
  const own = session.status === "running";
  const look = own ? SESSION_LOOK.running : WAITING_SUBS;
  const line = subs.length ? `${look.label} · ${brief}` : brief;
  return (
    <div className="focus-entry [--tone:var(--border-strong)] [background:var(--panel)] [border-width:1px] [border-style:solid] [border-color:var(--border)] [border-left-width:3px] [border-left-style:solid] [border-left-color:var(--tone)] [border-radius:3px] data-[tone=att]:[--tone:var(--attention)] data-[tone=run]:[--tone:var(--running)] data-[tone=done]:[--tone:var(--running)] data-[tone=wait]:[--tone:var(--muted-dot)] data-[tone=bad]:[--tone:var(--error)] [&:not(amo-x)]:data-[interrupted]:[--tone:var(--error)]" data-tone="run" data-testid="focus-working-entry" data-waiting-subs={!own || undefined}>
      <Row session={session} title={title} line={line} look={{ ...look, text: "var(--text-dim)" }} ring={!own} subs={subs} subsOpen={subsOpen} onToggleSubs={onToggleSubs} pinned={false} onPin={onPin} goTo={goTo} />
    </div>
  );
}

/** A pinned task's session: on top, one line on what it does; its detail opens while it waits for the person. */
export function PinnedEntry({
  link,
  session,
  title,
  brief,
  look,
  ring,
  subs,
  subsOpen,
  onToggleSubs,
  onUnpin,
  detail,
  goTo,
}: {
  link: HostLink;
  session: Session;
  title: string;
  brief: string;
  look: StatusLook;
  ring: boolean;
  subs: readonly Session[];
  subsOpen: boolean;
  onToggleSubs(): void;
  onUnpin(): void;
  /** It waits for an approval, an answer or a plan: dealt with right here. */
  detail: boolean;
  goTo: GoTo;
}) {
  return (
    <div className={detail ? "focus-entry [--tone:var(--border-strong)] [background:var(--panel)] [border-width:1px] [border-style:solid] [border-color:var(--border)] [border-left-width:3px] [border-left-style:solid] [border-left-color:var(--tone)] [border-radius:3px] data-[tone=att]:[--tone:var(--attention)] data-[tone=run]:[--tone:var(--running)] data-[tone=done]:[--tone:var(--running)] data-[tone=wait]:[--tone:var(--muted-dot)] data-[tone=bad]:[--tone:var(--error)] [&:not(amo-x)]:data-[interrupted]:[--tone:var(--error)] open pinned" : "focus-entry [--tone:var(--border-strong)] [background:var(--panel)] [border-width:1px] [border-style:solid] [border-color:var(--border)] [border-left-width:3px] [border-left-style:solid] [border-left-color:var(--tone)] [border-radius:3px] data-[tone=att]:[--tone:var(--attention)] data-[tone=run]:[--tone:var(--running)] data-[tone=done]:[--tone:var(--running)] data-[tone=wait]:[--tone:var(--muted-dot)] data-[tone=bad]:[--tone:var(--error)] [&:not(amo-x)]:data-[interrupted]:[--tone:var(--error)] pinned"} data-tone={rowWord(session, look, ring).tone} data-testid="focus-pinned">
      <Row session={session} title={title} line={`${look.label} · ${brief}`} look={look} ring={ring} subs={subs} subsOpen={subsOpen} onToggleSubs={onToggleSubs} pinned onPin={onUnpin} goTo={goTo} />
      {detail && <FocusDetail link={link} session={session} />}
    </div>
  );
}
