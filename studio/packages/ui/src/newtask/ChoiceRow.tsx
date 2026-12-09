import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { filterChoices, GROUP_HEADINGS, rowChoices, type Choice } from "./choices.js";

/**
 * A row of the new-task page (专题 or 项目, 2026-10-29): 「不选」, at most six chips, then 「更多… N」 opening the search
 * picker. Typing a letter while a chip has the focus opens the picker with it.
 */
export function ChoiceRow({
  label,
  noun,
  noneLabel = "不选",
  noneDisabled,
  choices,
  selected,
  onPick,
  children,
}: {
  /** The row's name ("专题"). */
  label: string;
  /** What is picked, for the picker ("项目"). */
  noun: string;
  noneLabel?: string;
  /** Why 「不选」 cannot be picked (远程创建: the other computer does not allow the common folder); absent: it can. */
  noneDisabled?: string;
  choices: readonly Choice[];
  selected: string | null;
  onPick(id: string | null): void;
  /** After 「更多…」 (+ 添加项目). */
  children?: ReactNode;
}) {
  const [picker, setPicker] = useState<{ query: string } | null>(null);
  const { shown, more } = rowChoices(choices, selected);
  return (
    <div
      className="pick-row flex items-center gap-1.5 flex-wrap"
      role="group"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey && e.target instanceof HTMLButtonElement) {
          e.preventDefault();
          setPicker({ query: e.key });
        }
      }}
    >
      <span className="pick-lab w-11 flex-none [font-size:var(--fs-cap)] [color:var(--text-faint)] [letter-spacing:0.06em]">{label}</span>
      <button type="button" className="chip none" aria-pressed={selected === null && !noneDisabled} disabled={!!noneDisabled} title={noneDisabled} onClick={() => onPick(null)}>
        {noneLabel}
      </button>
      {shown.map((c) => (
        <button key={c.id} type="button" className="chip" aria-pressed={selected === c.id} title={c.hint} onClick={() => onPick(c.id)}>
          {c.name}
          {c.group === "topic" && <span className="chip-tag">{GROUP_HEADINGS.topic}</span>}
        </button>
      ))}
      {more > 0 && (
        <button type="button" className="chip [html_&:hover:not(:disabled)]:[background:var(--accent)] [html_&:hover:not(:disabled)]:[color:var(--accent-foreground)] [html_&[aria-pressed='true']]:[background:var(--worktree-sidebar-accent)] [html_&[aria-pressed='true']]:[color:var(--foreground)] [html_.chips[role='radiogroup']_>_&]:[background:var(--background)] [html_.chips[role='radiogroup']_>_&:hover:not(:disabled)]:[background:var(--muted)] [html_.chips[role='radiogroup']_>_&:hover:not(:disabled)]:[color:var(--foreground)] [html_.chips[role='radiogroup']_>_&:is([aria-checked='true'],[aria-pressed='true'])]:[background:var(--accent)] [html_.chips[role='radiogroup']_>_&:is([aria-checked='true'],[aria-pressed='true'])]:[color:var(--accent-foreground)] [html.dark_.chips[role='radiogroup']_>_&]:[background:color-mix(in_srgb,var(--input)_30%,transparent)] [html.dark_.chips[role='radiogroup']_>_&:is([aria-checked='true'],[aria-pressed='true'])]:[background:var(--accent)] more [.chip&]:bg-transparent [.chip&]:[color:var(--text-dim)]" onClick={() => setPicker({ query: "" })} title={`在全部${noun}里搜索`} data-testid={`more-${noun}`}>
          更多… <span className="chip-count [color:var(--text-faint)] tabular-nums">{more}</span>
        </button>
      )}
      {children}
      {picker && (
        <ChoicePicker
          noun={noun}
          choices={choices}
          selected={selected}
          initialQuery={picker.query}
          onPick={(id) => {
            setPicker(null);
            onPick(id);
          }}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
}

/** A long folder cut at its start: the end tells projects apart, the start is the same for all of them. */
function tail(hint: string, max = 56): string {
  return hint.length > max && /[\\/]/.test(hint) ? `…${hint.slice(-(max - 1))}` : hint;
}

/**
 * 「更多…」 (2026-10-29): like the top bar's search and 找文件 — type to filter, grouped (专题常用 / 置顶 / 最近 / 全部),
 * ↑↓ to move, Enter picks, Esc closes. `noneLabel`: 「不选」 is offered first (the quick bar has no row for it).
 */
export function ChoicePicker({
  noun,
  choices,
  selected,
  initialQuery = "",
  noneLabel,
  onPick,
  onClose,
}: {
  noun: string;
  choices: readonly Choice[];
  selected: string | null;
  initialQuery?: string;
  noneLabel?: string;
  onPick(id: string | null): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const list = useRef<HTMLDivElement>(null);
  const none: Choice | null = noneLabel && !query.trim() ? { id: "", name: noneLabel, hint: "", group: "all" } : null;
  const found = filterChoices(choices, query);
  const rows = none ? [none, ...found] : found;
  const [highlight, setHighlight] = useState(() => Math.max(0, rows.findIndex((c) => c.id === (selected ?? ""))));
  const hl = Math.min(highlight, Math.max(rows.length - 1, 0));
  // Typing starts again from the best match (opening starts on the current one).
  const typed = useRef(query);
  useEffect(() => {
    if (typed.current !== query) setHighlight(0);
    typed.current = query;
  }, [query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${hl}"]`)?.scrollIntoView({ block: "nearest" });
  }, [hl]);
  const pick = (i: number) => {
    const c = rows[i];
    if (c) onPick(c.id || null);
  };

  return createPortal(
    <div className="file-picker-scrim fixed inset-0 z-60 flex items-start justify-center pt-22 [background:rgba(239,237,232,0.66)] [:root[data-theme='dark']_&]:[background:rgba(0,0,0,0.45)]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="file-picker [&.topic-picker]:[width:min(480px,calc(100vw_-_32px))] [width:min(760px,calc(100vw_-_40px))] flex flex-col overflow-hidden [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel)] [box-shadow:0_14px_36px_var(--shadow)] choice-picker [width:min(560px,calc(100vw_-_40px))]" role="dialog" aria-label={`选${noun}`} data-testid="choice-picker">
        <input
          className="file-picker-input [height:var(--ctl-l)] m-2.5 [padding:0_var(--ctl-px)] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--bg-header)] [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-body)] outline-none focus:[border-color:var(--border-strong)]"
          autoFocus
          value={query}
          placeholder={`搜索${noun}…`}
          aria-label={`搜索${noun}`}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (rows.length) setHighlight((hl + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
            } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              pick(hl);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
        />
        <div className="file-picker-list [.choice-picker_&_button]:[padding:6px_8px] [.choice-picker_&_button]:[font-size:var(--fs-sm)] [.commit-picker_&_button]:gap-2.5 [.commit-picker_&_button.current]:[background:color-mix(in_srgb,var(--attention)_12%,transparent)] [.commit-picker_&_button.current]:[box-shadow:inset_3px_0_0_var(--attention)] [.commit-picker_&_button.current.hl]:[background:color-mix(in_srgb,var(--attention)_20%,transparent)] [max-height:min(56vh,480px)] overflow-y-auto [padding:0_6px_6px] [&_button]:w-full [&_button]:flex [&_button]:items-center [&_button]:gap-3 [&_button]:[padding:5px_8px] [&_button]:border-0 [&_button]:[border-radius:var(--r-s)] [&_button]:bg-transparent [&_button]:[color:var(--text)] [&_button]:text-left [&_button]:cursor-pointer [&_button.hl]:[background:var(--selected)]" role="listbox" aria-label={noun} ref={list}>
          {rows.map((c, i) => (
            <Fragment key={c.id || "none"}>
              {c !== none && (i === 0 || rows[i - 1] === none || rows[i - 1]!.group !== c.group) && <div className="choice-picker-h [padding:8px_8px_3px] text-[11px] [color:var(--text-faint)] [letter-spacing:0.06em] [&:not(:first-child)]:mt-1 [&:not(:first-child)]:[border-top:1px_solid_var(--divider)]">{GROUP_HEADINGS[c.group]}</div>}
              <button
                type="button"
                role="option"
                data-index={i}
                aria-selected={i === hl}
                className={[i === hl ? "hl" : "", (c.id || null) === selected ? "current" : ""].filter(Boolean).join(" ") || undefined}
                onMouseMove={() => setHighlight(i)}
                onClick={() => pick(i)}
              >
                <span className="choice-name flex-none">{c.name}</span>
                {(c.id || null) === selected && <span className="choice-current flex-none [color:var(--primary)] text-[11px]">✓ 当前</span>}
                <span className="choice-hint min-w-0 ml-auto overflow-hidden text-ellipsis whitespace-nowrap [color:var(--text-faint)] [font-family:var(--font-code)] text-[11.5px]" title={c.hint}>
                  {tail(c.hint)}
                </span>
              </button>
            </Fragment>
          ))}
          {!rows.length && <div className="file-picker-empty [padding:18px_8px] [color:var(--text-faint)] [font-size:var(--fs-sm)] text-center [&.error]:[color:var(--error-text)]">没有匹配的{noun}</div>}
        </div>
        <div className="file-picker-foot flex gap-3.5 [padding:7px_14px] [border-top:1px_solid_var(--divider)] [color:var(--text-faint)] text-[11.5px] items-center">
          <span>{query.trim() ? `${found.length} 个匹配` : `共 ${choices.length} 个${noun}`}</span>
          <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
          <span>↑↓ 选择 · 回车确定 · Esc 关闭</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
