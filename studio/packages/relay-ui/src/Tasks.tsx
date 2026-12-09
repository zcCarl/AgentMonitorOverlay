import { useEffect, useState } from "react";
import { Avatar, timeText, waitedText, Who } from "./bits.js";
import { Check, Dialog, Field, PersonPick, StatusPick } from "./Dialog.js";
import { DropZone, FileRow, FileViewer, PickFiles, useUpload } from "./Files.js";
import { copyText, shell } from "./env.js";
import { Markdown } from "./Markdown.js";
import { errorText } from "./Messages.js";
import { useSession, type Session } from "./session.js";
import { writeUsageFile } from "./usageFile.js";
import { SessionView } from "./SessionView.js";
import { ARCHIVABLE, TASK_STATUSES, taskPrompt, unlistedNames, type TaskEvent, type TaskSession, type TaskStatus, type TaskView, type TeamSettings, type ThreadView } from "./shared.js";

// Team tasks (stage 2b, plans/done/relay-tasks.md), in AMO Studio's shapes: a board of cards in four columns (Studio
// board.css), a task page with its list on the left — 概要, 记录, the sessions under it (Studio task.css) — and the
// dialogs: 流转 (also 接手任务 from a session), a new task, 流程速查 and the team's settings.

export type TaskFilter = { kind: "mine" } | { kind: "created" } | { kind: "all" } | { kind: "holder"; name: string };
export const filterLabel = (f: TaskFilter) => (f.kind === "mine" ? "我手里的" : f.kind === "created" ? "我创建的" : f.kind === "all" ? "全部任务" : `${f.name} 手里的`);
export const matches = (t: TaskView, f: TaskFilter, me: string) => (f.kind === "mine" ? t.holder === me : f.kind === "created" ? t.creator === me : f.kind === "holder" ? t.holder === f.name : true);

const stChip = (s: TaskStatus) => <span className={`chip st-${s}`}>{s}</span>;

export function Board({ session, filter, onOpen, toast }: { session: Session; filter: TaskFilter; onOpen: (id: string) => void; toast: (t: string) => void }) {
  const { tasks } = useSession(session);
  const me = session.me.name;
  const [showArchived, setShowArchived] = useState(false);
  const list = tasks.filter((t) => matches(t, filter, me));
  const archived = list.filter((t) => t.archived).length;
  return (
    <section className="view flex-1 min-w-0 min-h-0 flex flex-col [&.session-view]:flex-row relative board-wrap overflow-auto [background:var(--bg)]">
      <div className="board-head flex items-center gap-3 [padding:14px_24px_0] [&_h1]:m-0 [&_h1]:[font-family:var(--font-display)] [&_h1]:[font-size:var(--fs-h2)]">
        <h1>{filterLabel(filter)}</h1>
        <span className="grow flex-1 [.group-box_&]:min-w-0 [.group-box_&]:flex [.group-box_&]:flex-col [.group-box_&]:gap-0.25 [.float-head_&]:flex-1" />
        {archived > 0 && (
          <button type="button" className="tb-btn [border-color:transparent] bg-transparent [color:var(--text-dim)] [padding:0_8px] enabled:hover:[background:var(--chip)] enabled:hover:[color:var(--text)] small [button&]:[padding:0_9px]" onClick={() => setShowArchived(!showArchived)}>
            {showArchived ? "收起已归档" : `已归档 ${archived}`}
          </button>
        )}
      </div>
      <div className="board">
        {TASK_STATUSES.map((st) => {
          const col = list.filter((t) => t.status === st && (!t.archived || showArchived));
          return (
            <section key={st} className="column flex flex-col gap-2.5" aria-label={st}>
              <div className="column-head">
                <span className="column-name font-bold">{st}</span>
                <span className="column-count">{col.length}</span>
              </div>
              {col.map((t) => (
                <TaskCard key={t.id} task={t} me={me} onOpen={onOpen} onArchive={() => void archive(session, t, toast)} />
              ))}
              {!col.length && <div className="empty-col p-3.5 [border:1px_dashed_var(--border)] [border-radius:var(--r-l)] [color:var(--text-faint)] [font-size:var(--fs-cap)] text-center">没有</div>}
            </section>
          );
        })}
      </div>
    </section>
  );
}

