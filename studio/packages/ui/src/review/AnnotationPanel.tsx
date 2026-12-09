import { useEffect, useState, type ReactNode } from "react";
import type { Annotation } from "@amo-studio/protocol";
import { annotationNumber, type AnnotationRefs } from "./annotationRefs.js";

interface AnnotationPanelProps {
  annotations: readonly Annotation[];
  busy: boolean;
  /** False when the session is archived or handed off: nothing can be sent. */
  canSend: boolean;
  onEdit(id: string, note: string): void;
  onDelete(id: string): void;
  onLocate(annotation: Annotation): void;
  /** Keeps one at the top of the panel, sent or not (2026-10-19). */
  onPin(id: string, pinned: boolean): void;
  /** Which ones the next message refers to (2026-10-15: no separate send; they go with the next message). */
  refs: AnnotationRefs;
  /** Shown above the annotations (the task's mail). */
  header?: ReactNode;
}

/**
 * Right column of the task page: the pinned annotations first (sent or not), then the unsent ones (written in the
 * bubble by the selection), each referred to by the next message unless taken off, and the other sent ones folded
 * away, each of which can be referred to again. Newest first in each (2026-10-26).
 */
export function AnnotationPanel({ annotations, busy, canSend, onEdit, onDelete, onLocate, onPin, refs, header }: AnnotationPanelProps) {
  const [showSent, setShowSent] = useState(false);

  const newest = [...annotations].reverse();
  const unsent = newest.filter((a) => !a.sentAt);
  const pinned = newest.filter((a) => a.pinnedAt);
  const sent = newest.filter((a) => a.sentAt && !a.pinnedAt);

  const card = (a: Annotation) =>
    a.sentAt ? (
      <SentCard key={a.id} annotation={a} n={annotationNumber(a, annotations)} referred={refs.has(a.id)} canRefer={canSend} onRefer={(on) => (on ? refs.add(a.id) : refs.remove(a.id))} onLocate={onLocate} onPin={onPin} />
    ) : (
      <AnnotationCard key={a.id} annotation={a} n={annotationNumber(a, annotations)} referred={refs.has(a.id)} canRefer={canSend} onRefer={(on) => (on ? refs.add(a.id) : refs.remove(a.id))} busy={busy} onEdit={onEdit} onDelete={onDelete} onLocate={onLocate} onPin={onPin} />
    );

  return (
    <aside className="anno-panel @max-[730px]:[.wb-tab-panel_.task-body_>_&]:absolute @max-[730px]:[.wb-tab-panel_.task-body_>_&]:[inset:0_0_0_auto] @max-[730px]:[.wb-tab-panel_.task-body_>_&]:z-2 @max-[730px]:[.wb-tab-panel_.task-body_>_&]:[width:min(335px,94%)] @max-[730px]:[.wb-tab-panel_.task-body_>_&]:min-w-0 @max-[730px]:[.wb-tab-panel_.task-body_>_&]:[background:var(--wb-raised)] @max-[730px]:[.wb-tab-panel_.task-body_>_&]:[box-shadow:-8px_0_20px_var(--wb-shadow)] @max-[730px]:[.wb-tab-panel_.task-body_>_&]:pt-13 [flex:0_0_300px] max-w-80 [border-left:1px_solid_var(--border)] [padding:14px_16px] flex flex-col gap-3.5 overflow-y-auto [background:var(--panel-raised)] [.file-preview_~_&]:hidden" aria-label="批注">
      {header}
      <div className="anno-head flex items-baseline gap-2">
        <span className="anno-title font-semibold [font-size:var(--fs-sm)]">批注</span>
        <span className="anno-count text-[12px] [color:var(--text-dim)]" data-testid="annotation-count">
          {unsent.length}
        </span>
      </div>

      {!annotations.length && <div className="anno-empty text-[12.5px] [color:var(--text-dim)]">选中回复里的文字，点旁边的「批注」即可添加；点高亮的段落可以修改。</div>}

      {pinned.map(card)}

      {unsent.filter((a) => !a.pinnedAt).map(card)}

      {unsent.length > 0 && <div className="anno-hint text-[12px] [color:var(--text-dim)] [padding:2px_2px_6px]">会作为「批注N」带进你的下一条消息，不会单独发出。</div>}

      {sent.length > 0 && (
        <div className="anno-sent flex flex-col gap-1.5">
          <button type="button" className="archived-toggle flex items-center gap-1.5 text-left [padding:4px_8px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] text-[12px] font-semibold cursor-pointer hover:[background:var(--chip)] hover:[color:var(--text)]" aria-expanded={showSent} onClick={() => setShowSent((v) => !v)}>
            {showSent ? "▾" : "▸"} 已发送 {sent.length}
          </button>
          {showSent && sent.map(card)}
        </div>
      )}

    </aside>
  );
}

