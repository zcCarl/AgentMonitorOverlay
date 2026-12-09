import { useEffect, useMemo, useRef, useState } from "react";
import type { FileViewItem, StateSnapshot, ViewPack, Workspace } from "@amo-studio/protocol";
import { copyText, HostApiError, type HostLink } from "../host/client.js";
import { openInEditor, revealInExplorer, type FileRef } from "../lib/openin.js";
import { showToast } from "../lib/toast.js";
import { FileContent, isHtmlText, isImage, isMarkdownText, RenderedToggle, useTextFile } from "../files/FilePreview.js";
import { useVsCode } from "../files/FileLinks.js";
import { MarkButton } from "../marks/MarkButton.js";
import type { ViewMark } from "../gitreview/DiffView.js";
import { FileReview } from "../viewer/FileReview.js";
import { RenderedReview } from "../viewer/RenderedReview.js";
import { useRemoteReview } from "../remote/reviewer.js";

// A 查看包's file (2026-10-23): the file as it is now, as the viewer shows one — code drawn with its lines taking
// comments (sent back to the pack's conversation by default), Markdown rendered — with the agent's 重点: tinted lines,
// each note under them, and a row of them on top to go from one to the next. 书签 as for any file.

export function FileItemView({ link, state, pack, workspace, item, nonce, active }: { link: HostLink; state: StateSnapshot; pack: ViewPack; workspace: Workspace; item: FileViewItem; nonce: string; active: boolean }) {
  const file: FileRef = { path: item.path, workspaceId: workspace.id };
  // 远程 Reviewer (2026-11-02): a remote task's file — read from its computer; nothing of this computer's (Explorer, 书签).
  const remote = useRemoteReview();
  const [reload, setReload] = useState(0);
  const loaded = useTextFile(link, file, !isImage(item.path), `${reload}:${nonce}`);
  const markdown = isMarkdownText(item.path, loaded);
  // Markdown and HTML show rendered, their passages taking comments (2026-10-28), or as source.
  const html = isHtmlText(item.path, loaded);
  const renderable = markdown || html;
  const [rendered, setRendered] = useState(!item.highlights.length);
  // The 重点 opened at (the window opens at the first; a click on top opens another), and the one shown pressed on
  // top: the same, or the one Tab or a click on its lines went to since (2026-10-23: Tab works the bar on top).
  const [focus, setFocus] = useState(0);
  const [pressed, setPressed] = useState<number | null>(0);
  // Every click on top goes there, the same one again too (after Tab went elsewhere).
  const [clicks, setClicks] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const vscode = useVsCode(link);
  const marks = useMemo<ViewMark[]>(() => item.highlights.map((h) => ({ from: h.line, to: h.endLine ?? h.line, note: h.note })), [item.highlights]);
  const at = item.highlights[pressed ?? focus];
  const onActiveRow = (row: number | null) => {
    if (row === null) return;
    const i = item.highlights.findIndex((h) => row >= h.line - 1 && row <= (h.endLine ?? h.line) - 1);
    setPressed(i >= 0 ? i : null);
  };
  useEffect(() => {
    bar.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pressed]);
  // r 重新载入, as in the viewer's 文件 mode.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key.toLowerCase() !== "r" || e.ctrlKey || e.metaKey || e.altKey || el?.closest?.("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      setReload((n) => n + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);
  const absolute = loaded.state === "ok" ? loaded.file.path : `${workspace.path}/${item.path}`;
  const code = loaded.state === "ok" && !isImage(item.path) && !loaded.file.binary && !loaded.file.tooLarge && loaded.file.text !== undefined && !(renderable && rendered);
  const fail = (err: unknown) => showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true });

  return (
    <div className="vp-item flex-1 min-h-0 flex flex-col relative" data-testid="viewpack-file">
      <div className="vp-item-head flex items-center gap-3 [padding:6px_16px] [border-bottom:1px_solid_var(--border)] [background:var(--bg-header)]">
        <span className="vp-item-path flex-auto min-w-15 overflow-hidden text-ellipsis whitespace-nowrap [font-family:var(--font-code)] [font-size:var(--fs-sm)]" title={absolute}>
          {item.path}
        </span>
        <div className="vw-actions flex-none flex flex-nowrap justify-end items-center gap-1.5 [&_>_button]:whitespace-nowrap">
          {renderable && <RenderedToggle rendered={rendered} onChange={setRendered} label={html ? "HTML" : "Markdown"} />}
          {vscode && (
            <button type="button" className="btn-ghost small" onClick={() => openInEditor(link, file, at?.line).catch(fail)}>
              VS Code 打开
            </button>
          )}
          {!remote && (
            <button type="button" className="btn-ghost small" onClick={() => revealInExplorer(link, file).catch(fail)}>
              在资源管理器中显示
            </button>
          )}
          <button
            type="button"
            className="btn-ghost small"
            title={remote ? `在 ${remote.device} 的任务文件夹里的位置` : undefined}
            onClick={() =>
              void copyText(absolute).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              })
            }
          >
            {copied ? "已复制" : "复制路径"}
          </button>
          {!remote && <MarkButton link={link} file={file} line={at?.line ?? null} sessionId={pack.sessionId} />}
          <button type="button" className="btn-ghost small dim" title={remote ? `从 ${remote.device} 重新取一次（R）` : "重新读取文件（R）"} onClick={() => setReload((n) => n + 1)}>
            重新载入
            <kbd className="gr-key ml-1.5 [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:3px] bg-transparent [color:var(--text-faint)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [button[aria-pressed='true']_&]:[color:var(--text-dim)] [button[aria-pressed='true']_&]:[border-color:var(--border-strong)] [.vw-keys_&]:[margin:0_3px_0_0] [.vp-list-keys_&]:[margin:0_3px_0_0]">R</kbd>
          </button>
        </div>
      </div>
      {item.note && <div className="vp-note [padding:8px_16px] [border-bottom:1px_solid_var(--divider)] [background:var(--panel)] [font-size:var(--fs-sm)] [line-height:1.6] whitespace-pre-wrap">{item.note}</div>}
      {item.highlights.length > 0 && (
        <div className="vp-marks flex gap-1.5 [padding:6px_16px] overflow-x-auto [border-bottom:1px_solid_var(--divider)] [background:var(--panel)]" role="list" aria-label="重点" data-testid="viewpack-marks" ref={bar}>
          {item.highlights.map((h, i) => (
            <button
              key={`${h.line}-${h.endLine ?? ""}-${i}`}
              type="button"
              role="listitem"
              className="vp-mark flex-none max-w-80 inline-flex items-baseline gap-1.5 [padding:3px_8px] [border:1px_solid_color-mix(in_srgb,var(--gr-hl)_55%,transparent)] [border-radius:var(--r-btn)] bg-transparent [color:var(--text)] [font-size:var(--fs-cap)] cursor-pointer aria-pressed:[background:var(--gr-hl-bg)]"
              aria-pressed={i === pressed}
              title={h.note || undefined}
              onClick={() => {
                setFocus(i);
                setPressed(i);
                setClicks((n) => n + 1);
                setRendered(false);
              }}
              data-testid="viewpack-mark"
            >
              <span className="vp-mark-where flex-none [color:var(--gr-hl)] font-semibold tabular-nums">{h.endLine ? `${h.line}–${h.endLine}` : h.line}</span>
              <span className="vp-mark-note overflow-hidden text-ellipsis whitespace-nowrap">{h.note || "（没有说明）"}</span>
            </button>
          ))}
        </div>
      )}
      <div className="vw-file flex-1 min-h-0 flex flex-col relative [background:var(--chat-code-bg,var(--code-bg))] [&[hidden]]:flex [&[hidden]]:absolute [&[hidden]]:inset-0 [&[hidden]]:invisible [&[hidden]]:pointer-events-none [.vp-item_>_&]:flex-1" data-testid="viewer-file">
        {code && loaded.state === "ok" ? (
          <FileReview
            key={`${loaded.file.path}#${reload}`}
            link={link}
            state={state}
            workspace={workspace}
            file={loaded.file}
            line={at?.line}
            endLine={at?.endLine}
            openKey={`${item.id}:${focus}:${clicks}:${nonce}`}
            defaultSession={pack.sessionId}
            active={active}
            highlights={marks}
            onActiveRow={onActiveRow}
          />
        ) : renderable && rendered && loaded.state === "ok" ? (
          <RenderedReview
            key={`${loaded.file.path}#${reload}:${nonce}`}
            link={link}
            workspace={workspace}
            file={loaded.file}
            kind={html ? "html" : "markdown"}
            active={active}
            sessionId={pack.sessionId}
            {...(remote?.key ? { remote: { taskId: remote.taskId, rel: item.path, key: remote.key, host: remote.host } } : {})}
          />
        ) : (
          <div className="vw-content flex-1 min-h-0 flex flex-col">
            <FileContent link={link} file={file} loaded={loaded} rendered={rendered} reload={`${reload}:${nonce}`} />
          </div>
        )}
      </div>
    </div>
  );
}
