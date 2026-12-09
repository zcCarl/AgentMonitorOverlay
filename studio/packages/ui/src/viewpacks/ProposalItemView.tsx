import { useEffect, useMemo, useRef, useState } from "react";
import type { GitFileDiff, GitReviewComment, ProposalViewItem, StateSnapshot, ViewPack, Workspace } from "@amo-studio/protocol";
import { call, copyText, HostApiError, type HostLink } from "../host/client.js";
import { showToast } from "../lib/toast.js";
import { DiffView } from "../gitreview/DiffView.js";
import { dropDraft, newDraftKey, useDraftPlace, useLooseNotes, useWriting } from "../gitreview/drafts.js";
import { changeStarts, cycle, diffRows, step, type DiffMode } from "../gitreview/logic.js";
import { revealRow } from "../gitreview/reveal.js";
import { diffText, useSelectAll } from "../gitreview/selectAll.js";
import { useDiffTokens } from "../gitreview/tokens.js";
import { proposalMessage, type ProposalComment } from "./logic.js";

// A 查看包's 改动预览 (2026-10-23): what the agent proposes a file becomes, shown against the file as Git Review shows
// a change (单栏 / 左右对照, 只看改动 / 完整文件). Nothing on disk changes, so there is no 书签; comments are for this
// look only — kept in the window, sent back to the conversation as one message.

