import { useEffect, useRef, type MouseEvent } from "react";
import { antigravityProfileId, parseRemoteProfileId, type ModelOption, type ModelProfile, type PermissionOption, type ProfileChoices } from "@amo-studio/protocol";
import { effortLabel, modelName } from "../lib/choices.js";
import { MENU_CLASS } from "../lib/menu.js";
import { cn } from "../orca/lib/class-names.js";

// One-click choosers for 型号 / 思考强度 / 权限 (design/ui-directions/new-task.html), shared by the new-task page, the
// quick bar and the session composer. No dropdowns: everything that can be picked is on screen.

/** The account behind a profile, as a two-letter mark with its own tone. */
export function profileMark(p: ModelProfile | undefined): { text: string; tone: string } {
  const remote = p?.runtime === "remote" ? parseRemoteProfileId(p.id) : null;
  if (p?.runtime === "antigravity" || remote?.profileId.startsWith(antigravityProfileId(""))) return { text: "AG", tone: "agy" };
  const key = `${p?.id ?? ""} ${p?.provider ?? ""} ${p?.label ?? ""}`.toLowerCase();
  if (key.includes("mock")) return { text: "M", tone: "mock" };
  if (key.includes("deepseek")) return { text: "DS", tone: "ds" };
  if (key.includes("glm")) return { text: "Z", tone: "glm" };
  if (p?.runtime === "claude") return { text: "C", tone: "cl" };
  return { text: "G", tone: "gpt" };
}

export function Mark({ profile, small = false }: { profile: ModelProfile | undefined; small?: boolean }) {
  const m = profileMark(profile);
  return (
    <span className={`mark mark-${m.tone}${small ? " small" : ""}`} aria-hidden="true">
      {m.text}
    </span>
  );
}

/** What a tile says: the model's name when one is picked (its account below), else the profile's own name. */
export function pickLabel(profile: ModelProfile | undefined, model: string | null, models?: readonly ModelOption[]): { main: string; sub: string | null } {
  if (!profile) return { main: "未知模型", sub: null };
  if (!model) {
    // The profile's default, by name when its list is known ("Opus" over "Claude"), so two tiles of one account differ.
    const name = modelName(models?.find((m) => m.isDefault));
    return name ? { main: name, sub: profile.label } : { main: profile.label, sub: null };
  }
  return { main: modelName(models?.find((m) => m.id === model)) ?? model, sub: profile.label };
}

export function ModelTile({
  profile,
  label,
  pressed,
  disabled,
  small = false,
  shortcut,
  onClick,
  onContextMenu,
}: {
  profile: ModelProfile | undefined;
  label: { main: string; sub: string | null };
  pressed: boolean;
  disabled?: boolean;
  small?: boolean;
  /** Shown as a hint, e.g. "Alt 1". */
  shortcut?: string;
  onClick(): void;
  /** Right click: the account's models in a small menu. */
  onContextMenu?(e: MouseEvent<HTMLButtonElement>): void;
}) {
  return (
    <button
      type="button"
      className={small ? "mtile inline-flex items-center gap-1.75 [height:var(--ctl)] [padding:0_10px_0_4px] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] [color:var(--text)] [font-size:var(--fs-sm)] whitespace-nowrap cursor-pointer enabled:hover:[border-color:var(--text-faint)] aria-pressed:[border-color:var(--primary)] aria-pressed:[box-shadow:inset_0_0_0_1px_var(--primary)] disabled:[opacity:0.45] disabled:cursor-default [&.small]:h-6 [&.small]:[padding:0_8px_0_3px] [&.small]:gap-1.5 [&.small]:[font-size:var(--fs-cap)] [html_&[aria-pressed='true']]:[border-color:color-mix(in_srgb,var(--foreground)_35%,var(--background))] [html_&[aria-pressed='true']]:[box-shadow:none] [html_&[aria-pressed='true']]:[background:var(--accent)] small" : "mtile inline-flex items-center gap-1.75 [height:var(--ctl)] [padding:0_10px_0_4px] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] [color:var(--text)] [font-size:var(--fs-sm)] whitespace-nowrap cursor-pointer enabled:hover:[border-color:var(--text-faint)] aria-pressed:[border-color:var(--primary)] aria-pressed:[box-shadow:inset_0_0_0_1px_var(--primary)] disabled:[opacity:0.45] disabled:cursor-default [&.small]:h-6 [&.small]:[padding:0_8px_0_3px] [&.small]:gap-1.5 [&.small]:[font-size:var(--fs-cap)] [html_&[aria-pressed='true']]:[border-color:color-mix(in_srgb,var(--foreground)_35%,var(--background))] [html_&[aria-pressed='true']]:[box-shadow:none] [html_&[aria-pressed='true']]:[background:var(--accent)]"}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      {...(onContextMenu ? { onContextMenu } : {})}
      title={[label.sub ? `${label.sub} · ${label.main}` : label.main, shortcut, onContextMenu ? "右键选具体型号" : ""].filter(Boolean).join(" · ")}
      data-testid="model-tile"
    >
      <Mark profile={profile} small={small} />
      <span className="mtile-main">{label.main}</span>
      {label.sub && !small && <span className="mtile-sub [color:var(--text-faint)] text-[11px]">{label.sub}</span>}
    </button>
  );
}

