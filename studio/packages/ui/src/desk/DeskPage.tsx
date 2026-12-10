import type { StateSnapshot } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import type { View } from "../shell/views.js";
import { DeskFrame } from "./DeskFrame.js";
import { openDeskLead } from "./LeadPop.js";
import { ServicesButton } from "./ServicesPanel.js";
import { SquadsButton } from "./SquadsPanel.js";
import { useDesk } from "./useDesk.js";

/**
 * 工作台 (设置 → 测试功能, 2026-12-02, plans/desk.md): the 工作台主控's page.html, the whole page. Its conversation is not
 * beside it any more but the 主控弹窗 (LeadPop.tsx), called up here by 「主控对话」 and anywhere by 「主控」 or Ctrl J (the
 * user 12-02: 主控会话应该有个单独的弹板). Without a 主控 yet it says where to make one.
 */
export function DeskPage({ link, state, setView, front }: { link: HostLink; state: StateSnapshot; setView(view: View): void; /** Not behind another page (R3-21 A: the page is kept). */ front: boolean }) {
  const info = useDesk(link, true);
  const task = info?.taskId ? state.tasks.find((t) => t.id === info.taskId && !t.archivedAt) : undefined;

  if (!info) return <div className="placeholder">正在读取工作台…</div>;
  const folderName = info.folder.split(/[\\/]+/).filter(Boolean).at(-1) ?? info.folder;
  if (!task)
    return (
      <div className="placeholder desk-empty m-auto px-6 text-sm text-muted-foreground" data-testid="desk-empty">
        <p>还没有工作台主控。工作台是整个 AMO 的：主控在 <code>{info.folder}</code> 里工作，写这一页，替你在各个项目里派活。</p>
        <button type="button" className="btn-primary" onClick={() => setView({ kind: "new", desk: true, back: { kind: "desk" } })} data-testid="desk-new">
          新建工作台主控
        </button>
      </div>
    );
  return (
    <section className="desk-page" aria-label="工作台" data-testid="desk-page">
      <div className="desk-main">
        <div className="page-head desk-head flex min-h-10 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-2">
          <span className="page-crumb desk-title">工作台</span>
          <code className="desk-folder" title={info.folder}>
            {folderName}
          </code>
          <span className="min-w-0 flex-1" />
          {/* Only in front: their dialogs are over the whole window, and go when another page comes. */}
          {front && <ServicesButton link={link} folder={info.folder} />}
          {front && <SquadsButton link={link} sessions={state.sessions} onOpen={(squadId, sessionId) => setView({ kind: "squad", squadId, sessionId })} />}
          <button type="button" className="btn-ghost small" onClick={openDeskLead} title="和主控对话（任何页面都可以按 Ctrl J 或点左栏「工作台」旁边的「主控」）" data-testid="desk-chat-open">
            主控对话
          </button>
        </div>
        {/* Another folder is another 工作台: its page starts anew. */}
        <DeskFrame key={info.folder} link={link} info={info} front={front} sessions={state.sessions} onOpen={(taskId, sessionId) => setView({ kind: "task", taskId, ...(sessionId ? { sessionId } : {}), back: { kind: "desk" } })} />
      </div>
    </section>
  );
}