async function archive(session: Session, t: TaskView, toast: (t: string) => void, archived = true) {
  try {
    await session.client.archiveTask(t.id, archived);
    toast(archived ? "已归档：看板右上角「已归档」里能找到" : "已放回看板");
  } catch (err) {
    toast(errorText(err));
  }
}

function TaskCard({ task, me, onOpen, onArchive }: { task: TaskView; me: string; onOpen: (id: string) => void; onArchive: () => void }) {
  const live = task.sessions.filter((s) => s.state !== "done");
  const mine = live.filter((s) => s.waitingOn === me).length;
  return (
    <div className={`card text-left [padding:12px_14px] [border-radius:var(--r-l)] [border:1px_solid_var(--border)] [background:var(--panel)] [color:var(--text)] cursor-pointer flex flex-col gap-2 hover:[border-color:var(--border-strong)] [&.mine]:[box-shadow:inset_3px_0_0_var(--primary)] [&.archived]:[opacity:0.7] ${task.holder === me ? "mine" : ""} ${task.archived ? "archived" : ""}`} role="button" tabIndex={0} onClick={() => onOpen(task.id)} onKeyDown={(e) => e.key === "Enter" && onOpen(task.id)}>
      <div className="card-where flex items-center gap-1.5 [font-size:var(--fs-cap)] [color:var(--text-dim)]">
        <Avatar name={task.holder} small />
        <span className="card-holder [color:var(--primary)] font-semibold">{task.holder === me ? "在我手里" : <>在 <Who name={task.holder} /> 手里</>}</span>
        {task.unseen && <span className="chip attn">刚交给你</span>}
      </div>
      <div className="card-title [font-family:var(--font-display)] font-semibold [font-size:var(--fs-title)] [line-height:1.35] wrap-anywhere">{task.title}</div>
      <div className={`card-status flex items-center gap-2 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&.attn]:[color:var(--attention)] [&.attn]:font-semibold ${mine ? "attn" : ""}`}>
        <span className={`dot w-1.75 h-1.75 [border-radius:50%] flex-none [background:var(--muted-dot)] [&.on]:[background:var(--running)] [&.run]:[background:var(--running)] [&:not(amo-x)]:[&.attn]:[background:var(--attention)] [&:not(amo-x)]:[&.done]:bg-transparent [&.done]:[box-shadow:inset_0_0_0_1.5px_var(--muted-dot)] [&:not(amo-x)]:[&.st-待处理]:[background:var(--attention)] [&:not(amo-x):not(amo-x)]:[&.st-开发中]:[background:var(--primary)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已完成]:[background:var(--running)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已搁置]:[background:var(--muted-dot)] [.av-dot_&]:absolute [.av-dot_&]:-right-0.25 [.av-dot_&]:-bottom-0.25 [.av-dot_&]:w-2.75 [.av-dot_&]:h-2.75 [.av-dot_&]:[border:2px_solid_var(--bg-nav)] [.list-row_&]:flex-none ${mine ? "attn" : live.length ? "run" : ""}`} />
        {live.length ? `${live.length} 个会话进行中${mine ? ` · ${mine} 个等你` : ""}` : "没有进行中的会话"}
      </div>
      <div className="card-meta flex items-center gap-2 [font-size:var(--fs-cap)] [color:var(--text-faint)] [min-height:var(--ctl-s)]">
        <span>
          {task.creator} 创建 · {timeText(task.createdAt)}
        </span>
        <span className="grow flex-1 [.group-box_&]:min-w-0 [.group-box_&]:flex [.group-box_&]:flex-col [.group-box_&]:gap-0.25 [.float-head_&]:flex-1" />
        {!task.archived && ARCHIVABLE.includes(task.status) && (
          <button
            type="button"
            className="small"
            onClick={(e) => {
              e.stopPropagation();
              onArchive();
            }}
          >
            归档
          </button>
        )}
        {task.archived && <span className="chip">已归档</span>}
      </div>
    </div>
  );
}

/** 概要, 记录, or a session under the task (its id). */
export type TaskPane = "overview" | "log" | string;