/** The pin toggle at the start of a card's actions. */
function PinButton({ annotation, n, onPin }: { annotation: Annotation; n: number; onPin(id: string, pinned: boolean): void }) {
  const pinned = !!annotation.pinnedAt;
  return (
    <button
      type="button"
      className="anno-pin w-5.5 h-5.5 grid [place-items:center] p-0 border-0 [border-radius:var(--r-s)] bg-transparent [color:var(--text-dim)] cursor-pointer opacity-0 [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.2] [&_svg]:[stroke-linejoin:round] hover:[background:var(--menu-hover)] hover:[color:var(--text)] [.anno-card:hover_&]:opacity-100 focus-visible:opacity-100 aria-pressed:opacity-100 aria-pressed:[color:var(--attention)] [&[aria-pressed='true']_svg]:[fill:currentColor]"
      aria-pressed={pinned}
      aria-label={pinned ? `取消置顶批注${n}` : `置顶批注${n}`}
      title={pinned ? "取消置顶" : "置顶：排在批注栏最上面，发送后也留着"}
      onClick={() => onPin(annotation.id, !pinned)}
      data-testid="annotation-pin"
    >
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M4 1.5 H8 L7.4 5 L9.5 7 H2.5 L4.6 5 Z M6 7 V11" />
      </svg>
    </button>
  );
}

function SentCard({
  annotation,
  n,
  referred,
  canRefer,
  onRefer,
  onLocate,
  onPin,
}: {
  annotation: Annotation;
  n: number;
  referred: boolean;
  canRefer: boolean;
  onRefer(on: boolean): void;
  onLocate(a: Annotation): void;
  onPin(id: string, pinned: boolean): void;
}) {
  return (
    <div className={annotation.pinnedAt ? "anno-card flex flex-col gap-1.5 [padding:10px_12px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] text-left [color:var(--text)] text-[13px] [&.sent]:cursor-pointer [&.sent]:[opacity:0.75] [&.pinned]:[border-color:var(--attention-border,var(--border-strong))] [&.pinned]:[box-shadow:inset_3px_0_0_var(--attention)] [&.sent.pinned]:opacity-100 sent pinned" : "anno-card flex flex-col gap-1.5 [padding:10px_12px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] text-left [color:var(--text)] text-[13px] [&.sent]:cursor-pointer [&.sent]:[opacity:0.75] [&.pinned]:[border-color:var(--attention-border,var(--border-strong))] [&.pinned]:[box-shadow:inset_3px_0_0_var(--attention)] [&.sent.pinned]:opacity-100 sent"} data-testid="annotation-sent">
      <button type="button" className="anno-quote-btn text-left p-0 border-0 bg-transparent [color:var(--primary-hover)] text-[12px] cursor-pointer [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical] overflow-hidden" onClick={() => onLocate(annotation)} title="定位到原文">
        <span className="anno-num inline-block mr-1 [padding:0_5px] [border-radius:4px] [background:var(--attention-bg)] [color:var(--attention)] text-[11px] font-semibold [font-style:normal]">批注{n}</span>「{annotation.quote}」
      </button>
      <span className="anno-note whitespace-pre-wrap">{annotation.note}</span>
      <div className="anno-actions flex gap-1 justify-end [.anno-card.sent_&]:mt-0.5 items-center">
        <PinButton annotation={annotation} n={n} onPin={onPin} />
        {annotation.pinnedAt && <span className="anno-sent-tag text-[11px] [color:var(--text-faint)]">已发送</span>}
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        {referred ? (
          <button type="button" className="link-btn" onClick={() => onRefer(false)}>
            已加入下一条 · 取消
          </button>
        ) : (
          <button type="button" className="link-btn" disabled={!canRefer} onClick={() => onRefer(true)} data-testid="annotation-refer-again">
            继续引用
          </button>
        )}
      </div>
    </div>
  );
}

