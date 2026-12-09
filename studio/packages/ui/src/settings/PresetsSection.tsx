import { useEffect, useState } from "react";
import { AntigravityConnect } from "./AntigravityConnect.js";
import type { ModelProfile, SessionOptions, SessionPreset } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { optionsSummary, useProfileChoices } from "../lib/choices.js";
import { pickable, profileLabel } from "../lib/profiles.js";
import { OptionsPicker } from "../chat/OptionsPicker.js";
import { useProfiles } from "../lib/balance.js";

const NONE: ModelProfile[] = [];

// 设置 → 常用预设: saved combinations of model profile, 型号, 思考强度 and 权限. They show as chips next to the composer of
// sessions on the same profile (one click switches) and on the new-task page.

export function PresetsSection({ link, presets }: { link: HostLink; presets: readonly SessionPreset[] }) {
  // This computer's models, one live copy per window (lib/balance.ts; 2026-11-04: it read the whole /api/state once).
  const profiles = useProfiles(link) ?? NONE;
  const [name, setName] = useState("");
  const [profileId, setProfileId] = useState("");
  const [options, setOptions] = useState<SessionOptions>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const { choices } = useProfileChoices(link, profileId || null);

  useEffect(() => {
    if (!profileId && profiles[0]) setProfileId(profiles[0].id);
  }, [profiles, profileId]);

  async function save(next: SessionPreset[], done: string) {
    setBusy(true);
    setMessage(null);
    try {
      await call(link, "PUT /api/settings", {}, { presets: next });
      setMessage({ text: done });
      return true;
    } catch (err) {
      setMessage({ text: err instanceof HostApiError ? err.message : String(err), error: true });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const label = (id: string) => {
    const p = profiles.find((x) => x.id === id);
    return p ? profileLabel(p) : id;
  };

  return (
    <section className="settings-section flex flex-col gap-2 pt-3 [border-top:1px_solid_var(--border)] [.settings-page_>_&:first-child]:[border-top:none] [.settings-page_>_&:first-child]:pt-0 [.models-detail_>_&:first-of-type]:[border-top:none] [.models-detail_>_&:first-of-type]:pt-0 [.channel-page_>_&:first-child]:[border-top:none] [.channel-page_>_&:first-child]:pt-0 [&_>_.chips]:justify-start" aria-label="常用预设">
      <span className="settings-heading [font-family:var(--font-display)] font-bold">常用预设</span>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">把常用的「模型 + 型号 + 思考强度 + 权限」存起来，会话输入框旁和新建任务页会显示成按钮，一键切换。</span>
      {presets.length > 0 && (
        <ul className="preset-list list-none m-0 p-0 flex flex-col gap-1 [&_li]:flex [&_li]:items-center [&_li]:gap-2">
          {presets.map((p) => (
            <li key={p.id} data-testid="preset-row">
              <span className="preset-name font-medium">{p.name}</span>
              <PresetSummary link={link} preset={p} profile={label(p.profileId)} />
              <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
              <button type="button" className="link-btn" disabled={busy} onClick={() => void save(presets.filter((x) => x.id !== p.id), `已删除预设「${p.name}」`)}>
                删除
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="preset-form flex flex-col gap-2">
        <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="预设名称，例如 GPT 深度思考" aria-label="预设名称" maxLength={40} />
          <select
            className="field"
            value={profileId}
            onChange={(e) => {
              setProfileId(e.target.value);
              setOptions({});
            }}
            aria-label="预设的模型"
          >
            {pickable(profiles, profileId).map((p) => (
              <option key={p.id} value={p.id}>
                {profileLabel(p)}
              </option>
            ))}
          </select>
        </div>
        <AntigravityConnect link={link} profiles={profiles} />
        <OptionsPicker choices={choices} value={options} onChange={setOptions} />
        <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
          <button
            type="button"
            className="btn-primary small"
            disabled={busy || !name.trim() || !profileId}
            onClick={() =>
              void save([...presets, { id: "", name: name.trim(), profileId, options }], `已保存预设「${name.trim()}」`).then((ok) => {
                if (ok) {
                  setName("");
                  setOptions({});
                }
              })
            }
          >
            添加预设
          </button>
        </div>
      </div>
      {message && (
        <span className={message.error ? "form-error" : "settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]"} role={message.error ? "alert" : "status"} data-testid="preset-message">
          {message.text}
        </span>
      )}
    </section>
  );
}

/** "Codex · GPT 订阅 · gpt-6.1-sol · 高 · 完全访问", with the profile's own names for the options. */
function PresetSummary({ link, preset, profile }: { link: HostLink; preset: SessionPreset; profile: string }) {
  const { choices } = useProfileChoices(link, preset.profileId);
  return (
    <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">
      {profile} · {optionsSummary(choices, preset.options)}
    </span>
  );
}
