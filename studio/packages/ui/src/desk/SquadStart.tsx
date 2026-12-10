import { useEffect, useState } from "react";
import { Check, ChevronDown, Users } from "lucide-react";
import { DESK_CAPABILITIES, DESK_CAPABILITY_LABEL, SQUAD_TEMPLATE_DIR, type DeskCapability, type DeskSquads, type ModelProfile, type NewSessionInput, type Session, type SquadStartInput, type SquadView, type Task } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";
import { dismissToasts } from "../lib/toast.js";
import { Input } from "../orca/components/ui/input.js";
import { Textarea } from "../orca/components/ui/textarea.js";
import { Command, CommandGroup, CommandItem, CommandList } from "../orca/components/ui/command.js";
import { Popover, PopoverContent, PopoverTrigger } from "../orca/components/ui/popover.js";
import { cn } from "../orca/lib/class-names.js";
import { SessionSetupFields, useSessionSetup } from "../sessionpick/SessionSetup.js";
import { ModeMark } from "../squads/ModeMark.js";
import { useSquads } from "./SquadsPanel.js";
import { PillCheck } from "./PillCheck.js";

// 人起小队 (R3-4 第二批, 2026-12-04, plans/desk-squads.md): before, only the 调度 could (desk_squad_start); now the person
// can too, in three places — the task page's session menu (设为领队… on the session shown, 起小队… for a new one in this
// task) and the new-task page's 「小队」 row. All three pick a 小队模板 and what its 领队 may do, here; the Host checks the
// rest (POST /api/desk/squads: not in the 调度's task, not a session already leading).

export interface SquadPick {
  template: string;
  grants: DeskCapability[];
  name: string;
}

