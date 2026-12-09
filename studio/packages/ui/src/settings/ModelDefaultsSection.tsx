import { useEffect, useRef, useState, type DragEvent } from "react";
import type { ModelPrefs, StudioSettings } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { effortLabel, modelName, useProfileChoices } from "../lib/choices.js";

// 设置 → 模型 → a channel's page → 型号顺序和默认 (S18: the channel is the page's): drag the models into the order every picker shows, mark the one new sessions
// start on, and the default reasoning effort and permissions. Saved at once; the pickers follow.

export function ModelDefaultsSection({ link, settings, profileId }: { link: HostLink; settings: StudioSettings | null; profileId: string }) {
  const { choices, error: loadError } = useProfileChoices(link, profileId || null);
  const prefs: ModelPrefs = (profileId && settings?.modelPrefs?.[profileId]) || {};
  // What was last saved, ahead of the Host's settings event: saves in quick succession build on each other.
  const latest = useRef<{ profileId: string; prefs: ModelPrefs }>({ profileId, prefs });
  const prefsKey = JSON.stringify(prefs);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the prefs by content
  useEffect(() => void (latest.current = { profileId, prefs }), [profileId, prefsKey]);
  const [order, setOrder] = useState<string[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const listed = choices?.models.map((m) => m.id).join("\n") ?? "";
  // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the list by content
  useEffect(() => setOrder(listed ? listed.split("\n") : []), [listed]);

  async function save(patch: ModelPrefs) {
    if (!profileId) return;
    setError(null);
    const base = latest.current.profileId === profileId ? latest.current.prefs : prefs;
    const next: ModelPrefs = { ...base, ...patch };
    for (const k of Object.keys(next) as Array<keyof ModelPrefs>) if (next[k] === undefined || next[k] === "") delete next[k];
    latest.current = { profileId, prefs: next };
    try {
      await call(link, "PUT /api/settings", {}, { modelPrefs: { [profileId]: Object.keys(next).length ? next : null } });
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    }
  }

  function move(id: string, to: string, after: boolean) {
    if (id === to) return;
    const rest = order.filter((x) => x !== id);
    const at = rest.indexOf(to) + (after ? 1 : 0);
    const next = [...rest.slice(0, at), id, ...rest.slice(at)];
    setOrder(next);
    void save({ order: next });
  }

  const models = order.flatMap((id) => choices?.models.find((m) => m.id === id) ?? []);
  const defaultId = choices?.models.find((m) => m.isDefault)?.id ?? null;
  const efforts = [...new Set(choices?.models.flatMap((m) => m.efforts) ?? [])];

  const dropOn = (id: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!dragging) return;
      e.preventDefault();
      const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
      setOver({ id, after: e.clientY > box.top + box.height / 2 });
    },
    onDragLeave: () => setOver((o) => (o?.id === id ? null : o)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      if (dragging) move(dragging, id, over?.id === id ? over.after : false);
      setDragging(null);
      setOver(null);
    },
  });

  return (
    <section className="settings-section flex flex-col gap-2 pt-3 [border-top:1px_solid_var(--border)] [.settings-page_>_&:first-child]:[border-top:none] [.settings-page_>_&:first-child]:pt-0 [.models-detail_>_&:first-of-type]:[border-top:none] [.models-detail_>_&:first-of-type]:pt-0 [.channel-page_>_&:first-child]:[border-top:none] [.channel-page_>_&:first-child]:pt-0 [&_>_.chips]:justify-start" aria-label="型号顺序和默认">
      <span className="settings-heading [font-family:var(--font-display)] font-bold">型号顺序和默认</span>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">拖动调整各处列出的顺序（也可以选中一行按 Alt ↑ / Alt ↓）；点「默认」决定新会话没选型号时用哪个。思考强度和权限的默认同样只影响之后新开的会话。</span>
      {loadError && <span className="form-error">{loadError}</span>}
      {!choices && !loadError && <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">正在读取可选型号…</span>}
      {choices && (
        <>
          <div className="model-order flex flex-col gap-1" role="list" aria-label="型号顺序" data-testid="model-order">
            {models.map((m, i) => (
              <div
                key={m.id}
                role="listitem"
                tabIndex={0}
                className="model-order-row relative flex items-center gap-2 [padding:6px_8px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--panel)] cursor-grab focus-visible:[outline:2px_solid_var(--primary)] focus-visible:[outline-offset:1px] data-[dragging]:[opacity:0.45] [&[data-over='before']::before]:[content:''] [&[data-over='before']::before]:absolute [&[data-over='before']::before]:left-0 [&[data-over='before']::before]:right-0 [&[data-over='before']::before]:h-0.5 [&[data-over='before']::before]:[background:var(--primary)] [&[data-over='after']::after]:[content:''] [&[data-over='after']::after]:absolute [&[data-over='after']::after]:left-0 [&[data-over='after']::after]:right-0 [&[data-over='after']::after]:h-0.5 [&[data-over='after']::after]:[background:var(--primary)] [&[data-over='before']::before]:-top-1 [&[data-over='after']::after]:-bottom-1"
                data-dragging={dragging === m.id || undefined}
                data-over={over?.id === m.id ? (over.after ? "after" : "before") : undefined}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", m.id);
                  setDragging(m.id);
                }}
                onDragEnd={() => {
                  setDragging(null);
                  setOver(null);
                }}
                onKeyDown={(e) => {
                  if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
                  e.preventDefault();
                  const to = models[i + (e.key === "ArrowUp" ? -1 : 1)];
                  if (to) move(m.id, to.id, e.key === "ArrowDown");
                }}
                aria-label={`${modelName(m)}，第 ${i + 1} 个${m.id === defaultId ? "，默认" : ""}`}
                data-testid="model-order-row"
                {...dropOn(m.id)}
              >
                <span className="model-grip flex-none [color:var(--text-faint)] [letter-spacing:-2px]" aria-hidden="true">
                  ⋮⋮
                </span>
                <span className="model-order-name flex-none [font-size:var(--fs-sm)] font-semibold">{modelName(m)}</span>
                {m.description && <span className="model-order-desc flex-1 min-w-0 [font-size:var(--fs-cap)] [color:var(--text-dim)] whitespace-nowrap overflow-hidden text-ellipsis">{m.description}</span>}
                <button
                  type="button"
                  className="model-default flex-none ml-auto [height:var(--ctl-s)] [padding:0_8px] [border:1px_solid_var(--border-strong)] [border-radius:var(--r-btn)] bg-transparent [color:var(--text-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-cap)] cursor-pointer hover:[color:var(--text)] aria-pressed:[border-color:var(--primary)] aria-pressed:[background:var(--tint)] aria-pressed:[color:var(--primary)] aria-pressed:font-semibold aria-pressed:cursor-default"
                  aria-pressed={m.id === defaultId}
                  onClick={() => void save({ model: m.id })}
                  title={m.id === defaultId ? "新会话默认用这个" : "设为默认"}
                >
                  {m.id === defaultId ? "默认" : "设为默认"}
                </button>
              </div>
            ))}
          </div>
          {efforts.length > 0 && (
            <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
              <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">默认思考强度</span>
              <select className="field" value={prefs.effort ?? ""} onChange={(e) => void save({ effort: e.target.value || undefined })} aria-label="默认思考强度">
                <option value="">跟随型号自己的默认</option>
                {efforts.map((x) => (
                  <option key={x} value={x}>
                    {effortLabel(x)}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
            <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">默认权限</span>
            <select className="field" value={prefs.permission ?? ""} onChange={(e) => void save({ permission: e.target.value || undefined })} aria-label="默认权限">
              <option value="">跟随 CLI 的默认</option>
              {choices.permissions.map((p) => (
                <option key={p.id} value={p.id} disabled={!!p.unavailable}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          {(prefs.order || prefs.model || prefs.effort || prefs.permission) && (
            <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
              <button type="button" className="btn-ghost small" onClick={() => void call(link, "PUT /api/settings", {}, { modelPrefs: { [profileId]: null } }).catch((err: unknown) => setError(String(err)))}>
                恢复 CLI 的顺序和默认
              </button>
            </div>
          )}
        </>
      )}
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </section>
  );
}
