import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { SQUAD_MODES, type SquadMode, type SquadSession } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Button } from "../orca/components/ui/button.js";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem } from "../orca/components/ui/dropdown-menu.js";
import { showToast } from "../lib/toast.js";
import { MODE_WHAT, MODE_WORD, ModeIcon, modeTitle } from "./ModeMark.js";
import { personName } from "./model.js";

export function ModeButton({ link, p }: { link: HostLink; p: SquadSession }) {
  const [busy, setBusy] = useState(false);
  if (p.role !== "member" || !p.mode) return null;
  async function set(mode: SquadMode) {
    if (busy || mode === p.mode) return;
    setBusy(true);
    try {
      await call(link, "PATCH /api/desk/members/:sessionId", { sessionId: p.sessionId }, { mode });
      showToast(`「${personName(p).main}」改成 ${MODE_WORD[mode]} 了：${MODE_WHAT[mode]}`);
    } catch (err) { showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true }); }
    finally { setBusy(false); }
  }
  return <DropdownMenu><DropdownMenuTrigger asChild>
    <Button type="button" variant="ghost" size="xs" className="h-5" disabled={busy} aria-busy={busy} aria-label={`档位：${MODE_WORD[p.mode]}`} title={`${modeTitle(p.mode)}。问题按新档位立即分流，其余下一轮生效。`} data-testid="squad-mode" data-mode={p.mode}>
      <ModeIcon mode={p.mode} />{MODE_WORD[p.mode]}<ChevronDown className="size-3" />
    </Button>
  </DropdownMenuTrigger><DropdownMenuContent align="start" className="max-w-[min(360px,calc(100vw-24px))]" data-testid="squad-mode-menu">
    <DropdownMenuRadioGroup value={p.mode} onValueChange={value => void set(value as SquadMode)}>
      {SQUAD_MODES.map(mode => <DropdownMenuRadioItem key={mode} value={mode} data-mode={mode} className="items-start whitespace-normal"><span className="flex flex-col gap-1"><b>{MODE_WORD[mode]}</b><span className="text-xs text-muted-foreground">{MODE_WHAT[mode]}</span></span></DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
  </DropdownMenuContent></DropdownMenu>;
}
