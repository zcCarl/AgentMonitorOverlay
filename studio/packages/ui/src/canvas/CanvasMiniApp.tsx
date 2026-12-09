import { useEffect, useState } from "react";
import { useHostState } from "../host/useHostState.js";
import { CanvasPage } from "./CanvasPage.js";
import { useWaitingQuestions } from "./useCallouts.js";
import { TitleMark, WindowControls, WindowPlaceholder } from "../shell/WindowControls.js";

// 画布小窗 (2026-10-27, 画布审阅 stage 3): a topic's canvas in a small window that stays on top, so the person sees the
// questions and how a review goes while working elsewhere. The cards, their bubbles and the question window work as
// on the workbench's canvas; opening a task or a session goes to the workbench.

const topicOf = () => new URLSearchParams(location.hash.split("?")[1] ?? "").get("topic");

export function CanvasMiniApp() {
  const host = useHostState();
  const [asked, setAsked] = useState(topicOf);
  const [onTop, setOnTop] = useState(true);
  useEffect(() => {
    const onHash = () => setAsked(topicOf());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => void window.amo?.canvasMiniTop?.().then(setOnTop), []);
  const asking = useWaitingQuestions(host.kind === "ready" ? host.link : { url: "", token: "" });
  const live = host.kind === "ready" ? host.state.topics.filter((t) => !t.archivedAt) : [];
  const topic = live.find((t) => t.id === asked) ?? live[0];
  useTitle(topic ? `画布小窗 · ${topic.title}` : "画布小窗");

  // The small window has no maximise button (2026-10-29: it is not maximisable).
  if (host.kind !== "ready")
    return (
      <WindowPlaceholder title="画布小窗" maximize={false}>
        {host.kind === "connecting" ? "正在连接 Host…" : `未连接：${host.reason}`}
      </WindowPlaceholder>
    );
  const { link, state } = host;
  if (!topic)
    return (
      <WindowPlaceholder title="画布小窗" maximize={false}>
        还没有专题。
      </WindowPlaceholder>
    );
  const open = (target: { taskId?: string; sessionId?: string; topicId?: string }) => void window.amo?.openInWorkbench?.(target);
  return (
    <div className="canvas-mini [height:100vh] flex flex-col [background:var(--bg)]" data-testid="canvas-mini">
      {/* The window's title bar (2026-10-29): it drags the window; 最小化 and 关闭 at its right end. */}
      <div className="canvas-mini-bar flex items-center gap-1.5 [padding:6px_8px] [border-bottom:1px_solid_var(--border)] [background:var(--panel)] [--titlebar-h:38px] [&_select]:min-w-0 [&_select]:[max-width:60%] [&_select]:h-6.5 [&_select]:[border-radius:6px] [&_select]:[border:1px_solid_var(--border)] [&_select]:[background:var(--bg)] [&_select]:[color:var(--text)] [&_select]:text-[12.5px] [&_.is-on]:[border-color:var(--primary)] [&_.is-on]:[color:var(--text)] titlebar [-webkit-app-region:drag] select-none [&_:is(button,input,select,textarea,a,label,[title],[role='button'],[contenteditable])]:[-webkit-app-region:no-drag] [&:has(_>_.win-controls)]:pt-0 [&:has(_>_.win-controls)]:pb-0 [&:has(_>_.win-controls)]:pr-0 [&:has(_>_.win-controls)]:[min-height:var(--titlebar-h,44px)] [.mk-head&:has(_>_.win-controls)]:min-h-0">
        <TitleMark />
        <select aria-label="专题" value={topic.id} onChange={(e) => (location.hash = `#canvas-mini?topic=${e.target.value}`)} data-testid="canvas-mini-topic">
          {live.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
              {asking[t.id] ? `（? ${asking[t.id]}）` : ""}
            </option>
          ))}
        </select>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <button type="button" className="btn-ghost small" onClick={() => open({ topicId: topic.id })} title="在工作台打开这张画布（有侧栏和全部操作）" data-testid="canvas-mini-open-main">
          主窗口打开
        </button>
        <button
          type="button"
          className={onTop ? "btn-ghost small is-on" : "btn-ghost small"}
          aria-pressed={onTop}
          onClick={() => void window.amo?.canvasMiniTop?.(!onTop).then(setOnTop)}
          title={onTop ? "现在在其他窗口上面；点一下取消置顶" : "点一下让小窗留在其他窗口上面"}
          data-testid="canvas-mini-top"
        >
          {onTop ? "✓ 置顶" : "置顶"}
        </button>
        <WindowControls maximize={false} />
      </div>
      <CanvasPage
        key={topic.id}
        compact
        link={link}
        topic={topic}
        tasks={state.tasks.filter((t) => t.topicId === topic.id && !t.archivedAt)}
        allTasks={state.tasks}
        topics={state.topics}
        sessions={state.sessions}
        workspaces={state.workspaces}
        profiles={state.profiles}
        onOpenTask={(taskId, sessionId) => open({ taskId, ...(sessionId ? { sessionId } : {}) })}
      />
    </div>
  );
}

/** The window's title follows the topic shown. */
function useTitle(title: string) {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
