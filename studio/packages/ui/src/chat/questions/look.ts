import { buttonVariants } from "../../orca/components/ui/button.js";
import { cn } from "../../orca/lib/class-names.js";

// The Orca classes for the question rows, the plan card and the plan bar (2026-12-09, plans/orca-ui.md 阶段 3): they
// replace questions.css, and the decision rows (collab/DecisionPanel) and the plan window (plan/PlanApp) draw the
// same pieces. Waiting is Orca's warning status, the reply a muted chat bubble.

export const ROW_BUTTON = buttonVariants({ variant: "ghost", size: "xs" });
export const BAR_BUTTON = buttonVariants({ variant: "ghost", size: "toolbar" });
export const BAR_BUTTON_MUTED = buttonVariants({ variant: "ghost-muted", size: "toolbar" });
export const BAR_PRIMARY = buttonVariants({ variant: "default", size: "toolbar" });

/** A question or decision that waits: one line with 回答. */
export const PENDING = {
  row: "q-pending [.thread-decisions>&]:mx-auto flex min-w-0 items-center gap-2 text-[13px] leading-6 text-status-warning-text [&>svg]:size-3.5 [&>svg]:shrink-0",
  text: "min-w-0 flex-[0_1_auto] truncate text-foreground",
  hint: "shrink-0 text-xs text-muted-foreground",
  button: cn(ROW_BUTTON, "shrink-0"),
};

export const REPLY = {
  row: "flex justify-end",
  bubble: (answered: boolean) =>
    cn(
      "max-w-[min(calc(var(--chat-width)*0.702),82%)] rounded-xl px-3.5 py-1.5 text-foreground",
      answered ? "border border-chat-user-border bg-chat-user-surface" :"border border-dashed border-border bg-transparent text-muted-foreground",
    ),
  toggle: "flex cursor-pointer flex-wrap items-baseline gap-x-1.5 gap-y-0.5 border-0 bg-transparent p-0 text-left text-[13.5px] leading-[22px] text-inherit",
  caret: "inline-flex self-center text-muted-foreground [&_svg]:size-3.5",
  label: "font-semibold",
  summary: "min-w-0 [overflow-wrap:anywhere]",
  details: "mt-2 mb-0.5 flex flex-col gap-2.5 [&_dt]:text-[12.5px] [&_dt]:leading-5 [&_dt]:text-muted-foreground [&_dd]:mx-0 [&_dd]:mt-0.5 [&_dd]:text-sm [&_dd]:leading-[22px] [&_dd]:[overflow-wrap:anywhere]",
  header: "mr-1.5 inline-block rounded-sm bg-foreground/6 px-1.5 text-[11.5px]",
};

export const PLAN = {
  card: "flex flex-col gap-2 rounded-xl border border-border bg-chat-pane px-4 py-3 data-[state=pending]:border-status-warning-border",
  head: "flex min-w-0 items-center gap-2 text-muted-foreground [&>svg]:size-4 [&>svg]:shrink-0",
  title: "min-w-0 flex-1 truncate font-semibold text-foreground",
  state: (state: string) =>
    cn("shrink-0 rounded-full px-2 text-xs leading-5", state === "pending" ? "bg-status-warning-background text-status-warning-text" : "bg-foreground/6 text-muted-foreground"),
  body: (folded: boolean) => cn("min-w-0", folded && "max-h-[260px] overflow-hidden [mask-image:linear-gradient(to_bottom,#000_65%,transparent)]"),
  empty: "text-[13px] text-muted-foreground",
  toggle: "inline-flex h-6 cursor-pointer items-center gap-1 self-start border-0 bg-transparent p-0 text-[13px] text-muted-foreground hover:text-foreground [&_svg]:size-3.5",
  feedback: "flex flex-col gap-0.5 border-l-2 border-status-warning-border pl-2.5 text-[13px] leading-[21px]",
  feedbackLabel: "text-xs text-muted-foreground",
  feedbackText: "whitespace-pre-wrap [overflow-wrap:anywhere]",
};

export const PLAN_BAR = {
  bar: "flex w-full max-w-(--chat-width) items-center gap-2 rounded-xl border border-status-warning-border bg-status-warning-background py-1.5 pr-2 pl-3.5 text-[13px]",
  dot: "size-1.5 shrink-0 rounded-full bg-status-warning",
  text: "min-w-0 flex-auto truncate text-foreground",
  error: "min-w-0 flex-[0_1_auto] text-xs text-destructive",
};
