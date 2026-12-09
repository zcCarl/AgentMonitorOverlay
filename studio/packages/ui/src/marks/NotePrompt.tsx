import { useEffect, useRef, useState } from "react";
import { Modal } from "../lib/Modal.js";

// 书签说明 (2026-10-20): adding a bookmark first asks for its note, in a small dialog (the note may stay empty). × or
// Esc closes it without adding the bookmark (2026-10-23). For every window, like the toasts: askBookmarkNote() from
// anywhere, one <BookmarkNotePrompt /> per window shows it. A second ask while one is open waits its turn.

interface Ask {
  id: number;
  subject: string;
  resolve(note: string | null): void;
}

/** The person closed 书签说明 (× or Esc): no bookmark. */
export class BookmarkCancelled extends Error {
  constructor() {
    super("没有加书签");
  }
}

let queue: Ask[] = [];
let seq = 0;
const listeners = new Set<(ask: Ask | null) => void>();
const emit = () => listeners.forEach((l) => l(queue[0] ?? null));

/** The note for a new bookmark of `subject` (a file name, a quoted passage); "" when left empty, null when closed. */
export function askBookmarkNote(subject: string): Promise<string | null> {
  return new Promise((resolve) => {
    queue = [...queue, { id: ++seq, subject, resolve }];
    emit();
  });
}

export function BookmarkNotePrompt() {
  const [ask, setAsk] = useState<Ask | null>(queue[0] ?? null);
  useEffect(() => {
    listeners.add(setAsk);
    setAsk(queue[0] ?? null);
    return () => void listeners.delete(setAsk);
  }, []);
  return ask ? <NoteDialog key={ask.id} ask={ask} /> : null;
}

function NoteDialog({ ask }: { ask: Ask }) {
  const [note, setNote] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  const close = (value: string | null) => {
    queue = queue.filter((a) => a !== ask);
    ask.resolve(value);
    emit();
  };
  const confirm = () => close(note.trim());
  return (
    // Esc closes it without a bookmark (and stays here, not closing what is underneath); a click outside does nothing.
    <Modal
      portal
      backdropClassName="confirm-backdrop bookmark-note-backdrop z-210"
      className="confirm-modal bookmark-note w-110 [&_textarea.field]:[resize:vertical] [&_textarea.field]:min-h-18 [&_textarea.field]:[font-style:inherit] [&_textarea.field]:[font-variant:inherit] [&_textarea.field]:[font-weight:inherit] [&_textarea.field]:[font-size:inherit] [&_textarea.field]:[font-family:inherit] [&_textarea.field]:[line-height:var(--lh)]"
      labelledBy="bookmark-note-title"
      testId="bookmark-note"
      closeOnBackdrop={false}
      onClose={() => close(null)}
      onSubmit={(e) => {
        e.preventDefault();
        confirm();
      }}
    >
      <div className="modal-head">
        <span className="modal-title" id="bookmark-note-title">
          书签说明
        </span>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <button type="button" className="icon-btn" aria-label="不加书签" title="不加书签（Esc）" onClick={() => close(null)} data-testid="bookmark-note-cancel">
          ×
        </button>
      </div>
      <span className="bookmark-note-subject min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [font-size:var(--fs-sm)] [color:var(--text-dim)]" title={ask.subject}>
        {ask.subject}
      </span>
      <textarea
        ref={box}
        className="field"
        rows={4}
        value={note}
        maxLength={2000}
        placeholder="这个书签记的是什么（可以留空）"
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            confirm();
          }
        }}
        data-testid="bookmark-note-text"
      />
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
        <button type="submit" className="btn-primary small" title="确认（Ctrl+Enter）" data-testid="bookmark-note-ok">
          确认
        </button>
      </div>
    </Modal>
  );
}
