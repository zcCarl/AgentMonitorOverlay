import { useState, type FormEvent } from "react";
import { projectWorkspaces, WORKBENCH_BOT_CONTEXT_MAX, WORKBENCH_BOT_NAME_MAX, type StateSnapshot, type WorkbenchBotDraft } from "@amo-studio/protocol";
import type { HostLink } from "../../host/client.js";
import { useProfileChoices } from "../../lib/choices.js";
import { defaultProfile, pickable, profileLabel } from "../../lib/profiles.js";

export function BotProfileEditor({ initial, link, state, busy, onSave }: {
  initial?: WorkbenchBotDraft;
  link: HostLink;
  state: StateSnapshot;
  busy: boolean;
  onSave(draft: WorkbenchBotDraft): void;
}) {
  const [draft, setDraft] = useState<WorkbenchBotDraft>(() => initial ? {
    name: initial.name, workspaceId: initial.workspaceId, profileId: initial.profileId,
    options: initial.options, instructions: initial.instructions, memory: initial.memory,
  } : {
    name: "", workspaceId: null, profileId: defaultProfile(state.profiles)?.id ?? "", options: {}, instructions: "", memory: "",
  });
  const { choices, error } = useProfileChoices(link, draft.profileId || null);
  const projects = projectWorkspaces(state.workspaces);
  const profiles = pickable(state.profiles, draft.profileId);
  const selected = profiles.find((item) => item.id === draft.profileId);
  const models = choices?.models ?? [];
  const permissions = choices?.permissions ?? [];

  const update = (change: Partial<WorkbenchBotDraft>) => setDraft((previous) => ({ ...previous, ...change }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (draft.name.trim() && draft.profileId) onSave(draft);
  };

  return (
    <form className="wb-bot-form min-w-0 grid gap-2.25 [&_label]:min-w-0 [&_label]:grid [&_label]:gap-1 [&_label]:text-[12px] [&_label]:[color:var(--text-dim)] [&_textarea]:h-auto [&_textarea]:min-h-16.5 [&_textarea]:[resize:vertical] [&_textarea]:p-1.75 [&_.field]:min-w-0 [&_.field]:w-full [&_.wb-bot-check]:flex [&_.wb-bot-check]:items-center" onSubmit={submit} aria-label="智能体档案">
      <div className="wb-bot-fields grid [grid-template-columns:repeat(auto-fit,minmax(min(140px,100%),1fr))] gap-2.25">
        <label>名称<input className="field" value={draft.name} required maxLength={WORKBENCH_BOT_NAME_MAX} onChange={(event) => update({ name: event.target.value })} /></label>
        <label>工作目录
          <select className="field" value={draft.workspaceId ?? ""} onChange={(event) => update({ workspaceId: event.target.value || null })}>
            <option value="">公共目录</option>
            {draft.workspaceId && !projects.some((item) => item.id === draft.workspaceId) && <option value={draft.workspaceId}>原项目已归档或移除</option>}
            {projects.map((item) => <option key={item.id} value={item.id} title={item.path}>{item.name}</option>)}
          </select>
        </label>
        <label>模型渠道
          <select className="field" value={draft.profileId} onChange={(event) => update({ profileId: event.target.value, options: {} })} required>
            <option value="" disabled>选择渠道</option>
            {draft.profileId && !selected && <option value={draft.profileId}>原渠道已移除</option>}
            {profiles.map((item) => <option key={item.id} value={item.id} disabled={!!item.unavailable && item.id !== draft.profileId}>{profileLabel(item)}</option>)}
          </select>
        </label>
        <label>型号
          <select className="field" value={draft.options.model ?? ""} onChange={(event) => update({ options: { ...draft.options, model: event.target.value || undefined } })} disabled={!choices && !draft.options.model}>
            <option value="">渠道默认</option>
            {draft.options.model && !models.some((item) => item.id === draft.options.model) && <option value={draft.options.model}>{draft.options.model}</option>}
            {models.map((item) => <option key={item.id} value={item.id} title={item.description}>{item.label}</option>)}
          </select>
        </label>
        <label>权限
          <select className="field" value={draft.options.permission ?? ""} onChange={(event) => update({ options: { ...draft.options, permission: event.target.value || undefined } })} disabled={!choices && !draft.options.permission}>
            <option value="">渠道默认</option>
            {draft.options.permission && !permissions.some((item) => item.id === draft.options.permission) && <option value={draft.options.permission}>{draft.options.permission}</option>}
            {permissions.map((item) => <option key={item.id} value={item.id} title={item.unavailable ?? item.description} disabled={!!item.unavailable}>{item.label}</option>)}
          </select>
        </label>
      </div>
      {(selected?.unavailable || error) && <p className="wb-bot-hint m-0 [color:var(--text-dim)]" role="status">{selected?.unavailable || error}</p>}
      <label>角色指令
        <textarea className="field" rows={5} maxLength={WORKBENCH_BOT_CONTEXT_MAX} value={draft.instructions} onChange={(event) => update({ instructions: event.target.value })} placeholder="这个智能体负责什么，遇到哪些情况要先问你" />
      </label>
      <label>记忆
        <textarea className="field" rows={5} maxLength={WORKBENCH_BOT_CONTEXT_MAX} value={draft.memory} onChange={(event) => update({ memory: event.target.value })} placeholder="它之后也要记住的约定、背景和项目线索" />
      </label>
      <div className="wb-bot-actions flex items-center gap-2 flex-wrap">
        <button type="submit" className="btn-primary small" disabled={busy || !draft.name.trim() || !draft.profileId}>保存档案</button>
      </div>
    </form>
  );
}
