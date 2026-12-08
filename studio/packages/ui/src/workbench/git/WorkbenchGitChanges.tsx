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
    <li className="wbg-file-row">
      <button type="button" className="wbg-file" aria-current={selected} onClick={onOpen} title={(file.oldPath ? file.oldPath + " → " : "") + file.path}>
        <span className={"wbg-file-status " + file.status} aria-label={STATUS_NAME[file.status]}>{STATUS_GLYPH[file.status]}</span>
        <span>{file.path}</span>
        {!file.binary && <small>+{file.additions} / −{file.deletions}</small>}
      </button>
      {action && <button type="button" className="wbg-compact" title={action + " " + file.path} aria-label={action + " " + file.path} onClick={onAction} disabled={disabled}>{action}</button>}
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
    <section className="wbg-changes" aria-label={commit ? "提交改动" : "工作区改动"}>
      <div className="wbg-change-head">
        {commit ? <strong>提交 <code>{commit.slice(0, 12)}</code></strong> : (
          <div className="wbg-segments" role="group" aria-label="改动范围">
            {GIT_RANGES.map((option) => <button type="button" key={option.id} title={option.hint} aria-pressed={range === option.id} onClick={() => setRange(option.id)}>{option.label}</button>)}
          </div>
        )}
        <div className="wbg-segments" role="group" aria-label="差异显示">
          <button type="button" aria-pressed={mode === "full"} onClick={() => setMode(mode === "full" ? "changes" : "full")}>完整文件</button>
          <button type="button" aria-pressed={split} onClick={() => setSplit(!split)}>左右对照</button>
        </div>
      </div>
      {listError && <p role="alert" className="wbg-error">{listError}</p>}
      {diffError && <p role="alert" className="wbg-error">{diffError}</p>}
      {commentError && <p role="alert" className="wbg-error">{commentError}</p>}
      {!listing && !listError && <p className="wbg-muted">正在读取文件改动…</p>}
      {listing && !files.length && <p className="wbg-muted">这个范围没有改动。</p>}
      {listing?.truncated && <p className="wbg-muted">仅显示前 {files.length} 个改动文件。</p>}
      {!!files.length && (
        <div className="wbg-diff-body">
          <ul className="wbg-file-list" aria-label="改动文件">
            {files.map((entry) => <FileRow key={entry.path} file={entry} selected={entry.path === file?.path} onOpen={() => setSelected(entry.path)} action={writableRange}
              onAction={() => void onAction({ kind: range === "staged" ? "unstage" : "stage", paths: entry.oldPath ? [entry.oldPath, entry.path] : [entry.path] })} disabled={busy} />)}
          </ul>
          <div className="wbg-diff" aria-label="文件差异">
            {file && <div className="wbg-diff-file"><span title={file.path}>{file.path}</span><button type="button" className="wbg-compact" onClick={() => openReview({ workspaceId, file: file.path, ...(commit ? { commit } : {}), ...(sessionId ? { sessionId } : {}) })}>在 Reviewer 中打开</button></div>}
            {!visibleDiff && !diffError && <p className="wbg-muted">正在读取差异…</p>}
            {file && visibleDiff && (
              <div className="wbg-diff-scroll" ref={scroller}>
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
        <footer className="wbg-comment-bar">
          {draftIds.length > 0 && <span>{draftIds.length} 条待发送批注</span>}
          {sessionId && draftIds.length > 0 && <button type="button" className="wbg-button" disabled={commenting} onClick={() => void commentAction(async () => {
            await call(link, "POST /api/workspaces/:id/review-comments/send", { id: workspaceId }, { sessionId, ids: draftIds });
          }, "已发给当前会话")}>发给当前会话</button>}
          {!sessionId && draftIds.length > 0 && <button type="button" className="wbg-compact" onClick={() => openReview({ workspaceId })}>选择接收会话</button>}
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
