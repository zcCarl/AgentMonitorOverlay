import { TaskPage } from "./TaskPage.js";
import { backTo, type ViewDef } from "../shell/views.js";

/** One task: its sessions and conversation, notes, mail, decisions and checklist. "←" returns where it was opened from. */
export const taskView: ViewDef<"task"> = {
  kind: "task",
  render: (view, { link, state, data, dock, setView }) => {
    const task = state.tasks.find((t) => t.id === view.taskId);
    if (!task) return <div className="placeholder [padding:32px_24px] [color:var(--text-dim)] flex flex-col gap-3 items-start [.remote-modal_>_&]:flex-1 [.remote-modal_>_&]:min-h-0 [.remote-modal_>_&]:overflow-y-auto [.remote-modal_>_&]:pr-1">任务不存在或已被删除。</div>;
    const back = backTo(view.back);
    return (
      <TaskPage
        key={`${task.id}:${view.nav ?? 0}`}
        link={link}
        task={task}
        sessions={state.sessions}
        tasks={state.tasks}
        workspaces={state.workspaces}
        topics={state.topics}
        profiles={state.profiles}
        squads={state.squads}
        onSquadJump={(squadId, sessionId) => setView({ kind: "squad", squadId, sessionId, nav: Date.now() })}
        checklist={data.checklist.filter((i) => i.taskId === task.id)}
        {...(view.sessionId ? { initialSessionId: view.sessionId } : {})}
        {...(view.passage ? { passage: view.passage } : {})}
        {...(view.scroll !== undefined ? { restoreScroll: view.scroll } : {})}
        justCreated={!!view.created}
        {...(dock ? { dock } : {})}
        backLabel={back.label}
        onBack={() => setView(back.view)}
      />
    );
  },
};