export function TaskPage(props: {
  session: Session;
  task: TaskView;
  pane: TaskPane;
  onPane: (p: TaskPane) => void;
  onBack: () => void;
  toast: (t: string) => void;
  onNewSession: (taskId: string) => void;
  onTransfer: (task: TaskView, thread?: ThreadView) => void;
}) {
  const { session, task, toast } = props;
  const { threads, members, settings } = useSession(session);
  const me = session.me.name;
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [editing, setEditing] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const { upload, busy: uploading } = useUpload(session, { taskId: task.id }, toast);

  // 记录: loaded with the page and again whenever the task moves.
  useEffect(() => {
    let alive = true;
    session.client
      .task(task.id)
      .then((r) => alive && setEvents(r.events))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [session, task.id, task.updatedAt]);
  // On screen with the window in front: a hand-over to me is seen.
  useEffect(() => {
    if (!task.unseen) return;
    const see = () => document.hasFocus() && session.seeTask(task.id);
    see();
    window.addEventListener("focus", see);
    return () => window.removeEventListener("focus", see);
  }, [session, task.id, task.unseen]);

  const copyPrompt = async () => {
    const hookup = shell ? await shell.mcp().catch(() => null) : null;
    const written = await writeUsageFile(session);
    await copyText(taskPrompt(task, events, { me, role: session.me.role, members, cli: hookup?.cli, flow: settings.flow }, written?.file));
    toast(written ? "已复制任务提示词：任务内容 + 用法文件的位置，贴给 AI 就能开始" : "已复制任务提示词：任务内容 + 团队流程 + 用法，贴给 AI 就能开始");
  };

  const decisions = events.filter((e) => e.kind === "decision");
  const open = task.sessions.filter((s) => s.state !== "done");
  let content;
  if (props.pane === "overview") {
    content = (
      <div className="pane">
        {editing ? (
          <TaskEditor session={session} task={task} onDone={() => setEditing(false)} toast={toast} />
        ) : (
          <>
            <h3>
              说明
              <button type="button" className="link tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5" onClick={() => setEditing(true)}>
                编辑
              </button>
            </h3>
            {task.description.trim() ? <Markdown source={task.description} /> : <div className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">还没写说明。</div>}
          </>
        )}
        <h3>决策</h3>
        {decisions.map((e) => (
          <div key={e.id} className="box-row flex items-center gap-2.5 w-full h-auto [padding:9px_12px] [border:1px_solid_var(--border)] [border-radius:var(--r-l)] [background:var(--panel)] mb-1.5 [font-size:var(--fs-sm)] text-left whitespace-normal [button&:hover:not(:disabled)]:[border-color:var(--border-strong)] [button&:hover:not(:disabled)]:[background:var(--panel)] [&_b]:font-semibold [&.dec]:[border-left:3px_solid_var(--running)] dec">
            ✓ {e.text}
            <span className="grow flex-1 [.group-box_&]:min-w-0 [.group-box_&]:flex [.group-box_&]:flex-col [.group-box_&]:gap-0.25 [.float-head_&]:flex-1" />
            <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">
              {e.actor} · {timeText(e.at)}
            </span>
          </div>
        ))}
        {!decisions.length && <div className="hint [margin:6px_0_0] [padding:8px_12px] [border:1px_dashed_var(--border)] [border-radius:var(--r-l)] [font-size:var(--fs-cap)] [color:var(--text-faint)]">还没有。会话里的回复（逐条回答和结论）会自动记到这里。</div>}
        <h3>
          文件
          <PickFiles small label={uploading ? "上传中…" : "上传文件"} disabled={uploading} onFiles={(fl) => void upload(fl)} />
        </h3>
        {task.files.map((f) => (
          <FileRow key={f.id} file={f} onOpen={setViewing} />
        ))}
        <div className="hint [margin:6px_0_0] [padding:8px_12px] [border:1px_dashed_var(--border)] [border-radius:var(--r-l)] [font-size:var(--fs-cap)] [color:var(--text-faint)]">把文件拖到这页上传（最多 20 MB）；AI 用 relay_file_put 传本机文件。同名再传就是新版本，打开文件可以批注。</div>
        <h3>进行中的会话</h3>
        {open.map((s) => (
          <button key={s.id} type="button" className="box-row flex items-center gap-2.5 w-full h-auto [padding:9px_12px] [border:1px_solid_var(--border)] [border-radius:var(--r-l)] [background:var(--panel)] mb-1.5 [font-size:var(--fs-sm)] text-left whitespace-normal [button&:hover:not(:disabled)]:[border-color:var(--border-strong)] [button&:hover:not(:disabled)]:[background:var(--panel)] [&_b]:font-semibold [&.dec]:[border-left:3px_solid_var(--running)]" onClick={() => props.onPane(s.id)}>
            <b>{s.title}</b>
            <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">
              {s.from}
              {s.byAi ? " 的 AI" : ""} → {s.to}
            </span>
            <span className="grow flex-1 [.group-box_&]:min-w-0 [.group-box_&]:flex [.group-box_&]:flex-col [.group-box_&]:gap-0.25 [.float-head_&]:flex-1" />
            <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">{briefState(s)}</span>
          </button>
        ))}
        {!open.length && <div className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">没有。点左边「会话」旁的 ＋ 在这个任务下发一个。</div>}
      </div>
    );
  } else if (props.pane === "log") {
    content = (
      <div className="pane">
        <h3>记录</h3>
        <ul className="log">
          {[...events].reverse().map((e) => (
            <li key={e.id}>
              <span className="t">{timeText(e.at)}</span>
              <span>
                {e.kind === "decision" ? (
                  <div className="d">决策：{e.text}</div>
                ) : (
                  <>
                    {e.actor}
                    {e.via.kind === "ai" && !e.text.startsWith("的 AI") ? " 的 AI" : ""} {e.text}
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  } else {
    const thread = threads.find((t) => t.id === props.pane);
    const brief = task.sessions.find((s) => s.id === props.pane);
    content = thread ? (
      <SessionView key={thread.id} session={session} thread={thread} toast={toast} embedded onTakeover={(t) => props.onTransfer(task, t)} />
    ) : (
      <div className="placeholder m-auto text-center [color:var(--text-dim)] max-w-110 p-6 [&_h2]:[font-family:var(--font-display)] [&_h2]:[color:var(--text)] [&_h2]:[font-size:var(--fs-h2)] [.avatar&]:[background:var(--muted-dot)] [&_p]:[line-height:1.7]">
        <h2>{brief?.title ?? "会话"}</h2>
        <p>
          这是 {brief?.from} 和 {brief?.to} 之间的会话，{brief ? briefState(brief) : ""}。内容只有他们两人能看；结论会记进这个任务的决策。
        </p>
      </div>
    );
  }

  const navRow = (p: TaskPane, label: string, n?: number) => (
    <button type="button" className="nav-row w-full h-8 flex justify-between items-center gap-2 [padding:0_8px] border-0 [border-radius:var(--r-m)] [font-size:var(--fs-body)] text-left bg-transparent enabled:hover:[background:var(--chip)] [&[aria-current='true']]:[background:var(--selected)] [&[aria-current='true']]:font-semibold [&[aria-current='true']:hover]:[background:var(--selected)] [&[aria-current='true']:hover]:font-semibold [&_.name]:flex-1 [&_.name]:min-w-0 [&_.name]:overflow-hidden [&_.name]:text-ellipsis [&_.name]:whitespace-nowrap [&_.name]:flex [&_.name]:items-center [&_.name]:gap-2 [&_.count]:[color:var(--text-faint)] [&_.count]:[font-size:var(--fs-cap)] [&_.count]:[font-family:var(--font-code)] [&:not(amo-x)]:[&_.count]:font-normal" aria-current={props.pane === p ? "true" : undefined} onClick={() => props.onPane(p)}>
      <span className="name">{label}</span>
      {n !== undefined && <span className="count">{n}</span>}
    </button>
  );
  return (
    <section className="view flex-1 min-w-0 min-h-0 flex flex-col [&.session-view]:flex-row relative">
      <header className="page-head flex items-center gap-3 [border-bottom:1px_solid_var(--border)] [&.with-tabs]:[border-bottom:none] [&.with-tabs]:pb-1 min-h-15 [padding:10px_16px_10px_20px] [background:var(--panel)]">
        <div className="head-main flex-1 min-w-0 flex flex-col gap-0.5">
          <div className="page-crumb [font-size:var(--fs-cap)] [color:var(--text-dim)] [&_button.link]:[font-size:var(--fs-cap)]">
            <button type="button" className="link" onClick={props.onBack}>
              任务
            </button>{" "}
            / {task.creator} 创建
          </div>
          <h1 className="head-title m-0 [font-family:var(--font-display)] [line-height:1.3] overflow-hidden text-ellipsis whitespace-nowrap text-[18px] font-semibold [.head-title-row_&]:min-w-0">{task.title}</h1>
          <div className="head-meta flex items-center flex-wrap [color:var(--text-dim)] [gap:4px_8px] [font-size:var(--fs-cap)] [&_code.branch]:ml-1">
            {stChip(task.status)}
            <span>
              在 <b>{task.holder}</b> 手里
            </span>
            {task.archived && <span className="chip">已归档</span>}
          </div>
        </div>
        <div className="head-actions flex items-center gap-1.5 flex-none flex-wrap justify-end">
          <button type="button" onClick={() => void copyPrompt()} title="任务内容 + 团队流程 + 用法，贴给 AI 就能开始">
            复制任务提示词
          </button>
          {task.archived ? (
            <button type="button" onClick={() => void archive(session, task, toast, false)}>
              放回
            </button>
          ) : (
            ARCHIVABLE.includes(task.status) && (
              <button type="button" onClick={() => void archive(session, task, toast)}>
                归档
              </button>
            )
          )}
          <button type="button" className="primary" onClick={() => props.onTransfer(task)}>
            流转…
          </button>
        </div>
      </header>
      <div className="task-body flex-1 flex min-h-0">
        <aside className="session-list [flex:0_0_250px] [border-right:1px_solid_var(--border)] p-2.5 flex flex-col gap-0.5 overflow-y-auto [background:var(--panel-raised)]">
          {navRow("overview", "概要")}
          {navRow("log", "记录", events.length)}
          <div className="nav-label flex items-center gap-2 [font-family:var(--font-display)] font-semibold [font-size:var(--fs-cap)] [color:var(--text-dim)] [letter-spacing:var(--ls-label)] [padding:14px_8px_6px] first:pt-0.5 [&_.rule]:flex-1 [&_.rule]:h-0.25 [&_.rule]:[background:var(--border)] [&_.count]:[font-family:var(--font-code)] [&_.count]:[letter-spacing:0] [&_.count]:[color:var(--text-faint)] [&_.count]:font-normal [.notes-pane_&]:[padding:0_0_2px]">
            会话<span className="count">{task.sessions.length}</span>
            <span className="rule" />
            <button type="button" className="x [button&]:h-7 [button&]:w-7 [button&]:p-0 [button&]:border-0 [button&]:bg-transparent [button&]:[color:var(--text-dim)] [button&]:text-[18px] [button&]:[line-height:1] [button&:hover:not(:disabled)]:[background:var(--chip)] [button&:hover:not(:disabled)]:[color:var(--text)] small-x w-5.5 h-5.5 text-[15px]" title="在这个任务下新建会话" onClick={() => props.onNewSession(task.id)}>
              ＋
            </button>
          </div>
          {task.sessions.map((s) => (
            <button key={s.id} type="button" className="srow relative flex flex-col gap-0.5 w-full h-auto border-0 bg-transparent text-left whitespace-normal enabled:hover:[background:var(--chip)] flex-none [padding:8px_10px] [border-radius:var(--r-l)] enabled:hover:border-0 [&[aria-current='true']]:[background:var(--selected)] [&[aria-current='true']]:[box-shadow:none] [&[aria-current='true']:hover]:[background:var(--selected)] [&[aria-current='true']:hover]:[box-shadow:none] [.person-view_&]:[border:1px_solid_var(--border)] [.person-view_&]:mb-1.5" aria-current={props.pane === s.id ? "true" : undefined} onClick={() => props.onPane(s.id)}>
              <div className="srow-top flex items-center gap-2 min-w-0">
                <span className={`dot w-1.75 h-1.75 [border-radius:50%] flex-none [background:var(--muted-dot)] [&.on]:[background:var(--running)] [&.run]:[background:var(--running)] [&:not(amo-x)]:[&.attn]:[background:var(--attention)] [&:not(amo-x)]:[&.done]:bg-transparent [&.done]:[box-shadow:inset_0_0_0_1.5px_var(--muted-dot)] [&:not(amo-x)]:[&.st-待处理]:[background:var(--attention)] [&:not(amo-x):not(amo-x)]:[&.st-开发中]:[background:var(--primary)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已完成]:[background:var(--running)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已搁置]:[background:var(--muted-dot)] [.av-dot_&]:absolute [.av-dot_&]:-right-0.25 [.av-dot_&]:-bottom-0.25 [.av-dot_&]:w-2.75 [.av-dot_&]:h-2.75 [.av-dot_&]:[border:2px_solid_var(--bg-nav)] [.list-row_&]:flex-none ${s.state === "done" ? "done" : s.waitingOn === me ? "attn" : "run"}`} />
                <span className="srow-title flex-1 min-w-0 whitespace-nowrap overflow-hidden text-ellipsis [.srow.unread_&]:font-bold [.srow[aria-current='true']_&]:font-bold [font-size:var(--fs-sm)] font-semibold">{s.title}</span>
                {s.byAi && <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)] ai">AI</span>}
              </div>
              <div className="srow-meta flex items-center gap-1.5 min-w-0 pl-3.75 [font-size:var(--fs-cap)] [color:var(--text-faint)] [&_.t]:min-w-0 [&_.t]:whitespace-nowrap [&_.t]:overflow-hidden [&_.t]:text-ellipsis [&_.warn]:[color:var(--attention)] [&_.warn]:font-semibold">
                <span className={`t ${s.waitingOn === me && s.state !== "done" ? "warn" : ""}`}>{briefState(s)}</span>
              </div>
            </button>
          ))}
          {!task.sessions.length && <div className="nav-empty [padding:4px_8px_8px] [font-size:var(--fs-cap)] [color:var(--text-faint)]">还没有会话。</div>}
        </aside>
        <DropZone className="content flex-1 min-w-0 flex flex-col min-h-0 [background:var(--panel)]" onFiles={(fl) => void upload(fl)}>
          {content}
        </DropZone>
      </div>
      {viewing && <FileViewer session={session} fileId={viewing} onClose={() => setViewing(null)} toast={toast} />}
    </section>
  );
}

function briefState(s: TaskSession): string {
  if (s.state === "done") return "已完成";
  if (s.state === "open") return `在 ${s.to} 手里`;
  return `已返回给 ${s.from}${s.byAi ? " 的 AI" : ""}`;
}

function TaskEditor({ session, task, onDone, toast }: { session: Session; task: TaskView; onDone: () => void; toast: (t: string) => void }) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [status, setStatus] = useState<TaskStatus>(task.status);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await session.client.updateTask(task.id, { title: title.trim(), description, status });
      onDone();
    } catch (err) {
      toast(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fields flex flex-col gap-3.5 editor mt-1">
      <Field label="标题">
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="说明" hint="Markdown">
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={10} />
      </Field>
      <Field label="状态" hint="换人用「流转…」">
        <StatusPick value={status} onChange={setStatus} />
      </Field>
      <div className="row-end flex justify-end gap-2 [&_button]:h-8 [&_button]:min-w-19">
        <button type="button" onClick={onDone}>
          取消
        </button>
        <button type="button" className="primary" disabled={busy || !title.trim()} onClick={() => void save()}>
          保存
        </button>
      </div>
    </div>
  );
}

/** 流转 — or 接手任务 from a session (`thread`): then the session is answered (when it needs a reply) or closed too. */
export function TransferDialog({ session, task, thread, onClose, toast }: { session: Session; task: TaskView; thread?: ThreadView; onClose: () => void; toast: (t: string) => void }) {
  const me = session.me.name;
  const { members } = useSession(session);
  const [to, setTo] = useState(thread ? me : task.holder);
  const [status, setStatus] = useState<TaskStatus>(thread ? "开发中" : task.status);
  const [reason, setReason] = useState("");
  const [withSession, setWithSession] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const r = thread?.request;
  const asker = r ? `${r.from}${r.byAi ? " 的 AI" : ""}` : "";
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const t = await session.client.transferTask(task.id, { to, status, reason: reason.trim(), threadId: thread?.id, closeSession: thread ? withSession : undefined });
      onClose();
      toast(t.holder === me ? `「${t.title}」现在在你手里` : `已流转给 ${t.holder}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={thread ? "接手任务" : "流转任务"}
      sub={`「${task.title}」现在在 ${task.holder} 手里 · ${task.status}`}
      onClose={onClose}
      wide
      foot={
        <>
          <span className="foot-note mr-auto [font-size:var(--fs-cap)] [color:var(--text-faint)] min-w-0">会写进任务记录，新的持有人会在待处理里收到</span>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void go()}>
            {thread ? "接手" : "流转"}
          </button>
        </>
      }
    >
      <Field label="交给">
        <PersonPick people={members.filter((m) => !unlistedNames(members, me).has(m.name)).map((m) => m.name)} value={to} onChange={setTo} me={me} label="交给" />
      </Field>
      <Field label="新状态">
        <StatusPick value={status} onChange={setStatus} />
      </Field>
      <Field label="原因" hint="写清楚为什么、接下来谁做什么">
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="比如：涉及武器底层，我来改接口" autoFocus />
      </Field>
      {thread && r && (
        <Check checked={withSession} onChange={setWithSession}>
          {r.to === me && r.needsReply ? `同时回复会话「${thread.title}」，告诉 ${asker} 我已接手（会话回到发起方，由对方标记完成）` : `同时结束会话「${thread.title}」`}
        </Check>
      )}
      {error && <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&:not(amo-x)]:[&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] error [.notice&]:[border-color:var(--error-border)] [.strip&:hover:not(:disabled)]:[background:var(--error-bg)]">{error}</div>}
    </Dialog>
  );
}

export function NewTaskDialog({ session, onClose, onMade }: { session: Session; onClose: () => void; onMade: (id: string) => void }) {
  const me = session.me.name;
  const { members } = useSession(session);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [holder, setHolder] = useState(me);
  const [status, setStatus] = useState<TaskStatus>("开发中");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      const t = await session.client.createTask({ title: title.trim(), description, holder, status });
      onMade(t.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="新建团队任务"
      onClose={onClose}
      wide
      foot={
        <>
          <span className="foot-note mr-auto [font-size:var(--fs-cap)] [color:var(--text-faint)] min-w-0">建好后可以传文件进来，再「复制任务提示词」贴给 AI 初审</span>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" disabled={busy || !title.trim()} onClick={() => void make()}>
            新建
          </button>
        </>
      }
    >
      <Field label="标题">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="比如：加特林" autoFocus />
      </Field>
      <Field label="说明" hint="Markdown：要做什么、目标、范围；以后可以改">
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={6} />
      </Field>
      <Field label="持有人">
        <PersonPick people={members.filter((m) => !unlistedNames(members, me).has(m.name)).map((m) => m.name)} value={holder} onChange={setHolder} me={me} label="持有人" />
      </Field>
      <Field label="状态">
        <StatusPick value={status} onChange={setStatus} />
      </Field>
      {error && <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&:not(amo-x)]:[&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] error [.notice&]:[border-color:var(--error-border)] [.strip&:hover:not(:disabled)]:[background:var(--error-bg)]">{error}</div>}
    </Dialog>
  );
}

const COMMANDS: Array<[string, string]> = [
  ["初审任务", "用 amo-relay 的 relay_task_get 读任务 <taskId> 和附件，按团队流程初审；需要别人确认的点，用 relay_session_open 在这个任务下发会话（带 taskId），问题里带上推进方式。"],
  ["取回回复", "用 relay_queue 看有没有返回给我的会话，用 relay_session_get 取回复和批注，按团队流程继续；处理完用 relay_session_reply 继续追问（then: \"ask\"）或标记完成（then: \"done\"）。"],
  ["送去终审", "开发完成后用 relay_task_transfer 把任务流转给程序终审，状态写「待处理」，原因里写清改了什么、在哪个分支。"],
];

/** 流程速查: phrases to paste into an AI or a reply — 推进方式 and the like, the usual commands, the whole flow. */
export function FlowDialog({ settings, onClose, toast }: { settings: TeamSettings; onClose: () => void; toast: (t: string) => void }) {
  const kw = (label: string, text: string) => (
    <div className="kw flex items-start gap-2.5 [padding:8px_12px] [border:1px_solid_var(--border)] [border-radius:var(--r-l)] [background:var(--panel-raised)] [&_.tx]:flex-1 [&_.tx]:min-w-0 [&_.tx]:[font-size:var(--fs-sm)] [&_.tx_small]:block [&_.tx_small]:[color:var(--text-faint)] [&_.tx_small]:[font-size:var(--fs-cap)] [&_.tx_small]:mt-0.5" key={label}>
      <div className="tx">
        {label}
        {label !== text && <small>{text.length > 120 ? `${text.slice(0, 120)}…` : text}</small>}
      </div>
      <button type="button" className="small" onClick={() => void copyText(text).then(() => toast("已复制"))}>
        复制
      </button>
    </div>
  );
  return (
    <Dialog
      title="流程速查"
      sub="推进时随手复制，贴给 AI 或写进回复；内容在「设置」里改，全队共用"
      onClose={onClose}
      wide
      foot={
        <button type="button" className="primary" onClick={onClose}>
          好
        </button>
      }
    >
      <div className="kw-group [font-family:var(--font-display)] font-semibold [font-size:var(--fs-cap)] [color:var(--text-dim)] [letter-spacing:var(--ls-label)] [margin:4px_0_-8px]">推进方式和常用说法</div>
      {settings.keywords.map((k) => kw(k, k))}
      {!settings.keywords.length && <div className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">还没有，在设置里加。</div>}
      <div className="kw-group [font-family:var(--font-display)] font-semibold [font-size:var(--fs-cap)] [color:var(--text-dim)] [letter-spacing:var(--ls-label)] [margin:4px_0_-8px]">常用指令（贴给 AI）</div>
      {COMMANDS.map(([l, t]) => kw(l, t))}
      <div className="kw-group [font-family:var(--font-display)] font-semibold [font-size:var(--fs-cap)] [color:var(--text-dim)] [letter-spacing:var(--ls-label)] [margin:4px_0_-8px]">团队流程</div>
      {kw("整段团队流程", settings.flow)}
    </Dialog>
  );
}

/** A task handed to me, in 待处理. */
export function HandedRow({ task, current, onOpen }: { task: TaskView; current: boolean; onOpen: (id: string) => void }) {
  const h = task.handoff!;
  return (
    <button type="button" className="srow relative flex flex-col gap-0.5 w-full h-auto border-0 bg-transparent text-left whitespace-normal enabled:hover:[background:var(--chip)] flex-none [padding:8px_10px] [border-radius:var(--r-l)] enabled:hover:border-0 [&[aria-current='true']]:[background:var(--selected)] [&[aria-current='true']]:[box-shadow:none] [&[aria-current='true']:hover]:[background:var(--selected)] [&[aria-current='true']:hover]:[box-shadow:none] [.person-view_&]:[border:1px_solid_var(--border)] [.person-view_&]:mb-1.5 unread" aria-current={current ? "true" : undefined} onClick={() => onOpen(task.id)}>
      <div className="srow-top flex items-center gap-2 min-w-0">
        <span className="dot w-1.75 h-1.75 [border-radius:50%] flex-none [background:var(--muted-dot)] [&.on]:[background:var(--running)] [&.run]:[background:var(--running)] [&:not(amo-x)]:[&.attn]:[background:var(--attention)] [&:not(amo-x)]:[&.done]:bg-transparent [&.done]:[box-shadow:inset_0_0_0_1.5px_var(--muted-dot)] [&:not(amo-x)]:[&.st-待处理]:[background:var(--attention)] [&:not(amo-x):not(amo-x)]:[&.st-开发中]:[background:var(--primary)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已完成]:[background:var(--running)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已搁置]:[background:var(--muted-dot)] [.av-dot_&]:absolute [.av-dot_&]:-right-0.25 [.av-dot_&]:-bottom-0.25 [.av-dot_&]:w-2.75 [.av-dot_&]:h-2.75 [.av-dot_&]:[border:2px_solid_var(--bg-nav)] [.list-row_&]:flex-none attn" />
        <span className="srow-title flex-1 min-w-0 whitespace-nowrap overflow-hidden text-ellipsis [.srow.unread_&]:font-bold [.srow[aria-current='true']_&]:font-bold [font-size:var(--fs-sm)] font-semibold">任务交给你：{task.title}</span>
        <span className="srow-time flex-none text-[11px] [color:var(--text-faint)] [font-family:var(--font-code)]">{waitedText(Date.now() - h.at)}</span>
      </div>
      <div className="srow-meta flex items-center gap-1.5 min-w-0 pl-3.75 [font-size:var(--fs-cap)] [color:var(--text-faint)] [&_.t]:min-w-0 [&_.t]:whitespace-nowrap [&_.t]:overflow-hidden [&_.t]:text-ellipsis [&_.warn]:[color:var(--attention)] [&_.warn]:font-semibold">
        <span className="t warn">
          {h.by} 流转 · {h.status}
          {h.reason ? ` · ${h.reason}` : ""}
        </span>
      </div>
    </button>
  );
}
