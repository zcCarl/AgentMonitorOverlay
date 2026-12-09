import { useState } from "react";
import { isCommon, type ModelProfile, type PlannedTask, type Task, type TaskPlan, type Workspace } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { upsertById, useLiveResource } from "../host/live.js";
import { effortLabel } from "../lib/choices.js";
import { Modal } from "../lib/Modal.js";

// 拆任务提案 (stage 16, from the stage 15 design): a 主控 proposes tasks; the person looks at them here, changes what
// they want, and accepts (立刻开跑 or 放进待办) or dismisses. Shown on the topic's canvas and on the 主控's task page.

/** The proposals the Host lists (open ones, and those decided in the last day), kept current. */
export function useTaskPlans(link: HostLink): TaskPlan[] {
  const [plans] = useLiveResource<TaskPlan[]>(
    { load: () => call(link, "GET /api/task-plans", {}), initial: [], onEvent: (cur, e) => (e.type === "taskplan.upserted" ? upsertById(cur, e.plan) : cur) },
    [link],
  );
  return plans;
}

/** One line per open proposal: who proposed what; 查看 opens it. */
export function PlanBanner({ link, plans, tasks, workspaces, profiles }: { link: HostLink; plans: readonly TaskPlan[]; tasks: readonly Task[]; workspaces: readonly Workspace[]; profiles: readonly ModelProfile[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const waiting = plans.filter((p) => p.state === "open");
  const shown = open ? plans.find((p) => p.id === open && p.state === "open") : undefined;
  if (!waiting.length) return null;
  return (
    <>
      <div className="plan-banner [.taskpage_>_&]:[margin:10px_24px_0] flex flex-col gap-1.5 [.canvas-viewport_&]:absolute [.canvas-viewport_&]:left-3 [.canvas-viewport_&]:right-3 [.canvas-viewport_&]:top-13 [.canvas-viewport_&]:z-3 [&:not(amo-x)]:[.taskpage_&]:[margin:0_0_8px]" role="status" data-testid="plan-banner" onMouseDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
        {waiting.map((p) => (
          <div key={p.id} className="plan-banner-row flex items-center gap-2.5 [padding:8px_12px] [border-radius:var(--r-l)] [border:1px_solid_var(--primary)] [background:var(--panel-float,var(--panel))] [box-shadow:0_8px_24px_var(--shadow)] [font-size:var(--fs-sm)]">
            <span className="plan-banner-mark flex-none [padding:0_6px] [border-radius:var(--r-btn)] [background:var(--primary)] [color:var(--on-primary)] text-[11px] font-semibold leading-[18px]">拆任务提案</span>
            <span className="plan-banner-text flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
              主控「{tasks.find((t) => t.id === p.fromTaskId)?.title || "主控"}」提了 {p.tasks.length} 个任务：{p.summary.split("\n")[0]}
            </span>
            <button type="button" className="btn-primary small" onClick={() => setOpen(p.id)} data-testid="plan-open">
              查看
            </button>
          </div>
        ))}
      </div>
      {shown && <PlanDialog link={link} plan={shown} workspaces={workspaces} profiles={profiles} onClose={() => setOpen(null)} />}
    </>
  );
}

type Draft = PlannedTask & { include: boolean };

/** The proposal, editable: keep or drop each task, change its title, project, model, description and first message. */
export function PlanDialog({ link, plan, workspaces, profiles, onClose }: { link: HostLink; plan: TaskPlan; workspaces: readonly Workspace[]; profiles: readonly ModelProfile[]; onClose(): void }) {
  const [drafts, setDrafts] = useState<Draft[]>(() => plan.tasks.map((t) => ({ ...t, include: true })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const projects = workspaces.filter((w) => !w.archivedAt);
  const models = profiles.filter((p) => !p.hidden && !p.unavailable);
  const change = (key: string, patch: Partial<Draft>) => setDrafts((cur) => cur.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const titleOf = (key: string) => drafts.find((d) => d.key === key)?.title ?? key;
  const kept = drafts.filter((d) => d.include).length;

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onClose();
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  };
  const accept = (run: boolean) => act(() => call(link, "POST /api/task-plans/:id/accept", { id: plan.id }, { tasks: drafts, run }));
  const dismiss = () => act(() => call(link, "POST /api/task-plans/:id/dismiss", { id: plan.id }, dismissing?.trim() ? { note: dismissing.trim() } : {}));

  return (
    <Modal className="plan-dialog w-190 gap-3" label="拆任务提案" testId="plan-dialog" onClose={onClose}>
      <span className="modal-title">拆任务提案</span>
      <p className="plan-summary m-0 whitespace-pre-wrap [font-size:var(--fs-sm)] [line-height:1.6] [color:var(--text-dim)]">{plan.summary}</p>
      <div className="plan-tasks flex flex-col gap-2.5 [max-height:56vh] overflow-auto pr-1">
        {drafts.map((d) => (
          <div key={d.key} className={d.include ? "plan-task flex flex-col gap-1.5 p-2.5 [border-radius:var(--r-l)] [border:1px_solid_var(--border)] [background:var(--panel-raised)] [&.dropped]:[opacity:0.55]" : "plan-task flex flex-col gap-1.5 p-2.5 [border-radius:var(--r-l)] [border:1px_solid_var(--border)] [background:var(--panel-raised)] [&.dropped]:[opacity:0.55] dropped"} data-testid="plan-task">
            <div className="plan-task-head flex items-center gap-2">
              <label className="plan-include" title="去掉的任务不会建">
                <input type="checkbox" checked={d.include} onChange={(e) => change(d.key, { include: e.target.checked })} aria-label={`采用「${d.title}」`} />
              </label>
              <input className="field [html_&]:font-normal plan-title flex-1 min-w-0 font-semibold" aria-label="任务名" value={d.title} disabled={!d.include} onChange={(e) => change(d.key, { title: e.target.value })} />
              <select className="field plan-select w-35 flex-none" aria-label="项目" value={d.workspaceId} disabled={!d.include} onChange={(e) => change(d.key, { workspaceId: e.target.value })}>
                {projects.map((w) => (
                  <option key={w.id} value={w.id}>
                    {isCommon(w) ? "未指定项目" : w.name}
                  </option>
                ))}
              </select>
              <select className="field plan-select w-35 flex-none" aria-label="模型" value={d.profileId ?? ""} disabled={!d.include} onChange={(e) => change(d.key, { profileId: e.target.value })}>
                {models.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            {/* The proposed model and effort, while the proposed account stays (another account: its defaults). */}
            {d.options && d.profileId === plan.tasks.find((t) => t.key === d.key)?.profileId && (
              <span className="plan-deps text-[12px] [color:var(--text-dim)]" data-testid="plan-options">
                {[d.options.model ? `型号 ${d.options.model}` : "", d.options.effort ? `思考强度 ${effortLabel(d.options.effort)}` : ""].filter(Boolean).join(" · ")}
              </span>
            )}
            {d.dependsOn.length > 0 && <span className="plan-deps text-[12px] [color:var(--text-dim)]">依赖：{d.dependsOn.map(titleOf).join("、")}</span>}
            {d.include && (
              <>
                <label className="plan-field flex flex-col gap-0.75">
                  <span className="plan-lab text-[11.5px] [color:var(--text-dim)]">说明</span>
                  <textarea className="side-textarea [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] text-[13px] [resize:vertical] plan-text min-h-0 [&:not(amo-x)]:text-[12.5px]" aria-label="说明" rows={2} placeholder="显示在画布卡片上" value={d.description ?? ""} onChange={(e) => change(d.key, { description: e.target.value })} />
                </label>
                <label className="plan-field flex flex-col gap-0.75">
                  <span className="plan-lab text-[11.5px] [color:var(--text-dim)]">第一句话</span>
                  <textarea className="side-textarea [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] text-[13px] [resize:vertical] plan-text min-h-0 [&:not(amo-x)]:text-[12.5px]" aria-label="第一句话" rows={3} placeholder="立刻开跑时发给它的会话" value={d.firstMessage ?? ""} onChange={(e) => change(d.key, { firstMessage: e.target.value })} />
                </label>
              </>
            )}
          </div>
        ))}
      </div>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      {dismissing !== null ? (
        <div className="plan-actions flex items-center gap-2">
          <input className="field plan-note flex-1" aria-label="不采用的原因" placeholder="告诉主控为什么（可以不写）" value={dismissing} autoFocus onChange={(e) => setDismissing(e.target.value)} />
          <button type="button" className="btn-ghost" onClick={() => setDismissing(null)}>
            返回
          </button>
          <button type="button" className="btn-danger" disabled={busy} onClick={() => void dismiss()} data-testid="plan-dismiss-confirm">
            不采用
          </button>
        </div>
      ) : (
        <div className="plan-actions flex items-center gap-2">
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => setDismissing("")} data-testid="plan-dismiss">
            不采用…
          </button>
          <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
          <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">建 {kept} 个任务，放上画布并连好依赖</span>
          <button type="button" className="btn-ghost" disabled={busy || !kept} title="建好任务，放在待办里，等你开始" onClick={() => void accept(false)} data-testid="plan-accept-todo">
            放进待办
          </button>
          <button type="button" className="btn-primary" disabled={busy || !kept} title="建好任务，每个都用第一句话开跑" onClick={() => void accept(true)} data-testid="plan-accept-run">
            立刻开跑
          </button>
        </div>
      )}
    </Modal>
  );
}
