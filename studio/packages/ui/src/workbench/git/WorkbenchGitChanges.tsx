import { useEffect, useMemo, useRef, useState } from "react";
import { GIT_RANGES, rangeBase, type GitChangedFile, type GitChanges, type GitCommitChanges, type GitFileDiff, type GitRange, type GitReviewComment } from "@amo-studio/protocol";
import { call, type HostLink } from "../../host/client.js";
import { DiffView } from "../../gitreview/DiffView.js";
import { diffRows, placeComments, STATUS_GLYPH, STATUS_NAME, type DiffMode } from "../../gitreview/logic.js";
import { dropDraft, editDraftKey, newDraftKey } from "../../gitreview/drafts.js";
import { openReview } from "../../gitreview/open.js";
import type { WorkbenchGitAction } from "./bridge.js";

const EMPTY_FILES: readonly GitChangedFile[] = [];

interface Props {
  link: HostLink;
  workspaceId: string;
  sessionId?: string;
  refresh: number;
  commit: string | null;
  canWrite: boolean;
  busy: boolean;
  onAction(action: WorkbenchGitAction): Promise<boolean>;
}

function FileRow({ file, selected, onOpen, action, onAction, disabled }: {
  file: GitChangedFile; selected: boolean; onOpen(): void; action?: string; onAction?(): void; disabled: boolean;
}) {
  return (
    <li className="wbg-file-row flex items-center">
      <button type="button" className="wbg-file flex items-center gap-1.75 w-full min-w-0 [padding:0_8px] [color:var(--text)] bg-transparent border-0 [text-align:start] [font:inherit] cursor-pointer hover:[background:var(--selected)] [&[aria-current='true']]:[background:var(--selected)] min-h-7 [&_>_span:nth-child(2)]:min-w-0 [&_>_span:nth-child(2)]:flex-1 [&_>_span:nth-child(2)]:whitespace-nowrap [&_>_span:nth-child(2)]:overflow-hidden [&_>_span:nth-child(2)]:text-ellipsis [&_small]:flex-none [&_small]:[color:var(--wbg-dim)]" aria-current={selected} onClick={onOpen} title={(file.oldPath ? file.oldPath + " → " : "") + file.path}>
        <span className={"wbg-file-status flex-none [font:600_12px_var(--font-code)] [color:var(--gr-st-modified)] [&.added]:[color:var(--gr-st-added)] [&.deleted]:[color:var(--gr-st-deleted)] [&.renamed]:[color:var(--gr-st-renamed)] " + file.status} aria-label={STATUS_NAME[file.status]}>{STATUS_GLYPH[file.status]}</span>
        <span>{file.path}</span>
        {!file.binary && <small>+{file.additions} / −{file.deletions}</small>}
      </button>
      {action && <button type="button" className="wbg-compact [border:1px_solid_transparent] bg-transparent [border-radius:5px] cursor-pointer min-h-6 [padding:2px_6px] whitespace-nowrap [color:var(--wbg-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12px] enabled:hover:[background:var(--chip)] enabled:hover:[color:var(--text)] [.wbg-file-row_>_&]:[margin-inline-end:4px]" title={action + " " + file.path} aria-label={action + " " + file.path} onClick={onAction} disabled={disabled}>{action}</button>}
    </li>
  );
}

