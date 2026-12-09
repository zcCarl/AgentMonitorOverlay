import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import type { GitFileDiff, GitReviewComment } from "@amo-studio/protocol";
import { commentWhere } from "@amo-studio/protocol";
import { CodeTokens } from "../lib/CodeTokens.js";
import { FloatBox } from "../review/FloatBox.js";
import { dropDraft, draftText, editDraftKey, setDraftText, useEditing } from "./drafts.js";
import type { DiffRow } from "./logic.js";
import { LazyChunks } from "./LazyChunks.js";
import { CHUNK_ROWS, maxColumns } from "./overview.js";
import { splitRows, tokensOf, type DiffTokens, type LineRow, type SideCell } from "./splitview.js";

// The right side of the review window: one file's rows ("只看改动" or "完整文件"), in one column or side by side
// ("左右对照"), syntax-coloured, a "+" on each line to comment, and the comments under their lines. Stage 14 (S14-A):
// also the viewer's 文件 mode (`plain`: the file as it is now, one line number, the asked lines marked); text being
// written lives in drafts.ts, so it survives the view being drawn another way.

interface DiffViewProps {
  diff: GitFileDiff;
  rows: readonly DiffRow[];
  /** "左右对照": old on the left, new on the right. */
  split: boolean;
  /** Syntax colours by line number (null: plain text). */
  tokens: DiffTokens | null;
  placed: ReadonlyMap<string, GitReviewComment[]>;
  /** Comments of this file that sit on no shown line. */
  elsewhere: readonly GitReviewComment[];
  showSent: boolean;
  /** The row key a new comment is being written for. */
  draftAt: string | null;
  /** Row index n / p moved to, or the line clicked. */
  active: number | null;
  busy: boolean;
  /** A commit's diff (S13-B): no "+" to comment. */
  readOnly?: boolean;
  /** The viewer's 文件 mode (S14-A): every line unchanged, one line number, no +/− column. */
  plain?: boolean;
  /** Lines to mark (the viewer's asked line or range), by new line number. */
  marked?: { from: number; to: number } | null;
  /**
   * 查看包 (2026-10-23): the agent's 重点 in the file view (`plain`) — their lines tinted, each note under its last
   * line. By new line number.
   */
  highlights?: readonly ViewMark[];
  /** Where the text of a new comment on a row (`side:line`) is kept until saved (drafts.ts). */
  draftKey(rowKey: string): string;
  onDraft(key: string | null): void;
  /** A click on a line makes it the active one (VS Code opens there). */
  onActivate(index: number): void;
  onAdd(row: LineRow, note: string): void;
  onEdit(id: string, note: string): void;
  onDelete(id: string): void;
  /** Shows a comment's line in "完整文件". */
  onLocate(comment: GitReviewComment): void;
}

/** A 重点 of a 查看包 file: lines (new numbering) and the agent's note ("" for none). */
export interface ViewMark {
  from: number;
  to: number;
  note: string;
}

const MARK = { add: "+", del: "−", context: " " } as const;

/** " hl" on a line inside a 重点, " hl hl-start" on its first line (the icon); "" otherwise. */
function hlClass(highlights: readonly ViewMark[] | undefined, n: number | null): string {
  if (n === null || !highlights?.length) return "";
  if (!highlights.some((h) => n >= h.from && n <= h.to)) return "";
  return highlights.some((h) => h.from === n) ? " hl hl-start" : " hl";
}

/** The notes of the 重点 that end on each (new) line. */
function useNotesAt(highlights: readonly ViewMark[] | undefined): Map<number, ViewMark[]> {
  return useMemo(() => {
    const by = new Map<number, ViewMark[]>();
    for (const h of highlights ?? []) if (h.note) by.set(h.to, [...(by.get(h.to) ?? []), h]);
    return by;
  }, [highlights]);
}