/**
 * Reasoning effort as bars, one per level the model takes; click a bar to set it. `value` null: the model's default
 * (shown, but not chosen).
 */
export function EffortBars({
  efforts,
  value,
  fallback,
  onChange,
  disabled,
  small = false,
  showCaption = true,
}: {
  efforts: readonly string[];
  value: string | null;
  fallback?: string | undefined;
  onChange(effort: string): void;
  disabled?: boolean;
  small?: boolean;
  showCaption?: boolean;
}) {
  const current = value ?? fallback ?? null;
  const index = current ? efforts.indexOf(current) : -1;
  const n = efforts.length;
  // The wheel over the bars steps the effort (up: more). A native listener, so the page does not scroll meanwhile.
  const box = useRef<HTMLSpanElement>(null);
  const latest = useRef({ efforts, index, onChange, disabled });
  latest.current = { efforts, index, onChange, disabled };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const { efforts: list, index: i, onChange: change, disabled: off } = latest.current;
      if (off || !list.length || e.deltaY === 0) return;
      e.preventDefault();
      const next = Math.min(list.length - 1, Math.max(0, (i < 0 ? 0 : i) + (e.deltaY < 0 ? 1 : -1)));
      if (next !== i) change(list[next]!);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [n > 0]);
  if (!efforts.length) return null;
  return (
    <span ref={box} className={small ? "effort [.wb-tab-panel_.chat-bar_&]:[order:7] @max-[560px]/pane:[.wb-tab-panel_.chat-bar_&]:hidden inline-flex items-center gap-2 [height:var(--ctl)] [padding:0_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] [font-size:var(--fs-sm)] [&.small]:h-6 [&.small]:gap-1.5 [&.small]:[padding:0_7px] [&.small]:[font-size:var(--fs-cap)] [.status-line_&]:[border-color:transparent] [.status-line_&]:bg-transparent [.status-line_&:hover]:[border-color:var(--border)] small" : "effort [.wb-tab-panel_.chat-bar_&]:[order:7] @max-[560px]/pane:[.wb-tab-panel_.chat-bar_&]:hidden inline-flex items-center gap-2 [height:var(--ctl)] [padding:0_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] [font-size:var(--fs-sm)] [&.small]:h-6 [&.small]:gap-1.5 [&.small]:[padding:0_7px] [&.small]:[font-size:var(--fs-cap)] [.status-line_&]:[border-color:transparent] [.status-line_&]:bg-transparent [.status-line_&:hover]:[border-color:var(--border)]"} role="group" aria-label="思考强度" title="点竖条或滚动鼠标滚轮调整" data-testid="effort">
      {showCaption && !small && <span className="effort-cap [color:var(--text-faint)] [font-size:var(--fs-cap)]">思考</span>}
      <span className="effort-bars inline-flex items-end gap-0.75 h-4 [.effort.small_&]:h-3.25 [.effort.small_&]:gap-0.5 [&_button]:w-1.75 [&_button]:p-0 [&_button]:border-0 [&_button]:[border-radius:1px] [&_button]:[background:var(--chip)] [&_button]:cursor-pointer [.effort.small_&_button]:w-1.25 [&_button.on]:[background:var(--primary)] [&_button:hover:not(:disabled)]:[outline:1px_solid_var(--text-faint)] [&_button:hover:not(:disabled)]:[outline-offset:1px] [&_button:disabled]:cursor-default">
        {efforts.map((e, i) => (
          <button
            key={e}
            type="button"
            className={i <= index ? "on" : undefined}
            style={{ height: `${30 + Math.round((70 * (i + 1)) / n)}%` }}
            aria-label={effortLabel(e)}
            aria-pressed={i === index}
            disabled={disabled}
            title={effortLabel(e)}
            onClick={() => onChange(e)}
          />
        ))}
      </span>
      <span className="effort-label [min-width:2em] font-semibold [color:var(--primary)]" data-testid="effort-label">
        {current ? effortLabel(current) : "默认"}
      </span>
    </span>
  );
}