export function WorkbenchGitChanges({ link, workspaceId, sessionId, refresh, commit, canWrite, busy, onAction }: Props) {
  const [range, setRange] = useState<GitRange>("working");
  const [listing, setListing] = useState<GitChanges | GitCommitChanges | null>(null);
  const [diff, setDiff] = useState<GitFileDiff | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<DiffMode>("changes");
  const [split, setSplit] = useState(false);
  const [comments, setComments] = useState<GitReviewComment[]>([]);
  const [draftAt, setDraftAt] = useState<string | null>(null);
  const [commenting, setCommenting] = useState(false);
  const [activeRow, setActiveRow] = useState<number | null>(null);
  const [showSent, setShowSent] = useState(false);
  const [listError, setListError] = useState("");
  const [diffError, setDiffError] = useState("");
  const [commentError, setCommentError] = useState("");
  const [commentStatus, setCommentStatus] = useState("");
  const [commentRefresh, refreshComments] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    setListing(null);
    setListError("");
    const id = { id: workspaceId };
    const request = commit ? call(link, "GET /api/workspaces/:id/git/commit", id, undefined, { sha: commit })
      : call(link, "GET /api/workspaces/:id/git/changes", id, undefined, { range });
    void request.then(
      (next) => { if (live) setListing(next); },
      (error: unknown) => { if (live) setListError(message(error)); },
    );
    return () => { live = false; };
  }, [link, workspaceId, range, commit, refresh]);

  useEffect(() => {
    if (commit) return;
    let live = true;
    void call(link, "GET /api/workspaces/:id/review-comments", { id: workspaceId }).then(
      (next) => { if (live) setComments(next); },
      (error: unknown) => { if (live) setCommentError(message(error)); },
    );
    return () => { live = false; };
  }, [link, workspaceId, commit, refresh, commentRefresh]);

  const files = listing?.files ?? EMPTY_FILES;
  const file = files.find((entry) => entry.path === selected) ?? files[0] ?? null;
  useEffect(() => {
    let live = true;
    setDiff(null);
    setDraftAt(null);
    setActiveRow(null);
    setDiffError("");
    if (!listing || !file) return;
    const id = { id: workspaceId };
    const path = { path: file.path, ...(file.oldPath ? { oldPath: file.oldPath } : {}) };
    const request = "commit" in listing
      ? call(link, "GET /api/workspaces/:id/git/commit-diff", id, undefined, { sha: listing.commit.sha, base: listing.base, ...path })
      : call(link, "GET /api/workspaces/:id/git/diff", id, undefined, { range: listing.range, base: rangeBase(listing.range, listing.status), untracked: file.untracked ? "1" : "0", ...path });
    void request.then(
      (value) => { if (live) setDiff(value); },
      (error: unknown) => { if (live) setDiffError(message(error)); },
    );
    return () => { live = false; };
  }, [link, workspaceId, listing, file]);

  const visibleDiff = diff && file?.path === diff.path && (commit ? diff.commit === commit : !diff.commit && diff.range === range) ? diff : null;
  const rows = useMemo(() => visibleDiff ? diffRows(visibleDiff, mode) : [], [visibleDiff, mode]);
  const { placed, elsewhere } = useMemo(() => placeComments(commit ? [] : comments, file?.path ?? "", range, rows), [commit, comments, file?.path, range, rows]);
  const draftIds = comments.filter((item) => item.state === "draft").map((item) => item.id);

  async function commentAction(run: () => Promise<void>, success?: string) {
    setCommentError("");
    setCommentStatus("");
    setCommenting(true);
    try {
      await run();
      refreshComments((value) => value + 1);
      if (success) setCommentStatus(success);
    } catch (error) {
      setCommentError(message(error));
    } finally {
      setCommenting(false);
    }
  }

  const writableRange = !commit && canWrite && range !== "branch" ? range === "staged" ? "取消暂存" : "暂存" : undefined;
  return (
    <section className="wbg-changes flex flex-col min-h-0 min-w-0 flex-1" aria-label={commit ? "提交改动" : "工作区改动"}>
      <div className="wbg-change-head flex items-center gap-2.5 flex-wrap [padding:8px_12px] [border-bottom:1px_solid_var(--wbg-border)] justify-between">
        {commit ? <strong>提交 <code>{commit.slice(0, 12)}</code></strong> : (
          <div className="wbg-segments [&_button]:[border:1px_solid_transparent] [&_button]:bg-transparent [&_button]:[border-radius:5px] [&_button]:cursor-pointer [&_button:hover]:[background:var(--chip)] [&_button:hover]:[color:var(--text)] flex flex-wrap gap-0.5 [&_button]:[padding:3px_7px] [&_button]:[color:var(--wbg-dim)] [&_button]:[font-style:inherit] [&_button]:[font-variant:inherit] [&_button]:[font-weight:inherit] [&_button]:[line-height:inherit] [&_button]:[font-family:inherit] [&_button]:text-[12px] [&_button]:whitespace-nowrap [&_[aria-pressed='true']]:[background:var(--selected)] [&_[aria-pressed='true']]:[color:var(--text)]" role="group" aria-label="改动范围">
            {GIT_RANGES.map((option) => <button type="button" key={option.id} title={option.hint} aria-pressed={range === option.id} onClick={() => setRange(option.id)}>{option.label}</button>)}
          </div>
        )}
        <div className="wbg-segments [&_button]:[border:1px_solid_transparent] [&_button]:bg-transparent [&_button]:[border-radius:5px] [&_button]:cursor-pointer [&_button:hover]:[background:var(--chip)] [&_button:hover]:[color:var(--text)] flex flex-wrap gap-0.5 [&_button]:[padding:3px_7px] [&_button]:[color:var(--wbg-dim)] [&_button]:[font-style:inherit] [&_button]:[font-variant:inherit] [&_button]:[font-weight:inherit] [&_button]:[line-height:inherit] [&_button]:[font-family:inherit] [&_button]:text-[12px] [&_button]:whitespace-nowrap [&_[aria-pressed='true']]:[background:var(--selected)] [&_[aria-pressed='true']]:[color:var(--text)]" role="group" aria-label="差异显示">
          <button type="button" aria-pressed={mode === "full"} onClick={() => setMode(mode === "full" ? "changes" : "full")}>完整文件</button>
          <button type="button" aria-pressed={split} onClick={() => setSplit(!split)}>左右对照</button>
        </div>
      </div>
      {listError && <p role="alert" className="wbg-error [padding:7px_12px] m-0 wrap-anywhere [color:var(--error-text)] [background:var(--error-bg)] whitespace-pre-wrap">{listError}</p>}
      {diffError && <p role="alert" className="wbg-error [padding:7px_12px] m-0 wrap-anywhere [color:var(--error-text)] [background:var(--error-bg)] whitespace-pre-wrap">{diffError}</p>}
      {commentError && <p role="alert" className="wbg-error [padding:7px_12px] m-0 wrap-anywhere [color:var(--error-text)] [background:var(--error-bg)] whitespace-pre-wrap">{commentError}</p>}
      {!listing && !listError && <p className="wbg-muted [padding:7px_12px] m-0 [color:var(--wbg-dim)] wrap-anywhere [.wbg-command-group_&]:p-0">正在读取文件改动…</p>}
      {listing && !files.length && <p className="wbg-muted [padding:7px_12px] m-0 [color:var(--wbg-dim)] wrap-anywhere [.wbg-command-group_&]:p-0">这个范围没有改动。</p>}
      {listing?.truncated && <p className="wbg-muted [padding:7px_12px] m-0 [color:var(--wbg-dim)] wrap-anywhere [.wbg-command-group_&]:p-0">仅显示前 {files.length} 个改动文件。</p>}
      {!!files.length && (
        <div className="wbg-diff-body grid [grid-template-columns:minmax(105px,34%)_minmax(0,1fr)] min-h-0 flex-1 @max-[540px]/workbench-git:[grid-template-columns:minmax(0,1fr)] @max-[540px]/workbench-git:[grid-template-rows:minmax(50px,27%)_minmax(0,1fr)]">
          <ul className="wbg-file-list list-none p-0 m-0 overflow-auto [background:var(--wbg-subtle)] [border-inline-end:1px_solid_var(--wbg-border)] @max-[540px]/workbench-git:[border-inline-end:0] @max-[540px]/workbench-git:[border-bottom-width:1px] @max-[540px]/workbench-git:[border-bottom-style:solid] @max-[540px]/workbench-git:[border-bottom-color:var(--wbg-border)]" aria-label="改动文件">
            {files.map((entry) => <FileRow key={entry.path} file={entry} selected={entry.path === file?.path} onOpen={() => setSelected(entry.path)} action={writableRange}
              onAction={() => void onAction({ kind: range === "staged" ? "unstage" : "stage", paths: entry.oldPath ? [entry.oldPath, entry.path] : [entry.path] })} disabled={busy} />)}
          </ul>
          <div className="wbg-diff flex flex-col min-w-0 min-h-0" aria-label="文件差异">
            {file && <div className="wbg-diff-file [&_>_span]:min-w-0 [&_>_span]:flex-1 [&_>_span]:whitespace-nowrap [&_>_span]:overflow-hidden [&_>_span]:text-ellipsis flex items-center gap-1.5 min-h-8 flex-none [padding:4px_8px] [border-bottom:1px_solid_var(--wbg-border)] [&_>_span]:[font:12px_var(--font-code)] [&_>_span]:[color:var(--wbg-dim)]"><span title={file.path}>{file.path}</span><button type="button" className="wbg-compact [border:1px_solid_transparent] bg-transparent [border-radius:5px] cursor-pointer min-h-6 [padding:2px_6px] whitespace-nowrap [color:var(--wbg-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12px] enabled:hover:[background:var(--chip)] enabled:hover:[color:var(--text)] [.wbg-file-row_>_&]:[margin-inline-end:4px]" onClick={() => openReview({ workspaceId, file: file.path, ...(commit ? { commit } : {}), ...(sessionId ? { sessionId } : {}) })}>在 Reviewer 中打开</button></div>}
            {!visibleDiff && !diffError && <p className="wbg-muted [padding:7px_12px] m-0 [color:var(--wbg-dim)] wrap-anywhere [.wbg-command-group_&]:p-0">正在读取差异…</p>}
            {file && visibleDiff && (
              <div className="wbg-diff-scroll overflow-auto flex-1 min-h-0" ref={scroller}>
                <DiffView diff={visibleDiff} rows={rows} split={split} tokens={null} placed={placed} elsewhere={elsewhere}
                  showSent={showSent} draftAt={draftAt} active={activeRow} busy={commenting} readOnly={!!commit}
                  draftKey={(key) => newDraftKey(workspaceId, file.path, key)} onDraft={setDraftAt} onActivate={setActiveRow}
                  onAdd={(row, note) => void commentAction(async () => {
                    await call(link, "POST /api/workspaces/:id/review-comments", { id: workspaceId }, { range, path: file.path, side: row.side, line: row.number, lineText: row.line.text, note });
                    dropDraft(newDraftKey(workspaceId, file.path, row.key));
                    setDraftAt(null);
                  }, "已保存批注")}
                  onEdit={(id, note) => void commentAction(async () => {
                    await call(link, "PATCH /api/review-comments/:id", { id }, { note });
                    dropDraft(editDraftKey(id));
                  }, "已更新批注")}
                  onDelete={(id) => void commentAction(async () => {
                    await call(link, "DELETE /api/review-comments/:id", { id });
                    dropDraft(editDraftKey(id));
                  }, "已删除批注")}
                  onLocate={(comment) => {
                    setMode("full");
                    requestAnimationFrame(() => {
                      const key = comment.side + ":" + comment.line;
                      const index = diffRows(visibleDiff, "full").findIndex((row) => row.key === key);
                      if (index >= 0) {
                        setActiveRow(index);
                        scroller.current?.querySelector('[data-row="' + index + '"]')?.scrollIntoView({ block: "center" });
                      }
                    });
                  }} />
              </div>
            )}
          </div>
        </div>
      )}
      {!commit && (draftIds.length > 0 || comments.some((item) => item.state === "sent") || commentStatus) && (
        <footer className="wbg-comment-bar flex items-center flex-wrap [padding:8px_12px] flex-none [border-top-width:1px] [border-top-style:solid] [border-top-color:var(--wbg-border)] [border-bottom-width:0] [border-bottom-style:none] [border-bottom-color:currentcolor] [gap:6px_12px] [color:var(--wbg-dim)]">
          {draftIds.length > 0 && <span>{draftIds.length} 条待发送批注</span>}
          {sessionId && draftIds.length > 0 && <button type="button" className="wbg-button [border-radius:5px] [color:var(--text)] [font:inherit] cursor-pointer min-h-7 [padding:3px_9px] [border-width:1px] [border-style:solid] [border-color:var(--wbg-border)] [background:var(--wbg-subtle)] whitespace-nowrap enabled:hover:[background:var(--chip)] enabled:hover:[color:var(--text)] [.wbg-commit-form_&]:[justify-self:end]" disabled={commenting} onClick={() => void commentAction(async () => {
            await call(link, "POST /api/workspaces/:id/review-comments/send", { id: workspaceId }, { sessionId, ids: draftIds });
          }, "已发给当前会话")}>发给当前会话</button>}
          {!sessionId && draftIds.length > 0 && <button type="button" className="wbg-compact [border:1px_solid_transparent] bg-transparent [border-radius:5px] cursor-pointer min-h-6 [padding:2px_6px] whitespace-nowrap [color:var(--wbg-dim)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12px] enabled:hover:[background:var(--chip)] enabled:hover:[color:var(--text)] [.wbg-file-row_>_&]:[margin-inline-end:4px]" onClick={() => openReview({ workspaceId })}>选择接收会话</button>}
          {comments.some((item) => item.state === "sent") && <label><input type="checkbox" checked={showSent} onChange={(event) => setShowSent(event.currentTarget.checked)} /> 已发送</label>}
          {commentStatus && <span role="status">{commentStatus}</span>}
        </footer>
      )}
    </section>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