function HighlightNotes({ notes }: { notes: readonly ViewMark[] | undefined }) {
  return (
    <>
      {notes?.map((h) => (
        <div key={`${h.from}-${h.to}`} className="gr-hl-note [margin:2px_16px_6px_calc(var(--gr-no-w,44px)_+_44px)] [padding:6px_10px] [border-left:3px_solid_var(--gr-hl)] [border-radius:0_var(--r-btn)_var(--r-btn)_0] [background:var(--gr-hl-bg)] [color:var(--text)] [font-family:var(--font-ui)] [font-size:var(--fs-sm)] [line-height:1.55] whitespace-pre-wrap [.gr-split_&]:[margin-left:calc(50%_+_44px)]" data-testid="highlight-note">
          <span className="gr-hl-where mr-2 [color:var(--gr-hl)] [font-size:var(--fs-cap)] font-semibold">{h.from === h.to ? `第 ${h.from} 行` : `第 ${h.from}–${h.to} 行`}</span>
          {h.note}
        </div>
      ))}
    </>
  );
}

/** Clicks on a line's buttons (or inside a comment) do not move the active line. */
const plainClick = (e: MouseEvent) => !(e.target as Element).closest("button, textarea, a");

export function DiffView(props: DiffViewProps) {
  const { diff, rows, split, placed, elsewhere, showSent, busy, onEdit, onDelete, onLocate } = props;
  const visible = (list: readonly GitReviewComment[]) => list.filter((c) => showSent || c.state === "draft");
  const others = visible(elsewhere);

  if (diff.binary) return <div className="gr-notice p-6 [color:var(--text-dim)] [font-size:var(--fs-sm)]">二进制文件，没有文本差异。</div>;
  if (diff.tooLarge) return <div className="gr-notice p-6 [color:var(--text-dim)] [font-size:var(--fs-sm)]">文件太大（超过 2 万行或 4 MB），不在这里显示。</div>;

  return (
    <>
      {others.length > 0 && (
        <div className="gr-elsewhere [padding:10px_0_6px] [border-bottom:1px_solid_var(--border)] [background:var(--panel-raised)]" data-testid="comments-elsewhere">
          <div className="gr-elsewhere-head [padding:0_16px_4px] [font-size:var(--fs-cap)] [color:var(--text-dim)]">不在当前视图里的批注 {others.length}</div>
          {others.map((c) => (
            <CommentCard key={c.id} comment={c} busy={busy} onEdit={onEdit} onDelete={onDelete} where={commentWhere(c)} onLocate={c.side === "new" ? () => onLocate(c) : undefined} />
          ))}
        </div>
      )}
      {!rows.length && <div className="gr-notice p-6 [color:var(--text-dim)] [font-size:var(--fs-sm)]">{diff.lines.length ? "没有文字改动。" : "空文件。"}</div>}
      {split ? <SplitLines {...props} visible={visible} /> : <UnifiedLines {...props} visible={visible} />}
    </>
  );
}

type LinesProps = DiffViewProps & { visible(list: readonly GitReviewComment[]): GitReviewComment[] };

function Hunk({ header, hidden }: { header: string; hidden: number }) {
  return (
    <div className="gr-hunk flex gap-3 [padding:4px_16px_4px_112px] [color:var(--chat-caption)] [background:var(--chat-code-banner)] [border-block:0.5px_solid_var(--chat-hairline)] first:[border-top:none] [.gr-split_&]:pl-16" data-testid="diff-hunk">
      {hidden > 0 && <span className="gr-hidden [color:var(--text-faint)]">⋯ {hidden} 行未改动</span>}
      <span>{header}</span>
    </div>
  );
}

function AddButton({ row, open, onDraft }: { row: LineRow; open: boolean; onDraft(key: string | null): void }) {
  return (
    <button type="button" className="gr-add w-4.5 h-4.5 mt-0.25 p-0 [border:1px_solid_var(--attention-border)] [border-radius:var(--r-s)] [background:var(--attention-bg)] [color:var(--attention)] text-[13px] leading-[14px] cursor-pointer opacity-0 [.gr-line:hover_&]:opacity-100 focus-visible:opacity-100 [.gr-cell:hover_&]:opacity-100" aria-label={`给第 ${row.number} 行加批注`} title="加批注" onClick={() => onDraft(open ? null : row.key)} data-testid="add-comment">
      +
    </button>
  );
}

