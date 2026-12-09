import { useEffect, useState } from "react";
import type { StateSnapshot, WorkbenchBot, WorkbenchBotDraft, WorkbenchBotScheduleInput, WorkbenchBotSession } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../../host/client.js";
import { removeById, upsertById, useLiveResource } from "../../host/live.js";
import { ConfirmDialog } from "../../lib/ConfirmDialog.js";
import { shortModel } from "../../lib/profiles.js";
import { taskSessions, taskStatus } from "../../lib/status.js";
import { WorkbenchStatus } from "../WorkbenchStatus.js";
import { BotProfileEditor } from "./BotProfileEditor.js";
import { BotScheduleEditor } from "./BotScheduleEditor.js";

type Selection = { kind: "new"; at: number } | { kind: "existing"; id: string } | null;

export function WorkbenchBotsPane({ link, state, onOpenSession }: {
  link: HostLink;
  state: StateSnapshot;
  onOpenSession(target: WorkbenchBotSession): void;
}) {
  const [selection, setSelection] = useState<Selection>(null);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [missing, setMissing] = useState(false);
  const [working, setWorking] = useState(false);
  const [confirm, setConfirm] = useState<"bot" | "schedule" | null>(null);

  useEffect(() => {
    setMissing(false);
    setError("");
    setLoadError("");
    setSelection(null);
  }, [link.url, link.token]);

  const [bots, setBots, reload] = useLiveResource<WorkbenchBot[] | null>({
    initial: null,
    reset: true,
    load: () => call(link, "GET /api/workbench-bots").then((value) => {
      setMissing(false);
      setLoadError("");
      return value;
    }),
    reloadOn: (event) => event.type === "workbench-bots.updated" || event.type === "duty.updated",
    reloadDelay: 100,
    onError: (problem) => {
      if (problem instanceof HostApiError && problem.status === 404) setMissing(true);
      else setLoadError(problem instanceof Error ? problem.message : "无法读取智能体档案。");
    },
  }, [link.url, link.token]);

  const selected = selection?.kind === "new" ? null
    : (selection?.kind === "existing" ? bots?.find((bot) => bot.id === selection.id) : bots?.[0]) ?? null;
  const create = () => { setError(""); setSelection({ kind: "new", at: Date.now() }); };
  const run = async (action: () => Promise<void>) => {
    if (working) return;
    setWorking(true);
    setError("");
    try { await action(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : "操作失败。请重试。"); }
    finally { setWorking(false); }
  };
  const updateRow = (bot: WorkbenchBot) => setBots((current) => upsertById(current ?? [], bot));
  const save = (draft: WorkbenchBotDraft) => void run(async () => {
    const bot = selected
      ? await call(link, "PUT /api/workbench-bots/:id", { id: selected.id }, draft)
      : await call(link, "POST /api/workbench-bots", {}, draft);
    updateRow(bot);
    setSelection({ kind: "existing", id: bot.id });
  });
  const open = (bot: WorkbenchBot) => void run(async () => {
    onOpenSession(await call(link, "POST /api/workbench-bots/:id/open", { id: bot.id }));
  });
  const saveSchedule = (input: WorkbenchBotScheduleInput) => {
    if (selected) void run(async () => updateRow(await call(link, "PUT /api/workbench-bots/:id/schedule", { id: selected.id }, input)));
  };
  const confirmRemoval = () => {
    if (!selected) return;
    void run(async () => {
      if (confirm === "bot") {
        await call(link, "DELETE /api/workbench-bots/:id", { id: selected.id });
        setBots((current) => removeById(current ?? [], selected.id));
        setSelection(null);
      } else if (confirm === "schedule") {
        updateRow(await call(link, "DELETE /api/workbench-bots/:id/schedule", { id: selected.id }));
      }
      setConfirm(null);
    });
  };

  if (missing) return <section className="wb-bot-empty [&_h2]:m-0 [&_h2]:text-[15px] [&_h2]:[font-weight:650] p-4.5 [color:var(--text-dim)]" aria-label="智能体"><h2>智能体</h2><p>当前后台版本还不支持工作台智能体。可以继续使用现有会话，更新并正常重启 AMO Studio 后再打开这里。</p></section>;
  if (!bots) return <section className="wb-bot-empty [&_h2]:m-0 [&_h2]:text-[15px] [&_h2]:[font-weight:650] p-4.5 [color:var(--text-dim)]" aria-label="智能体"><h2>智能体</h2><p role={loadError ? "alert" : "status"}>{loadError || "正在读取智能体档案…"}</p>{loadError && <button type="button" className="btn-ghost small" onClick={reload}>重试</button>}</section>;

  return (
    <section className="workbench-bots flex-1 min-h-0 min-w-0 grid [grid-template-columns:minmax(155px,25%)_minmax(0,1fr)] w-full [color:var(--text)] [container-type:inline-size]" aria-label="智能体">
      <div className="wb-bot-list min-h-0 overflow-auto [background:var(--bg-nav)] [border-inline-end:1px_solid_var(--border)] [padding:12px_8px] @max-[460px]:[.workbench-bots_>_&]:[border-inline-end:0] @max-[460px]:[.workbench-bots_>_&]:[border-block-end:1px_solid_var(--border)] @max-[460px]:[.workbench-bots_>_&]:max-h-38.75 @max-[460px]:[.workbench-bots_>_&]:[grid-column:1_/_-1]">
        <header className="wb-bot-list-head flex items-center gap-2 flex-wrap justify-between [&_h2]:m-0 [&_h2]:text-[15px] [&_h2]:[font-weight:650] [padding:0_4px_8px]"><h2>智能体</h2><button type="button" className="btn-ghost small" onClick={create} disabled={working}>新建智能体</button></header>
        {bots.map((bot) => {
          const task = state.tasks.find((item) => item.id === bot.taskId);
          const status = task ? taskStatus(taskSessions(task, state.sessions)) : null;
          return <button type="button" key={bot.id} className="wb-bot-list-row border-0 [border-radius:6px] bg-transparent [color:inherit] cursor-pointer [padding:6px_9px] min-h-10.5 w-full flex items-center gap-2.25 [text-align:start] [&:is(:hover,[aria-current='true'])]:[background:var(--selected)] [&_span:last-child]:min-w-0 [&_span:last-child]:grid [&_strong]:block [&_strong]:min-w-0 [&_strong]:overflow-hidden [&_strong]:whitespace-nowrap [&_strong]:text-ellipsis [&_small]:block [&_small]:min-w-0 [&_small]:overflow-hidden [&_small]:whitespace-nowrap [&_small]:text-ellipsis [&_small]:[color:var(--text-dim)]" disabled={working} aria-current={selected?.id === bot.id} onClick={() => { setError(""); setSelection({ kind: "existing", id: bot.id }); }}>
            <WorkbenchStatus status={status} />
            <span><strong>{bot.name}</strong><small>{shortModel(state.profiles.find((profile) => profile.id === bot.profileId))}{bot.schedule?.enabled ? " · 定时" : ""}</small></span>
          </button>;
        })}
        {!bots.length && <p className="wb-bot-hint m-0 [color:var(--text-dim)]">这里还没有智能体。</p>}
      </div>
      <div className="wb-bot-detail [padding:18px_clamp(14px,4cqw,40px)_26px] min-w-0 overflow-auto @max-[460px]:[.workbench-bots_>_&]:[grid-column:1_/_-1]">
        {(error || loadError) && <p className="wb-bot-error [margin:0_0_10px] [color:var(--error-text,var(--error))]" role="alert">{error || loadError}</p>}
        {selected ? <>
          <header className="wb-bot-head flex items-center gap-2 flex-wrap justify-between [&_h2]:m-0 [&_h2]:text-[15px] [&_h2]:[font-weight:650] mb-4.25">
            <h2>{selected.name}</h2>
            <div className="wb-bot-actions flex items-center gap-2 flex-wrap">
              <button type="button" className="btn-primary small" onClick={() => open(selected)} disabled={working}>打开常驻会话</button>
              <button type="button" className="btn-ghost small" disabled={working} onClick={() => setConfirm("bot")}>删除档案</button>
            </div>
          </header>
          <BotProfileEditor key={selected.id} initial={selected} link={link} state={state} busy={working} onSave={save} />
          <BotScheduleEditor key={selected.id + ":" + (selected.schedule?.enabled ? "on" : "off") + ":" + JSON.stringify(selected.schedule?.cadence ?? null)} schedule={selected.schedule} busy={working} onSave={saveSchedule}
            onRun={() => void run(async () => updateRow(await call(link, "POST /api/workbench-bots/:id/schedule/run", { id: selected.id })))}
            onRemove={() => setConfirm("schedule")} onOpenSession={onOpenSession} />
        </> : selection?.kind === "new" ? <>
          <header className="wb-bot-head flex items-center gap-2 flex-wrap justify-between [&_h2]:m-0 [&_h2]:text-[15px] [&_h2]:[font-weight:650] mb-4.25"><h2>新建智能体</h2></header>
          <BotProfileEditor key={selection.at} link={link} state={state} busy={working} onSave={save} />
        </> : <div className="wb-bot-empty [&_h2]:m-0 [&_h2]:text-[15px] [&_h2]:[font-weight:650] p-4.5 [color:var(--text-dim)]"><p>先创建一个带角色和记忆的智能体，再打开它的常驻会话。</p><button type="button" className="btn-primary small" onClick={create}>新建智能体</button></div>}
      </div>
      {confirm && selected && <ConfirmDialog title={confirm === "bot" ? "删除智能体档案" : "删除智能体的定时任务"} action="删除" danger busy={working} onCancel={() => setConfirm(null)} onConfirm={confirmRemoval}>
        <p>「{selected.name}」将停止按此设置发起新一轮运行。已经产生的任务和聊天记录仍可在工作台打开。</p>
        {error && <p className="wb-bot-error [margin:0_0_10px] [color:var(--error-text,var(--error))]" role="alert">{error}</p>}
      </ConfirmDialog>}
    </section>
  );
}
