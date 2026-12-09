import { useState } from "react";
import { Check, ChevronDown, Plug, Shield, SlidersHorizontal } from "lucide-react";
import type { ModelProfile, ProfileChoices, SessionOptions, SessionPreset } from "@amo-studio/protocol";
import { optionsSummary, sameOptions } from "../lib/choices.js";
import { samePick, type ModelPick } from "../lib/recents.js";
import { McpPick, type McpOfferLoad } from "../mcp/McpPick.js";
import { RISKY_PERMISSIONS } from "../chat/pickers.js";
import { Popover, PopoverContent, PopoverTrigger } from "../orca/components/ui/popover.js";
import { cn } from "../orca/lib/class-names.js";

const PERMISSION_ORDER = [
  "ask",
  "default",
  "approval-required",
  "auto-review",
  "auto",
  "acceptEdits",
  "auto-accept-edits",
  "workspace-write",
  "plan",
  "full-auto",
  "bypassPermissions",
  "full-access",
];

const SHORT_DESC: Record<string, string> = {
  ask: "每条命令都先问你",
  "auto-review": "交给审查 agent，拿不准再问你",
  "on-request": "agent 觉得有风险时才问",
  "full-auto": "不再询问，命令直接执行",
  "workspace-write": "沙箱里只能改这个项目",
  "read-only": "沙箱里只读，要改时询问",
  default: "改文件、运行命令前都先问",
  auto: "分类器按风险审批，拿不准再问你",
  acceptEdits: "改文件不问，运行命令仍问",
  plan: "只读代码、给出计划",
  bypassPermissions: "所有操作都不再询问",
};

/**
 * Orca-style permission popover matching the in-session composer's Shield trigger.
 */
