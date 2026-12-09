import type { Session } from "@amo-studio/protocol";
import { needsPerson, relativeTime, SESSION_LOOK } from "../lib/status.js";
import type { ViewContext } from "../shell/views.js";
import { boardTab, pageTab, type WorkbenchTab } from "./dock.js";
import { squadOfSession } from "../squads/model.js";
import { WorkbenchIcon } from "./WorkbenchIcon.js";
import { WorkbenchStatus } from "./WorkbenchStatus.js";

export function WorkbenchOverview({ context, onOpen }: { context: ViewContext; onOpen(tab: WorkbenchTab): void }) {
  const { state, data } = context;
  const squads = context.experimental.includes("desk") ? state.squads : undefined;
  const tasks = new Map(state.tasks.filter((task) => !task.archivedAt).map((task) => [task.id, task]));
  const squadIds = new Map(state.sessions.flatMap((session) => {
    const id = squadOfSession(squads, session.id, state.sessions);
    return id ? [[session.id, id] as const] : [];
  }));
  const sessions = state.sessions.filter((session) => !session.archivedAt && (squadIds.has(session.id) || (session.taskId && tasks.has(session.taskId))));
  const waiting = sessions.filter((session) => needsPerson(session.status));
  const running = sessions.filter((session) => session.status === "running");
  const recent = [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 12);
  const openSession = (session: Session) => {
    const squadId = squadIds.get(session.id);
    if (squadId) {
      onOpen(pageTab({ kind: "squad", squadId, sessionId: session.id }, { kind: "all" }));
      return;
    }
    const task = session.taskId ? tasks.get(session.taskId) : undefined;
    if (!task) return;
    onOpen(pageTab({ kind: "task", taskId: task.id, sessionId: session.id }, { kind: "workspace", id: task.workspaceId }));
  };
  const list = (title: string, rows: Session[], empty: string) => (
    <section className="wb-overview-section [margin-block:12px_20px] [&_h2]:flex [&_h2]:items-center [&_h2]:gap-2.5 [&_h2]:[margin:0_0_4px] [&_h2]:[padding:0_6px] [&_h2]:text-[15px] [&_h2_>_span]:text-[11px] [&_h2_>_span]:font-normal [&_h2_>_span]:[color:var(--wb-muted)]" aria-label={title}>
      <h2>{title}<span>{rows.length}</span></h2>
      {rows.length ? rows.map((session) => (
        <button type="button" className="wb-overview-row min-w-0 border-0 [background:none] [color:inherit] [font:inherit] cursor-pointer grid [grid-template-columns:18px_minmax(0,1fr)_auto_auto] items-center gap-2.5 w-full min-h-10.75 [padding:5px_8px] [border-radius:6px] text-left hover:[background:var(--wb-hover)] [&_strong]:block [&_strong]:overflow-hidden [&_strong]:text-ellipsis [&_strong]:whitespace-nowrap [&_small]:block [&_small]:overflow-hidden [&_small]:text-ellipsis [&_small]:whitespace-nowrap [&_time]:[color:var(--wb-muted)] [&_time]:text-[12px] [&_small]:[color:var(--wb-muted)] [&_small]:text-[12px] [@media(max-width:_690px)]:gap-1.5 [@media(max-width:_690px)]:[grid-template-columns:13px_minmax(0,1fr)_auto] @max-[560px]/pane:[grid-template-columns:14px_minmax(0,1fr)_auto] @max-[560px]/pane:gap-2" key={session.id} data-session={session.id} onClick={() => openSession(session)}>
          <WorkbenchStatus status={session.status} />
          <span><strong>{session.title || "未命名会话"}</strong><small>{state.squads?.find((squad) => squad.id === squadIds.get(session.id))?.name ?? tasks.get(session.taskId ?? "")?.title ?? ""}</small></span>
          <span className="wb-overview-status [color:var(--wb-muted)] text-[12px] [@media(max-width:_690px)]:hidden @max-[560px]/pane:hidden">{SESSION_LOOK[session.status].label}</span>
          <time dateTime={session.updatedAt}>{relativeTime(session.updatedAt)}</time>
        </button>
      )) : <p className="wb-nav-empty [margin:5px_6px] [color:var(--wb-muted)] text-[12px]">{empty}</p>}
    </section>
  );
  return (
    <div className="wb-overview w-full max-w-225 [margin:0_auto] [padding:24px_clamp(14px,3vw,35px)] overflow-auto [&_>_header]:flex [&_>_header]:items-center [&_>_header]:justify-between [&_>_header]:gap-3 [&_>_header]:mb-5 [&_>_header_>_button]:flex [&_>_header_>_button]:items-center [&_>_header_>_button]:gap-1.25 [&_>_header_>_button]:flex-none [&_h1]:m-0 [&_>_header_p]:m-0 [&_>_header_p]:[color:var(--wb-muted)] [&_>_header_p]:mt-1 [&_>_header_p]:text-[13px] [&_h1]:text-[22px] [&_h1]:leading-[28px] @max-[560px]/pane:[padding:16px_14px] @max-[560px]/pane:[&_>_header]:flex-col @max-[560px]/pane:[&_>_header]:items-start @max-[560px]/pane:[&_>_header]:gap-2.5 @max-[560px]/pane:[&_>_header]:mb-3">
      <header><div><h1>总览</h1><p>看看代理在做什么、哪里需要你处理。</p></div>
        <button type="button" className="btn-primary" onClick={() => onOpen(pageTab({ kind: "new" }, context.scope))}><WorkbenchIcon name="plus" />新建任务</button>
      </header>
      {list("需要你", waiting, "当前没有等待审批或回答的会话。")}
      {(data.openDecisions.length > 0 || data.proposals.length > 0) && <section className="wb-overview-section [margin-block:12px_20px] [&_h2]:flex [&_h2]:items-center [&_h2]:gap-2.5 [&_h2]:[margin:0_0_4px] [&_h2]:[padding:0_6px] [&_h2]:text-[15px] [&_h2_>_span]:text-[11px] [&_h2_>_span]:font-normal [&_h2_>_span]:[color:var(--wb-muted)]">
        <button type="button" className="wb-overview-row min-w-0 border-0 [background:none] [color:inherit] [font:inherit] cursor-pointer grid [grid-template-columns:18px_minmax(0,1fr)_auto_auto] items-center gap-2.5 w-full min-h-10.75 [padding:5px_8px] [border-radius:6px] text-left hover:[background:var(--wb-hover)] [&_strong]:block [&_strong]:overflow-hidden [&_strong]:text-ellipsis [&_strong]:whitespace-nowrap [&_small]:block [&_small]:overflow-hidden [&_small]:text-ellipsis [&_small]:whitespace-nowrap [&_time]:[color:var(--wb-muted)] [&_time]:text-[12px] [&_small]:[color:var(--wb-muted)] [&_small]:text-[12px] [@media(max-width:_690px)]:gap-1.5 [@media(max-width:_690px)]:[grid-template-columns:13px_minmax(0,1fr)_auto] @max-[560px]/pane:[grid-template-columns:14px_minmax(0,1fr)_auto] @max-[560px]/pane:gap-2" onClick={() => onOpen(boardTab())}><WorkbenchIcon name="board" /><span><strong>任务决定与调度提案</strong><small>{data.openDecisions.length} 项决定 · {data.proposals.length} 项提案</small></span><WorkbenchIcon name="right" /></button>
      </section>}
      {list("运行中", running, "当前没有运行中的会话。")}
      {list("最近会话", recent, "新会话会显示在这里。")}
    </div>
  );
}
