import { cn } from "../orca/lib/class-names.js";

// Orca classes for the conversation's own rows (2026-12-09, plans/orca-ui.md 阶段 3): the approval card after Orca's
// native-chat/prompts/NativeChatApprovalCard (its card frame, title row and options; 15cbff3, MIT), and the run's
// error and notice lines. They replace the matching rules of chat.css. Mark the row's root with `data-orca` so the
// scoped preflight clears the browser's button borders; it also zeroes that root's own margin (in a layer above
// AMO's), so a margin the place gives it is written here, as `[.parent>&]:…`.

/** A small status dot in front of a line: the colour says how bad it is. */
export const stateDot = (level: "error" | "warn" | "info") =>
  cn("mt-2 size-1.5 shrink-0 rounded-full", level === "error" ? "bg-destructive" : level === "warn" ? "bg-status-warning" : "bg-chat-foreground-faint");

/** 本轮运行失败 and the run's notices: a dot, then the text. */
export const LINE = {
  row: (level: "error" | "warn" | "info") =>
    cn("flex items-start gap-2 text-[13px] leading-[22px]", level === "warn" ? "text-status-warning-text" : "text-muted-foreground"),
  title: "shrink-0 font-semibold text-destructive",
  text: "min-w-0 [overflow-wrap:anywhere]",
};

export const APPROVAL = {
  card: "approval flex flex-col [.turn-work>&]:my-1.5 gap-2 rounded-lg border border-border bg-card px-4 py-3 shadow-xs dark:border-foreground/10 dark:bg-[color-mix(in_srgb,var(--foreground)_4.5%,var(--card))]",
  head: "flex items-start gap-2",
  icon: "mt-0.5 inline-flex shrink-0 text-muted-foreground [&_svg]:size-4",
  title: "min-w-0 flex-1 text-sm font-semibold break-words text-foreground",
  wait: "shrink-0 rounded-full bg-status-warning-background px-2 text-xs leading-5 text-status-warning-text",
  detail: "scrollbar-sleek block max-h-72 overflow-auto rounded-md bg-chat-code-surface px-2.5 py-2 font-mono text-xs leading-[19px] break-all whitespace-pre-wrap text-chat-foreground",
  cwd: "text-xs text-muted-foreground",
  actions: "flex flex-wrap gap-2",
  option: (primary: boolean) =>
    cn(
      "rounded-md px-4 py-1.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
      primary ? "bg-primary text-primary-foreground hover:bg-primary/90" : "border border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground",
    ),
};