/** The comments under a line and the draft being written for it. */
function Notes({ row, props }: { row: LineRow; props: LinesProps }) {
  const { placed, visible, draftAt, busy, onEdit, onDelete, onAdd, onDraft, draftKey } = props;
  const key = draftKey(row.key);
  return (
    <>
      {visible(placed.get(row.key) ?? []).map((c) => (
        <CommentCard key={c.id} comment={c} busy={busy} onEdit={onEdit} onDelete={onDelete} />
      ))}
      {draftAt === row.key && (
        <FloatDraft title={`批注第 ${row.number} 行`}>
          <CommentDraft
            busy={busy}
            store={key}
            anchor={row.key}
            onSave={(note) => onAdd(row, note)}
            onCancel={() => {
              dropDraft(key);
              onDraft(null);
            }}
          />
        </FloatDraft>
      )}
    </>
  );
}

/** Line rows are 20px; a hunk header about 29px. A chunk's first guess at its height, before it has been drawn. */
const ROW_PX = 20;
const HUNK_PX = 29;

/**
 * Rows whose chunks stay drawn: the active one, the one a comment is being written for, those with comments shown
 * (few, and what one looks for in a diff), the viewer's marked lines.
 */
function keepRows({ rows, active, draftAt, marked, plain, placed, visible, highlights }: LinesProps): number[] {
  const out: number[] = [];
  if (active !== null) out.push(active);
  rows.forEach((r, i) => {
    if (r.kind === "line" && (r.key === draftAt || visible(placed.get(r.key) ?? []).length > 0)) out.push(i);
  });
  // The viewer's 文件 mode has one row a line, in order.
  if (plain && marked) out.push(marked.from - 1, marked.to - 1);
  if (plain) for (const h of highlights ?? []) out.push(h.from - 1, h.to - 1);
  return out;
}

/** Columns before the text in the single-column view (numbers, +, mark) and after it, in px. */
const UNIFIED_GUTTER_PX = 44 + 44 + 20 + 18 + 24;

/** The viewer's 文件 mode: the line number column, as wide as the largest number. */
const plainNumberPx = (lines: number) => (String(lines).length + 2) * 8;

