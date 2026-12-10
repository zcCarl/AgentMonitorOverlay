import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "../orca/components/ui/collapsible.js";
import { SquadArchiveDialog } from "../squads/SquadArchiveDialog.js";
import { useState } from "react";
import { DESK_CAPABILITIES, DESK_CAPABILITY_LABEL, SQUAD_TEMPLATE_DIR, type DeskCapability, type DeskSquads, type Session, type SquadView } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { Button } from "../orca/components/ui/button.js";
import { useStuckAcks } from "../squads/ack.js";
import { personName, squadNow } from "../squads/model.js";
import { StandWord } from "../squads/parts.js";
import { PillCheck } from "./PillCheck.js";
import { ModeMark } from "../squads/ModeMark.js";

// 小队面板 (R3-4 第一批, 2026-12-03, plans/desk-squads.md). The user (批注 10): AMO 的小队面板保持最简，只做必须由 AMO 管的事
// — tick what each 领队 may do, 归档 and 恢复, see which 小队 there are, a broken 小队模板 in red. Their turns and the
// reports are the 工作台 page's to draw (it reads _amo/squads.json and _amo/reports/), not this panel's. Its 队员 are listed
// since R3-25 (the user 12-07, changing 12-03's 面板上不做队员列表): they are in no task, so this is how they are reached
// when the 工作台 page does not show them — the name and how it stands, a click opens it on the 小队's page
// (its window until R4-2, 2026-12-07, when the 小队 got pages), nothing more.

export { useSquads } from "./useSquads.js";
import { useSquads, SquadsLoadState } from "./useSquads.js";

