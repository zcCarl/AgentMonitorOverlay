import { useEffect, useRef, useState } from "react";
import { HostApiError } from "../host/client.js";
import { Modal } from "../lib/Modal.js";

/**
 * 新建分组 / 编辑分组 (项目分组, 2026-10-22): the group's name and the person's own note on it. `onSave` stores it; the
 * dialog stays open with the Host's message when that fails.
 */
export function EditGroupDialog({ creating, name: initialName = "", description: initialDescription = "", placeholder = "例如：Unity 客户端和它的资源仓库；发版前一起看改动。", onSave, onClose }: {
  creating: boolean;
  /** An example note, for the kind of group (项目分组 or 专题分组). */
  placeholder?: string;
  name?: string;
  description?: string;
  onSave(name: string, description: string): Promise<void>;
  onClose(): void;
}) {
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.select(), []);

  async function save() {
    if (!name.trim()) return setError("名字不能为空");
    setBusy(true);
    setError("");
    try {
      await onSave(name.trim(), description.trim());
      onClose();
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      portal
      backdropClassName="confirm-backdrop"
      className="confirm-modal edit-project [&_textarea.field]:[resize:vertical] [&_textarea.field]:min-h-18 [&_textarea.field]:[font-style:inherit] [&_textarea.field]:[font-variant:inherit] [&_textarea.field]:[font-weight:inherit] [&_textarea.field]:[font-size:inherit] [&_textarea.field]:[font-family:inherit] [&_textarea.field]:[line-height:var(--lh)]"
      labelledBy="edit-group-title"
      testId="edit-group"
      busy={busy}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <span className="modal-title" id="edit-group-title">
        {creating ? "新建分组" : "编辑分组"}
      </span>
      <label className="stack-field flex flex-col gap-1 text-[11px] [color:var(--text-dim)] [&_select]:[height:var(--ctl-s)] [&_select]:[padding:0_6px] [&_select]:[border-radius:var(--r-btn)] [&_select]:[border:1px_solid_var(--border-strong)] [&_select]:[background:var(--panel)] [&_select]:[color:var(--text)] [&_select]:[font-size:var(--fs-cap)] [.canvas-detail_&_select]:min-w-0 [.duty-form_&_.field]:w-full">
        名字
        <input ref={first} className="field" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} data-testid="edit-group-name" />
      </label>
      <label className="stack-field flex flex-col gap-1 text-[11px] [color:var(--text-dim)] [&_select]:[height:var(--ctl-s)] [&_select]:[padding:0_6px] [&_select]:[border-radius:var(--r-btn)] [&_select]:[border:1px_solid_var(--border-strong)] [&_select]:[background:var(--panel)] [&_select]:[color:var(--text)] [&_select]:[font-size:var(--fs-cap)] [.canvas-detail_&_select]:min-w-0 [.duty-form_&_.field]:w-full">
        说明（只给自己看，可以留空）
        <textarea
          className="field"
          rows={3}
          value={description}
          maxLength={2000}
          placeholder={placeholder}
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void save();
            }
          }}
          data-testid="edit-group-description"
        />
      </label>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
        <button type="button" className="btn-ghost small" onClick={onClose} disabled={busy}>
          取消
        </button>
        <button type="submit" className="btn-primary small" disabled={busy || !name.trim()} data-testid="edit-group-save">
          {creating ? "建立" : "保存"}
        </button>
      </div>
    </Modal>
  );
}