function UnifiedLines(props: LinesProps) {
  const { diff, rows, tokens, draftAt, active, onDraft, onActivate, plain, marked, highlights = [] } = props;
  // The longest line sets the width, drawn or not, so the horizontal scroll range does not change while scrolling.
  const columns = useMemo(() => maxColumns(rows), [rows]);
  const numberPx = plainNumberPx(diff.lines.length);
  const gutter = plain ? numberPx + 20 + 24 : UNIFIED_GUTTER_PX;
  const mark = (n: number | null) => {
    if (n === null) return "";
    const hl = hlClass(highlights, n);
    if (!marked || n < marked.from || n > marked.to) return hl;
    return ` marked${n === marked.from ? " first" : ""}${n === marked.to ? " last" : ""}${hl}`;
  };
  const notesAt = useNotesAt(highlights);
  return (
    <div
      className={plain ? "gr-lines [.gr-scroll-wrap_&]:pr-3 [min-width:max-content] [padding:4px_0_40px] [font-family:var(--font-code)] text-[12.5px] leading-[20px] [.vw-review_&]:text-[13px] [.vp-proposal-scroll_&]:text-[13px] gr-plain" : "gr-lines [.gr-scroll-wrap_&]:pr-3 [min-width:max-content] [padding:4px_0_40px] [font-family:var(--font-code)] text-[12.5px] leading-[20px] [.vw-review_&]:text-[13px] [.vp-proposal-scroll_&]:text-[13px]"}
      data-testid="diff-lines"
      style={{ minWidth: `calc(${gutter}px + ${columns}ch)`, ...(plain ? ({ "--gr-no-w": `${numberPx}px` } as CSSProperties) : {}) }}
    >
      <LazyChunks
        items={rows}
        size={CHUNK_ROWS}
        chunkClass="gr-chunk"
        file={diff.path}
        guess={(r) => (r.kind === "hunk" ? HUNK_PX : ROW_PX)}
        keep={keepRows(props)}
        itemOfRow={(row) => (row >= 0 && row < rows.length ? row : null)}
        render={(r, i) =>
          r.kind === "hunk" ? (
            <Hunk key={r.key} header={r.header} hidden={r.hidden} />
          ) : (
            <Fragment key={r.key}>
              <div
                className={`gr-line grid [grid-template-columns:44px_44px_20px_18px_1fr] items-start hover:[background:var(--tint)] [&.add]:[background:var(--chat-diff-add-bg)] [&.del]:[background:var(--chat-diff-del-bg)] [&.active]:[box-shadow:inset_3px_0_0_var(--attention)] [.gr-plain_&]:[grid-template-columns:var(--gr-no-w,52px)_20px_1fr] [.gr-plain_&.context]:[background:none] [.gr-plain_&:hover]:[background:var(--tint)] [&.marked]:[background:var(--attention-bg)] [&:not(amo-x)]:[.gr-plain_&.marked]:[background:var(--attention-bg)] [&.hl]:[box-shadow:inset_3px_0_0_var(--gr-hl),inset_0_0_0_1px_color-mix(in_srgb,var(--gr-hl)_45%,transparent)] [&:not(amo-x):not(amo-x)]:[&.hl.context]:[background-image:linear-gradient(var(--gr-hl-bg),var(--gr-hl-bg))] [&.hl.context]:[box-shadow:inset_3px_0_0_var(--gr-hl)] [&.hl-start]:relative [&.hl-start::before]:[content:''] [&.hl-start::before]:absolute [&.hl-start::before]:left-1.25 [&.hl-start::before]:[top:50%] [&.hl-start::before]:w-2.75 [&.hl-start::before]:h-2.75 [&.hl-start::before]:-mt-1.5 [&.hl-start::before]:[background:var(--gr-hl)] [&.hl-start::before]:pointer-events-none [&.hl-start::before]:[-webkit-mask:var(--gr-pen-mask)] [&.hl-start::before]:[mask:var(--gr-pen-mask)] ${r.line.kind}${active === i ? " active" : ""}${mark(r.line.newLine)}`}
                data-row={i}
                data-line={r.key}
                data-testid="diff-line"
                onClick={(e) => plainClick(e) && onActivate(i)}
              >
                {!plain && <span className="gr-no pr-2 text-right [color:var(--chat-caption)] select-none [.gr-plain_&]:[color:var(--text-faint)] [.gr-line.marked_&]:[color:var(--attention)] [.gr-line.marked_&]:[box-shadow:inset_2px_0_var(--attention)] [&:not(amo-x)]:[.gr-line.hl_&]:[color:var(--gr-hl)] [&:not(amo-x)]:[.gr-cell.hl_&]:[color:var(--gr-hl)]">{r.line.oldLine ?? ""}</span>}
                <span className="gr-no pr-2 text-right [color:var(--chat-caption)] select-none [.gr-plain_&]:[color:var(--text-faint)] [.gr-line.marked_&]:[color:var(--attention)] [.gr-line.marked_&]:[box-shadow:inset_2px_0_var(--attention)] [&:not(amo-x)]:[.gr-line.hl_&]:[color:var(--gr-hl)] [&:not(amo-x)]:[.gr-cell.hl_&]:[color:var(--gr-hl)]">{r.line.newLine ?? ""}</span>
                {props.readOnly ? <span /> : <AddButton row={r} open={draftAt === r.key} onDraft={onDraft} />}
                {!plain && (
                  <span className="gr-mark text-center select-none [color:var(--chat-caption)] [.gr-line.add_&]:[color:var(--chat-diff-add-mark)] [.gr-line.del_&]:[color:var(--chat-diff-del-mark)] [&:not(amo-x)]:[.gr-cell.add_&]:[color:var(--chat-diff-add-mark)] [&:not(amo-x)]:[.gr-cell.del_&]:[color:var(--chat-diff-del-mark)]" aria-hidden="true">
                    {MARK[r.line.kind]}
                  </span>
                )}
                <span className="gr-text whitespace-pre pr-6 [color:var(--chat-label)] [.gr-cell_&]:whitespace-pre-wrap [.gr-cell_&]:wrap-anywhere [.gr-cell_&]:pr-3">
                  <CodeTokens tokens={tokensOf(tokens, r.line)} text={r.line.text} />
                </span>
              </div>
              {r.line.newLine !== null && <HighlightNotes notes={notesAt.get(r.line.newLine)} />}
              <Notes row={r} props={props} />
            </Fragment>
          )
        }
      />
    </div>
  );
}

