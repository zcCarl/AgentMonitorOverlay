import { useState } from "react";
import type { ModelProfile, ScheduleProposal, TodoItem, Workspace, WorkspaceActivity } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { keepWhere, useLiveResource } from "../host/live.js";
import { pickable, profileLabel } from "../lib/profiles.js";

/** Scheduler proposals waiting for the person, kept live. */
export function usePendingProposals(link: HostLink) {
  const [pending] = useLiveResource<readonly ScheduleProposal[]>(
    {
      load: () => call(link, "GET /api/proposals", {}, undefined, { state: "pending" }),
      initial: [],
      onEvent: (cur, e) => (e.type === "proposal.upserted" ? keepWhere(cur, e.proposal, e.proposal.state === "pending") : cur),
    },
    [link],
  );
  return pending;
}

/**
 * "调度提案" above the board: what the scheduler would start, for the person to approve (optionally after editing the
 * prompt or model) or reject. Nothing starts before "批准开工".
 */
export function ProposalsPanel({
  link,
  proposals,
  todos,
  workspaces,
  profiles,
  activity,
  onStarted,
}: {
  link: HostLink;
  proposals: readonly ScheduleProposal[];
  todos: readonly TodoItem[];
  workspaces: readonly Workspace[];
  profiles: readonly ModelProfile[];
  activity: ReadonlyMap<string, WorkspaceActivity>;
  onStarted(taskId: string, sessionId: string): void;
}) {
  if (!proposals.length) return null;
  return (
    <section className="proposals [margin:14px_24px_0] [padding:12px_14px] [border-radius:var(--r-l)] [border:1px_solid_var(--attention-border)] [background:var(--attention-bg)] flex flex-col gap-2.5" aria-label="调度提案">
      <div className="anno-head flex items-baseline gap-2">
        <span className="anno-title font-semibold [font-size:var(--fs-sm)]">调度提案</span>
        <span className="anno-count text-[12px] [color:var(--text-dim)]">{proposals.length}</span>
        <span className="proposal-sub text-[12px] [color:var(--text-dim)] font-normal">批准后才会建任务并开始第一轮</span>
      </div>
      <div className="proposal-list grid [grid-template-columns:repeat(auto-fill,minmax(360px,1fr))] gap-2.5">
        {proposals.map((p) => (
          <ProposalCard
            key={p.id}
            link={link}
            proposal={p}
            todo={todos.find((t) => t.id === p.todoId)}
            workspace={workspaces.find((w) => w.id === p.workspaceId)}
            profiles={profiles}
            idle={activity.get(p.workspaceId)?.idle ?? true}
            onStarted={onStarted}
          />
        ))}
      </div>
    </section>
  );
}

function ProposalCard({
  link,
  proposal,
  todo,
  workspace,
  profiles,
  idle,
  onStarted,
}: {
  link: HostLink;
  proposal: ScheduleProposal;
  todo: TodoItem | undefined;
  workspace: Workspace | undefined;
  profiles: readonly ModelProfile[];
  idle: boolean;
  onStarted(taskId: string, sessionId: string): void;
}) {
  const [prompt, setPrompt] = useState(proposal.prompt);
  const [profileId, setProfileId] = useState(proposal.profileId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function decide(approve: boolean) {
    setBusy(true);
    setError("");
    try {
      if (approve) {
        const r = await call(link, "POST /api/proposals/:id/approve", { id: proposal.id }, { prompt: prompt.trim(), profileId });
        onStarted(r.task.id, r.session.id);
      } else {
        await call(link, "POST /api/proposals/:id/reject", { id: proposal.id });
      }
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  }
  return (
    <div className="proposal-card flex flex-col gap-1.5 [padding:10px_12px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)]" data-testid="proposal-card">
      <span className="proposal-title text-[13px] font-medium">{todo?.text ?? "（待办已不存在）"}</span>
      <span className="proposal-sub text-[12px] [color:var(--text-dim)] font-normal">
        在 {workspace?.name ?? "?"}
        {idle ? " · 现在空闲" : " · 现在忙碌"}
        {proposal.reason ? ` · ${proposal.reason}` : ""}
      </span>
      <textarea className="proposal-text w-full box-border [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--bg,var(--panel-raised))] [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[13px] [resize:vertical]" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4} aria-label="提案提示词" />
      <div className="composer-bar flex items-center gap-2.5 flex-wrap">
        <label className="inline-field flex items-center gap-1.5 text-[12px] [color:var(--text-dim)] [&_select]:[height:var(--ctl-s)] [&_select]:[padding:0_6px] [&_select]:[border-radius:var(--r-btn)] [&_select]:[border:1px_solid_var(--border-strong)] [&_select]:[background:var(--panel)] [&_select]:[color:var(--text)] [&_select]:[font-size:var(--fs-sm)] [.options-picker.stack_&]:justify-between [.gr-bar_&_select]:max-w-85">
          模型
          <select value={profileId} onChange={(e) => setProfileId(e.target.value)} aria-label="提案模型">
            {pickable(profiles, profileId).map((p) => (
              <option key={p.id} value={p.id}>
                {profileLabel(p)}
              </option>
            ))}
          </select>
        </label>
        {error && <span className="form-error">{error}</span>}
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <button type="button" className="btn-ghost small" onClick={() => void decide(false)} disabled={busy}>
          拒绝
        </button>
        <button type="button" className="btn-primary small" onClick={() => void decide(true)} disabled={busy || !prompt.trim()}>
          批准开工
        </button>
      </div>
    </div>
  );
}
