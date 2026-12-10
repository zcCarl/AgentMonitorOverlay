import type { ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "../orca/components/ui/button.js";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "../orca/components/ui/dropdown-menu.js";
import { EditableName } from "../task/EditableName.js";

export interface SquadHeadAction { label: string; testId: string; run(): void; disabled?: boolean; pressed?: boolean; title?: string }
export function SquadSessionHead({ title, archived, rename, before, after, actions, model, project, menu, archiveOff }: { title: string; archived: boolean; rename(value: string): void; before?: ReactNode; after?: ReactNode; actions?: ReactNode; model: string; project?: string | null; menu: SquadHeadAction[]; archiveOff?: string }) {
  return <header className="flex shrink-0 flex-col gap-0.5 border-b border-border bg-background px-3 py-0.5" data-testid="thread-head" data-compact>
    <div className="flex min-w-0 items-center gap-2"><div className="flex min-w-0 flex-1 items-center gap-2">{before}<span className="min-w-0 truncate text-sm font-semibold"><EditableName value={title} placeholder="新会话" label="会话名" disabled={archived} onSave={rename} /></span></div><div className="flex shrink-0 items-center gap-1">{actions}<DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label="会话的更多操作" data-testid="session-more"><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end" data-testid="session-menu">
      <div className="max-w-72 px-2 py-1.5 text-xs text-muted-foreground wrap-anywhere">{model}<br />{project ?? "公共目录"}</div><DropdownMenuSeparator />
      {archiveOff && <p className="max-w-64 px-2 text-xs text-muted-foreground whitespace-normal wrap-anywhere" data-testid="session-archive-off">{archiveOff}</p>}
      {menu.map(item => <DropdownMenuItem key={item.testId} disabled={item.disabled} aria-pressed={item.pressed} onSelect={item.run} title={item.title} data-testid={item.testId}>{item.label}</DropdownMenuItem>)}
    </DropdownMenuContent></DropdownMenu></div></div>
    <div className="flex h-5 min-w-0 items-center gap-2 text-xs text-muted-foreground">{after}<span className="min-w-0 truncate" title={`${model} · ${project ?? "公共目录"}`}>{model} · {project ?? "公共目录"}</span></div>
  </header>;
}
