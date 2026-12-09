import { useMemo, useState } from "react";
import { Check, ChevronDown, Folder, Layers, Plus } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "../orca/components/ui/popover.js";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "../orca/components/ui/command.js";
import { cn } from "../orca/lib/class-names.js";
import { GROUP_HEADINGS, type Choice, type ChoiceGroup } from "./choices.js";

/** A long folder path cut from its start so the distinguishing end stays visible. */
function tailHint(hint: string, max = 38): string {
  return hint.length > max && /[\\/]/.test(hint) ? `…${hint.slice(-(max - 1))}` : hint;
}

const GROUP_ORDER: readonly ChoiceGroup[] = ["topic", "pinned", "recent", "all"];

const substringFilter = (value: string, search: string): number => {
  const q = search.trim().toLowerCase();
  if (!q) return 1;
  const v = value.toLowerCase();
  if (v.includes(q)) return v.startsWith(q) ? 1 : 0.8;
  // Multi-word AND match.
  const parts = q.split(/\s+/);
  return parts.every((p) => v.includes(p)) ? 0.6 : 0;
};

/**
 * Orca-style searchable Popover + Command picker for 项目 / 专题 on the new-task page.
 * Keeps the main canvas clean regardless of how many projects or topics exist.
 */
export function ChoicePopover({
  kind,
  noun,
  choices,
  selected,
  noneLabel = "不选",
  noneHint,
  noneDisabled,
  onPick,
  onAdd,
  addLabel,
  testId,
}: {
  kind: "project" | "topic";
  noun: string;
  choices: readonly Choice[];
  selected: string | null;
  noneLabel?: string;
  noneHint?: string;
  noneDisabled?: string | undefined;
  onPick(id: string | null): void;
  onAdd?: () => void;
  addLabel?: string;
  testId: string;
}) {
  const [open, setOpen] = useState(false);
  const current = choices.find((c) => c.id === selected) ?? null;

  const grouped = useMemo(() => {
    const map = new Map<ChoiceGroup, Choice[]>();
    for (const c of choices) {
      const list = map.get(c.group);
      if (list) list.push(c);
      else map.set(c.group, [c]);
    }
    return GROUP_ORDER.map((g) => ({ group: g, items: map.get(g) ?? [] })).filter((g) => g.items.length > 0);
  }, [choices]);

  const Icon = kind === "project" ? Folder : Layers;
  const display = current ? current.name : kind === "project" ? "不指定项目" : "选择专题";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex h-7 max-w-[220px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer",
            current
              ? "border-border bg-background text-foreground shadow-2xs hover:bg-pill-hover-bg"
              : "border-transparent bg-muted/65 text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground",
            "data-[state=open]:border-border data-[state=open]:bg-accent data-[state=open]:text-foreground",
          )}
          aria-label={`${noun}：${current ? current.name : noneLabel}`}
          title={current?.hint || (current ? `${noun}：${current.name}` : `选择${noun}`)}
          data-testid={testId}
        >
          <Icon className="size-3.5 shrink-0 opacity-70" />
          <span className="truncate">{display}</span>
          {current?.group === "topic" && (
            <span className="shrink-0 rounded bg-muted px-1 py-px text-[10px] font-normal text-muted-foreground">
              {GROUP_HEADINGS.topic}
            </span>
          )}
          <ChevronDown className="size-3 shrink-0 opacity-55" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        tone="menu"
        wheelScroll
        className="w-[300px] p-0"
        data-testid={`${testId}-popover`}
      >
        <Command surface="menu" density="menu" filter={substringFilter}>
          <CommandInput
            variant="pill"
            autoFocus
            wrapperClassName="mx-1.5 mt-1.5 mb-1"
            placeholder={`搜索${noun}…`}
            aria-label={`搜索${noun}`}
          />
          <CommandList className="scrollbar-sleek max-h-[280px] p-1">
            <CommandEmpty>没有匹配的{noun}</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value={`__none__ ${noneLabel} ${noneHint ?? ""}`}
                disabled={!!noneDisabled}
                title={noneDisabled}
                onSelect={() => {
                  if (noneDisabled) return;
                  onPick(null);
                  setOpen(false);
                }}
                data-testid={`${testId}-none`}
              >
                <Check className={cn("size-3.5 shrink-0", selected === null && !noneDisabled ? "opacity-100" : "opacity-0")} />
                <span className="truncate">{noneLabel}</span>
                {noneHint && <span className="ml-auto truncate text-[11px] text-muted-foreground">{noneHint}</span>}
              </CommandItem>
            </CommandGroup>
            {grouped.map(({ group, items }) => (
              <CommandGroup key={group} heading={GROUP_HEADINGS[group]}>
                {items.map((c) => {
                  const active = selected === c.id;
                  return (
                    <CommandItem
                      key={c.id}
                      value={`${c.name} ${c.hint}`}
                      title={c.hint}
                      onSelect={() => {
                        onPick(c.id);
                        setOpen(false);
                      }}
                      data-testid={`${testId}-option`}
                      data-choice-id={c.id}
                    >
                      <Check className={cn("size-3.5 shrink-0", active ? "opacity-100" : "opacity-0")} />
                      <span className="truncate">{c.name}</span>
                      {c.hint && (
                        <span className="ml-auto max-w-[140px] truncate font-mono text-[10.5px] text-muted-foreground">
                          {tailHint(c.hint)}
                        </span>
                      )}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ))}
          </CommandList>
          {onAdd && (
            <>
              <CommandSeparator className="my-0" />
              <div className="p-1">
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
                  onClick={() => {
                    setOpen(false);
                    onAdd();
                  }}
                  data-testid={`${testId}-add`}
                >
                  <Plus className="size-3.5 shrink-0" />
                  <span>{addLabel ?? `添加${noun}`}</span>
                </button>
              </div>
            </>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
