import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { ModelProfile } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { useChoicesFor } from "../lib/choices.js";
import { normalPick, samePick, type ModelPick } from "../lib/recents.js";
import { pickable } from "../lib/profiles.js";
import { Mark, pickLabel } from "../chat/pickers.js";
import { AntigravityConnect } from "../settings/AntigravityConnect.js";
import { Popover, PopoverContent, PopoverTrigger } from "../orca/components/ui/popover.js";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "../orca/components/ui/command.js";
import { cn } from "../orca/lib/class-names.js";
import { tilePicks } from "./ModelRow.js";

const modelFilter = (value: string, search: string): number => {
  const q = search.trim().toLowerCase();
  if (!q) return 1;
  const v = value.toLowerCase();
  if (v.includes(q)) return v.startsWith(q) ? 1 : 0.8;
  return q.split(/\s+/).every((p) => v.includes(p)) ? 0.6 : 0;
};

/**
 * Orca-style searchable Popover + Command model selector for the new-task composer.
 * Replaces the sprawling inline tile row + inline drawer with a compact trigger button
 * and a searchable grouped popover (常用 + all accounts and their models).
 */
export function ModelPopover({
  link,
  profiles,
  pick,
  onPick,
  disabled,
}: {
  link: HostLink;
  profiles: readonly ModelProfile[];
  pick: ModelPick;
  onPick(pick: ModelPick): void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const visible = pickable(profiles, pick.profileId);
  const recents = tilePicks(profiles, pick);
  // Load choices for the current profile immediately (for the trigger label), and all visible profiles once open.
  const choices = useChoicesFor(
    link,
    open ? visible.map((p) => p.id) : [pick.profileId, ...recents.map((r) => r.profileId)],
  );

  const profileOf = (id: string) => profiles.find((p) => p.id === id);
  const currentProfile = profileOf(pick.profileId);
  const currentChoices = choices.get(pick.profileId);
  const currentModelId = pick.model ?? currentChoices?.models.find((m) => m.isDefault)?.id ?? null;
  const label = pickLabel(currentProfile, pick.model, currentChoices?.models);

  const choose = (next: ModelPick) => {
    onPick(next);
    setOpen(false);
    setSearch("");
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className={cn(
            "inline-flex h-7 max-w-[200px] items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-chat-foreground-faint transition-colors cursor-pointer",
            "hover:bg-pill-hover-bg hover:text-chat-foreground",
            "data-[state=open]:bg-pill-hover-bg data-[state=open]:text-chat-foreground",
            "disabled:opacity-50 disabled:cursor-default",
          )}
          aria-label={`模型：${label.sub ? `${label.main} (${label.sub})` : label.main}`}
          title={[label.sub ? `${label.sub} · ${label.main}` : label.main, "点击切换模型（Alt 1–4 切常用）"].join(" · ")}
          data-testid="draft-model-trigger"
        >
          <Mark profile={currentProfile} model={currentModelId} small />
          <span className="truncate text-chat-foreground">{label.main}</span>
          <ChevronDown className="size-3 shrink-0 opacity-65" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={8}
        tone="menu"
        wheelScroll
        className="w-[340px] p-0"
        data-testid="model-drawer"
      >
        <Command surface="menu" density="model" filter={modelFilter}>
          <CommandInput
            variant="pill"
            autoFocus
            wrapperClassName="mx-1.5 mt-1.5 mb-1"
            placeholder="搜索模型或渠道…"
            aria-label="搜索模型或渠道"
            value={search}
            onValueChange={setSearch}
          />
          <CommandList className="scrollbar-sleek max-h-[340px] p-1">
            <CommandEmpty>没有找到匹配的模型</CommandEmpty>
            {!search.trim() && recents.length > 0 && (
              <>
                <CommandGroup heading="常用" data-testid="model-recents">
                  {recents.map((t, i) => {
                    const p = profileOf(t.profileId);
                    const c = choices.get(t.profileId);
                    const mId = t.model ?? c?.models.find((m) => m.isDefault)?.id ?? null;
                    const l = pickLabel(p, t.model, c?.models);
                    const active = samePick(t, normalPick(pick));
                    return (
                      <CommandItem
                        key={`recent:${t.profileId}/${t.model ?? ""}`}
                        value={`常用 ${p?.label ?? ""} ${l.main} ${t.model ?? ""}`}
                        onSelect={() => choose(t)}
                        data-testid="model-tile"
                        aria-selected={active}
                        data-active={active ? "true" : undefined}
                      >
                        <Mark profile={p} model={mId} small />
                        <span className="min-w-0 flex-1 truncate">{l.main}</span>
                        {l.sub && l.sub !== l.main && (
                          <span className="shrink-0 truncate max-w-[100px] text-[11px] text-muted-foreground">{l.sub}</span>
                        )}
                        <kbd className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                          Alt {i + 1}
                        </kbd>
                        <Check className={cn("size-3.5 shrink-0", active ? "opacity-100" : "opacity-0")} />
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
                <CommandSeparator className="my-1" />
              </>
            )}
            {visible.map((p) => {
              const c = choices.get(p.id);
              return (
                <CommandGroup key={p.id} heading={p.label} aria-label={p.label} data-profile-id={p.id}>
                  {c === undefined && (
                    <div className="px-2 py-1.5 text-xs text-muted-foreground">正在读取…</div>
                  )}
                  {c === null && (
                    <CommandItem
                      value={`${p.label} ${p.id} 默认`}
                      onSelect={() => choose({ profileId: p.id, model: null })}
                    >
                      <Mark profile={p} small />
                      <span className="min-w-0 flex-1 truncate">默认</span>
                      <Check className={cn("size-3.5 shrink-0", samePick(pick, { profileId: p.id, model: null }) ? "opacity-100" : "opacity-0")} />
                    </CommandItem>
                  )}
                  {c?.models.map((m) => {
                    const active = pick.profileId === p.id && (pick.model === m.id || (pick.model === null && !!m.isDefault));
                    return (
                      <CommandItem
                        key={`${p.id}/${m.id}`}
                        value={`${p.label} ${m.label} ${m.id}`}
                        title={m.description}
                        onSelect={() => choose({ profileId: p.id, model: m.isDefault ? null : m.id })}
                        data-model-id={m.id}
                      >
                        <Mark profile={p} model={m.id} small />
                        <span className="min-w-0 flex-1 truncate">{m.label}</span>
                        <Check className={cn("size-3.5 shrink-0", active ? "opacity-100" : "opacity-0")} />
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              );
            })}
          </CommandList>
          <div className="border-t border-menu-separator px-2.5 py-2 flex flex-col gap-1.5">
            <AntigravityConnect link={link} profiles={profiles} />
            <span className="text-[11px] text-muted-foreground">
              Alt 1–4 切常用模型 · 设置 → 常用预设可保存整套组合
            </span>
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
