import { useState, type ReactNode } from "react";
import type { ApprovalDecision, Session, SessionItem } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { useSessionItems } from "../host/useSessionItems.js";
import { relativeTime, SESSION_LOOK, type StatusLook } from "../lib/status.js";
import { sessionWord, StatusWord } from "./StatusWord.js";
import { planTitle } from "../chat/questions/flow.js";
import { noteFocusJump } from "../lib/focusJump.js";

// One session in the Focus list, opened to show its latest content (stage 16 split out of FocusApp.tsx).

type Approval = Extract<SessionItem, { type: "approval" }>;
const SNIPPET_MAX = 300;

/** Items a Focus entry reads: its latest (the Host adds pending questions and approvals from further back). */
const FOCUS_TAIL = 60;
const APPROVE_BUTTON = "focus-approve min-h-7 [padding:0_12px] [border-radius:3px] [border:1px_solid_var(--attention)] [background:var(--attention)] [color:var(--on-attention)] font-semibold cursor-pointer disabled:[opacity:0.6] disabled:cursor-default";

/** Latest content worth showing: the pending approval, else a pending question (answered in the workbench), else the last agent reply. */
export function latestSnippet(items: readonly SessionItem[]): { text: string; approval: Approval | null } {
  const question = items.find((i): i is Extract<SessionItem, { type: "question" }> => i.type === "question" && i.state === "pending");
  if (question && !items.some((i) => i.type === "approval" && i.state === "pending")) {
    const text =
      question.source === "plan-review"
        ? `计划待审：${planTitle(question.plan ?? "")}`
        : question.source === "mcp-form"
          ? `等你填写：${question.message ?? ""}`
          : (question.questions ?? []).map((q) => q.question).join("\n");
    return { text: text.length > SNIPPET_MAX ? `${text.slice(0, SNIPPET_MAX)}…` : text, approval: null };
  }
  const approval = [...items].reverse().find((i): i is Approval => i.type === "approval" && i.state === "pending") ?? null;
  if (approval) return { text: [approval.summary, approval.detail].filter(Boolean).join("\n"), approval };
  const reply = [...items].reverse().find((i) => i.type === "agent");
  const text = reply && reply.type === "agent" ? reply.markdown.trim() : "";
  return { text: text.length > SNIPPET_MAX ? `${text.slice(0, SNIPPET_MAX)}…` : text, approval: null };
}

/** Placeholder while the Host connects (the decision hook runs before the link exists). */

/** Finished work to look at: a reply that ended unseen, or a session waiting for review. */
export const TO_REVIEW: StatusLook = { label: "完成待审核", dot: "var(--running)", text: "var(--running-text)" };

/** 完成待审核 rather than a 事: a reply that ended (not failed, not cut off) unseen, or a session waiting for review. */
export function isToReview(s: Session, waiting: readonly Session[]): boolean {
  return s.status === "awaiting-review" || (!waiting.includes(s) && s.status !== "error" && s.status !== "interrupted");
}

/** The robot's words: how many 事 and how many 完成待审核. */
export function summary(things: number, toReview: number): string {
  return [things ? `${things} 件事` : "", toReview ? `${toReview} 个完成待审核` : ""].filter(Boolean).join(" · ") || "没有待处理";
}