function AnnotationCard({
  annotation,
  n,
  referred,
  canRefer,
  onRefer,
  busy,
  onEdit,
  onDelete,
  onLocate,
  onPin,
}: {
  annotation: Annotation;
  n: number;
  referred: boolean;
  canRefer: boolean;
  onRefer(on: boolean): void;
  busy: boolean;
  onEdit(id: string, note: string): void;
  onDelete(id: string): void;
  onLocate(a: Annotation): void;
  onPin(id: string, pinned: boolean): void;
}) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(annotation.note);
  useEffect(() => setNote(annotation.note), [annotation.note]);

  return (
    <div className={annotation.pinnedAt ? "anno-card flex flex-col gap-1.5 [padding:10px_12px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] text-left [color:var(--text)] text-[13px] [&.sent]:cursor-pointer [&.sent]:[opacity:0.75] [&.pinned]:[border-color:var(--attention-border,var(--border-strong))] [&.pinned]:[box-shadow:inset_3px_0_0_var(--attention)] [&.sent.pinned]:opacity-100 pinned" : "anno-card flex flex-col gap-1.5 [padding:10px_12px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] text-left [color:var(--text)] text-[13px] [&.sent]:cursor-pointer [&.sent]:[opacity:0.75] [&.pinned]:[border-color:var(--attention-border,var(--border-strong))] [&.pinned]:[box-shadow:inset_3px_0_0_var(--attention)] [&.sent.pinned]:opacity-100"} data-testid="annotation">
      <button type="button" className="anno-quote-btn text-left p-0 border-0 bg-transparent [color:var(--primary-hover)] text-[12px] cursor-pointer [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical] overflow-hidden" onClick={() => onLocate(annotation)} title="定位到原文">
        <span className="anno-num inline-block mr-1 [padding:0_5px] [border-radius:4px] [background:var(--attention-bg)] [color:var(--attention)] text-[11px] font-semibold [font-style:normal]">批注{n}</span>「{annotation.quote}」
      </button>
      {editing ? (
        <form
          className="anno-edit flex flex-col gap-1.5 [&_textarea]:[padding:6px_8px] [&_textarea]:[border-radius:6px] [&_textarea]:[border:1px_solid_var(--primary)] [&_textarea]:[background:var(--bg)] [&_textarea]:[color:var(--text)] [&_textarea]:text-[13px] [&_textarea]:[resize:vertical]"
          onSubmit={(e) => {
            e.preventDefault();
            if (!note.trim()) return;
            onEdit(annotation.id, note.trim());
            setEditing(false);
          }}
        >
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} aria-label="修改批注" />
          <div className="add-ws-actions flex gap-1.5">
            <button type="submit" className="btn-primary" disabled={busy || !note.trim()}>
              保存
            </button>
            <button type="button" className="btn-ghost" onClick={() => setEditing(false)}>
              取消
            </button>
          </div>
        </form>
      ) : (
        <span className="anno-note whitespace-pre-wrap">{annotation.note}</span>
      )}
      {!editing && (
        <div className="anno-actions flex gap-1 justify-end [.anno-card.sent_&]:mt-0.5 items-center">
          <PinButton annotation={annotation} n={n} onPin={onPin} />
          <button type="button" className="link-btn" onClick={() => setEditing(true)}>
            编辑
          </button>
          <button type="button" className="link-btn" disabled={busy} onClick={() => onDelete(annotation.id)}>
            删除
          </button>
          <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
          <button
            type="button"
            className={referred ? "anno-refer h-5.5 [padding:0_8px] [border:1px_solid_var(--border)] [border-radius:11px] bg-transparent [color:var(--text-dim)] text-[11.5px] cursor-pointer [&.on]:[border-color:var(--attention)] [&.on]:[color:var(--attention)] [&.on]:[background:var(--attention-bg)] [&.on]:font-semibold disabled:[opacity:0.5] disabled:cursor-default on" : "anno-refer h-5.5 [padding:0_8px] [border:1px_solid_var(--border)] [border-radius:11px] bg-transparent [color:var(--text-dim)] text-[11.5px] cursor-pointer [&.on]:[border-color:var(--attention)] [&.on]:[color:var(--attention)] [&.on]:[background:var(--attention-bg)] [&.on]:font-semibold disabled:[opacity:0.5] disabled:cursor-default"}
            aria-pressed={referred}
            disabled={!canRefer}
            title={referred ? "下一条消息会引用它；点一下不引用" : "下一条消息不引用它；点一下引用"}
            onClick={() => onRefer(!referred)}
            data-testid="annotation-refer"
          >
            {referred ? "引用中" : "不引用"}
          </button>
        </div>
      )}
    </div>
  );
}