/** 「小队」 in the 工作台's head: how many, and a mark when a template is broken. */
export function SquadsButton({ link, sessions, onOpen }: { link: HostLink; sessions: readonly Session[]; onOpen(squadId: string, sessionId: string): void }) {
  const [data, setData, loadState] = useSquads(link);
  const [open, setOpen] = useState(false);
  const broken = data?.templates.filter((t) => t.error).length ?? 0;
  return (
    <>
      <Button type="button" variant="outline" size="xs" className="desk-squads-btn" onClick={() => setOpen(true)} title="有哪些小队、各领队能用哪些派活工具" data-testid="desk-squads-open">
        小队{data?.squads.length ? ` ${data.squads.length}` : ""}
        {broken > 0 && (
          <span className="desk-squads-bad" title={`${broken} 个小队模板坏了`}>
            !
          </span>
        )}
      </Button>
      {open && <SquadsDialog link={link} sessions={sessions} data={data} loadState={loadState} onData={setData} onOpen={(q, s) => (setOpen(false), onOpen(q, s))} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The list and the 小队 page use the same session state, including descendant work and waits. */
function SquadMembers({ squad, sessions, onOpen }: { squad: SquadView; sessions: readonly Session[]; onOpen(sessionId: string): void }) {
  const acked = useStuckAcks();
  const people = new Map(squadNow(squad, sessions, acked).people.map((x) => [x.p.sessionId, x]));
  const rows = squad.sessions.flatMap((p) => {
    const x = people.get(p.sessionId);
    return x && p.role !== "lead" ? [x] : [];
  });
  if (!rows.length) return null;
  return (
    <ul className="desk-squad-members" aria-label="队员">
      {rows.map((x) => {
        const { main, small } = personName(x.p);
        return (
          <li key={x.p.sessionId} style={{ paddingLeft: Math.min(Math.max(x.depth - 1, 0), 3) * 16 }}>
            <button type="button" className="desk-squad-member" onClick={() => onOpen(x.p.sessionId)} title={small ? `${main}\n会话「${small}」` : main} data-testid="desk-squad-member" data-session={x.p.sessionId} data-state={x.p.state}>
              <span className="desk-squad-mname">{main}</span>
              <StandWord x={x} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function SquadGrantFields({ name, grants, busy, onToggle }: { name: string; grants: readonly DeskCapability[]; busy: boolean; onToggle(c: DeskCapability, on: boolean): void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={`小队「${name}」的派活工具`}>
      {DESK_CAPABILITIES.map((c) => (
        <PillCheck key={c} label={DESK_CAPABILITY_LABEL[c]} checked={grants.includes(c)} disabled={busy} onChange={(on) => onToggle(c, on)} testId={`desk-squad-grant-${c}`} />
      ))}
    </div>
  );
}

export function SquadGrantsDialog({ link, squad, onData, onClose }: { link: HostLink; squad: SquadView; onData(data: DeskSquads): void; onClose(): void }) {
  const [grants, setGrants] = useState(squad.grants);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function toggle(c: DeskCapability, on: boolean) {
    setBusy(true);
    setError("");
    try {
      const next = await call(link, "PATCH /api/desk/squads/:id", { id: squad.id }, { grants: changedGrants(grants, c, on) });
      setGrants(next.squads.find((q) => q.id === squad.id)?.grants ?? grants);
      onData(next);
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal portal className="desk-squads-modal max-w-md" labelledBy="squad-grants-title" testId="squad-grants-dialog" busy={busy} onClose={onClose}>
      <span id="squad-grants-title" className="modal-title">派活工具 · {squad.name}</span>
      <span className="text-xs font-normal text-muted-foreground">勾选后立即生效；这是领队的派活工具，不是模型权限。</span>
      <SquadGrantFields name={squad.name} grants={grants} busy={busy} onToggle={(c, on) => void toggle(c, on)} />
      {error && <span className="form-error" role="alert">{error}</span>}
      <div className="flex justify-end"><Button type="button" variant="outline" size="xs" disabled={busy} onClick={onClose}>关闭</Button></div>
    </Modal>
  );
}

const changedGrants = (grants: readonly DeskCapability[], c: DeskCapability, on: boolean) => on ? [...grants, c] : grants.filter((g) => g !== c);

function SquadsDialog({ link, sessions, data, loadState, onData, onOpen, onClose }: { link: HostLink; sessions: readonly Session[]; data: DeskSquads | null; loadState: ReturnType<typeof useSquads>[2]; onData(data: DeskSquads): void; onOpen(squadId: string, sessionId: string): void; onClose(): void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [ending, setEnding] = useState("");
  // The boxes as ticked, until the Host answers (then its answer).
  const [pending, setPending] = useState<{ id: string; grants: DeskCapability[] } | null>(null);
  const grantsOf = (s: SquadView) => (pending?.id === s.id ? pending.grants : s.grants);

  async function patch(squad: { id: string }, body: { grants?: DeskCapability[]; end?: boolean }) {
    setBusy(squad.id);
    setError("");
    if (body.grants) setPending({ id: squad.id, grants: body.grants });
    try {
      onData(await call(link, "PATCH /api/desk/squads/:id", { id: squad.id }, body));
      setEnding("");
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setPending(null);
      setBusy("");
    }
  }
  // Its own sessions, not those in tasks.
  const ownOf = (s: SquadView) => s.sessions.filter((x) => !x.taskId).length;
  const toggle = (squad: SquadView, c: DeskCapability, on: boolean) => void patch(squad, { grants: changedGrants(grantsOf(squad), c, on) });

  const endingSquad = data?.squads.find(s => s.id === ending);
  return (
    <Modal portal className="flex w-[min(640px,calc(100vw-32px))] max-h-[85vh] flex-col overflow-hidden p-0" labelledBy="desk-squads-title" testId="desk-squads-dialog" busy={!!busy} onClose={onClose}>
      <header className="shrink-0 border-b border-border px-5 py-4"><h2 className="m-0 text-base font-semibold" id="desk-squads-title">小队管理</h2><p className="mt-1 mb-0 text-xs text-muted-foreground">起小队用左栏的 ＋。派活工具勾选后立即生效。</p></header>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-5">
        <SquadsLoadState state={loadState} />
        {error && <p className="m-0 text-sm text-destructive wrap-anywhere" role="alert" data-testid="desk-squads-error">{error}</p>}
        <Collapsible defaultOpen><CollapsibleTrigger className="w-full text-left text-sm font-semibold">活跃小队 {data?.squads.length ?? 0}</CollapsibleTrigger><CollapsibleContent className="pt-2">
          {data && !data.squads.length && <p className="text-sm text-muted-foreground" data-testid="desk-squads-none">还没有小队。</p>}
          {data?.squads.map(s => <Collapsible key={s.id} className="border-b border-border py-2" data-testid="desk-squad" data-squad={s.id}>
            <div className="flex min-w-0 items-center gap-2"><CollapsibleTrigger className="flex min-w-0 flex-1 flex-col gap-1 text-left"><span className="text-sm font-medium wrap-anywhere">{s.name}</span><span className="text-xs text-muted-foreground">{s.members} 个队员 · 默认 <ModeMark mode={s.mode} /></span></CollapsibleTrigger><Button variant="ghost" size="xs" onClick={() => onOpen(s.id, s.lead.sessionId)} data-testid="desk-squad-lead">{s.lead.title}</Button><Button variant="ghost" size="xs" onClick={() => setEnding(s.id)} data-testid="desk-squad-end">归档…</Button></div>
            <CollapsibleContent className="flex flex-col gap-3 pt-3">
              <p className="m-0 text-xs text-muted-foreground wrap-anywhere">领队：{s.lead.title}{s.lead.archived ? "（已归档）" : ""} · {s.lead.project ?? "公共目录"}<br />模板：{s.template}</p>
              <SquadMembers squad={s} sessions={sessions} onOpen={id => onOpen(s.id, id)} />
              <SquadGrantFields name={s.name} grants={grantsOf(s)} busy={busy === s.id} onToggle={(c, on) => toggle(s, c, on)} />
            </CollapsibleContent>
          </Collapsible>)}
        </CollapsibleContent></Collapsible>
        {!!data?.archived.length && <Collapsible data-testid="desk-squads-archived"><CollapsibleTrigger className="text-sm font-semibold">已归档 {data.archived.length}</CollapsibleTrigger><CollapsibleContent className="pt-2">{data.archived.map(s => <div key={s.id} className="flex items-center gap-2 border-b border-border py-2" data-testid="desk-squad-archived" data-squad={s.id}><span className="min-w-0 flex-1 text-sm wrap-anywhere">{s.name}<small className="block text-xs text-muted-foreground">{new Date(s.archivedAt).toLocaleDateString("zh-CN")} · {s.sessions} 个会话一起恢复</small></span><Button variant="outline" size="xs" disabled={busy === s.id} onClick={() => void patch(s, { end: false })} data-testid="desk-squad-restore">恢复</Button></div>)}</CollapsibleContent></Collapsible>}
        <Collapsible><CollapsibleTrigger className="text-sm font-semibold">模板 {data?.templates.length ?? 0}</CollapsibleTrigger><CollapsibleContent className="pt-2"><p className="text-xs text-muted-foreground">工作台的 {SQUAD_TEMPLATE_DIR}/</p>{data?.templates.map(t => <div key={t.file} className="border-b border-border py-2" data-testid="desk-squad-template" data-bad={t.error ? "true" : undefined}><b className="text-sm">{t.name}</b><p className={`m-0 text-xs leading-relaxed wrap-anywhere ${t.error ? "text-destructive" : "text-muted-foreground"}`}>{t.error ?? t.brief}</p></div>)}</CollapsibleContent></Collapsible>
      </div>
      <footer className="flex shrink-0 justify-end border-t border-border px-5 py-3"><Button variant="outline" size="xs" disabled={!!busy} onClick={onClose}>关闭</Button></footer>
      {endingSquad && <SquadArchiveDialog error={error} name={endingSquad.name} own={ownOf(endingSquad)} busy={!!busy} onClose={() => setEnding("")} onConfirm={() => void patch(endingSquad, { end: true })} testId="desk-squad-end-go" />}
    </Modal>
  );
}