/**
 * 「Fast」 (stage 13): the model's fast speed tier, on or off. Only for models that have one (GPT through the Codex
 * login); Codex's own note on it ("2x speed, increased usage") is the tooltip. Off when never chosen.
 */
export function FastToggle({
  fast,
  value,
  onChange,
  disabled,
  small = false,
  when,
}: {
  fast: ModelOption["fast"];
  value: boolean | undefined;
  onChange(on: boolean): void;
  disabled?: boolean;
  small?: boolean;
  /** "下一轮生效" and the like, added to the tooltip. */
  when?: string;
}) {
  if (!fast) return null;
  const on = value === true;
  // Codex's own note ("2x speed, increased usage"), or Claude's (billed as extra usage, 2026-11-05).
  const note = fast.description ?? "更快的响应速度";
  return (
    <button
      type="button"
      className={small ? "fast-toggle [.wb-tab-panel_.chat-bar_&]:[order:7] @max-[560px]/pane:[.wb-tab-panel_.chat-bar_&]:hidden inline-flex items-center gap-1 [height:var(--ctl)] [padding:0_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] [color:var(--text-faint)] [font-size:var(--fs-sm)] cursor-pointer whitespace-nowrap [&.small]:h-6 [&.small]:[padding:0_7px] [&.small]:[font-size:var(--fs-cap)] enabled:hover:[color:var(--text)] enabled:hover:[border-color:var(--text-faint)] aria-pressed:[color:var(--primary)] aria-pressed:[border-color:var(--primary)] aria-pressed:[background:var(--tint)] aria-pressed:font-semibold disabled:cursor-default disabled:[opacity:0.6] [.status-line_&]:[border-color:transparent] [.status-line_&]:bg-transparent [.status-line_&[aria-pressed='true']]:[border-color:var(--primary)] [.status-line_&[aria-pressed='true']]:[background:var(--tint)] [html_&[aria-pressed='true']]:[color:var(--foreground)] [html_&[aria-pressed='true']]:[border-color:color-mix(in_srgb,var(--foreground)_18%,var(--background))] [html_&[aria-pressed='true']]:[background:var(--accent)] [html_&[aria-pressed='true']]:font-medium small" : "fast-toggle [.wb-tab-panel_.chat-bar_&]:[order:7] @max-[560px]/pane:[.wb-tab-panel_.chat-bar_&]:hidden inline-flex items-center gap-1 [height:var(--ctl)] [padding:0_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] [color:var(--text-faint)] [font-size:var(--fs-sm)] cursor-pointer whitespace-nowrap [&.small]:h-6 [&.small]:[padding:0_7px] [&.small]:[font-size:var(--fs-cap)] enabled:hover:[color:var(--text)] enabled:hover:[border-color:var(--text-faint)] aria-pressed:[color:var(--primary)] aria-pressed:[border-color:var(--primary)] aria-pressed:[background:var(--tint)] aria-pressed:font-semibold disabled:cursor-default disabled:[opacity:0.6] [.status-line_&]:[border-color:transparent] [.status-line_&]:bg-transparent [.status-line_&[aria-pressed='true']]:[border-color:var(--primary)] [.status-line_&[aria-pressed='true']]:[background:var(--tint)] [html_&[aria-pressed='true']]:[color:var(--foreground)] [html_&[aria-pressed='true']]:[border-color:color-mix(in_srgb,var(--foreground)_18%,var(--background))] [html_&[aria-pressed='true']]:[background:var(--accent)] [html_&[aria-pressed='true']]:font-medium"}
      aria-pressed={on}
      disabled={disabled}
      title={`Fast ${on ? "已开" : "已关"}：${note}${when ? `。${when}` : ""}`}
      onClick={() => onChange(!on)}
      data-testid="fast-toggle"
    >
      <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
        <path d="M7 1 2.5 7H6l-1 4 4.5-6H6z" fill="currentColor" />
      </svg>
      Fast
    </button>
  );
}

/** The next effort up (wrapping), for Alt+E. */
export function nextEffort(efforts: readonly string[], current: string | null | undefined): string | undefined {
  if (!efforts.length) return undefined;
  const i = current ? efforts.indexOf(current) : -1;
  return efforts[(i + 1) % efforts.length];
}

