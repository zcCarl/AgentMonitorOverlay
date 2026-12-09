import { useEffect, useRef, type ReactNode } from "react";
import { Modal } from "./Modal.js";

/**
 * A question before something big (归档项目, 彻底删除): a title, what will happen, 取消 (focused, so Enter does not
 * confirm by accident) and the action. Escape cancels only this dialog, not one underneath.
 */
export function ConfirmDialog({
  title,
  children,
  action,
  danger,
  busy,
  onCancel,
  onConfirm,
  testId,
}: {
  title: string;
  children: ReactNode;
  action: string;
  danger?: boolean;
  busy?: boolean;
  onCancel(): void;
  onConfirm(): void;
  testId?: string;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <Modal portal role="alertdialog" backdropClassName="confirm-backdrop" className="confirm-modal" labelledBy="confirm-title" testId={testId ?? "confirm-dialog"} busy={busy} onClose={onCancel}>
      <span className="modal-title" id="confirm-title">
        {title}
      </span>
      {children}
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
        <button ref={cancel} type="button" className="btn-ghost small" onClick={onCancel} disabled={busy}>
          取消
        </button>
        <button type="button" className={danger ? "btn-danger small" : "btn-primary small"} onClick={onConfirm} disabled={busy} data-testid="confirm-action">
          {action}
        </button>
      </div>
    </Modal>
  );
}
