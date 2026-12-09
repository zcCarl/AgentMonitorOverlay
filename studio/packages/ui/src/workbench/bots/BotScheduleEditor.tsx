import { useState, type FormEvent } from "react";
import { DUTY_MIN_EVERY, WORKBENCH_BOT_CONTEXT_MAX, type WorkbenchBotSchedule, type WorkbenchBotScheduleInput, type WorkbenchBotSession } from "@amo-studio/protocol";

type Cadence = "daily" | "interval";

export function BotScheduleEditor({ schedule, busy, onSave, onRun, onRemove, onOpenSession }: {
  schedule: WorkbenchBotSchedule | null;
  busy: boolean;
  onSave(input: WorkbenchBotScheduleInput): void;
  onRun(): void;
  onRemove(): void;
  onOpenSession(target: WorkbenchBotSession): void;
}) {
  const [mode, setMode] = useState<Cadence>(() => schedule && "every" in schedule.cadence ? "interval" : "daily");
  const [daily, setDaily] = useState(() => schedule && "daily" in schedule.cadence ? schedule.cadence.daily : "09:00");
  const [interval, setInterval] = useState(() => schedule && "every" in schedule.cadence ? String(schedule.cadence.every) : "3600");
  const [prompt, setPrompt] = useState(schedule?.prompt ?? "");
  const [enabled, setEnabled] = useState(schedule?.enabled ?? false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave({ enabled, prompt, cadence: mode === "daily" ? { daily } : { every: Number(interval) } });
  };
  const run = schedule?.lastRun;
  const lastTarget = run?.taskId && run.sessionId ? { taskId: run.taskId, sessionId: run.sessionId } : null;
  return (
    <section className="wb-bot-schedule [&_h3]:m-0 [&_h3]:text-[15px] [&_h3]:[font-weight:650] min-w-0 grid gap-2.25 mt-5 pt-4 [border-top:1px_solid_var(--border)]" aria-label="智能体定时任务">
      <h3>定时任务</h3>
      {schedule?.nextRunAt && <p className="wb-bot-hint m-0 [color:var(--text-dim)]">下次运行 {new Date(schedule.nextRunAt).toLocaleString("zh-CN")}</p>}
      {run && <div className="wb-bot-run flex items-center gap-2 flex-wrap m-0 [color:var(--text-dim)]">
        <span>{run.summary} · {new Date(run.startedAt).toLocaleString("zh-CN")}</span>
        {lastTarget && <button type="button" className="btn-ghost small" onClick={() => onOpenSession(lastTarget)}>打开这次会话</button>}
      </div>}
      <form className="wb-bot-form min-w-0 grid gap-2.25 [&_label]:min-w-0 [&_label]:grid [&_label]:gap-1 [&_label]:text-[12px] [&_label]:[color:var(--text-dim)] [&_textarea]:h-auto [&_textarea]:min-h-16.5 [&_textarea]:[resize:vertical] [&_textarea]:p-1.75 [&_.field]:min-w-0 [&_.field]:w-full [&_.wb-bot-check]:flex [&_.wb-bot-check]:items-center" onSubmit={submit}>
        <div className="wb-bot-fields grid [grid-template-columns:repeat(auto-fit,minmax(min(140px,100%),1fr))] gap-2.25">
          <label>运行频率
            <select className="field" value={mode} onChange={(event) => setMode(event.target.value === "interval" ? "interval" : "daily")}>
              <option value="daily">每天</option><option value="interval">按间隔</option>
            </select>
          </label>
          {mode === "daily" ? <label>本机时间<input className="field" type="time" value={daily} required onChange={(event) => setDaily(event.target.value)} /></label>
            : <label>间隔（秒）<input className="field" type="number" min={DUTY_MIN_EVERY} step={1} value={interval} required onChange={(event) => setInterval(event.target.value)} /></label>}
        </div>
        <label>到点做什么
          <textarea className="field" rows={4} value={prompt} required maxLength={WORKBENCH_BOT_CONTEXT_MAX} onChange={(event) => setPrompt(event.target.value)} />
        </label>
        <label className="wb-bot-check"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />按这个时间自动运行</label>
        <div className="wb-bot-actions flex items-center gap-2 flex-wrap">
          <button type="submit" className="btn-primary small" disabled={busy || !prompt.trim()}>保存定时任务</button>
          {schedule && <button type="button" className="btn-ghost small" disabled={busy || schedule.running} onClick={onRun}>{schedule.running ? "运行中" : "立即运行已保存任务"}</button>}
          {schedule && <button type="button" className="btn-ghost small" disabled={busy} onClick={onRemove}>删除定时任务</button>}
        </div>
      </form>
    </section>
  );
}