/** "左右对照": one scroll container, two columns per row, so both sides scroll together and stay aligned. */
function SplitLines(props: LinesProps) {
  const { diff, rows, active, placed, visible, draftAt } = props;
  const pairs = useMemo(() => splitRows(rows), [rows]);
  // Which pair shows each row (by its index among the unified rows).
  const pairOf = useMemo(() => {
    const map = new Map<number, number>();
    pairs.forEach((p, i) => {
      if (p.kind === "hunk") return;
      if (p.left) map.set(p.left.index, i);
      if (p.right) map.set(p.right.index, i);
    });
    return map;
  }, [pairs]);
  // Deleted lines take their comments on the left; unchanged and added lines on the right.
  const owns = (cell: SideCell | null, side: "old" | "new"): cell is SideCell => !!cell && (side === "old" ? cell.row.line.kind === "del" : cell.row.line.kind !== "del");
  const hasNotes = (cell: SideCell | null, side: "old" | "new") => owns(cell, side) && (draftAt === cell.row.key || visible(placed.get(cell.row.key) ?? []).length > 0);
  const notesAt = useNotesAt(props.highlights);
  return (
    <div className="gr-lines [.gr-scroll-wrap_&]:pr-3 [min-width:max-content] [padding:4px_0_40px] [font-family:var(--font-code)] text-[12.5px] leading-[20px] [.vw-review_&]:text-[13px] [.vp-proposal-scroll_&]:text-[13px] gr-split min-w-0" data-testid="diff-split">
      <LazyChunks
        items={pairs}
        size={CHUNK_ROWS}
        chunkClass="gr-chunk"
        file={`${diff.path}|split`}
        guess={(p) => (p.kind === "hunk" ? HUNK_PX : ROW_PX)}
        keep={keepRows(props).flatMap((r) => pairOf.get(r) ?? [])}
        itemOfRow={(row) => pairOf.get(row) ?? null}
        render={(p) =>
          p.kind === "hunk" ? (
            <Hunk key={p.key} header={p.header} hidden={p.hidden} />
          ) : (
            <Fragment key={p.key}>
              <div className={`gr-pair grid [grid-template-columns:minmax(0,1fr)_minmax(0,1fr)]${active !== null && (p.left?.index === active || p.right?.index === active) ? " active" : ""}`} data-testid="diff-pair">
                <Cell cell={p.left} side="old" commentable={!props.readOnly && owns(p.left, "old")} props={props} />
                <Cell cell={p.right} side="new" commentable={!props.readOnly && owns(p.right, "new")} props={props} />
              </div>
              {p.right?.row.line.newLine != null && <HighlightNotes notes={notesAt.get(p.right.row.line.newLine)} />}
              {(hasNotes(p.left, "old") || hasNotes(p.right, "new")) && (
                <div className="gr-pair-notes grid [grid-template-columns:minmax(0,1fr)_minmax(0,1fr)] [&_>_div]:min-w-0">
                  <div>{owns(p.left, "old") && <Notes row={p.left.row} props={props} />}</div>
                  <div>{owns(p.right, "new") && <Notes row={p.right.row} props={props} />}</div>
                </div>
              )}
            </Fragment>
          )
        }
      />
    </div>
  );
}

