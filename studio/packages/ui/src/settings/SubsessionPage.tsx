import { useEffect, useRef, useState } from "react";
import { MAX_SUBSESSION_NOTES, SUBSESSION_NOTE_MAX, type ModelOption, type ModelProfile, type StudioSettings, type SubsessionNote, type SubsessionPermission } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { modelName, useChoicesFor } from "../lib/choices.js";
import { pickable } from "../lib/profiles.js";
import { useProfiles } from "../lib/balance.js";
import { normalPick } from "../lib/recents.js";
import { EffortBars, Mark } from "../chat/pickers.js";
import { SelectionRulesEditor } from "./SelectionRulesEditor.js";
import { AntigravityConnect } from "./AntigravityConnect.js";

// 设置 → 子会话 (2026-10-26): per model, the person's note on using it as a sub-session — what it suits, how to brief
// it. The main model reads them in its role card (amo_whoami) and with 「@子会话N」 (@ 开子会话…).
// Each channel shows its models as chips (10-26, the two dropdowns put a note on the wrong channel): a click opens that
// one's note below. 「整个渠道」 holds a note for all its models; a model's own note goes before it.
// 2026-11-05 (the user: 「每种模型可能都要有自己的设置方式」): each model's block also holds its defaults as a sub-session —
// effort (its own list), Fast (where it has one), permission — the first choice in @ 开子会话… and what session_start
// uses when the agent leaves them out. 「整个渠道」's effort is its default model's; its Fast and permission go for all.

const LEVELS: Array<{ id: SubsessionPermission | null; label: string; hint: string }> = [
  { id: null, label: "默认", hint: "和开它的会话一样（换了 CLI 用那个 CLI 的默认）" },
  { id: "read-only", label: "只读", hint: "只看不改" },
  { id: "write", label: "可写", hint: "能改它的文件夹，越界要问" },
  { id: "full", label: "完全放开", hint: "不用沙箱、不用审批，适合连续跑很多命令" },
];
const hasContent = (n: SubsessionNote) => !!n.note.trim() || !!n.effort || n.fast !== undefined || !!n.permission;

const keyOf = (n: { profileId: string; model: string | null }) => `${n.profileId}/${n.model ?? ""}`;

