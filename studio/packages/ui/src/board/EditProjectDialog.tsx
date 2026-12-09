import { useEffect, useRef, useState } from "react";
import type { Workspace } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { ProjectMcp } from "../mcp/ProjectMcp.js";
import { Modal } from "../lib/Modal.js";

/**
 * 编辑项目 (2026-10-14): the name a project has in Studio (two folders with the same name can be told apart; the folder
 * itself is not renamed) and a note on it, which agents read through project_context.
 */
export function EditProjectDialog({ link, workspace, onClose }: { link: HostLink; workspace: Workspace; onClose(): void }) {
  const [name, setName] = useState(workspace.name);
  const [description, setDescription] = useState(workspace.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.select(), []);

  async function save() {
    if (!name.trim()) return setError("名字不能为空");
    setBusy(true);
    setError("");
    try {
      await call(link, "PATCH /api/workspaces/:id", { id: workspace.id }, { name: name.trim(), description: description.trim() });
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
      labelledBy="edit-project-title"
      testId="edit-project"
      busy={busy}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <span className="modal-title" id="edit-project-title">
        编辑项目
      </span>
      <label className="stack-field flex flex-col gap-1 text-[11px] [color:var(--text-dim)] [&_select]:[height:var(--ctl-s)] [&_select]:[padding:0_6px] [&_select]:[border-radius:var(--r-btn)] [&_select]:[border:1px_solid_var(--border-strong)] [&_select]:[background:var(--panel)] [&_select]:[color:var(--text)] [&_select]:[font-size:var(--fs-cap)] [.canvas-detail_&_select]:min-w-0 [.duty-form_&_.field]:w-full">
        在 AMO 里显示的名字
        <input ref={first} className="field" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} data-testid="edit-project-name" />
      </label>
      <label className="stack-field flex flex-col gap-1 text-[11px] [color:var(--text-dim)] [&_select]:[height:var(--ctl-s)] [&_select]:[padding:0_6px] [&_select]:[border-radius:var(--r-btn)] [&_select]:[border:1px_solid_var(--border-strong)] [&_select]:[background:var(--panel)] [&_select]:[color:var(--text)] [&_select]:[font-size:var(--fs-cap)] [.canvas-detail_&_select]:min-w-0 [.duty-form_&_.field]:w-full">
        说明（给自己和 agent 看，可以留空）
        <textarea
          className="field"
          rows={4}
          value={description}
          maxLength={2000}
          placeholder="例如：Unity 主工程；策划表在 Docs/，美术资源走 BatchTextureImporter。"
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void save();
            }
          }}
          data-testid="edit-project-description"
        />
      </label>
      <ProjectMcp link={link} workspace={workspace} />
      <div className="edit-project-folder flex flex-col gap-0.5 [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:wrap-anywhere">
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">文件夹</span>
        <code>{workspace.path}</code>
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">只改 AMO 里的名字，文件夹本身不会改名。</span>
      </div>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
        <button type="button" className="btn-ghost small" onClick={onClose} disabled={busy}>
          取消
        </button>
        <button type="submit" className="btn-primary small" disabled={busy || !name.trim()} data-testid="edit-project-save">
          保存
        </button>
      </div>
    </Modal>
  );
}