export function FocusEntry({
  link,
  session,
  title,
  open,
  finished,
  toReview,
  onToggle,
  onDone,
  pin,
  cut = 0,
}: {
  link: HostLink;
  session: Session;
  title: string;
  open: boolean;
  finished: boolean;
  toReview: boolean;
  onToggle(): void;
  /** 我知道了: a 完成待审核 entry counts as reviewed (seen) and leaves the list. */
  onDone(): void;
  /** 置顶 (2026-10-21): the task's pin, shown on hover. */
  pin?: ReactNode;
  /** Its subagents cut off since the person last looked (2026-10-28): said in red. */
  cut?: number;
}) {
  const look = toReview ? TO_REVIEW : SESSION_LOOK[session.status];
  const word = sessionWord(session.status, { toReview });
  return (
    <div className={open ? "focus-entry [--tone:var(--border-strong)] [background:var(--panel)] [border-width:1px] [border-style:solid] [border-color:var(--border)] [border-left-width:3px] [border-left-style:solid] [border-left-color:var(--tone)] [border-radius:3px] data-[tone=att]:[--tone:var(--attention)] data-[tone=run]:[--tone:var(--running)] data-[tone=done]:[--tone:var(--running)] data-[tone=wait]:[--tone:var(--muted-dot)] data-[tone=bad]:[--tone:var(--error)] [&:not(amo-x)]:data-[interrupted]:[--tone:var(--error)] open" : "focus-entry [--tone:var(--border-strong)] [background:var(--panel)] [border-width:1px] [border-style:solid] [border-color:var(--border)] [border-left-width:3px] [border-left-style:solid] [border-left-color:var(--tone)] [border-radius:3px] data-[tone=att]:[--tone:var(--attention)] data-[tone=run]:[--tone:var(--running)] data-[tone=done]:[--tone:var(--running)] data-[tone=wait]:[--tone:var(--muted-dot)] data-[tone=bad]:[--tone:var(--error)] [&:not(amo-x)]:data-[interrupted]:[--tone:var(--error)]"} data-tone={word.tone} data-testid="focus-entry" data-finished={finished || undefined} data-review={toReview || undefined} data-interrupted={session.status === "interrupted" || cut > 0 || undefined}>
      <div className="focus-row-line flex items-center gap-0.5">
        <button type="button" className="focus-row w-full flex items-center gap-2.5 [padding:7px_10px_7px_8px] border-0 [border-radius:0] bg-transparent [color:var(--text)] cursor-pointer text-left hover:[background:var(--panel-raised)] [.focus-row-line_>_&]:flex-1 [.focus-row-line_>_&]:min-w-0 [.focus-history_&:disabled]:cursor-default [.focus-history_&:disabled]:[opacity:0.6] [.focus-history_&:disabled:hover]:bg-transparent [&.is-static]:cursor-default [&.is-static:hover]:bg-transparent" onClick={onToggle} aria-expanded={open}>
          <StatusWord tone={word.tone} word={word.word} />
          <span className="focus-row-text flex-1 min-w-0 flex flex-col">
            <span className="focus-title whitespace-nowrap overflow-hidden text-ellipsis font-medium">{title}</span>
            <span className="focus-sub text-[12px] whitespace-nowrap overflow-hidden text-ellipsis [.focus-group_&]:[color:var(--text-dim)] [.focus-history_&]:[color:var(--text-dim)] [&.focus-wrap]:whitespace-normal [&.focus-wrap]:[color:var(--text-dim)]" style={{ color: look.text }}>
              {look.label}
              {cut > 0 && (
                <b className="focus-cut [color:var(--error-text)] font-semibold" data-testid="focus-cut">
                  {" · "}
                  {cut} 个子会话被中断
                </b>
              )}
              {session.title ? ` · ${session.title}` : ""}
            </span>
          </span>
          <span className="focus-time text-[11px] [color:var(--text-dim)] flex-none">{relativeTime(session.updatedAt)}</span>
        </button>
        {pin}
      </div>
      {open && <FocusDetail link={link} session={session} {...(toReview && finished ? { onDone } : {})} />}
    </div>
  );
}

/** The session's latest content and what can be done about it; `children` adds actions (取消置顶). */
export function FocusDetail({ link, session, onDone, children, max, words }: { link: HostLink; session: Session; onDone?(): void; children?: ReactNode; max?: number; words?: string | undefined }) {
  // Its latest only: what is pending sits at the end (a long session's whole log was 10 MB, 2026-10-24).
  const { items } = useSessionItems(link, session.id, FOCUS_TAIL);
  const { text, approval } = latestSnippet(items);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const approve = async (a: Approval, decision: ApprovalDecision) => {
    setBusy(true);
    setError(null);
    try {
      await call(link, "POST /api/approvals/:approvalId", { approvalId: a.approvalId }, { sessionId: session.id, decision });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="focus-detail [padding:0_10px_10px_10px] flex flex-col gap-2">
      <span className="focus-snippet [font-family:var(--font-code)] text-[12px] [line-height:1.55] [color:var(--code-text-dim)] [background:var(--code-bg)] [border:1px_solid_var(--border)] [border-radius:2px] [padding:6px_8px] whitespace-pre-wrap [word-break:break-word] max-h-45 overflow-y-auto" data-testid="focus-snippet">
        {(words ?? (max ? text.slice(0, max) : text)) || "（还没有内容）"}
      </span>
      {error && (
        <span className="focus-error text-[12px] [color:var(--error-text)]" role="alert">
          {error}
        </span>
      )}
      <div className="focus-actions flex gap-2 flex-wrap">
        {approval && (approval.choices?.length ? approval.choices.map((choice) => (
          <button key={choice.id} type="button" className={APPROVE_BUTTON} disabled={busy} onClick={() => void approve(approval, { optionId: choice.id })}>
            {choice.label}
            {choice.warning && <span className="block text-[11px] whitespace-normal">{choice.warning}</span>}
          </button>
        )) : (
          <button type="button" className={APPROVE_BUTTON} disabled={busy} onClick={() => void approve(approval, "accept")}>批准</button>
        ))}
        <button
          type="button"
          className="focus-btn h-7 [padding:0_12px] [border-radius:3px] [border:1px_solid_var(--border-strong)] [background:var(--panel)] [color:var(--text)] cursor-pointer hover:[background:var(--chip)]"
          onClick={() => {
            noteFocusJump(session.id);
            void window.amo?.openInWorkbench?.({ ...(session.taskId ? { taskId: session.taskId } : {}), sessionId: session.id });
          }}
        >
          在工作台打开
        </button>
        {onDone && (
          <button type="button" className="focus-btn h-7 [padding:0_12px] [border-radius:3px] [border:1px_solid_var(--border-strong)] [background:var(--panel)] [color:var(--text)] cursor-pointer hover:[background:var(--chip)]" title="不用切回来看：算作审核完成，从 Focus 里移走" data-testid="focus-done" onClick={onDone}>
            我知道了
          </button>
        )}
        {children}
      </div>
    </div>
  );
}
