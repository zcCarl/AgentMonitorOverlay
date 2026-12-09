import { useState } from "react";
import { TASK_DESCRIPTION_MAX, type Task } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";

// A task's description (2026-10-17, stage 16): what it is about, shown on its canvas card and task page. Written here,
// from the canvas's right-click menu or the task page, or by an agent (MCP task_describe).

export function DescriptionDialog({ link, task, onClose }: { link: HostLink; task: Task; onClose(): void }) {
  const [text, setText] = useState(task.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await call(link, "PATCH /api/tasks/:id", { id: task.id }, { description: text });
      onClose();
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  };
  return (
    <Modal className="description-dialog [&_textarea]:min-h-35" label="任务说明" testId="description-dialog" onClose={onClose}>
      <span className="modal-title">任务说明 · {task.title || "未命名任务"}</span>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">这个任务要做什么、目标和范围，几行就够。显示在画布卡片和任务页上，agent 也能读到和改写。</span>
      <textarea
        className="side-textarea [padding:8px_10px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] text-[13px] [resize:vertical]"
        aria-label="说明内容"
        value={text}
        rows={7}
        maxLength={TASK_DESCRIPTION_MAX}
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void save();
          }
        }}
      />
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      <div className="description-dialog-actions flex items-center gap-2">
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">Ctrl+Enter 保存{text.trim() ? "" : "；留空即删除说明"}</span>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <button type="button" className="btn-ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={busy || text.trim() === (task.description ?? "")} onClick={() => void save()} data-testid="description-save">
          保存
        </button>
      </div>
    </Modal>
  );
}
