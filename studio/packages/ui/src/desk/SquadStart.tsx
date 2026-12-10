import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { type ModelProfile, type NewSessionInput, type Session, type SquadStartInput, type SquadView, type Task } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { dismissToasts } from "../lib/toast.js";
import { Textarea } from "../orca/components/ui/textarea.js";
import { SessionSetupFields, useSessionSetup } from "../sessionpick/SessionSetup.js";
import { useSquads } from "./useSquads.js";

// 人起小队 (R3-4 第二批, 2026-12-04, plans/desk-squads.md): before, only the 调度 could (desk_squad_start); now the person
// can too, in three places — the task page's session menu (设为领队… on the session shown, 起小队… for a new one in this
// task) and the new-task page's 「小队」 row. All three pick a 小队模板 and what its 领队 may do, here; the Host checks the
// rest (POST /api/desk/squads: not in the 调度's task, not a session already leading).

import type { SquadPick } from "./squadPick.js";
export type { SquadPick } from "./squadPick.js";

/** The templates and the pick, its grants starting from the template's 默认 (its `tools`) each time another is picked. */
export function useSquadPick(link: HostLink, initial?: string, saved?: { pick: SquadPick | null; setPick: Dispatch<SetStateAction<SquadPick | null>> }) {
  const [data, , loadState] = useSquads(link);
  const [localPick, setLocalPick] = useState<SquadPick | null>(null);
  const { pick, setPick } = saved ?? { pick: localPick, setPick: setLocalPick };
  const usable = data?.templates.filter((t) => !t.error) ?? [];
  useEffect(() => {
    if (pick || !data) return;
    const first = usable.find((t) => t.file === initial || t.name === initial) ?? usable[0];
    if (first) setPick({ template: first.file, grants: first.tools ?? [], name: "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, pick]);
  const choose = (file: string) => {
    const t = data?.templates.find((x) => x.file === file);
    if (t) setPick((cur) => ({ template: t.file, grants: t.tools ?? [], name: cur?.name ?? "" }));
  };
  const valid = !!pick && !loadState.error && usable.some(t => t.file === pick.template);
  const body = (): Pick<SquadStartInput, "template" | "grants" | "name"> | null => (pick && valid ? { template: pick.template, grants: pick.grants, ...(pick.name.trim() ? { name: pick.name.trim() } : {}) } : null);
  return { data, pick, setPick, choose, body, usable, loadState, valid };
}
export type SquadPicker = ReturnType<typeof useSquadPick>;

export { SquadFields } from "./SquadFields.js";
import { SquadFields } from "./SquadFields.js";
import { Button } from "../orca/components/ui/button.js";

const fail = (err: unknown) => (err instanceof HostApiError ? err.message : String(err));

/** 设为领队…: the session shown leads a new 小队; told now with a line of the person's, or with their next message. */
export function MakeLeadDialog({ link, session, onClose, onDone }: { link: HostLink; session: Session; onClose(): void; onDone(squad: SquadView, told: boolean): void }) {
  const picker = useSquadPick(link);
  useEffect(dismissToasts, []);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const leads = picker.data?.squads.find((s) => s.lead.sessionId === session.id);
  async function submit() {
    const body = picker.body();
    if (!body || busy || leads) return;
    setBusy(true);
    setError("");
    try {
      const r = await call(link, "POST /api/desk/squads", {}, { ...body, sessionId: session.id, ...(text.trim() ? { text: text.trim() } : {}) });
      onDone(r.squad, !!text.trim());
    } catch (err) {
      setError(fail(err));
      setBusy(false);
    }
  }
  return (
    <Modal portal className="new-session-dialog squad-start-dialog" labelledBy="squad-lead-title" testId="squad-lead-dialog" busy={busy} onClose={onClose}>
      <div className="fork-head">
        <span className="modal-title" id="squad-lead-title">
          设为小队领队
        </span>
        <span className="fork-from">会话「{session.title || "新会话"}」</span>
      </div>
      {leads ? (
        <span className="settings-hint" data-testid="squad-lead-already">
          它已经是小队「{leads.name}」的领队了。要改它的派活工具，或者归档这个小队，在小队页上。
        </span>
      ) : (
        <>
          <SquadFields picker={picker} busy={busy} />
          <div className="fork-field">
            <span className="fork-label">顺带说</span>
            <div>
              <Textarea className="fork-input new-session-text min-h-14 text-xs md:text-xs" rows={2} aria-label="顺带说" value={text} placeholder="可不写：不写就等你下次在对话里发消息时，连同领队的角色卡一起告诉它" disabled={busy} onChange={(e) => setText(e.target.value)} data-testid="squad-lead-text" />
            </div>
          </div>
        </>
      )}
      {error && (
        <span className="form-error" role="alert" data-testid="squad-start-error">
          {error}
        </span>
      )}
      <div className="fork-actions">
        <span className="settings-hint">它开的会话、派的活都算这个小队；原任务和会话保留；任务已有主控时不替换。</span>
        <span className="spacer" />
        <Button type="button" variant="outline" onClick={onClose}>
          取消
        </Button>
        <Button type="button" disabled={busy || !picker.valid || !!leads} onClick={() => void submit()} data-testid="squad-lead-go">
          设为小队领队
        </Button>
      </div>
    </Modal>
  );
}

/** 起小队…: a new session in this task's project, the 领队 of a 小队 and its own (R3-25: in no task), its role card ahead of the person's first message. */
export function SquadSessionDialog({ link, task, profiles, onClose, onStarted }: { link: HostLink; task: Task; profiles: readonly ModelProfile[]; onClose(): void; onStarted(squad: SquadView, session: Session): void }) {
  const picker = useSquadPick(link);
  useEffect(dismissToasts, []);
  const setup = useSessionSetup({ link, profiles, scope: { task: task.id } });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = setup.ready && picker.valid && !!setup.text.trim() && !busy;
  async function submit() {
    const body = picker.body();
    if (!ready || !body) return;
    setBusy(true);
    setError("");
    try {
      const session: NewSessionInput = setup.input();
      const r = await call(link, "POST /api/desk/squads", {}, { ...body, workspaceId: task.workspaceId, session });
      onStarted(r.squad, r.session);
    } catch (err) {
      setError(fail(err));
      setBusy(false);
    }
  }
  return (
    <Modal portal className="new-session-dialog squad-start-dialog" labelledBy="squad-start-title" testId="squad-start-dialog" busy={busy} onClose={onClose}>
      <div className="fork-head">
        <span className="modal-title" id="squad-start-title">
          起小队
        </span>
        <span className="fork-from">开一个会话当领队，和「{task.title}」同一个项目</span>
      </div>
      <SquadFields picker={picker} busy={busy} />
      <SessionSetupFields setup={setup} link={link} profiles={profiles} busy={busy} onSubmit={() => void submit()} autoFocus={false} titleLabel="领队会话名（可不填）" textLabel="交代领队" textPlaceholder="要写：这个小队做什么。领队的角色卡放在前面一起发给它。Ctrl+Enter 开始" titlePlaceholder="可不填：按交代的第一行起名" />
      {error && (
        <span className="form-error" role="alert" data-testid="squad-start-error">
          {error}
        </span>
      )}
      <div className="fork-actions">
        <span className="settings-hint">领队和它的队员归小队，不进这个任务：从左栏的「小队」里打开。</span>
        <span className="spacer" />
        <Button type="button" variant="outline" onClick={onClose}>
          取消
        </Button>
        <Button type="button" disabled={!ready} onClick={() => void submit()} data-testid="squad-start-go">
          起小队
        </Button>
      </div>
    </Modal>
  );
}

/**
 * 新建任务页的「小队」 row (shown with 工作台 on, not in its own tab): 不起 by default; a template picked starts a 小队
 * instead of a task (R3-25), its 领队 the session started, with what it may do ticked below.
 */
export function DraftSquadRow({ picker, on, onToggle, busy }: { picker: SquadPicker; on: boolean; onToggle(on: boolean): void; busy: boolean }) {
  return <section className="flex w-full flex-col gap-4" aria-label="创建类型" data-testid="draft-squad">
    <div className="inline-flex w-fit items-center gap-1 rounded-lg bg-muted p-1" role="group" aria-label="创建类型">
      <Button type="button" size="xs" variant={on ? "ghost" : "secondary"} disabled={busy} aria-pressed={!on} onClick={() => onToggle(false)} data-testid="draft-squad-none">建任务</Button>
      <Button type="button" size="xs" variant={on ? "secondary" : "ghost"} disabled={busy} aria-pressed={on} onClick={() => onToggle(true)} data-testid="draft-squad-pick">起小队</Button>
    </div>
    {on && <SquadFields picker={picker} busy={busy} compact />}
  </section>;
}
