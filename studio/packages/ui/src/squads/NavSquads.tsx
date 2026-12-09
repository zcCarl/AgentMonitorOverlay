import { useState } from "react";
import type { Session, SquadView } from "@amo-studio/protocol";
import { ContextMenu } from "../lib/ContextMenu.js";
import { readStored, writeStored } from "../lib/stored.js";
import { useStuckAcks } from "./ack.js";
import { personName, squadNow, squadWords } from "./model.js";
import { useTracked } from "../focus/pins.js";
import { SQUAD_NAME_MAX, TrackedMark } from "./parts.js";
import { NameField } from "../task/EditableName.js";
import { ChevronRight, Plus, Users } from "lucide-react";
import { cn } from "../orca/lib/class-names.js";

const FOLD_KEY = "amo.navSquadsFolded";

/**
 * 「小队」 in the left column, between 专题 and 项目 unless the person moved it (R5-10: `drag`, the left column's): each with
 * how many of it wait for the person. Folded it keeps those, and the one in front.
 */
export function NavSquads({ squads, sessions, current, onOpen, onNew, onRename }: { squads: readonly SquadView[]; sessions: readonly Session[]; /** The 小队 in front. */ current: string | null; onOpen(squadId: string): void; onNew(): void; onRename(squadId: string, name: string): void }) {
  const acked = useStuckAcks();
  const tracking = useTracked();
  const [folded, setFolded] = useState(() => readStored(FOLD_KEY) === "1");
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const all = squads.map((q) => squadNow(q, sessions, acked));
  const shown = folded ? all.filter((n) => n.needs.length || n.squad.id === current || n.squad.id === renaming) : all;
  return (
    <section className="mt-2 flex flex-col gap-0.5" aria-label="小队" data-testid="nav-squads">
      <div className="flex h-7 items-center gap-1 px-1">
        <button
          type="button"
          className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 text-left text-xs font-semibold text-muted-foreground hover:bg-worktree-sidebar-foreground/8"
          aria-expanded={!folded}
          onClick={() => {
            setFolded(!folded);
            writeStored(FOLD_KEY, folded ? "0" : "1");
          }}
          title={folded ? "展开" : "折叠：只留有事要你处理的"}
        >
          <ChevronRight className={cn("size-3 transition-transform", !folded && "rotate-90")} aria-hidden />
          小队
          <span className="ml-auto text-3xs tabular-nums">{all.length}</span>
        </button>
        <button type="button" className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-worktree-sidebar-foreground/8 hover:text-foreground" onClick={onNew} aria-label="起小队" title="起小队" data-testid="nav-squad-new">
          <Plus className="size-3.5" />
        </button>
      </div>
      {shown.map((n) =>
        n.squad.id === renaming ? (
          <NameField key={n.squad.id} className="nav-rename" value={n.squad.name} label="小队名" maxLength={SQUAD_NAME_MAX} onSave={(name) => onRename(n.squad.id, name)} onClose={() => setRenaming(null)} />
        ) : (
          <div key={n.squad.id} className="nav-item">
            <button
              type="button"
              className={cn("flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[12.5px]", n.squad.id === current ? "bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground" : "text-worktree-sidebar-foreground/65 hover:bg-worktree-sidebar-foreground/8")}
              aria-current={n.squad.id === current}
              onClick={() => onOpen(n.squad.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ id: n.squad.id, x: e.clientX, y: e.clientY });
              }}
              title={[n.squad.name, squadWords(n).map((w) => w.text).join(" · ")].join("\n")}
              data-testid="nav-squad"
              data-squad={n.squad.id}
            >
              <Users className="size-3.5 shrink-0 opacity-70" strokeWidth={1.75} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{n.squad.name}</span>
              {n.people.some((x) => x.s && tracking.has(x.s)) && <TrackedMark title={`追踪着：${n.people.filter((x) => x.s && tracking.has(x.s)).map((x) => personName(x.p).main).join("、")}`} />}
              {n.needs.length > 0 && (
                <span className="shrink-0 rounded-sm bg-amber-500/15 px-1 text-3xs font-semibold tabular-nums text-amber-700 dark:text-amber-300" title={`${n.needs.length} 个会话要你处理`} data-testid="nav-squad-needs">
                  ! {n.needs.length}
                </span>
              )}
              <span className="text-3xs tabular-nums text-muted-foreground">{n.people.filter((x) => x.p.role === "member").length}</span>
            </button>
          </div>
        ),
      )}
      {menu && (
        <ContextMenu at={menu} label="小队" onClose={() => setMenu(null)}>
          <button
            type="button"
            role="menuitem"
            title="只改显示的名字；领队、队员和会话标题都不变"
            onClick={() => {
              setRenaming(menu.id);
              setMenu(null);
            }}
            data-testid="nav-squad-rename"
          >
            改名…
          </button>
        </ContextMenu>
      )}
      {!all.length && !folded && (
        // Where the archived ones are restored, too.
        <button type="button" className="rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-worktree-sidebar-foreground/8" onClick={() => onOpen("")} data-testid="nav-squads-none">
          还没有小队
        </button>
      )}
    </section>
  );
}