function Cell({ cell, side, commentable, props }: { cell: SideCell | null; side: "old" | "new"; commentable: boolean; props: LinesProps }) {
  if (!cell) return <div className={`gr-cell [&.hl]:[box-shadow:inset_3px_0_0_var(--gr-hl),inset_0_0_0_1px_color-mix(in_srgb,var(--gr-hl)_45%,transparent)] [&.hl.context]:[background-image:linear-gradient(var(--gr-hl-bg),var(--gr-hl-bg))] [&.hl.context]:[box-shadow:inset_3px_0_0_var(--gr-hl)] [&.hl-start]:relative [&.hl-start::before]:[content:''] [&.hl-start::before]:absolute [&.hl-start::before]:left-1.25 [&.hl-start::before]:[top:50%] [&.hl-start::before]:w-2.75 [&.hl-start::before]:h-2.75 [&.hl-start::before]:-mt-1.5 [&:not(amo-x)]:[&.hl-start::before]:[background:var(--gr-hl)] [&.hl-start::before]:pointer-events-none [&.hl-start::before]:[-webkit-mask:var(--gr-pen-mask)] [&.hl-start::before]:[mask:var(--gr-pen-mask)] [.gr-pair.active_>_&:first-child]:[box-shadow:inset_3px_0_0_var(--attention)] min-w-0 grid [grid-template-columns:44px_20px_18px_minmax(0,1fr)] items-start [&.old]:[border-right:0.5px_solid_var(--chat-hairline)] hover:[background:var(--tint)] [&.add]:[background:var(--chat-diff-add-bg)] [&.del]:[background:var(--chat-diff-del-bg)] [&:not(amo-x)]:[&.blank]:[background:repeating-linear-gradient(135deg,transparent_0_6px,var(--chat-hairline)_6px_7px),var(--chat-code-banner)] blank ${side}`} aria-hidden="true" />;
  const { row, index } = cell;
  const kind = row.line.kind === "context" ? "context" : row.line.kind;
  return (
    <div
      className={`gr-cell [&.hl]:[box-shadow:inset_3px_0_0_var(--gr-hl),inset_0_0_0_1px_color-mix(in_srgb,var(--gr-hl)_45%,transparent)] [&.hl.context]:[background-image:linear-gradient(var(--gr-hl-bg),var(--gr-hl-bg))] [&.hl.context]:[box-shadow:inset_3px_0_0_var(--gr-hl)] [&.hl-start]:relative [&.hl-start::before]:[content:''] [&.hl-start::before]:absolute [&.hl-start::before]:left-1.25 [&.hl-start::before]:[top:50%] [&.hl-start::before]:w-2.75 [&.hl-start::before]:h-2.75 [&.hl-start::before]:-mt-1.5 [&:not(amo-x)]:[&.hl-start::before]:[background:var(--gr-hl)] [&.hl-start::before]:pointer-events-none [&.hl-start::before]:[-webkit-mask:var(--gr-pen-mask)] [&.hl-start::before]:[mask:var(--gr-pen-mask)] [.gr-pair.active_>_&:first-child]:[box-shadow:inset_3px_0_0_var(--attention)] min-w-0 grid [grid-template-columns:44px_20px_18px_minmax(0,1fr)] items-start [&.old]:[border-right:0.5px_solid_var(--chat-hairline)] hover:[background:var(--tint)] [&.add]:[background:var(--chat-diff-add-bg)] [&.del]:[background:var(--chat-diff-del-bg)] [&:not(amo-x)]:[&.blank]:[background:repeating-linear-gradient(135deg,transparent_0_6px,var(--chat-hairline)_6px_7px),var(--chat-code-banner)] ${side} ${kind}${side === "new" ? hlClass(props.highlights, row.line.newLine) : ""}`}
      data-row={index}
      {...(commentable ? { "data-line": row.key } : {})}
      data-testid={`diff-cell-${side}`}
      onClick={(e) => plainClick(e) && props.onActivate(index)}
    >
      <span className="gr-no pr-2 text-right [color:var(--chat-caption)] select-none [.gr-plain_&]:[color:var(--text-faint)] [.gr-line.marked_&]:[color:var(--attention)] [.gr-line.marked_&]:[box-shadow:inset_2px_0_var(--attention)] [&:not(amo-x)]:[.gr-line.hl_&]:[color:var(--gr-hl)] [&:not(amo-x)]:[.gr-cell.hl_&]:[color:var(--gr-hl)]">{(side === "old" ? row.line.oldLine : row.line.newLine) ?? ""}</span>
      {commentable ? <AddButton row={row} open={props.draftAt === row.key} onDraft={props.onDraft} /> : <span />}
      <span className="gr-mark text-center select-none [color:var(--chat-caption)] [.gr-line.add_&]:[color:var(--chat-diff-add-mark)] [.gr-line.del_&]:[color:var(--chat-diff-del-mark)] [&:not(amo-x)]:[.gr-cell.add_&]:[color:var(--chat-diff-add-mark)] [&:not(amo-x)]:[.gr-cell.del_&]:[color:var(--chat-diff-del-mark)]" aria-hidden="true">
        {MARK[kind]}
      </span>
      <span className="gr-text whitespace-pre pr-6 [color:var(--chat-label)] [.gr-cell_&]:whitespace-pre-wrap [.gr-cell_&]:wrap-anywhere [.gr-cell_&]:pr-3">
        <CodeTokens tokens={tokensOf(props.tokens, row.line, side)} text={row.line.text} />
      </span>
    </div>
  );
}

