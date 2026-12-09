import { useMemo } from "react";
import type { SessionItem } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { IconFile } from "../attach/icons.js";
import { openReview, useIsGitRepo } from "../gitreview/open.js";
import { turnChanges, type ChangedFile } from "./changes.js";
import { useExistingPath } from "./exists.js";
import { useFileLinks, type PreviewTarget } from "./FileLinks.js";
import { fileName, folderOf } from "./paths.js";

// Under a finished turn's reply (stage 12, S12-C, after DSH's changed-files card): the files the turn changed with
// their line counts. A click shows the file's change in this turn in the quick look; 在 Review 里看 opens Git Review.

export function TurnChanges({ items }: { items: readonly SessionItem[] }) {
  const ctx = useFileLinks();
  const files = useMemo(() => turnChanges(items), [items]);
  if (!ctx || !files.length) return null;
  return <ChangesCard link={ctx.link} workspaceId={ctx.workspaceId} sessionId={ctx.sessionId} files={files} />;
}

function ChangesCard({ link, workspaceId, sessionId, files }: { link: HostLink; workspaceId: string | null; sessionId: string | null; files: ChangedFile[] }) {
  const repo = useIsGitRepo(link, workspaceId);
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  return (
    <div className="turn-changes mt-3 [border:0.5px_solid_var(--chat-hairline)] [border-radius:8px] [background:var(--chat-code-bg)] overflow-hidden text-[12.5px] [&_.add]:[color:var(--chat-success)] [&_.del]:[color:var(--chat-error)]" data-testid="turn-changes">
      <div className="tc-head flex items-center gap-2 [padding:7px_12px] [background:var(--chat-code-banner)] [color:var(--chat-label)]">
        <span className="tc-title font-medium">改动了 {files.length} 个文件</span>
        {(added > 0 || removed > 0) && (
          <span className="tc-stat [font-family:var(--font-code)] text-[11.5px]">
            <span className="add">+{added}</span> <span className="del">−{removed}</span>
          </span>
        )}
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        {repo && workspaceId && (
          <button type="button" className="tc-review border-0 bg-transparent p-0 [color:var(--chat-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12px] cursor-pointer hover:[color:var(--chat-label)] hover:underline hover:[text-underline-offset:3px]" onClick={() => openReview({ workspaceId, ...(sessionId ? { sessionId } : {}) })} data-testid="turn-changes-review">
            在 Review 里看
          </button>
        )}
      </div>
      {files.map((f) => (
        <ChangeRow key={f.path} file={f} />
      ))}
    </div>
  );
}

function ChangeRow({ file }: { file: ChangedFile }) {
  const ctx = useFileLinks()!;
  // The absolute path once known (a deleted file keeps its name relative to the project).
  const found = useExistingPath(ctx.link, { workspaceId: ctx.workspaceId }, file.path);
  const target: PreviewTarget = { file: found ? { path: found.path } : { path: file.path, ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}) }, diff: file };
  return (
    <button
      type="button"
      className="tc-row flex items-center gap-2 w-full [padding:6px_12px] [border-width:medium] [border-style:none] [border-color:currentcolor] [border-top-width:0.5px] [border-top-style:solid] [border-top-color:var(--chat-hairline)] bg-transparent [color:var(--chat-label)] text-left [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12.5px] cursor-pointer hover:[background:var(--chat-hover)] [&_svg]:flex-none [&_svg]:[color:var(--chat-dim)]"
      data-testid="turn-change"
      title={`${found?.path ?? file.path}\n点击查看这一轮的改动 · 右键更多`}
      onClick={(e) => (e.ctrlKey || e.metaKey ? ctx.editor({ file: target.file }) : ctx.preview(target))}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        ctx.menu(e, { file: target.file });
      }}
    >
      <IconFile />
      <span className="tc-name flex-none [font-family:var(--font-code)]">{fileName(file.path)}</span>
      {folderOf(file.path) && <span className="tc-dir [flex:0_1_auto] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [direction:rtl] text-left [color:var(--chat-caption)] text-[11.5px]">{folderOf(file.path)}</span>}
      {file.change !== "update" && <span className="tc-tag flex-none [color:var(--chat-caption)] text-[11px]">{file.change === "add" ? "新文件" : "已删除"}</span>}
      <span className="tc-row-stat [font-family:var(--font-code)] text-[11.5px] ml-auto flex-none">
        {file.added > 0 && <span className="add">+{file.added}</span>} {file.removed > 0 && <span className="del">−{file.removed}</span>}
      </span>
    </button>
  );
}
