import { cn } from "../orca/lib/class-names.js";

// The turn's work rows in Orca's classes (2026-12-09, plans/orca-ui.md 阶段 3; after Orca native-chat/tools/runs/
// NativeChatToolRun at 15cbff3, MIT): faint lines that come up to the chat foreground on hover or when open, the
// icon giving way to a chevron, and the cards (terminal, diff, input/output) on the chat's code surface. They replace
// chat.css's process rows. The `pr-*` names stay as marks where e2e, files.css (file links) and viewpacks.css look
// for them. No `data-orca` here: a thought's body is Markdown, whose own margins the scoped preflight would clear;
// buttons therefore say `border-0` themselves.

const ROW_BASE = "group/row flex min-w-0 max-w-full items-center gap-1.5 border-0 bg-transparent p-0 text-left text-chat-foreground-faint transition-colors";

export const PR = {
  root: "pr flex min-w-0 flex-col",
  row: (expandable: boolean) =>
    cn(ROW_BASE, "pr-row h-6 text-[13px] leading-6", expandable ? "cursor-pointer hover:text-chat-foreground aria-expanded:text-chat-foreground" : "cursor-default"),
  lead: "relative inline-flex size-4 shrink-0 items-center justify-center",
  icon: (swaps: boolean) =>
    cn("absolute inset-0 inline-flex items-center justify-center transition-opacity", swaps && "group-hover/row:opacity-0 group-focus-visible/row:opacity-0 group-aria-expanded/row:opacity-0"),
  chev: "absolute inset-0 inline-flex items-center justify-center opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-visible/row:opacity-100 group-aria-expanded/row:opacity-100",
  title: "pr-title shrink-0 whitespace-nowrap",
  dot: "mx-0.5 size-0.5 shrink-0 rounded-[1px] bg-chat-foreground-faint",
  summary: (code: boolean, failed: boolean) =>
    cn("pr-summary min-w-0 flex-auto truncate", code && "font-mono text-xs text-chat-foreground", failed && "text-destructive"),
  meta: "shrink-0 font-mono text-xs text-muted-foreground",
  note: (status: string) => cn("ml-1 shrink-0 text-xs", status === "failed" ? "text-destructive" : status === "declined" ? "text-status-warning-text" : ""),
  diffstat: "ml-1.5 shrink-0 font-mono text-[11.5px]",
  /** + / − counts: coloured in a card's head, on a row only while it is hovered or open. */
  add: (lit: boolean) => (lit ? "text-chat-diff-added" : "group-hover/row:text-chat-diff-added group-aria-expanded/row:text-chat-diff-added"),
  del: (lit: boolean) => (lit ? "text-chat-diff-removed" : "group-hover/row:text-chat-diff-removed group-aria-expanded/row:text-chat-diff-removed"),
  link: "inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-1 self-start rounded-md border-0 bg-foreground/6 px-2 text-xs text-primary transition-colors hover:bg-foreground/10",
  body: "mt-1 mb-1.5 ml-[22px] flex min-w-0 flex-col gap-2",
  thinkBody: "pr-think-body mt-1 mb-1.5 ml-[7px] flex min-w-0 flex-col gap-2 border-l-2 border-border pl-3 text-[13px] leading-[21px] text-chat-foreground-faint italic [&_.md]:gap-1.5",
  plan: "m-0 font-sans text-[13px] leading-[22px] whitespace-pre-wrap text-chat-foreground",
  review: "ml-[7px] border-l-2 border-border pl-3 text-[13px] leading-[21px] whitespace-pre-wrap text-chat-foreground",
  card: "overflow-hidden rounded-lg border border-border bg-chat-code-surface font-mono text-xs leading-[19px]",
  termCmd: "flex gap-2 border-b border-border px-3.5 py-2.5 text-chat-foreground [&_code]:break-all [&_code]:whitespace-pre-wrap",
  termPrompt: "text-primary select-none",
  termOut: "pr-term-out scrollbar-sleek m-0 max-h-[260px] overflow-auto px-3.5 py-2.5 break-words whitespace-pre-wrap text-chat-foreground",
  empty: "px-3.5 py-2.5 font-sans text-xs text-muted-foreground",
  termFoot: (failed: boolean) => cn("pr-term-foot flex gap-3 border-t border-border px-3.5 py-1.5 font-sans text-[11.5px] text-muted-foreground", failed && "[&>span:first-child]:text-destructive"),
  ioSec: "scrollbar-sleek grid max-h-[180px] grid-cols-[max-content_1fr] gap-x-3.5 overflow-auto px-3.5 py-2.5 not-first:border-t not-first:border-border [&_pre]:m-0 [&_pre]:break-words [&_pre]:whitespace-pre-wrap [&_pre]:text-chat-foreground",
  ioLabel: "text-[11px] text-muted-foreground",
  diffHead: "pr-diff-head flex items-center gap-2 border-b border-border bg-foreground/4 px-3.5 py-2 text-chat-foreground",
  diffPath: "pr-diff-path min-w-0 truncate",
  diffChange: "font-sans text-[11.5px] text-muted-foreground",
  diffBody: "scrollbar-sleek max-h-[320px] overflow-auto py-1",
  diffLine: (cls: string) =>
    cn(
      "pr-diff-line grid min-w-max grid-cols-[22px_1fr]",
      cls,
      cls === "add" && "bg-chat-diff-added/12",
      cls === "del" && "bg-chat-diff-removed/12",
      cls === "hunk" && "text-muted-foreground",
    ),
  diffMark: (cls: string) => cn("text-center select-none", cls === "add" && "text-chat-diff-added", cls === "del" && "text-chat-diff-removed"),
  diffText: (cls: string) => cn("pr-3.5 whitespace-pre", cls === "hunk" ? "text-muted-foreground" : "text-chat-foreground"),
};

export const PG = {
  root: (flat: boolean) => cn("pg flex min-w-0 flex-col", flat && "gap-1.5"),
  head: cn(ROW_BASE, "h-6 cursor-pointer text-sm hover:text-chat-foreground aria-expanded:mb-2 aria-expanded:text-chat-foreground"),
  title: "min-w-0 truncate",
  body: (top: boolean, bottom: boolean) =>
    cn(
      "flex max-h-[min(400px,50vh)] flex-col gap-1.5 overflow-y-auto",
      top && bottom
        ? "[mask-image:linear-gradient(to_bottom,transparent_0,#000_24px,#000_calc(100%-24px),transparent_100%)]"
        : top
          ? "[mask-image:linear-gradient(to_bottom,transparent_0,#000_24px,#000_100%)]"
          : bottom && "[mask-image:linear-gradient(to_bottom,#000_0,#000_calc(100%-24px),transparent_100%)]",
    ),
};
