import { useEffect, useState } from "react";
import type { FolderAccessStatus } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { FolderAccessDialog } from "./FolderAccessDialog.js";

// 设置 → 项目与目录 → DSH 沙箱权限 (2026-10-23): how many projects are set up for DSH's 工作区可写 sandbox, and the
// dialog that lists them all (FolderAccessDialog).

export function FolderAccessSection({ link }: { link: HostLink }) {
  const [list, setList] = useState<{ available: boolean; folders: FolderAccessStatus[] } | null>(null);
  const [open, setOpen] = useState(false);

  const load = () =>
    call(link, "GET /api/dsh/folders")
      .then(setList)
      .catch(() => undefined);
  useEffect(() => {
    void load();
  }, [link]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!list?.available) return null;
  const live = list.folders.filter((f) => !f.archived);
  const ready = live.filter((f) => f.state === "ready").length;
  // Archived projects still set up (2026-10-30): said here so it is not missed.
  const left = list.folders.length - live.length;

  return (
    <section className="settings-section flex flex-col gap-2 pt-3 [border-top:1px_solid_var(--border)] [.settings-page_>_&:first-child]:[border-top:none] [.settings-page_>_&:first-child]:pt-0 [.models-detail_>_&:first-of-type]:[border-top:none] [.models-detail_>_&:first-of-type]:pt-0 [.channel-page_>_&:first-child]:[border-top:none] [.channel-page_>_&:first-child]:pt-0 [&_>_.chips]:justify-start" aria-label="DSH 沙箱权限" data-testid="folder-access-section">
      <span className="settings-heading [font-family:var(--font-display)] font-bold">DSH 沙箱权限</span>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">
        想让 DeepSeek（DSH）在「工作区可写」沙箱里跑，项目文件夹要先设置一次 Windows 权限，并处理好里面的 exe。用「完全访问」就不用管。
      </span>
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
        <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25" data-testid="folder-access-summary">
          {ready} / {live.length} 个项目已设置{left ? `；${left} 个已归档的项目还留着 DSH 的权限，可以在「管理…」里恢复` : ""}
        </span>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <button type="button" className="btn-ghost small" onClick={() => setOpen(true)} data-testid="folder-access-open">
          管理…
        </button>
      </div>
      {open && (
        <FolderAccessDialog
          link={link}
          onClose={() => {
            setOpen(false);
            void load();
          }}
        />
      )}
    </section>
  );
}