export function SubsessionPage({ link, settings, onGovernance }: { link: HostLink; settings: StudioSettings | null; onGovernance?: () => void }) {
  const profiles = useProfiles(link);
  const saved = settings?.subsessionNotes ?? [];
  // Notes being written: what was typed, kept until it is saved (one opened without a note yet lives only here).
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<SubsessionNote[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const page = useRef<HTMLElement>(null);
  const rows = [...saved, ...added.filter((a) => !saved.some((s) => keyOf(s) === keyOf(a)))];
  const channels = (profiles ?? []).filter((p) => pickable(profiles ?? []).includes(p) || rows.some((r) => r.profileId === p.id));
  const choices = useChoicesFor(
    link,
    channels.map((p) => p.id),
  );
  useEffect(() => {
    if (!focusKey) return;
    page.current?.querySelector<HTMLTextAreaElement>(`textarea[data-key="${CSS.escape(focusKey)}"]`)?.focus();
    setFocusKey(null);
  }, [focusKey, rows.length]);

  const nameOf = (n: { profileId: string; model: string | null }) => {
    if (!n.model) return "整个渠道";
    return modelName(choices.get(n.profileId)?.models.find((m) => m.id === n.model)) ?? n.model;
  };

  async function save(next: SubsessionNote[]) {
    setError(null);
    try {
      await call(link, "PUT /api/settings", {}, { subsessionNotes: next.filter(hasContent) });
      return true;
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      return false;
    }
  }
  const textOf = (n: SubsessionNote) => drafts[keyOf(n)] ?? n.note;
  async function commit(n: SubsessionNote) {
    const key = keyOf(n);
    const text = (drafts[key] ?? n.note).trim();
    const stored = saved.some((s) => keyOf(s) === key);
    if (text === n.note.trim() && (stored || !text)) {
      // Opened and left empty stays open (2026-11-05: its defaults may be set next; ✕ closes it).
      return;
    }
    const next = rows.map((r) => (keyOf(r) === key ? { ...r, note: text } : { ...r, note: textOf(r) }));
    if (await save(next)) {
      setDrafts(({ [key]: _gone, ...rest }) => rest);
      setAdded((a) => a.filter((x) => keyOf(x) !== key));
    }
  }
  /** A default changed: saved at once (with the notes as typed so far). */
  async function setDefaults(n: SubsessionNote, patch: Partial<Pick<SubsessionNote, "effort" | "fast" | "permission">>) {
    const key = keyOf(n);
    const merged = (r: SubsessionNote): SubsessionNote => {
      const out: SubsessionNote = { ...r, note: textOf(r) };
      for (const [k, v] of Object.entries(patch) as Array<[keyof typeof patch, unknown]>) {
        if (v === undefined) delete out[k];
        else (out as unknown as Record<string, unknown>)[k] = v;
      }
      return out;
    };
    const next = rows.map((r) => (keyOf(r) === key ? merged(r) : { ...r, note: textOf(r) }));
    if (await save(next)) setAdded((a) => a.filter((x) => keyOf(x) !== key));
  }
  async function remove(n: SubsessionNote) {
    const key = keyOf(n);
    setAdded((a) => a.filter((x) => keyOf(x) !== key));
    setDrafts(({ [key]: _gone, ...rest }) => rest);
    if (saved.some((s) => keyOf(s) === key)) await save(saved.filter((s) => keyOf(s) !== key));
  }
  function open(pick: { profileId: string; model: string | null }) {
    const n = normalPick(pick);
    const key = keyOf(n);
    if (!rows.some((r) => keyOf(r) === key)) {
      if (rows.length >= MAX_SUBSESSION_NOTES) return setError(`最多 ${MAX_SUBSESSION_NOTES} 段说明`);
      setAdded((a) => [...a, { ...n, note: "" }]);
    }
    setError(null);
    setFocusKey(key);
  }

  /** The model an entry is about: its own, or (「整个渠道」) the account's default one. */
  const modelOf = (p: ModelProfile, n: SubsessionNote): ModelOption | undefined => {
    const models = choices.get(p.id)?.models ?? [];
    return n.model ? models.find((m) => m.id === n.model) : (models.find((m) => m.isDefault) ?? models[0]);
  };

  if (!profiles) return <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">正在读取渠道…</span>;
  const chipsOf = (p: ModelProfile) => {
    const models = choices.get(p.id)?.models ?? [];
    // The default model's own note is the channel's (a pick of the default is stored without a model).
    return [
      { model: null as string | null, label: "整个渠道" },
      ...models.filter((m) => !m.isDefault).map((m) => ({ model: m.id as string | null, label: modelName(m) ?? m.id })),
    ];
  };
  return (
    <section ref={page} className="settings-section flex flex-col gap-2 pt-3 [border-top:1px_solid_var(--border)] [.settings-page_>_&:first-child]:[border-top:none] [.settings-page_>_&:first-child]:pt-0 [.models-detail_>_&:first-of-type]:[border-top:none] [.models-detail_>_&:first-of-type]:pt-0 [.channel-page_>_&:first-child]:[border-top:none] [.channel-page_>_&:first-child]:pt-0 [&_>_.chips]:justify-start" aria-label="子会话">
      <span className="settings-heading [font-family:var(--font-display)] font-bold">子会话</span>
      <div className="text-sm text-[var(--text-dim)]">{settings?.experimentalFeatures.includes("agent-governance") ? settings.agentSelection?.mode === "legacy" ? "额度优化实验已开启，选型沿用现有默认。" : "AI 自主选型已开启，用户明确指定的型号和设置优先。" : "AI 自主选型实验未开启。"}{onGovernance && <button className="btn-ghost small ml-2" onClick={onGovernance}>前往测试功能设置</button>}</div>
      {settings?.experimentalFeatures.includes("agent-governance") && <SelectionRulesEditor link={link} saved={settings.selectionRules} profiles={profiles} choices={choices} />}
      {profiles && <AntigravityConnect link={link} profiles={profiles} />}
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">
        每个型号作为子会话时的默认选项和用法。默认选项（思考强度、Fast、权限）是 @ 开子会话… 的初始值，主模型自己开子会话没写这几项时也用它们。用法写给主模型看：适合做什么、不适合做什么、怎么交代任务；它在 AMO 的身份说明（amo_whoami）里读到，用 @ 开子会话… 选了这个型号时消息里也会带上。点渠道下面的型号来设；「整个渠道」的用法、Fast 和权限对它的所有型号都适用（思考强度只管默认型号），某个型号另设了就用那个。用法每段最多{" "}
        {SUBSESSION_NOTE_MAX} 字，离开输入框时保存；选项改了马上保存。
      </span>
      <ul className="subsession-channels list-none m-0 p-0 flex flex-col gap-3" data-testid="subsession-channels">
        {channels.map((p) => {
          const notes = rows.filter((r) => r.profileId === p.id);
          return (
            <li key={p.id} className="subsession-channel flex flex-col gap-2 pb-3 [border-bottom:1px_solid_var(--border)] last:[border-bottom:0]" data-testid="subsession-channel" data-profile={p.id}>
              <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
                <Mark profile={p} small />
                <b className="subsession-channel-name [font-size:var(--fs-sm)]">{p.label}</b>
                {p.hidden && <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">（已隐藏）</span>}
              </div>
              <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 subsession-chips flex-wrap [&:not(amo-x)]:gap-1.5 [&_.chip[aria-pressed='false']]:[color:var(--text-faint)]" role="group" aria-label={`${p.label} 的型号`}>
                {chipsOf(p).map((c) => {
                  const has = notes.some((n) => (n.model ?? null) === c.model && saved.some((s) => keyOf(s) === keyOf(n)));
                  return (
                    <button
                      key={c.model ?? ""}
                      type="button"
                      className="chip small"
                      aria-pressed={has}
                      title={has ? "已经设过，点一下去改" : "设这个型号"}
                      onClick={() => open({ profileId: p.id, model: c.model })}
                      data-testid="subsession-chip"
                    >
                      {has ? "✓ " : "+ "}
                      {c.label}
                    </button>
                  );
                })}
              </div>
              {notes.map((n) => (
                <div key={keyOf(n)} className="subsession-note flex flex-col gap-1 pl-6.5" data-testid="subsession-note" data-model={n.model ?? ""}>
                  <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
                    <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">{nameOf(n)}</span>
                    <button type="button" className="quick-btn" aria-label={`删除 ${p.label} ${nameOf(n)} 的设置`} title="删除" onClick={() => void remove(n)} data-testid="subsession-note-remove">
                      ✕
                    </button>
                  </div>
                  <NoteDefaults note={n} model={modelOf(p, n)} onChange={(patch) => void setDefaults(n, patch)} />
                  <textarea
                    className="side-textarea [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] text-[13px] [resize:vertical]"
                    rows={textOf(n).split("\n").length > 3 ? 8 : 3}
                    maxLength={SUBSESSION_NOTE_MAX}
                    aria-label={`${p.label} ${nameOf(n)} 作为子会话的说明`}
                    placeholder="例如：便宜、快，适合照详细计划改代码和跑命令；不擅长自己做设计决定。交代时写清改哪些文件、怎么验证。"
                    value={textOf(n)}
                    data-key={keyOf(n)}
                    onChange={(e) => setDrafts((d) => ({ ...d, [keyOf(n)]: e.target.value }))}
                    onBlur={() => void commit(n)}
                    data-testid="subsession-note-text"
                  />
                </div>
              ))}
            </li>
          );
        })}
      </ul>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </section>
  );
}

/** A model's defaults as a sub-session: its efforts, Fast where it has one, the permission level. */
function NoteDefaults({ note, model, onChange }: { note: SubsessionNote; model: ModelOption | undefined; onChange(patch: Partial<Pick<SubsessionNote, "effort" | "fast" | "permission">>): void }) {
  const account = note.model === null;
  return (
    <div className="subsession-defaults flex flex-col gap-1.5 [padding:6px_0_4px]" data-testid="subsession-defaults">
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
        <span className="subsession-defaults-label flex-none w-35 text-[13px] [color:var(--text-dim)]">思考强度{account ? "（默认型号）" : ""}</span>
        {model && model.efforts.length > 0 ? (
          <>
            <EffortBars efforts={model.efforts} value={note.effort && model.efforts.includes(note.effort) ? note.effort : null} fallback={model.defaultEffort} onChange={(effort) => onChange({ effort })} small />
            {note.effort && (
              <button type="button" className="link-btn" onClick={() => onChange({ effort: undefined })}>
                用默认
              </button>
            )}
          </>
        ) : (
          <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">{model ? "这个型号没有思考强度可选" : "正在读取…"}</span>
        )}
      </div>
      {model?.fast && (
        <label className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
          <span className="subsession-defaults-label flex-none w-35 text-[13px] [color:var(--text-dim)]">Fast</span>
          <input type="checkbox" checked={note.fast === true} onChange={(e) => onChange({ fast: e.currentTarget.checked ? true : undefined })} data-testid="subsession-default-fast" />
          <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">{model.fast.description ?? "更快的响应速度"}</span>
        </label>
      )}
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5" role="group" aria-label={`${account ? "整个渠道" : (model?.label ?? "")} 的默认权限`}>
        <span className="subsession-defaults-label flex-none w-35 text-[13px] [color:var(--text-dim)]">权限</span>
        {LEVELS.map((l) => (
          <button key={l.label} type="button" className="chip small" title={l.hint} aria-pressed={(note.permission ?? null) === l.id} onClick={() => onChange({ permission: l.id ?? undefined })} data-testid="subsession-default-permission">
            {l.label}
          </button>
        ))}
      </div>
    </div>
  );
}
