import { useContext, useEffect, useRef, useState } from "react";
import { Shield } from "lucide-react";
import { WorkbenchPanelContext } from "../workbench/panelContext.js";
import type { ModelProfile, Session, SessionOptions, SessionPreset } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { activeModel, optionsSummary, sameOptions, useProfileChoices } from "../lib/choices.js";
import { rememberPick } from "../lib/recents.js";
import { EffortBars, FastToggle, Mark, nextEffort, PermissionTiles, pickLabel } from "./pickers.js";
import { DSH_FULL_ACCESS, SandboxHint } from "../settings/SandboxHint.js";
import { remoteMcpOld, SessionMcpTray, useSessionMcp } from "../mcp/SessionMcp.js";

// Under the composer: what the session runs with — model, effort, permissions — each one click away
// (design/ui-directions/new-task.html, "会话中切换"). Clicking the model or the permissions opens that group above the
// composer; the effort bars are clicked directly. Models switch only within the session's own account (the context
// stays); another account needs a new session. Codex takes a change from the next turn, Claude at once.

type Tray = "model" | "permission" | "mcp" | null;

export function SessionOptionsBar({
  link,
  session,
  profile,
  presets,
  disabled,
  remote,
}: {
  link: HostLink;
  session: Session;
  profile: ModelProfile | undefined;
  presets: readonly SessionPreset[];
  disabled: boolean;
  /**
   * 远程选 MCP (2026-11-17): a remote task's copy — the computer it runs on, whether it lists its MCP (an older Studio
   * does not: the button is greyed, saying so) and whether it can be changed now (granted, not archived).
   */
  remote?: { name: string; mcp: boolean; writable: boolean };
}) {
  // In the workbench the permission mark is Orca's lucide shield (2026-12-08).
  const orca = useContext(WorkbenchPanelContext) !== null;
  const { choices } = useProfileChoices(link, session.profileId);
  const [tray, setTray] = useState<Tray>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const mcp = useSessionMcp(link, session, !!remote?.mcp);
  const mcpOn = mcp.state?.entries.filter((e) => e.on).length ?? 0;
  const mine = presets.filter((p) => p.profileId === session.profileId);
  const model = choices ? activeModel(choices, session.options) : undefined;
  const when = session.runtime === "claude" ? "立即生效" : "下一轮生效";

  useEffect(() => {
    if (!tray) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setTray(null);
    };
    window.addEventListener("keydown", close);
    window.addEventListener("mousedown", close);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("mousedown", close);
    };
  }, [tray]);

  useEffect(() => {
    if (!note || note.error) return;
    const t = setTimeout(() => setNote(null), 3200);
    return () => clearTimeout(t);
  }, [note]);

  // Fast is sent only when it is what changed: presets carry model, effort and permissions, not speed.
  async function apply(next: SessionOptions, what: string, fast?: boolean) {
    setBusy(true);
    setTray(null);
    try {
      await call(
        link,
        "PATCH /api/sessions/:id/options",
        { id: session.id },
        fast === undefined ? { model: next.model ?? null, effort: next.effort ?? null, permission: next.permission ?? null } : { fast },
      );
      const immediateApproval = session.runtime === "antigravity" && session.options.permission !== "read-only" && session.options.permission !== next.permission && next.permission === "full-access"
        && next.model === session.options.model && next.effort === session.options.effort;
      setNote({ text: `${what}，${immediateApproval ? "新的审批立即按此权限处理" : when}` });
    } catch (err) {
      setNote({ text: err instanceof HostApiError ? err.message : String(err), error: true });
    } finally {
      setBusy(false);
    }
  }

  const setModel = (id: string, label: string) => {
    const next: SessionOptions = { ...session.options, model: id };
    // An effort the new model does not take falls back to its default.
    const m = choices?.models.find((x) => x.id === id);
    if (m && next.effort && !m.efforts.includes(next.effort)) delete next.effort;
    rememberPick({ profileId: session.profileId, model: m?.isDefault ? null : id });
    void apply(next, `型号换成「${label}」`);
  };
  const setEffort = (effort: string) => void apply({ ...session.options, effort }, "思考强度已改");
  const setFast = (on: boolean) => void apply(session.options, on ? "Fast 已开" : "Fast 已关", on);
  const setPermission = (id: string) => void apply({ ...session.options, permission: id }, `权限换成「${choices?.permissions.find((p) => p.id === id)?.label ?? id}」`);

  // Alt M: models, Alt P: permissions, Alt E: one effort up.
  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey) return;
      const k = e.key.toLowerCase();
      if (k === "m" || k === "p") {
        e.preventDefault();
        const want: Tray = k === "m" ? "model" : "permission";
        setTray((t) => (t === want ? null : want));
      } else if (k === "e" && model) {
        e.preventDefault();
        const next = nextEffort(model.efforts, session.options.effort ?? model.defaultEffort);
        if (next) setEffort(next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // The model by name also when it is the profile's default ("Opus 5.5", not just "Claude").
  const label = pickLabel(profile, model?.id ?? session.options.model ?? null, choices?.models);
  const permission = choices?.permissions.find((p) => p.id === (session.options.permission ?? choices.defaultPermission));

  return (
    <div className="session-options [.wb-tab-panel_.chat-bar_&]:contents [position:static] flex items-center gap-1.5 min-w-0 flex-none flex-wrap [.round-win_.chat-bar_&]:[flex:0_1_auto] [.round-win_.chat-bar_&]:min-w-0" ref={box}>
      {tray === "mcp" && (
        <div className="tray" role="dialog" aria-label="MCP" data-testid="options-tray">
          <SessionMcpTray link={link} session={session} state={mcp.state} onState={mcp.setState} disabled={remote ? !remote.writable : disabled} {...(remote ? { remote: remote.name } : {})} />
        </div>
      )}
      {tray && tray !== "mcp" && choices && (
        <div className="tray" role="dialog" aria-label={tray === "model" ? "换型号" : "权限"} data-testid="options-tray">
          <div className="tray-h flex items-baseline gap-2.5 [font-size:var(--fs-sm)] font-semibold [&_kbd]:ml-auto">
            {tray === "model" ? "换型号" : "权限"}
            <span className="tray-note [font-size:var(--fs-cap)] font-normal [color:var(--text-faint)]">{tray === "model" ? `只在 ${profile?.label ?? "同一家"} 里换，上下文不变，${when}` : when}</span>
            <kbd>{tray === "model" ? "Alt M" : "Alt P"}</kbd>
          </div>
          {tray === "model" ? (
            <>
              <div className="tray-row flex gap-1.5 flex-wrap items-stretch" role="group" aria-label="型号">
                {choices.models.map((m) => (
                  <button key={m.id} type="button" className="mtile inline-flex items-center gap-1.75 [height:var(--ctl)] [padding:0_10px_0_4px] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] [color:var(--text)] [font-size:var(--fs-sm)] whitespace-nowrap cursor-pointer enabled:hover:[border-color:var(--text-faint)] aria-pressed:[border-color:var(--primary)] aria-pressed:[box-shadow:inset_0_0_0_1px_var(--primary)] disabled:[opacity:0.45] disabled:cursor-default [&.small]:h-6 [&.small]:[padding:0_8px_0_3px] [&.small]:gap-1.5 [&.small]:[font-size:var(--fs-cap)] [html_&[aria-pressed='true']]:[border-color:color-mix(in_srgb,var(--foreground)_35%,var(--background))] [html_&[aria-pressed='true']]:[box-shadow:none] [html_&[aria-pressed='true']]:[background:var(--accent)]" aria-pressed={model?.id === m.id} disabled={busy} title={m.description} onClick={() => setModel(m.id, m.label)}>
                    <Mark profile={profile} model={m.id} small />
                    <span className="mtile-main">{m.label}</span>
                  </button>
                ))}
              </div>
              <span className="tray-note [font-size:var(--fs-cap)] font-normal [color:var(--text-faint)]">要换到别家的模型，新开一个会话。</span>
            </>
          ) : (
            <>
              <PermissionTiles choices={choices} value={session.options.permission ?? null} onChange={setPermission} disabled={busy} />
              <SandboxHint
                link={link}
                workspaceId={session.workspaceId}
                active={session.runtime === "dsh" && (session.options.permission ?? choices.defaultPermission) === "workspace-write"}
                onUseFull={() => setPermission(DSH_FULL_ACCESS)}
              />
            </>
          )}
        </div>
      )}
      <div className="status-line [.wb-tab-panel_.chat-bar_&]:contents flex items-center gap-1 min-w-0 [.round-win_.chat-bar_&]:flex-wrap [.round-win_.chat-bar_&]:gap-y-0.5" data-testid="session-options" title={optionsSummary(choices, session.options)}>
        <button
          type="button"
          className="seg-btn [.wb-tab-panel_.chat-bar_&]:h-7 [.wb-tab-panel_.chat-bar_&]:[padding:0_8px] [.wb-tab-panel_.chat-bar_&]:gap-1.25 [.wb-tab-panel_.chat-bar_&]:border-0 [.wb-tab-panel_.chat-bar_&]:[border-radius:8px] [.wb-tab-panel_.chat-bar_&]:[background:none] [.wb-tab-panel_.chat-bar_&]:[color:var(--chat-foreground-faint)] [.wb-tab-panel_.chat-bar_&]:text-[13px] [.wb-tab-panel_.chat-bar_&]:font-medium [.wb-tab-panel_.chat-bar_&:hover:not(:disabled)]:[background:var(--pill-hover-bg)] [.wb-tab-panel_.chat-bar_&:hover:not(:disabled)]:[color:var(--chat-foreground)] [.wb-tab-panel_.chat-bar_&[aria-expanded='true']]:[background:var(--pill-hover-bg)] [.wb-tab-panel_.chat-bar_&[aria-expanded='true']]:[color:var(--chat-foreground)] [transition:color_150ms_cubic-bezier(0.4,0,0.2,1),background-color_150ms_cubic-bezier(0.4,0,0.2,1),border-color_150ms_cubic-bezier(0.4,0,0.2,1),opacity_150ms_cubic-bezier(0.4,0,0.2,1)] inline-flex items-center gap-1.75 h-7 [padding:0_9px_0_5px] [border:1px_solid_transparent] [border-radius:var(--r-btn)] bg-transparent [color:var(--text)] [font-size:var(--fs-sm)] cursor-pointer whitespace-nowrap [&:not(amo-x)]:enabled:hover:[background:var(--panel-raised)] enabled:hover:[border-color:var(--border)] aria-expanded:[background:var(--tint)] aria-expanded:[border-color:var(--primary)] disabled:[color:var(--text-faint)] disabled:cursor-default [&_>_span[aria-hidden]]:[color:var(--text-faint)] [html_&[aria-expanded='true']]:[background:var(--accent)] [html_&[aria-expanded='true']]:[border-color:var(--border)]"
          aria-expanded={tray === "model"}
          disabled={disabled || !choices}
          onClick={() => setTray((t) => (t === "model" ? null : "model"))}
          onContextMenu={(e) => {
            // Right click: the same models, as on the tiles elsewhere.
            e.preventDefault();
            setTray("model");
          }}
          data-testid="switch-model"
        >
          <Mark profile={profile} model={model?.id ?? session.options.model} small />
          <span>{label.main}</span>
        </button>
        {model && model.efforts.length > 0 && (
          <EffortBars efforts={model.efforts} value={session.options.effort ?? null} fallback={model.defaultEffort} onChange={setEffort} disabled={disabled || busy} small />
        )}
        {(session.runtime === "codex" || session.runtime === "claude") && <FastToggle fast={model?.fast} value={session.options.fast} onChange={setFast} disabled={disabled || busy} small when={when} />}
        <button
          type="button"
          className="seg-btn [.wb-tab-panel_.chat-bar_&]:h-7 [.wb-tab-panel_.chat-bar_&]:[padding:0_8px] [.wb-tab-panel_.chat-bar_&]:gap-1.25 [.wb-tab-panel_.chat-bar_&]:border-0 [.wb-tab-panel_.chat-bar_&]:[border-radius:8px] [.wb-tab-panel_.chat-bar_&]:[background:none] [.wb-tab-panel_.chat-bar_&]:[color:var(--chat-foreground-faint)] [.wb-tab-panel_.chat-bar_&]:text-[13px] [.wb-tab-panel_.chat-bar_&]:font-medium [.wb-tab-panel_.chat-bar_&:hover:not(:disabled)]:[background:var(--pill-hover-bg)] [.wb-tab-panel_.chat-bar_&:hover:not(:disabled)]:[color:var(--chat-foreground)] [.wb-tab-panel_.chat-bar_&[aria-expanded='true']]:[background:var(--pill-hover-bg)] [.wb-tab-panel_.chat-bar_&[aria-expanded='true']]:[color:var(--chat-foreground)] [transition:color_150ms_cubic-bezier(0.4,0,0.2,1),background-color_150ms_cubic-bezier(0.4,0,0.2,1),border-color_150ms_cubic-bezier(0.4,0,0.2,1),opacity_150ms_cubic-bezier(0.4,0,0.2,1)] inline-flex items-center gap-1.75 h-7 [padding:0_9px_0_5px] [border:1px_solid_transparent] [border-radius:var(--r-btn)] bg-transparent [color:var(--text)] [font-size:var(--fs-sm)] cursor-pointer whitespace-nowrap [&:not(amo-x)]:enabled:hover:[background:var(--panel-raised)] enabled:hover:[border-color:var(--border)] aria-expanded:[background:var(--tint)] aria-expanded:[border-color:var(--primary)] disabled:[color:var(--text-faint)] disabled:cursor-default [&_>_span[aria-hidden]]:[color:var(--text-faint)] [html_&[aria-expanded='true']]:[background:var(--accent)] [html_&[aria-expanded='true']]:[border-color:var(--border)]"
          aria-expanded={tray === "permission"}
          disabled={disabled || !choices}
          onClick={() => setTray((t) => (t === "permission" ? null : "permission"))}
          data-testid="switch-permission"
        >
          {orca ? <Shield size={13} strokeWidth={1.75} aria-hidden="true" /> : <span aria-hidden="true">⛨</span>}
          <span>{permission?.label ?? "默认权限"}</span>
        </button>
        {(session.runtime !== "remote" || remote) && (
          <button
            type="button"
            className="seg-btn [.wb-tab-panel_.chat-bar_&]:h-7 [.wb-tab-panel_.chat-bar_&]:[padding:0_8px] [.wb-tab-panel_.chat-bar_&]:gap-1.25 [.wb-tab-panel_.chat-bar_&]:border-0 [.wb-tab-panel_.chat-bar_&]:[border-radius:8px] [.wb-tab-panel_.chat-bar_&]:[background:none] [.wb-tab-panel_.chat-bar_&]:[color:var(--chat-foreground-faint)] [.wb-tab-panel_.chat-bar_&]:text-[13px] [.wb-tab-panel_.chat-bar_&]:font-medium [.wb-tab-panel_.chat-bar_&:hover:not(:disabled)]:[background:var(--pill-hover-bg)] [.wb-tab-panel_.chat-bar_&:hover:not(:disabled)]:[color:var(--chat-foreground)] [.wb-tab-panel_.chat-bar_&[aria-expanded='true']]:[background:var(--pill-hover-bg)] [.wb-tab-panel_.chat-bar_&[aria-expanded='true']]:[color:var(--chat-foreground)] [transition:color_150ms_cubic-bezier(0.4,0,0.2,1),background-color_150ms_cubic-bezier(0.4,0,0.2,1),border-color_150ms_cubic-bezier(0.4,0,0.2,1),opacity_150ms_cubic-bezier(0.4,0,0.2,1)] inline-flex items-center gap-1.75 h-7 [padding:0_9px_0_5px] [border:1px_solid_transparent] [border-radius:var(--r-btn)] bg-transparent [color:var(--text)] [font-size:var(--fs-sm)] cursor-pointer whitespace-nowrap [&:not(amo-x)]:enabled:hover:[background:var(--panel-raised)] enabled:hover:[border-color:var(--border)] aria-expanded:[background:var(--tint)] aria-expanded:[border-color:var(--primary)] disabled:[color:var(--text-faint)] disabled:cursor-default [&_>_span[aria-hidden]]:[color:var(--text-faint)] [html_&[aria-expanded='true']]:[background:var(--accent)] [html_&[aria-expanded='true']]:[border-color:var(--border)]"
            aria-expanded={tray === "mcp"}
            disabled={!!remote && !remote.mcp}
            onClick={() => {
              if (tray !== "mcp") mcp.refresh();
              setTray((t) => (t === "mcp" ? null : "mcp"));
            }}
            title={remote ? (remote.mcp ? `这个会话用 ${remote.name} 上的哪些 MCP（Studio 自带的 amo 一直都在）` : remoteMcpOld(remote.name)) : "这个会话用哪些 MCP（Studio 自带的 amo 一直都在）"}
            data-testid="switch-mcp"
          >
            <span>MCP{mcp.state ? ` ${mcpOn}` : ""}</span>
          </button>
        )}
      </div>
      {mine.map((p) => (
        <button
          key={p.id}
          type="button"
          className={`preset-chip [.wb-tab-panel_.chat-bar_&]:[order:3] @max-[560px]/pane:[.wb-tab-panel_.chat-bar_&]:hidden [height:var(--ctl-s)] [padding:0_10px] [border-radius:var(--r-btn)] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text-dim)] [font-size:var(--fs-cap)] cursor-pointer hover:[color:var(--text)] hover:[border-color:var(--border-strong)] [&.active]:[color:var(--primary)] [&.active]:[border-color:var(--primary)] [&.active]:[background:var(--tint)] disabled:[opacity:0.5] disabled:cursor-default${sameOptions(p.options, session.options) ? " active" : ""}`}
          aria-pressed={sameOptions(p.options, session.options)}
          disabled={disabled || busy}
          title={optionsSummary(choices, p.options)}
          onClick={() => void apply(p.options, `已换成预设「${p.name}」`)}
          data-testid="preset-chip"
        >
          {p.name}
        </button>
      ))}
      {note && (
        <span className={note.error ? "form-error" : "applied [.wb-tab-panel_.chat-bar_&]:[order:3] [font-size:var(--fs-cap)] [color:var(--running-text)] whitespace-nowrap"} role={note.error ? "alert" : "status"} data-testid="options-note">
          {note.error ? note.text : `✓ ${note.text}`}
        </span>
      )}
    </div>
  );
}
