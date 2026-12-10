import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { DESK_CAPABILITIES, DESK_CAPABILITY_LABEL } from "@amo-studio/protocol";
import { Button } from "../orca/components/ui/button.js";
import { Input } from "../orca/components/ui/input.js";
import { Command, CommandInput, CommandEmpty, CommandGroup, CommandItem, CommandList } from "../orca/components/ui/command.js";
import { Popover, PopoverContent, PopoverTrigger } from "../orca/components/ui/popover.js";
import { ModeMark } from "../squads/ModeMark.js";
import { PillCheck } from "./PillCheck.js";
import { SquadsLoadState } from "./useSquads.js";
import type { SquadPicker } from "./SquadStart.js";

/** All creation paths share the same team identity and tool grants; session setup remains its own concern. */
export function SquadFields({ picker, busy, compact = false }: { picker: SquadPicker; busy: boolean; compact?: boolean }) {
  const { data, pick, setPick, choose, loadState, valid } = picker;
  const [open, setOpen] = useState(false);
  const template = data?.templates.find(t => t.file === pick?.template);
  return <div className="flex min-w-0 flex-col gap-4 text-sm" data-testid="squad-fields">
    <SquadsLoadState state={loadState} />
    {data && !data.templates.length && <p className="m-0 text-xs text-muted-foreground" data-testid="squad-start-none">还没有小队模板。请先打开工作台，创建或检查小队模板。</p>}
    <label className="flex flex-col gap-1.5"><span className="font-medium">小队名称</span><Input aria-label="小队名" value={pick?.name ?? ""} placeholder={template ? `可不填，默认「${template.name}」` : "先选择模板"} maxLength={40} disabled={busy || !pick} onChange={e => pick && setPick({ ...pick, name: e.target.value })} data-testid="squad-start-name" /></label>
    <div className="flex flex-col gap-1.5"><span className="font-medium">小队模板</span>
      <Popover open={open} onOpenChange={setOpen}><PopoverTrigger asChild><Button type="button" variant="outline" className="justify-between" disabled={busy || !data} data-testid="squad-template-picker">{template?.name ?? "选择模板"}<ChevronDown className="size-3.5" /></Button></PopoverTrigger>
        <PopoverContent align="start" className="w-[min(380px,calc(100vw-40px))] p-0"><Command><CommandInput placeholder="搜索小队模板" /><CommandList><CommandEmpty>没有匹配的模板</CommandEmpty><CommandGroup>
          {data?.templates.map(t => <CommandItem key={t.file} value={`${t.name} ${t.brief}`} disabled={!!t.error} onSelect={() => { choose(t.file); setOpen(false); }} data-testid={compact ? "draft-squad-template" : "squad-start-template"} data-name={t.name} data-picked={t.file === pick?.template || undefined}>
            <Check className={`size-3.5 shrink-0 ${t.file === pick?.template ? "" : "opacity-0"}`} /><span className="flex min-w-0 flex-col whitespace-normal wrap-anywhere"><b>{t.name}</b><span className={t.error ? "text-destructive" : "text-muted-foreground"}>{t.error ?? t.brief}</span></span>
          </CommandItem>)}
        </CommandGroup></CommandList></Command></PopoverContent>
      </Popover>
      {template && <p className="m-0 text-xs leading-relaxed text-muted-foreground wrap-anywhere">{template.brief} · 队员默认 <ModeMark mode={template.mode ?? "semi"} /></p>}
      {pick && !valid && !loadState.loading && <p role="alert" className="m-0 text-xs text-destructive">{template?.error ?? "所选模板已不可用，请重新选择；已写的内容会保留。"}</p>}
    </div>
    <div className="flex flex-col gap-2"><span className="font-medium">领队能做什么</span><div className="flex flex-wrap gap-1.5" role="group" aria-label="领队能用的派活工具">
      {DESK_CAPABILITIES.map(c => <PillCheck key={c} label={DESK_CAPABILITY_LABEL[c]} checked={!!pick?.grants.includes(c)} disabled={busy || !pick} onChange={on => pick && setPick({ ...pick, grants: on ? [...pick.grants, c] : pick.grants.filter(g => g !== c) })} testId={`${compact ? "draft-squad" : "squad-start"}-grant-${c}`} />)}
    </div><p className="m-0 text-xs text-muted-foreground">这是领队的派活工具，不是模型权限。之后可在小队设置中调整。</p></div>
  </div>;
}
