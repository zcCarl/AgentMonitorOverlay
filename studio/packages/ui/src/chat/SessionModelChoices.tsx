import type { ModelProfile, ProfileChoices, Session } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { activeModel, useChoicesFor } from "../lib/choices.js";
import { ModelTile } from "./pickers.js";

/** Mounted only while the model tray is open, so other channels load on demand. */
export function SessionModelChoices({ link, session, profiles, currentChoices, disabled, crossDisabled, onPick }: {
  link: HostLink;
  session: Session;
  profiles: readonly ModelProfile[];
  currentChoices: ProfileChoices | null;
  disabled: boolean;
  crossDisabled: boolean;
  onPick(profile: ModelProfile, choices: ProfileChoices, model: string): void;
}) {
  const visible = profiles.filter((p) => !p.unavailable);
  const choices = useChoicesFor(link, visible.map((p) => p.id));
  return <div className="flex max-h-80 flex-col gap-3 overflow-y-auto" data-testid="session-model-choices">
    {visible.map((p) => {
      const current = p.id === session.profileId;
      const list = current ? currentChoices ?? choices.get(p.id) : choices.get(p.id);
      const selected = session.pendingHandoff?.profileId === p.id ? session.pendingHandoff.options.model : !session.pendingHandoff && current && list ? activeModel(list, session.options)?.id : undefined;
      return <div key={p.id} role="group" aria-label={p.label}>
        <div className="mb-1 flex items-center gap-2 text-xs [color:var(--text-faint)]"><span>{p.label}</span>{current && <span>当前渠道</span>}</div>
        <div className="flex flex-wrap gap-1.5">
          {list?.models.map((m) => <ModelTile key={m.id} profile={p} model={m.id} label={{ main: m.label, sub: null }} pressed={selected === m.id} disabled={disabled || (!current && crossDisabled)} onClick={() => onPick(p, list, m.id)} />)}
          {!list && <span className="text-xs [color:var(--text-faint)]">{choices.has(p.id) ? "型号加载失败，请关闭后重试" : "正在加载型号…"}</span>}
          {list && !list.models.length && <span className="text-xs [color:var(--text-faint)]">没有可用型号</span>}
        </div>
      </div>;
    })}
    <span className="text-xs [color:var(--text-faint)]">{crossDisabled ? "当前会话状态不支持跨渠道切换" : "切到其他渠道将在下一条消息交接上下文"}</span>
  </div>;
}