/**
 * 批注小窗 (2026-10-31, 问题 #2): a comment is written in a box floating just under its line (or its card), over the
 * lines below, not in the rows (the user: 舒服很多). It is moved by its head and sized by its corner (FloatBox); its
 * chunk is drawn over the next ones while it is open (gitreview.css).
 */
function FloatDraft({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="float-anchor relative h-0 [&_>_.float-note]:top-0.5 [&_>_.float-note]:left-27 [.gr-plain_&_>_.float-note]:[left:calc(var(--gr-no-w,52px)_+_24px)] [.gr-split_&_>_.float-note]:left-16 [.gr-comment_>_&]:-mt-1.5 [.gr-comment_>_&_>_.float-note]:top-2.5 [&:not(amo-x)]:[.gr-comment_>_&_>_.float-note]:-left-3.25">
      <FloatBox className="gr-float" width={400} title={title} label={title} testId="comment-float">
        {children}
      </FloatBox>
    </div>
  );
}

export function CommentDraft({
  busy,
  onSave,
  onCancel,
  store,
  anchor,
  initial = "",
  label = "批注内容",
  placeholder = "对这一行的意见或问题（Ctrl+Enter 保存）",
}: {
  busy: boolean;
  onSave(note: string): void;
  onCancel(): void;
  /** Where the text is kept until saved (drafts.ts). */
  store: string;
  /** The row it belongs to (`side:line`): a switch of view keeps this line in place. */
  anchor: string;
  initial?: string;
  label?: string;
  placeholder?: string;
}) {
  const [note, setNoteState] = useState(() => draftText(store) ?? initial);
  const setNote = (text: string) => {
    setNoteState(text);
    setDraftText(store, text);
  };
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus(), []);
  const save = () => note.trim() && onSave(note.trim());
  return (
    <form
      className="gr-draft [.wb-tab-panel_&]:[border-color:color-mix(in_srgb,var(--wb-focus)_35%,var(--wb-line))] [.gr-plain_&]:[margin-left:calc(var(--gr-no-w,52px)_+_24px)] [margin:4px_24px_6px_108px] max-w-160 [padding:8px_12px] [border-radius:var(--r-l)] [border:1px_solid_var(--selection)] [background:var(--tint)] [font-family:var(--font-ui)] [font-size:var(--fs-sm)] [line-height:var(--lh)] [color:var(--text)] flex flex-col gap-1.5 [&_textarea]:[padding:6px_8px] [&_textarea]:[border-radius:var(--r-m)] [&_textarea]:[border:1px_solid_var(--border-strong)] [&_textarea]:[background:var(--panel)] [&_textarea]:[color:var(--text)] [&_textarea]:[font-size:var(--fs-sm)] [&_textarea]:[resize:vertical] [&:not(amo-x)]:[.gr-pair-notes_&]:[margin:4px_16px_6px_64px] [&:not(amo-x):not(amo-x)]:[.float-note_>_&]:m-0 [.float-note_>_&]:p-0 [.float-note_>_&]:[max-width:none] [.float-note_>_&]:border-0 [.float-note_>_&]:[border-radius:0] [.float-note_>_&]:[background:none] [.float-note_>_&_textarea]:[background:var(--bg)] [.float-note_>_&_textarea]:resize-none"
      data-testid="comment-draft"
      data-anchor={anchor}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <textarea
        ref={input}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            save();
          } else if (e.key === "Escape") onCancel();
        }}
        rows={3}
        placeholder={placeholder}
        aria-label={label}
      />
      <div className="add-ws-actions flex gap-1.5">
        <button type="submit" className="btn-primary small" disabled={busy || !note.trim()}>
          保存
        </button>
        <button type="button" className="btn-ghost small" onClick={onCancel}>
          取消
        </button>
      </div>
    </form>
  );
}

