import { useState } from "react";
import { defaultFilter } from "cmdk";
import { Check, ChevronsUpDown } from "lucide-react";
import { MODEL_ICON_CATALOG, MODEL_ICON_IDS, findModelIcon, type ChannelKind, type ModelIcon } from "@amo-studio/protocol";
import { Mark } from "../chat/ModelMark.js";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "../orca/components/ui/command.js";
import { Popover, PopoverContent, PopoverTrigger } from "../orca/components/ui/popover.js";

const filterIcon: typeof defaultFilter = (value, query, keywords) =>
  findModelIcon(query) === value ? 1 : defaultFilter(value, query, keywords);

export function ChannelIconPicker({ kind, label, model, icon, disabled, onChange }: {
  kind: ChannelKind;
  label: string;
  model: string;
  icon: ModelIcon | null;
  disabled: boolean;
  onChange(icon: ModelIcon | null): void;
}) {
  const [open, setOpen] = useState(false);
  const profile = { id: "", label, model, runtime: kind };
  const choose = (value: ModelIcon | null) => {
    onChange(value);
    setOpen(false);
  };
  return (
    <div className="channel-field grid [grid-template-columns:96px_1fr] items-center gap-2 text-[13px] [@media(max-width:_560px)]:[grid-template-columns:1fr]">
      <span id="channel-icon-label" className="text-muted-foreground">图标</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger type="button" disabled={disabled} aria-labelledby="channel-icon-label" aria-describedby="channel-icon-choice" className="flex h-8 w-52 max-w-full items-center gap-2 rounded-md border border-input bg-transparent px-2.5 text-left shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30">
          <Mark profile={icon ? { ...profile, icon } : profile} small />
          <span id="channel-icon-choice" className="min-w-0 flex-1 truncate">{icon ? MODEL_ICON_CATALOG[icon].label : "自动"}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent align="start" className="z-[70] w-64 max-w-[calc(100vw_-_32px)] p-0" aria-label="选择模型图标">
          <Command density="model" surface="inline" defaultValue={icon ?? "auto"} filter={filterIcon}>
            <CommandInput variant="picker" aria-label="搜索模型图标" placeholder="搜索模型或品牌" />
            <CommandList className="max-h-[min(288px,calc(var(--radix-popover-content-available-height)_-_40px))]">
              <CommandEmpty>没有找到图标</CommandEmpty>
              <CommandItem value="auto" keywords={["自动", "默认"]} onSelect={() => choose(null)}>
                <Mark profile={profile} small />自动
                {icon === null && <Check className="ml-auto size-3.5" aria-hidden="true" />}
              </CommandItem>
              {MODEL_ICON_IDS.map((value) => {
                const item = MODEL_ICON_CATALOG[value];
                return (
                  <CommandItem key={value} value={value} keywords={[item.label, ...item.aliases]} onSelect={() => choose(value)}>
                    <Mark profile={{ ...profile, icon: value }} small />{item.label}
                    {icon === value && <Check className="ml-auto size-3.5" aria-hidden="true" />}
                  </CommandItem>
                );
              })}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}