export function PermissionPopover({
  choices,
  value,
  onChange,
  disabled,
}: {
  choices: ProfileChoices | null;
  value: string | null;
  onChange(permission: string): void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const currentId = choices ? (value ?? choices.defaultPermission) : null;
  const ordered = choices
    ? [...choices.permissions].sort((a, b) => {
        const ra = PERMISSION_ORDER.indexOf(a.id);
        const rb = PERMISSION_ORDER.indexOf(b.id);
        return (ra === -1 ? PERMISSION_ORDER.length : ra) - (rb === -1 ? PERMISSION_ORDER.length : rb);
      })
    : [];
  const current = ordered.find((p) => p.id === currentId);
  const isRisky = !!currentId && RISKY_PERMISSIONS.has(currentId);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled || !choices}
          className={cn(
            "inline-flex h-7 items-center gap-1.25 rounded-lg px-2 text-[13px] font-medium transition-colors cursor-pointer",
            isRisky
              ? "text-destructive hover:bg-destructive/10"
              : "text-chat-foreground-faint hover:bg-pill-hover-bg hover:text-chat-foreground",
            "data-[state=open]:bg-pill-hover-bg data-[state=open]:text-chat-foreground",
            "disabled:opacity-50 disabled:cursor-default",
          )}
          aria-label={`权限：${current?.label ?? "默认权限"}`}
          title={current?.description ?? "选择会话权限"}
          data-testid="draft-permission-trigger"
        >
          <Shield className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span className="whitespace-nowrap">{current?.label ?? (choices ? "默认权限" : "读取中…")}</span>
          <ChevronDown className="size-3 shrink-0 opacity-65" />
        </button>
      </PopoverTrigger>
      {choices && (
        <PopoverContent
          align="start"
          side="top"
          sideOffset={8}
          tone="menu"
          wheelScroll
          className="w-[300px] p-1.5"
          data-testid="permissions"
        >
          <div className="px-2 pt-1 pb-1.5 text-[11px] font-medium text-muted-foreground">执行权限</div>
          <div className="flex flex-col gap-0.5" role="group" aria-label="权限">
            {ordered.map((p) => {
              const active = p.id === currentId;
              const risky = RISKY_PERMISSIONS.has(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={active}
                  disabled={disabled || !!p.unavailable}
                  title={p.unavailable ?? p.description}
                  onClick={() => {
                    onChange(p.id);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors cursor-pointer",
                    active ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
                    "disabled:opacity-45 disabled:cursor-default",
                  )}
                >
                  <Check className={cn("mt-0.5 size-3.5 shrink-0", active ? "opacity-100" : "opacity-0")} />
                  <span className="min-w-0 flex-1 flex flex-col gap-0.5">
                    <span className={cn("text-xs font-medium leading-4", risky && "text-destructive")}>{p.label}</span>
                    <span className="text-[11px] leading-4 text-muted-foreground">
                      {p.unavailable ?? SHORT_DESC[p.id] ?? p.description}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </PopoverContent>
      )}
    </Popover>
  );
}

/**
 * Orca-style MCP popover trigger, matching SessionOptionsBar's `MCP N` button.
 */
export function McpPopover({
  where,
  state,
  want,
  onWant,
  old,
  disabled,
  testId = "draft-mcp",
}: {
  where?: string;
  state: McpOfferLoad;
  want: Record<string, boolean>;
  onWant(next: Record<string, boolean>): void;
  old?: boolean;
  disabled?: boolean;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const count =
    state && !("error" in state)
      ? state.list.entries.filter((e) => (want[e.name] ?? e.on)).length
      : null;
  const changed = Object.keys(want).length > 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex h-7 items-center gap-1.25 rounded-lg px-2 text-[13px] font-medium transition-colors cursor-pointer",
            changed
              ? "bg-accent/70 text-chat-foreground"
              : "text-chat-foreground-faint hover:bg-pill-hover-bg hover:text-chat-foreground",
            "data-[state=open]:bg-pill-hover-bg data-[state=open]:text-chat-foreground",
          )}
          aria-label={count !== null ? `MCP ${count}` : "MCP"}
          title="选择这个会话启用的 MCP 服务（Studio 自带的 amo 一直都在）"
          data-testid={`${testId}-trigger`}
        >
          <Plug className="size-3.5 shrink-0 opacity-75" strokeWidth={1.75} />
          <span className="whitespace-nowrap">MCP{count !== null ? ` ${count}` : ""}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={8}
        tone="menu"
        wheelScroll
        className="w-[340px] p-3"
        data-testid={testId}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground">{where ? `${where} 的 MCP` : "会话 MCP"}</span>
          <span className="text-[11px] text-muted-foreground">amo 始终启用</span>
        </div>
        <McpPick {...(where ? { where } : {})} state={state} want={want} onWant={onWant} {...(old ? { old } : {})} disabled={disabled} />
      </PopoverContent>
    </Popover>
  );
}

/**
 * Orca-style Popover for 常用预设 (session presets), shown in the context bar only when presets exist.
 */
export function PresetPopover({
  presets,
  profiles,
  pick,
  options,
  onPick,
}: {
  presets: readonly SessionPreset[];
  profiles: readonly ModelProfile[];
  pick: ModelPick;
  options: Omit<SessionOptions, "model">;
  onPick(pick: ModelPick, options: Omit<SessionOptions, "model">): void;
}) {
  const [open, setOpen] = useState(false);
  const shown = presets.filter((p) => profiles.some((x) => x.id === p.profileId && !x.hidden && !x.unavailable));
  if (!shown.length) return null;

  const activePreset = shown.find((p) => {
    const next = { profileId: p.profileId, model: p.options.model ?? null };
    const { model: _m, ...rest } = p.options;
    return samePick(next, pick) && sameOptions(rest, options);
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer",
            activePreset
              ? "border-border bg-background text-foreground shadow-2xs hover:bg-pill-hover-bg"
              : "border-transparent bg-muted/65 text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground",
            "data-[state=open]:border-border data-[state=open]:bg-accent data-[state=open]:text-foreground",
          )}
          data-testid="draft-presets-trigger"
        >
          <SlidersHorizontal className="size-3.5 shrink-0 opacity-70" />
          <span className="truncate max-w-[120px]">{activePreset ? activePreset.name : "常用预设"}</span>
          <ChevronDown className="size-3 shrink-0 opacity-55" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} tone="menu" className="w-[240px] p-1.5" data-testid="draft-presets-popover">
        <div className="px-2 pt-1 pb-1.5 text-[11px] font-medium text-muted-foreground">常用预设</div>
        <div className="flex flex-col gap-0.5" role="group" aria-label="常用预设">
          {shown.map((p) => {
            const next = { profileId: p.profileId, model: p.options.model ?? null };
            const { model: _m, ...rest } = p.options;
            const active = samePick(next, pick) && sameOptions(rest, options);
            const prof = profiles.find((x) => x.id === p.profileId);
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={active}
                title={optionsSummary(null, p.options)}
                onClick={() => {
                  onPick(next, rest);
                  setOpen(false);
                }}
                data-testid="preset-chip"
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors cursor-pointer",
                  active ? "bg-accent font-medium text-accent-foreground" : "hover:bg-accent/70 text-foreground",
                )}
              >
                <Check className={cn("size-3.5 shrink-0", active ? "opacity-100" : "opacity-0")} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {prof && <span className="shrink-0 text-[11px] text-muted-foreground">{prof.label}</span>}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