function CommentCard({ comment, busy, onEdit, onDelete, where, onLocate }: { comment: GitReviewComment; busy: boolean; onEdit(id: string, note: string): void; onDelete(id: string): void; where?: string; onLocate?: () => void }) {
  // Being edited is kept with the text (drafts.ts): the box opens again wherever the comment is drawn next.
  const editing = useEditing(comment.id);
  const editKey = editDraftKey(comment.id);
  const sent = comment.state === "sent";
  return (
    <div className={sent ? "gr-comment [.wb-tab-panel_&]:[border-color:color-mix(in_srgb,var(--wb-focus)_35%,var(--wb-line))] [.gr-plain_&]:[margin-left:calc(var(--gr-no-w,52px)_+_24px)] [margin:4px_24px_6px_108px] max-w-160 [padding:8px_12px] [border-radius:var(--r-l)] [border:1px_solid_var(--selection)] [background:var(--tint)] [font-family:var(--font-ui)] [font-size:var(--fs-sm)] [line-height:var(--lh)] [color:var(--text)] flex flex-col gap-1.5 [&.sent]:[opacity:0.7] [&.sent]:[background:var(--panel-raised)] [&:not(amo-x)]:[&.sent]:[border-color:var(--border)] [&:not(amo-x)]:[.gr-elsewhere_&]:ml-4 [&:not(amo-x)]:[.gr-pair-notes_&]:[margin:4px_16px_6px_64px] sent" : "gr-comment [.wb-tab-panel_&]:[border-color:color-mix(in_srgb,var(--wb-focus)_35%,var(--wb-line))] [.gr-plain_&]:[margin-left:calc(var(--gr-no-w,52px)_+_24px)] [margin:4px_24px_6px_108px] max-w-160 [padding:8px_12px] [border-radius:var(--r-l)] [border:1px_solid_var(--selection)] [background:var(--tint)] [font-family:var(--font-ui)] [font-size:var(--fs-sm)] [line-height:var(--lh)] [color:var(--text)] flex flex-col gap-1.5 [&.sent]:[opacity:0.7] [&.sent]:[background:var(--panel-raised)] [&:not(amo-x)]:[&.sent]:[border-color:var(--border)] [&:not(amo-x)]:[.gr-elsewhere_&]:ml-4 [&:not(amo-x)]:[.gr-pair-notes_&]:[margin:4px_16px_6px_64px]"} data-testid="review-comment">
      {where && (
        <div className="gr-comment-where flex flex-col gap-0.5 [font-size:var(--fs-cap)] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:whitespace-pre [&_code]:overflow-hidden [&_code]:text-ellipsis [&_code]:[color:var(--text)]">
          <span>{where}</span>
          <code>{comment.lineText.trim() || "（空行）"}</code>
        </div>
      )}
      <span className="gr-comment-note whitespace-pre-wrap">{comment.note}</span>
      {editing && (
        <FloatDraft title="修改这条批注">
          <CommentDraft busy={busy} store={editKey} anchor={`${comment.side}:${comment.line}`} initial={comment.note} label="修改批注" onSave={(note) => onEdit(comment.id, note)} onCancel={() => dropDraft(editKey)} />
        </FloatDraft>
      )}
      {!editing && (
        <div className="anno-actions flex gap-1 justify-end [.anno-card.sent_&]:mt-0.5 items-center">
          {sent && <span className="gr-comment-sent mr-auto [font-size:var(--fs-cap)] [color:var(--text-faint)]">已发送</span>}
          {onLocate && (
            <button type="button" className="link-btn" onClick={onLocate}>
              定位
            </button>
          )}
          {!sent && (
            <button type="button" className="link-btn" onClick={() => setDraftText(editKey, comment.note)}>
              编辑
            </button>
          )}
          <button type="button" className="link-btn" disabled={busy} onClick={() => onDelete(comment.id)}>
            删除
          </button>
        </div>
      )}
    </div>
  );
}
