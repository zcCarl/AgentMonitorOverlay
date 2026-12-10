import { useCallback, useEffect, useState } from "react";
import { DESK_CAPABILITIES, DESK_CAPABILITY_LABEL, SQUAD_TEMPLATE_DIR, type DeskCapability, type DeskSquads, type Session, type SquadView } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { onHostEvent, onHostReconnect } from "../host/events.js";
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

/** The 小队 and templates, read again when _amo/squads.json or a template changed. */
export function useSquads(link: HostLink): [DeskSquads | null, (data: DeskSquads) => void] {
  const [data, setData] = useState<DeskSquads | null>(null);
  const load = useCallback(() => {
    call(link, "GET /api/desk/squads")
      .then(setData)
      .catch(() => setData(null));
  }, [link]);
  useEffect(load, [load]);
  useEffect(() => onHostReconnect(load), [load]);
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type === "desk.changed" && e.paths.some((p) => p === "_amo/squads.json" || p.startsWith(`${SQUAD_TEMPLATE_DIR}/`))) load();
      }),
    [load],
  );
  return [data, setData];
}

/** 「小队」 in the 工作台's head: how many, and a mark when a template is broken. */
export function SquadsButton({ link, sessions, onOpen }: { link: HostLink; sessions: readonly Session[]; onOpen(squadId: string, sessionId: string): void }) {
  const [data, setData] = useSquads(link);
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
      {open && <SquadsDialog link={link} sessions={sessions} data={data} onData={setData} onOpen={(q, s) => (setOpen(false), onOpen(q, s))} onClose={() => setOpen(false)} />}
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
      <span className="text-xs font-normal text-muted-foreground">勾选领队能使用的工具。</span>
      <SquadGrantFields name={squad.name} grants={grants} busy={busy} onToggle={(c, on) => void toggle(c, on)} />
      {error && <span className="form-error" role="alert">{error}</span>}
      <div className="flex justify-end"><Button type="button" variant="outline" size="xs" disabled={busy} onClick={onClose}>关闭</Button></div>
    </Modal>
  );
}

const changedGrants = (grants: readonly DeskCapability[], c: DeskCapability, on: boolean) => on ? [...grants, c] : grants.filter((g) => g !== c);

function SquadsDialog({ link, sessions, data, onData, onOpen, onClose }: { link: HostLink; sessions: readonly Session[]; data: DeskSquads | null; onData(data: DeskSquads): void; onOpen(squadId: string, sessionId: string): void; onClose(): void }) {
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

  return (
    <Modal portal className="desk-squads-modal" labelledBy="desk-squads-title" testId="desk-squads-dialog" onClose={onClose}>
      <span className="modal-title" id="desk-squads-title">
        小队
      </span>
      <p className="m-0 text-xs font-normal leading-relaxed text-muted-foreground">起小队用左栏「小队」旁的 ＋。</p>
      {!data ? (
        <span className="settings-hint">正在读取…</span>
      ) : data.squads.length === 0 ? (
        <span className="desk-squads-none" data-testid="desk-squads-none">
          还没有小队。
        </span>
      ) : (
        <ul className="desk-squads-list">
          {data.squads.map((s) => (
            <li key={s.id} className="desk-squad" data-testid="desk-squad" data-squad={s.id}>
              <div className="desk-squad-head">
                <span className="desk-squad-name">{s.name}</span>
                <code className="desk-squad-template" title="从这个模板起的；模板改了，领队和队员的角色卡跟着变">
                  {s.template}
                </code>
                <span className="spacer" />
                {ending === s.id ? (
                  <>
                    <span className="desk-squad-confirm">{ownOf(s) ? `小队自己的 ${ownOf(s)} 个会话一起归档，以后能恢复` : "会话都在别的任务里，不动；以后能恢复"}</span>
                    <Button type="button" variant="outline" size="xs" onClick={() => setEnding("")} disabled={busy === s.id}>
                      取消
                    </Button>
                    <Button type="button" variant="destructive" size="xs" onClick={() => void patch(s, { end: true })} disabled={busy === s.id} data-testid="desk-squad-end-go">
                      归档
                    </Button>
                  </>
                ) : (
                  <Button type="button" variant="outline" size="xs" onClick={() => setEnding(s.id)} disabled={busy === s.id} data-testid="desk-squad-end">
                    归档…
                  </Button>
                )}
              </div>
              <div className="desk-squad-lead">
                领队{" "}
                <button type="button" className="link-btn" onClick={() => onOpen(s.id, s.lead.sessionId)} title="在小队页打开" data-testid="desk-squad-lead">
                  {s.lead.title}
                </button>
                {s.lead.archived && <span className="desk-squad-warn">（已归档）</span>}
                <span className="desk-squad-meta">
                  {[s.lead.project, s.lead.task].filter(Boolean).join(" · ")} · 队员默认 <ModeMark mode={s.mode} /> · {s.members} 个队员
                </span>
              </div>
              <SquadMembers squad={s} sessions={sessions} onOpen={(id) => onOpen(s.id, id)} />
              <SquadGrantFields name={s.name} grants={grantsOf(s)} busy={busy === s.id} onToggle={(c, on) => toggle(s, c, on)} />
            </li>
          ))}
        </ul>
      )}
      {data && data.archived.length > 0 && (
        <details className="desk-squads-archived" data-testid="desk-squads-archived">
          <summary>已归档 {data.archived.length}</summary>
          <ul>
            {data.archived.map((s) => (
              <li key={s.id} data-testid="desk-squad-archived" data-squad={s.id}>
                <span className="desk-squads-tname">{s.name}</span>
                <span className="desk-squads-tnote">
                  {new Date(s.archivedAt).toLocaleDateString("zh-CN")} 归档{s.sessions ? ` · ${s.sessions} 个会话一起恢复` : ""}
                </span>
                <span className="spacer" />
                <Button type="button" variant="outline" size="xs" onClick={() => void patch(s, { end: false })} disabled={busy === s.id} data-testid="desk-squad-restore">
                  恢复
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {error && (
        <span className="form-error" role="alert" data-testid="desk-squads-error">
          {error}
        </span>
      )}
      {data && data.templates.length > 0 && (
        <div className="desk-squads-templates">
          <span className="settings-label">模板（工作台的 {SQUAD_TEMPLATE_DIR}/）</span>
          <ul>
            {data.templates.map((t) => (
              <li key={t.file} className={t.error ? "bad" : ""} data-testid="desk-squad-template" data-bad={t.error ? "true" : undefined}>
                <span className="desk-squads-tname">{t.name}</span>
                <span className="desk-squads-tnote">{t.error ?? t.brief}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex justify-end">
        <Button type="button" variant="outline" size="xs" onClick={onClose}>
          关闭
        </Button>
      </div>
    </Modal>
  );
}
