import { useContext, useState } from "react";
import { splitAnnotationRefs, type QuestionReply } from "@amo-studio/protocol";
import { call, type HostLink } from "../../host/client.js";
import { Markdown } from "../../lib/markdown.js";
import { IconChevronDown, IconChevronRight, IconEdit, IconPlan } from "../icons.js";
import { isLongPlan, planTitle, type QuestionItem } from "./flow.js";
import { BAR_BUTTON, BAR_BUTTON_MUTED, BAR_PRIMARY, PLAN, PLAN_BAR } from "./look.js";
import { QuestionSeatContext } from "./QuestionRecord.js";
import { cn } from "../../orca/lib/class-names.js";

// Claude's plan review (ExitPlanMode, session permission 只做计划), after DSH's plan-review card (ui-user-questions,
// MIT): the plan itself stays in the conversation as a card (Markdown, folded when long); the decision sits above
// the composer — "批准并开始" leaves plan mode, "要修改" sends what is typed in the composer back as feedback.
// Since 2026-11-09 (plans/done/plan-review-window.md) the plan is read, annotated and answered in its own window: the
// conversation keeps one row with 查看计划, the bar above the composer 打开计划 and 批准并开始. Where there is no
// such window (a session run on another computer, a browser) the card and the composer work as before.

const PLAN_STATE: Record<QuestionItem["state"], string> = { pending: "待你审阅", answered: "已批准", dismissed: "已关闭，未批准", cancelled: "已取消" };

/** The plan in the conversation: a row that opens its window, or the whole plan where there is none. */
export function PlanCard({ item }: { item: QuestionItem }) {
  const seat = useContext(QuestionSeatContext);
  return seat?.openPlan ? <PlanRow item={item} open={seat.openPlan} /> : <PlanFull item={item} />;
}

function PlanRow({ item, open }: { item: QuestionItem; open(itemId: string): void }) {
  const state = item.state === "answered" && item.feedback ? "已要求修改" : PLAN_STATE[item.state];
  const title = planTitle(item.plan ?? "");
  const feedback = item.feedback ? splitAnnotationRefs(item.feedback) : null;
  const notes = feedback?.refs.length ?? 0;
  return (
    <div data-orca className={cn(PLAN.card, "plan-row")} data-testid="plan-card" data-state={item.state} data-revised={item.feedback ? "" : undefined}>
      <div className={PLAN.head}>
        <IconPlan />
        <span className={PLAN.title} title={title}>
          Claude 的计划{title ? `：${title}` : ""}
        </span>
        <span className={PLAN.state(item.state)}>{state}</span>
        <button type="button" className={item.state === "pending" ? BAR_PRIMARY : BAR_BUTTON} onClick={() => open(item.id)} data-testid="plan-card-open">
          查看计划
        </button>
      </div>
      {feedback && (
        <div className={PLAN.feedback}>
          <span className={PLAN.feedbackLabel}>修改意见{notes ? `（带 ${notes} 条批注）` : ""}</span>
          {feedback.text.trim() && <span className={PLAN.feedbackText}>{feedback.text.trim()}</span>}
        </div>
      )}
    </div>
  );
}

function PlanFull({ item }: { item: QuestionItem }) {
  const plan = item.plan ?? "";
  const long = isLongPlan(plan);
  const [open, setOpen] = useState(!long);
  const state = item.state === "answered" && item.feedback ? "已要求修改" : PLAN_STATE[item.state];
  return (
    <div className={PLAN.card} data-testid="plan-card" data-state={item.state} data-revised={item.feedback ? "" : undefined}>
      <div data-orca className={PLAN.head}>
        <IconPlan />
        <span className={PLAN.title}>Claude 的计划</span>
        <span className={PLAN.state(item.state)}>{state}</span>
      </div>
      {plan ? (
        <div className={PLAN.body(!open)}>
          <Markdown source={plan} />
        </div>
      ) : (
        <div className={PLAN.empty}>Claude 没有给出计划正文。</div>
      )}
      {long && (
        <button type="button" data-orca className={PLAN.toggle} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? <IconChevronDown /> : <IconChevronRight />}
          {open ? "收起计划" : "展开全部计划"}
        </button>
      )}
      {item.feedback && (
        <div className={PLAN.feedback}>
          <span className={PLAN.feedbackLabel}>修改意见</span>
          <span className={PLAN.feedbackText}>{item.feedback}</span>
        </div>
      )}
    </div>
  );
}

interface BarProps {
  link: HostLink;
  sessionId: string;
  item: QuestionItem;
  /** The composer is collecting the feedback. */
  revising: boolean;
  /** Opens the plan's window; then the bar only offers that and 批准并开始 (the window has the rest). */
  onOpen?: () => void;
  /** "要修改": with text already in the composer it goes at once; otherwise the composer takes it. */
  onRevise(): void;
  onCancelRevise(): void;
}

/** The decision above the composer while a plan waits for review. */
export function PlanReviewBar({ link, sessionId, item, revising, onOpen, onRevise, onCancelRevise }: BarProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (body: QuestionReply) => {
    setBusy(true);
    setError(null);
    try {
      await call(link, "POST /api/sessions/:id/questions/:itemId/answer", { id: sessionId, itemId: item.id }, body);
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <div data-orca className={PLAN_BAR.bar} data-testid="plan-review-bar" role="group" aria-label="计划审阅">
      <span className={PLAN_BAR.dot} aria-hidden="true" />
      <span className={PLAN_BAR.text}>
        {revising ? "在下面写下要修改的地方，回车发给 Claude" : <>计划待审：{planTitle(item.plan ?? "")}</>}
      </span>
      <span className={PLAN_BAR.error} role="status">
        {error}
      </span>
      {onOpen ? (
        <>
          <button type="button" className={BAR_BUTTON} disabled={busy} title="在计划窗口里看计划、写批注和修改意见" onClick={onOpen} data-testid="plan-bar-open">
            打开计划
          </button>
          <button type="button" className={BAR_PRIMARY} disabled={busy} title="批准计划，会话的权限从“只做计划”换成“每次询问”" onClick={() => void send({ action: "approve" })}>
            {busy ? "处理中…" : "批准并开始"}
          </button>
        </>
      ) : revising ? (
        <button type="button" className={BAR_BUTTON} disabled={busy} onClick={onCancelRevise}>
          取消修改
        </button>
      ) : (
        <>
          <button type="button" className={BAR_BUTTON_MUTED} disabled={busy} title="不批准，留在只做计划" onClick={() => void send({ action: "dismiss" })}>
            先不批准
          </button>
          <button type="button" className={BAR_BUTTON} disabled={busy} onClick={onRevise}>
            <IconEdit /> 要修改
          </button>
          <button type="button" className={BAR_PRIMARY} disabled={busy} title="批准计划，会话的权限从“只做计划”换成“每次询问”" onClick={() => void send({ action: "approve" })}>
            {busy ? "处理中…" : "批准并开始"}
          </button>
        </>
      )}
    </div>
  );
}

/** Sends the composer's text as the plan's revision; resolves to an error message, or null. */
export async function sendRevision(link: HostLink, sessionId: string, itemId: string, feedback: string): Promise<string | null> {
  try {
    await call(link, "POST /api/sessions/:id/questions/:itemId/answer", { id: sessionId, itemId }, { action: "revise", feedback });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
