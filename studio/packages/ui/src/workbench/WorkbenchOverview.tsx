import type { Session } from "@amo-studio/protocol";
import { needsPerson, relativeTime, SESSION_LOOK } from "../lib/status.js";
import type { ViewContext } from "../shell/views.js";
import { boardTab, pageTab, type WorkbenchTab } from "./dock.js";
import { WorkbenchIcon } from "./WorkbenchIcon.js";
import { WorkbenchStatus } from "./WorkbenchStatus.js";

export function WorkbenchOverview({ context, onOpen }: { context: ViewContext; onOpen(tab: WorkbenchTab): void }) {
  const { state, data } = context;
  const tasks = new Map(state.tasks.filter((task) => !task.archivedAt).map((task) => [task.id, task]));
  const sessions = state.sessions.filter((session) => !session.archivedAt && session.taskId && tasks.has(session.taskId));
  const waiting = sessions.filter((session) => needsPerson(session.status));
  const running = sessions.filter((session) => session.status === "running");
  const recent = [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 12);
  const openSession = (session: Session) => {
    const task = session.taskId ? tasks.get(session.taskId) : undefined;
    if (!task) return;
    onOpen(pageTab({ kind: "task", taskId: task.id, sessionId: session.id }, { kind: "workspace", id: task.workspaceId }));
  };
  const list = (title: string, rows: Session[], empty: string) => (
    <section className="wb-overview-section" aria-label={title}>
      <h2>{title}<span>{rows.length}</span></h2>
      {rows.length ? rows.map((session) => (
        <button type="button" className="wb-overview-row" key={session.id} onClick={() => openSession(session)}>
          <WorkbenchStatus status={session.status} />
          <span><strong>{session.title || "未命名会话"}</strong><small>{tasks.get(session.taskId ?? "")?.title ?? ""}</small></span>
          <span className="wb-overview-status">{SESSION_LOOK[session.status].label}</span>
          <time dateTime={session.updatedAt}>{relativeTime(session.updatedAt)}</time>
        </button>
      )) : <p className="wb-nav-empty">{empty}</p>}
    </section>
  );
  return (
    <div className="wb-overview">
      <header><div><h1>总览</h1><p>看看代理在做什么、哪里需要你处理。</p></div>
        <button type="button" className="btn-primary" onClick={() => onOpen(pageTab({ kind: "new" }, context.scope))}><WorkbenchIcon name="plus" />新建任务</button>
      </header>
      {list("需要你", waiting, "当前没有等待审批或回答的会话。")}
      {(data.openDecisions.length > 0 || data.proposals.length > 0) && <section className="wb-overview-section">
        <button type="button" className="wb-overview-row" onClick={() => onOpen(boardTab())}><WorkbenchIcon name="board" /><span><strong>任务决定与调度提案</strong><small>{data.openDecisions.length} 项决定 · {data.proposals.length} 项提案</small></span><WorkbenchIcon name="right" /></button>
      </section>}
      {list("运行中", running, "当前没有运行中的会话。")}
      {list("最近会话", recent, "新会话会显示在这里。")}
    </div>
  );
}