/** The templates and the pick, its grants starting from the template's 默认 (its `tools`) each time another is picked. */
export function useSquadPick(link: HostLink, initial?: string) {
  const [data] = useSquads(link);
  const [pick, setPick] = useState<SquadPick | null>(null);
  const usable = data?.templates.filter((t) => !t.error) ?? [];
  useEffect(() => {
    if (pick || !data) return;
    const first = usable.find((t) => t.file === initial || t.name === initial) ?? usable[0];
    if (first) setPick({ template: first.file, grants: first.tools ?? [], name: "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  const choose = (file: string) => {
    const t = data?.templates.find((x) => x.file === file);
    if (t) setPick((cur) => ({ template: t.file, grants: t.tools ?? [], name: cur?.name ?? "" }));
  };
  const body = (): Pick<SquadStartInput, "template" | "grants" | "name"> | null => (pick ? { template: pick.template, grants: pick.grants, ...(pick.name.trim() ? { name: pick.name.trim() } : {}) } : null);
  return { data, pick, setPick, choose, body, usable };
}
export type SquadPicker = ReturnType<typeof useSquadPick>;

/** 模板, 小队名, 派活工具: one row each, in the fork-field rows the session dialogs use. */
export function SquadFields({ picker, busy, compact }: { picker: SquadPicker; busy: boolean; compact?: boolean }) {
  const { data, pick, setPick, choose } = picker;
  const template = data?.templates.find((t) => t.file === pick?.template);
  if (!data) return <span className="settings-hint">正在读取小队模板…</span>;
  if (!data.templates.length) return <span className="settings-hint" data-testid="squad-start-none">工作台里还没有小队模板（{SQUAD_TEMPLATE_DIR}/）：先打开一次工作台页面，它会放进两个起步用的。</span>;
  return (
    <>
      <div className="fork-field">
        <span className="fork-label">小队模板</span>
        <div className="squad-start-templates" role="radiogroup" aria-label="小队模板">
          {data.templates.map((t) => (
            <label key={t.file} className={`squad-start-template${t.error ? " bad" : ""}`} title={t.error ? `坏了：${t.error}` : t.brief}>
              <input type="radio" name="squad-template" checked={pick?.template === t.file} disabled={busy || !!t.error} onChange={() => choose(t.file)} data-testid="squad-start-template" data-name={t.name} />
              <span className="squad-start-tname">{t.name}</span>
              {!compact && <span className="squad-start-tnote">{t.error ?? t.brief}</span>}
            </label>
          ))}
        </div>
      </div>
      <div className="fork-field">
        <span className="fork-label">小队名</span>
        <div>
          <Input className="fork-input" density="compact" aria-label="小队名" value={pick?.name ?? ""} maxLength={40} placeholder={template ? `可不填：叫「${template.name}」` : ""} disabled={busy || !pick} onChange={(e) => pick && setPick({ ...pick, name: e.target.value })} data-testid="squad-start-name" />
        </div>
      </div>
      <div className="fork-field">
        <span className="fork-label">派活工具</span>
        <div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="领队能用的派活工具">
            {DESK_CAPABILITIES.map((c) => (
              <PillCheck key={c} label={DESK_CAPABILITY_LABEL[c]} checked={!!pick?.grants.includes(c)} disabled={busy || !pick} onChange={(on) => pick && setPick({ ...pick, grants: on ? [...pick.grants, c] : pick.grants.filter((g) => g !== c) })} testId={`squad-start-grant-${c}`} />
            ))}
          </div>
          {template && <span className="settings-hint">领队能用哪些，按模板勾好了；队员默认 <ModeMark mode={template.mode ?? "semi"} />。以后在小队页的「派活工具…」里也能改。</span>}
        </div>
      </div>
    </>
  );
}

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
        <span className="settings-hint">它开的会话、派的活都算这个小队；这个任务的主控也换成它。</span>
        <span className="spacer" />
        <button type="button" className="btn-ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={busy || !picker.pick || !!leads} onClick={() => void submit()} data-testid="squad-lead-go">
          设为小队领队
        </button>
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
  const ready = setup.ready && !!picker.pick && !!setup.text.trim() && !busy;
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
        <button type="button" className="btn-ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={!ready} onClick={() => void submit()} data-testid="squad-start-go">
          起小队
        </button>
      </div>
    </Modal>
  );
}

/**
 * 新建任务页的「小队」 row (shown with 工作台 on, not in its own tab): 不起 by default; a template picked starts a 小队
 * instead of a task (R3-25), its 领队 the session started, with what it may do ticked below.
 */
export function DraftSquadRow({ picker, on, onToggle, busy }: { picker: SquadPicker; on: boolean; onToggle(on: boolean): void; busy: boolean }) {
  const { data, pick, setPick, choose } = picker;
  const [open, setOpen] = useState(false);
  if (!data?.templates.length) return null;
  const current = on ? data.templates.find((t) => t.file === pick?.template) : undefined;
  // The page's pickers (项目, 专题) and pill boxes (设为主控), 2026-12-10 (界面分析 H2): the old chips lost their look
  // under the page's Orca preflight and read as one run of words.
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-0.5" role="group" aria-label="小队" data-testid="draft-squad">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={busy}
            className={cn(
              "inline-flex h-7 max-w-[220px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer",
              current ? "border-border bg-background text-foreground shadow-2xs hover:bg-pill-hover-bg" : "border-transparent bg-muted/65 text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground",
              "data-[state=open]:border-border data-[state=open]:bg-accent data-[state=open]:text-foreground",
            )}
            aria-label={current ? `小队：${current.name}` : "不起小队"}
            title={current ? `起小队「${current.name}」：${current.brief}` : "起小队：开一个会话当领队，不建任务"}
            data-testid="draft-squad-pick"
          >
            <Users className="size-3.5 shrink-0 opacity-70" />
            <span className="truncate">{current ? `小队：${current.name}` : "不起小队"}</span>
            <ChevronDown className="size-3 shrink-0 opacity-55" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" sideOffset={6} tone="menu" className="w-[300px] p-0" data-testid="draft-squad-popover">
          <Command surface="menu" density="menu">
            <CommandList className="scrollbar-sleek max-h-[280px] p-1">
              <CommandGroup>
                <CommandItem
                  value="__none__"
                  onSelect={() => {
                    onToggle(false);
                    setOpen(false);
                  }}
                  data-testid="draft-squad-none"
                  data-picked={!on || undefined}
                >
                  <Check className={cn("size-3.5 shrink-0", on ? "opacity-0" : "opacity-100")} />
                  <span className="truncate">不起小队</span>
                  <span className="ml-auto truncate text-[11px] text-muted-foreground">建一个任务</span>
                </CommandItem>
              </CommandGroup>
              <CommandGroup heading="起小队（不建任务）">
                {data.templates.map((t) => (
                  <CommandItem
                    key={t.file}
                    value={t.file}
                    disabled={!!t.error}
                    title={t.error ? `坏了：${t.error}` : t.brief}
                    onSelect={() => {
                      choose(t.file);
                      onToggle(true);
                      setOpen(false);
                    }}
                    data-testid="draft-squad-template"
                    data-name={t.name}
                    data-picked={(on && pick?.template === t.file) || undefined}
                  >
                    <Check className={cn("size-3.5 shrink-0", on && pick?.template === t.file ? "opacity-100" : "opacity-0")} />
                    <span className="truncate">{t.name}</span>
                    <span className={cn("ml-auto max-w-[150px] truncate text-[11px]", t.error ? "text-destructive" : "text-muted-foreground")}>{t.error ? "模板有误" : t.brief}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {on && pick && (
        <>
          <span className="ml-1 text-xs text-muted-foreground">派活工具</span>
          {DESK_CAPABILITIES.map((c) => (
            <PillCheck key={c} label={DESK_CAPABILITY_LABEL[c]} checked={pick.grants.includes(c)} disabled={busy} onChange={(v) => setPick({ ...pick, grants: v ? [...pick.grants, c] : pick.grants.filter((g) => g !== c) })} testId={`draft-squad-grant-${c}`} />
          ))}
          <span className="basis-full px-0.5 text-[11px] text-muted-foreground">起的是小队，不建任务：开一个会话当领队，角色卡放在第一句话前面</span>
        </>
      )}
    </div>
  );
}