/** Settings that let commands run without asking: marked, so they are never picked by accident. */
export const RISKY_PERMISSIONS = new Set(["full-auto", "bypassPermissions", "full-access"]);

/** The four most used first, the rest behind "更多" (Codex has six). */
const PERMISSION_ORDER = ["ask", "default", "approval-required", "auto-review", "auto", "acceptEdits", "auto-accept-edits", "workspace-write", "plan", "full-auto", "bypassPermissions", "full-access"];

function orderedPermissions(permissions: readonly PermissionOption[]): PermissionOption[] {
  const rank = (p: PermissionOption) => {
    const i = PERMISSION_ORDER.indexOf(p.id);
    return i === -1 ? PERMISSION_ORDER.length : i;
  };
  return [...permissions].sort((a, b) => rank(a) - rank(b));
}

export function PermissionSegments({
  choices,
  value,
  onChange,
  disabled,
  expanded,
  onExpand,
}: {
  choices: ProfileChoices;
  value: string | null;
  onChange(permission: string): void;
  disabled?: boolean;
  /** Show every setting instead of the first four. */
  expanded?: boolean;
  onExpand?(): void;
}) {
  const all = orderedPermissions(choices.permissions);
  const current = value ?? choices.defaultPermission;
  // The current one always shows, even when it sits behind "更多".
  const shown = expanded ? all : all.filter((p, i) => i < 4 || p.id === current);
  return (
    <span className="perm inline-flex [height:var(--ctl)] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] overflow-hidden [&_button]:[border-width:medium] [&_button]:[border-style:none] [&_button]:[border-color:currentcolor] [&_button]:[border-right-width:1px] [&_button]:[border-right-style:solid] [&_button]:[border-right-color:var(--border)] [&_button]:bg-transparent [&_button]:[padding:0_10px] [&_button]:[font-size:var(--fs-cap)] [&_button]:[color:var(--text-dim)] [&_button]:cursor-pointer [&_button]:whitespace-nowrap [&_button:last-child]:[border-right:none] [&_button:hover:not(:disabled)]:[color:var(--text)] [&_button[aria-pressed='true']]:[background:var(--tint)] [&_button[aria-pressed='true']]:[color:var(--primary)] [&_button[aria-pressed='true']]:font-semibold [&_button.risky[aria-pressed='true']]:[background:var(--error-bg)] [&:not(amo-x)]:[&_button.risky[aria-pressed='true']]:[color:var(--error-text)] [&:not(amo-x)]:[&_button.more]:[color:var(--text-faint)] [&_button:disabled]:[opacity:0.45] [&_button:disabled]:cursor-default [html_&_button[aria-pressed='true']]:[background:var(--accent)] [html_&_button[aria-pressed='true']]:[color:var(--foreground)] [html_&_button[aria-pressed='true']]:font-medium" role="group" aria-label="权限" data-testid="permissions">
      {shown.map((p) => (
        <button
          key={p.id}
          type="button"
          className={RISKY_PERMISSIONS.has(p.id) ? "risky" : undefined}
          aria-pressed={p.id === current}
          disabled={disabled || !!p.unavailable}
          title={p.unavailable ?? p.description}
          onClick={() => onChange(p.id)}
        >
          {p.label}
        </button>
      ))}
      {!expanded && shown.length < all.length && onExpand && (
        <button type="button" className="more [.chip&]:bg-transparent [.chip&]:[color:var(--text-dim)]" onClick={onExpand} title="更多权限设置">
          更多
        </button>
      )}
    </span>
  );
}

/** One line each for the tiles (the full description stays in the tooltip). */
const SHORT: Record<string, string> = {
  ask: "每条命令都先问你",
  "auto-review": "交给审查 agent，拿不准再问你",
  "on-request": "agent 觉得有风险时才问",
  "full-auto": "不再询问，命令直接执行",
  "workspace-write": "沙箱里只能改这个项目",
  "read-only": "沙箱里只读，要改时询问",
  default: "改文件、运行命令前都先问",
  auto: "分类器按风险审批，拿不准再问你",
  acceptEdits: "改文件不问，运行命令仍问",
  plan: "只读代码、给出计划",
  bypassPermissions: "所有操作都不再询问",
};