export function ProposalItemView({ link, state, pack, workspace, item, active }: { link: HostLink; state: StateSnapshot; pack: ViewPack; workspace: Workspace; item: ProposalViewItem; active: boolean }) {
  const [diff, setDiff] = useState<GitFileDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [split, setSplit] = useState(false);
  const [mode, setMode] = useState<DiffMode>(item.isNew ? "full" : "changes");
  const draftKey = (rowKey: string) => newDraftKey(`viewpack:${pack.id}`, item.id, rowKey);
  const [comments, setComments] = useLooseNotes<ProposalComment>(`${pack.id}/${item.id}`);
  const [draftAt, setDraftAt] = useDraftPlace<string>(`proposal\u0000${pack.id}\u0000${item.id}`, draftKey);
  // Not copied yet counts too: these are nowhere but in this window.
  useWriting(draftAt !== null || comments.length > 0);
  const [activeRow, setActiveRow] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    call(link, "GET /api/viewpacks/:id/items/:itemId/diff", { id: pack.id, itemId: item.id })
      .then((d) => live && setDiff(d))
      .catch((err: unknown) => live && setError(err instanceof HostApiError ? err.message : String(err)));
    return () => {
      live = false;
    };
  }, [link, pack.id, item.id, item.proposed]);

  const rows = useMemo(() => (diff ? diffRows(diff, mode) : []), [diff, mode]);
  const tokens = useDiffTokens(diff);
  // DiffView draws comments as Review's; these live only here.
  const asComment = (c: ProposalComment): GitReviewComment => ({
    id: c.id,
    workspaceId: workspace.id,
    range: "working",
    path: item.path,
    side: c.side,
    line: c.line,
    lineText: c.lineText,
    note: c.note,
    state: "draft",
    sessionId: null,
    createdAt: "",
    updatedAt: "",
    sentAt: null,
  });
  const placed = useMemo(() => {
    const keys = new Set(rows.filter((r) => r.kind === "line").map((r) => r.key));
    const map = new Map<string, GitReviewComment[]>();
    for (const c of comments) {
      const key = `${c.side}:${c.line}`;
      if (keys.has(key)) map.set(key, [...(map.get(key) ?? []), asComment(c)]);
    }
    return map;
  }, [comments, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const elsewhere = useMemo(() => comments.filter((c) => !placed.has(`${c.side}:${c.line}`)).map(asComment), [comments, placed]); // eslint-disable-line react-hooks/exhaustive-deps

  // Git Review's keys (2026-10-23): e 单栏 ⇄ 左右对照, a / d 只看改动 / 完整文件, n / p (l / ;) between changes,
  // Tab / Shift+Tab between the commented lines, w / s a page; not while typing.
  const scroller = useRef<HTMLDivElement>(null);
  const changeRows = useMemo(() => changeStarts(rows), [rows]);
  const markRows = useMemo(() => rows.flatMap((r, i) => (r.kind === "line" && placed.has(r.key) ? [i] : [])), [rows, placed]);
  useEffect(() => {
    if (!active) return;
    const toRow = (row: number) => {
      setActiveRow(row);
      if (scroller.current) void revealRow(scroller.current, row).then((r) => r?.scrollIntoView({ block: "center" }));
    };
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || el?.closest?.("input, textarea, select, [contenteditable]")) return;
      // Either case: Caps Lock or Shift does not change what a key does (2026-10-23).
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (k === "e") {
        e.preventDefault();
        setSplit((v) => !v);
      } else if (k === "a" || k === "d") {
        e.preventDefault();
        setMode(k === "a" ? "changes" : "full");
      } else if (k === "n" || k === "p" || k === "l" || k === ";") {
        const on = k === "n" || k === "l";
        const to = step(changeRows, activeRow ?? (on ? -1 : rows.length), on ? 1 : -1);
        if (to === null) return;
        e.preventDefault();
        toRow(to);
      } else if (k === "Tab") {
        const to = cycle(markRows, activeRow, e.shiftKey ? -1 : 1);
        if (to === null) return;
        e.preventDefault();
        toRow(to);
      } else if (k === "w" || k === "s") {
        const box = scroller.current;
        if (!box) return;
        e.preventDefault();
        box.scrollBy({ top: (k === "s" ? 1 : -1) * Math.max(40, box.clientHeight - 60) });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, changeRows, markRows, activeRow, rows.length]);
  // Ctrl+A selects the proposed diff only; Ctrl+C copies all of it, marked + / - (as in Git Review, 2026-11-05).
  useSelectAll(active, () => scroller.current?.querySelector<HTMLElement>(".gr-lines") ?? null, () => diffText(rows));

  /** 复制注释 / 复制并关闭 (2026-10-23, in place of 发回会话): the comments as one text, for the person to paste. */
  async function copy(close: boolean) {
    if (!comments.length) return;
    setBusy(true);
    try {
      await copyText(proposalMessage(pack, item, comments));
      showToast({ text: `已复制 ${comments.length} 条批注，可以粘贴给需要的对话或工具。` });
      setComments(() => []);
      if (close) window.close();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="vp-item flex-1 min-h-0 flex flex-col relative" data-testid="viewpack-proposal">
      <div className="vp-item-head flex items-center gap-3 [padding:6px_16px] [border-bottom:1px_solid_var(--border)] [background:var(--bg-header)]">
        <span className="vp-item-path flex-auto min-w-15 overflow-hidden text-ellipsis whitespace-nowrap [font-family:var(--font-code)] [font-size:var(--fs-sm)]">
          {item.path}
          <span className="vp-tag ml-2 [padding:0_6px] [border-radius:var(--r-btn)] [background:var(--tint)] [color:var(--text-dim)] [font-family:var(--font-ui)] [font-size:var(--fs-cap)]">{item.isNew ? "新文件 · 改动预览" : "改动预览"}</span>
        </span>
        <div className="vw-actions flex-none flex flex-nowrap justify-end items-center gap-1.5 [&_>_button]:whitespace-nowrap">
          <div className="gr-seg [.gr-head_>_&]:flex-none inline-flex [border:1px_solid_var(--border-strong)] [border-radius:var(--r-btn)] overflow-hidden [&_button]:[height:var(--ctl-s)] [&_button]:[padding:0_10px] [&_button]:border-0 [&_button]:[background:var(--panel)] [&_button]:[color:var(--text-dim)] [&_button]:[font-size:var(--fs-cap)] [&_button]:cursor-pointer [&_button_+_button]:[border-left:1px_solid_var(--border)] [&_button:hover]:[color:var(--text)] [&_button:hover]:[background:var(--panel-raised)] [&_button[aria-pressed='true']]:[background:var(--selected)] [&_button[aria-pressed='true']]:[color:var(--text)] [&_button[aria-pressed='true']]:font-semibold [&.small_button]:h-5.5 [&.small_button]:[padding:0_8px] [&.small_button]:text-[11.5px] [.vw-head_>_&]:flex-none" role="group" aria-label="范围">
            <button type="button" aria-pressed={mode === "changes"} title="只看改动（A）" onClick={() => setMode("changes")}>
              只看改动
              <kbd className="gr-key ml-1.5 [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:3px] bg-transparent [color:var(--text-faint)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [button[aria-pressed='true']_&]:[color:var(--text-dim)] [button[aria-pressed='true']_&]:[border-color:var(--border-strong)] [.vw-keys_&]:[margin:0_3px_0_0] [.vp-list-keys_&]:[margin:0_3px_0_0]">A</kbd>
            </button>
            <button type="button" aria-pressed={mode === "full"} title="完整文件（D）" onClick={() => setMode("full")}>
              完整文件
              <kbd className="gr-key ml-1.5 [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:3px] bg-transparent [color:var(--text-faint)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [button[aria-pressed='true']_&]:[color:var(--text-dim)] [button[aria-pressed='true']_&]:[border-color:var(--border-strong)] [.vw-keys_&]:[margin:0_3px_0_0] [.vp-list-keys_&]:[margin:0_3px_0_0]">D</kbd>
            </button>
          </div>
          <div className="gr-seg [.gr-head_>_&]:flex-none inline-flex [border:1px_solid_var(--border-strong)] [border-radius:var(--r-btn)] overflow-hidden [&_button]:[height:var(--ctl-s)] [&_button]:[padding:0_10px] [&_button]:border-0 [&_button]:[background:var(--panel)] [&_button]:[color:var(--text-dim)] [&_button]:[font-size:var(--fs-cap)] [&_button]:cursor-pointer [&_button_+_button]:[border-left:1px_solid_var(--border)] [&_button:hover]:[color:var(--text)] [&_button:hover]:[background:var(--panel-raised)] [&_button[aria-pressed='true']]:[background:var(--selected)] [&_button[aria-pressed='true']]:[color:var(--text)] [&_button[aria-pressed='true']]:font-semibold [&.small_button]:h-5.5 [&.small_button]:[padding:0_8px] [&.small_button]:text-[11.5px] [.vw-head_>_&]:flex-none" role="group" aria-label="显示方式" title="E：单栏和左右对照来回切换">
            <button type="button" aria-pressed={!split} onClick={() => setSplit(false)}>
              单栏
            </button>
            <button type="button" aria-pressed={split} onClick={() => setSplit(true)}>
              左右对照
            </button>
            <kbd className="gr-key ml-1.5 [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:3px] bg-transparent [color:var(--text-faint)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [button[aria-pressed='true']_&]:[color:var(--text-dim)] [button[aria-pressed='true']_&]:[border-color:var(--border-strong)] [.vw-keys_&]:[margin:0_3px_0_0] [.vp-list-keys_&]:[margin:0_3px_0_0] gr-seg-key self-center [margin:0_6px]">E</kbd>
          </div>
        </div>
      </div>
      <div className="vp-note [padding:8px_16px] [border-bottom:1px_solid_var(--divider)] [background:var(--panel)] [font-size:var(--fs-sm)] [line-height:1.6] whitespace-pre-wrap vp-note-dim [color:var(--text-dim)]">{item.note ? `${item.note}\n` : ""}这只是预览：磁盘上的文件没有改。批注只在这个窗口里，发回会话后清空。</div>
      <div className="gr-scroll-wrap flex-1 min-h-0 relative flex">
        <div className="gr-scroll flex-1 min-w-0 min-h-0 overflow-auto [background:var(--chat-code-bg)] [&.ruled::-webkit-scrollbar]:w-0 [&.ruled::-webkit-scrollbar]:h-2.5 [&.ruled::-webkit-scrollbar-track]:bg-transparent [&.ruled::-webkit-scrollbar-thumb]:[border:2px_solid_transparent] [&.ruled::-webkit-scrollbar-thumb]:[border-radius:6px] [&:not(amo-x)]:[&.ruled::-webkit-scrollbar-thumb]:[background:color-mix(in_srgb,var(--text)_22%,transparent)_padding-box] [&.ruled::-webkit-scrollbar-thumb:hover]:[background-color:color-mix(in_srgb,var(--text)_38%,transparent)] [&:not(amo-x):not(amo-x)]:[&.ruled::-webkit-scrollbar-corner]:bg-transparent [html_&]:[background:var(--editor-surface)] vp-proposal-scroll" ref={scroller}>
          {error && <div className="gr-notice p-6 [color:var(--text-dim)] [font-size:var(--fs-sm)]">读不到改动：{error}</div>}
          {!diff && !error && <div className="gr-notice p-6 [color:var(--text-dim)] [font-size:var(--fs-sm)]">正在比较…</div>}
          {diff && (
            <DiffView
              diff={diff}
              rows={rows}
              split={split}
              tokens={tokens}
              placed={placed}
              elsewhere={elsewhere}
              showSent={false}
              draftAt={draftAt}
              active={active ? activeRow : null}
              busy={busy}
              draftKey={draftKey}
              onDraft={setDraftAt}
              onActivate={setActiveRow}
              onAdd={(row, note) => {
                setComments((cs) => [...cs, { id: `c${Date.now()}${cs.length}`, side: row.side, line: row.number, lineText: row.line.text, note }]);
                dropDraft(draftKey(row.key));
                setDraftAt(null);
              }}
              onEdit={(id, note) => setComments((cs) => cs.map((c) => (c.id === id ? { ...c, note } : c)))}
              onDelete={(id) => setComments((cs) => cs.filter((c) => c.id !== id))}
              onLocate={() => setMode("full")}
            />
          )}
        </div>
      </div>
      {comments.length > 0 && (
        <div className="vp-send flex items-center gap-2 [padding:8px_16px] [border-top:1px_solid_var(--border)] [background:var(--bg-header)] [font-size:var(--fs-sm)] [&_.field]:max-w-70" data-testid="viewpack-send">
          <span>{comments.length} 条批注</span>
          <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
          <button type="button" className="btn-ghost small" disabled={busy} title={proposalMessage(pack, item, comments)} onClick={() => void copy(false)} data-testid="viewpack-copy">
            复制注释
          </button>
          <button type="button" className="btn-primary small" disabled={busy} onClick={() => void copy(true)} data-testid="viewpack-copy-close">
            复制并关闭
          </button>
        </div>
      )}
    </div>
  );
}
