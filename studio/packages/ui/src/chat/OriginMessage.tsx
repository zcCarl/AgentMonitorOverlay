import { useMemo, useState, type ReactNode } from "react";
import { originLabel, type MessageOrigin } from "@amo-studio/protocol";
import { Markdown } from "../lib/markdown.js";
import { IconChevronDown, IconChevronRight } from "./icons.js";
import { useOriginWho } from "./originWho.js";
import { originBrief } from "./originBrief.js";
import { OpenInRelay, useRelayAvailable } from "../teamrelay/TeamRelay.js";

// 交流框架 (2026-11-15, plans/collab-framework.md): a message an agent or Studio put into the session — a sub-session's
// report, a 中转 reply, the 主控's word, a forwarded 留言, 值守 — is not the person's, so it is not drawn as their bubble.
// It is a folded row across the conversation: who it is from, two or three lines of what it says, the whole text on a
// click. The person skims past it; the model has read all of it either way.

const STATE_MARK: Record<NonNullable<MessageOrigin["state"]>, string> = { done: "✓", stopped: "○", failed: "!" };

/** `itemId`: on the row as data-row-id, for the 事项 list's click (not data-item-id: that is a reply, which takes 批注). */
export function OriginMessage({ itemId, origin, body, children }: { itemId: string; origin: MessageOrigin; body: string; children?: ReactNode }) {
  // What another session opened this one with is its assignment, at the top of the conversation: shown in full.
  const [open, setOpen] = useState(origin.kind === "start");
  const brief = useMemo(() => originBrief(origin, body), [origin, body]);
  const length = body.trim().length;
  const who = useOriginWho();
  const member = origin.sessionId ? who?.name(origin.sessionId) : null;
  return (
    // Also a msg-user-row: what tells a turn's inputs from its work by that class (TurnStartHint, the margins) still does.
    <div className="msg-user-row msg-origin-row flex flex-col items-stretch gap-1 min-w-0 [.turn-work_>_&]:[margin:6px_0]">
      <div className={`msg-origin min-w-0 [border-width:1px] [border-style:solid] [border-color:var(--chat-hairline)] [border-left-width:3px] [border-left-style:solid] [border-left-color:var(--chat-dim)] [border-radius:var(--r-s)] [background:color-mix(in_srgb,var(--chat-bubble)_35%,transparent)] data-[state=failed]:[border-left-color:var(--chat-error)] data-[state=stopped]:[border-left-color:var(--chat-warn)]${open ? " open" : ""}`} data-testid="msg-origin" data-kind={origin.kind} data-state={origin.state} data-row-id={itemId}>
        <button type="button" className="msg-origin-head flex items-center gap-1.5 w-full min-h-7.5 [padding:4px_10px] border-0 [background:none] [color:var(--chat-label)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [font-family:inherit] text-[13px] leading-[20px] text-left cursor-pointer [&_>_svg]:flex-none [&_>_svg]:[color:var(--chat-dim)] hover:[background:var(--chat-hover)]" aria-expanded={open} data-testid="msg-origin-toggle" title={open ? "收起" : "展开看全文"} onClick={() => setOpen((v) => !v)}>
          {open ? <IconChevronDown /> : <IconChevronRight />}
          {origin.state && <span className={`msg-origin-mark flex-none [color:var(--chat-success)] font-semibold [&.failed]:[color:var(--chat-error)] [&.stopped]:[color:var(--chat-warn)] ${origin.state}`}>{STATE_MARK[origin.state]}</span>}
          <span className="msg-origin-label min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-semibold">{originLabel(origin)}</span>
          {length > 0 && <span className="msg-origin-note flex-none ml-auto [color:var(--chat-caption)] text-[12px]">{length.toLocaleString("en-US")} 字</span>}
        </button>
        {member?.member && origin.sessionId && (
          <button type="button" className="ml-7 mb-1 rounded-sm px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => who?.open(origin.sessionId!)} data-testid="origin-who" title="打开队员会话">
            {member.name}
          </button>
        )}
        {open ? (
          <div className="msg-origin-body [padding:4px_14px_12px_30px] [border-top:1px_solid_var(--chat-hairline)] min-w-0 wrap-anywhere" data-testid="msg-origin-body">
            <Markdown source={body.trim()} />
            {origin.kind === "cowork" && origin.threadIds?.[0] && <CoworkRelayLink threadId={origin.threadIds[0]} />}
          </div>
        ) : (
          brief && (
            <div className="msg-origin-brief [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:3] overflow-hidden [margin:0_10px_8px_30px] [color:var(--chat-dim)] text-[13px] leading-[20px] [white-space:pre-line] [word-break:break-word] cursor-pointer" data-testid="msg-origin-brief" onClick={() => setOpen(true)}>
              {brief}
            </div>
          )
        )}
      </div>
      {children}
    </div>
  );
}

/** 协作 (2026-11-23): where it was said, in the AMO 中转 client (the whole 协作 is seen there, the user 11-23). */
function CoworkRelayLink({ threadId }: { threadId: string }) {
  const relay = useRelayAvailable();
  if (!relay) return null;
  return (
    <div className="msg-origin-actions flex justify-end gap-2 mt-1.5">
      <OpenInRelay threadId={threadId} title="在 AMO 中转里打开协作里的这段对话" />
    </div>
  );
}