/** Larger permission tiles with a one-line description, for the session tray. */
export function PermissionTiles({ choices, value, onChange, disabled }: { choices: ProfileChoices; value: string | null; onChange(id: string): void; disabled?: boolean }) {
  const current = value ?? choices.defaultPermission;
  return (
    <div className="tray-row flex gap-1.5 flex-wrap items-stretch" role="group" aria-label="权限">
      {orderedPermissions(choices.permissions).map((p) => (
        <button
          key={p.id}
          type="button"
          className={RISKY_PERMISSIONS.has(p.id) ? "ptile w-42 flex flex-col gap-0.5 [padding:8px_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--panel)] [color:var(--text)] text-left cursor-pointer [&_b]:[font-size:var(--fs-sm)] [&_b]:font-semibold [&_span]:text-[11px] [&_span]:[line-height:1.45] [&_span]:[color:var(--text-faint)] aria-pressed:[border-color:var(--primary)] aria-pressed:[box-shadow:inset_0_0_0_1px_var(--primary)] [&.risky_b]:[color:var(--error-text)] [&.risky[aria-pressed='true']]:[border-color:var(--error)] [&.risky[aria-pressed='true']]:[box-shadow:inset_0_0_0_1px_var(--error)] disabled:[opacity:0.45] disabled:cursor-default [html_&[aria-pressed='true']]:[border-color:color-mix(in_srgb,var(--foreground)_35%,var(--background))] [html_&[aria-pressed='true']]:[box-shadow:none] [html_&[aria-pressed='true']]:[background:var(--accent)] risky" : "ptile w-42 flex flex-col gap-0.5 [padding:8px_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--panel)] [color:var(--text)] text-left cursor-pointer [&_b]:[font-size:var(--fs-sm)] [&_b]:font-semibold [&_span]:text-[11px] [&_span]:[line-height:1.45] [&_span]:[color:var(--text-faint)] aria-pressed:[border-color:var(--primary)] aria-pressed:[box-shadow:inset_0_0_0_1px_var(--primary)] [&.risky_b]:[color:var(--error-text)] [&.risky[aria-pressed='true']]:[border-color:var(--error)] [&.risky[aria-pressed='true']]:[box-shadow:inset_0_0_0_1px_var(--error)] disabled:[opacity:0.45] disabled:cursor-default [html_&[aria-pressed='true']]:[border-color:color-mix(in_srgb,var(--foreground)_35%,var(--background))] [html_&[aria-pressed='true']]:[box-shadow:none] [html_&[aria-pressed='true']]:[background:var(--accent)]"}
          aria-pressed={p.id === current}
          disabled={disabled || !!p.unavailable}
          title={p.unavailable ?? p.description}
          onClick={() => onChange(p.id)}
        >
          <b>{p.label}</b>
          <span>{p.unavailable ?? SHORT[p.id] ?? p.description}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Right-click menu on a model tile: the account's own models, one click each (the tile's account stays). Closes on
 * a pick, Escape or a click elsewhere.
 */
export function ModelMenu({
  x,
  y,
  profile,
  models,
  current,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  profile: ModelProfile | undefined;
  /** null while the list is loading. */
  models: readonly ModelOption[] | null;
  /** The model picked now (null: the account's default; undefined: this account is not the one picked). */
  current: string | null | undefined;
  onPick(model: ModelOption): void;
  onClose(): void;
}) {
  useEffect(() => {
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target as Element | null)?.closest?.(".model-menu")) onClose();
    };
    window.addEventListener("keydown", close);
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);
  // Keep the menu on screen.
  const left = Math.min(x, window.innerWidth - 240);
  const top = Math.min(y, window.innerHeight - 40 - (models?.length ?? 1) * 32);
  return (
    <div className={cn(MENU_CLASS, "model-menu max-w-[280px]")} role="menu" aria-label={`${profile?.label ?? "模型"} 的型号`} style={{ left, top }} data-testid="model-menu">
      <span className="flex items-center gap-1.5 px-2.5 pt-1.5 pb-1 text-xs text-muted-foreground">
        <Mark profile={profile} small />
        {profile?.label ?? "模型"}
      </span>
      {models === null && <span className="menu-note">正在读取…</span>}
      {models?.map((m) => {
        const on = current !== undefined && (current === m.id || (current === null && !!m.isDefault));
        return (
          <button key={m.id} type="button" role="menuitemradio" aria-checked={on} title={m.description} onClick={() => onPick(m)}>
            <span className="w-3 flex-none">{on ? "✓" : ""}</span>
            {m.label}
          </button>
        );
      })}
    </div>
  );
}
