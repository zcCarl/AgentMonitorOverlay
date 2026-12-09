import { useEffect, useRef, useState } from "react";
import { BackButton } from "../shell/BackButton.js";
import type { ModelProfile, Session, Task, Topic, Workspace } from "@amo-studio/protocol";
import type { Scope } from "../board/Board.js";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { activeModel, useProfileChoices } from "../lib/choices.js";
import { pickFolder, shortModel } from "../lib/profiles.js";
import { StartingCover } from "../lib/StartingCover.js";
import { useSettings } from "../settings/useSettings.js";
import { EffortBars, FastToggle, nextEffort, PermissionSegments } from "../chat/pickers.js";
import { DSH_FULL_ACCESS, SandboxHint } from "../settings/SandboxHint.js";
import { draftText, startSquadDraft, submitDraft, useTaskDraft } from "./draft.js";
import { ModelRow, tilePicks } from "./ModelRow.js";
import { ChoiceRow } from "./ChoiceRow.js";
import { PresetChips } from "./PresetChips.js";
import { McpPick, mcpToSend, useMcpOffer } from "../mcp/McpPick.js";
import { useDraftChoices } from "./useDraftChoices.js";
import { MentionList, useComposerMentions } from "../attach/useMentions.js";
import { FileSelector } from "../attach/FileSelector.js";
import { PromptTemplateDialog } from "../attach/PromptTemplateDialog.js";
import { SubSessionDialog } from "../attach/SubSessionDialog.js";
import { subSessionSetups } from "../attach/mentions.js";
import { useAttachments } from "../attach/useAttachments.js";
import { AttachTray } from "../attach/AttachTray.js";
import { IconPaperclip } from "../attach/icons.js";
import { withFileRefs } from "../attach/refs.js";
import { useRemote } from "../remote/remote.js";
import { RemoteDraft } from "./RemoteDraft.js";
import { remoteModeShown } from "./remoteTargets.js";
import { ResumePicker, SOURCE_LABEL } from "./ResumePicker.js";
import { openDeskLead } from "../desk/LeadPop.js";
import { useDesk } from "../desk/useDesk.js";
import { deskDraft, markDesk } from "../desk/newTask.js";
import { DeskFolderRow } from "../desk/DeskFolder.js";
import { DraftSquadRow, useSquadPick } from "../desk/SquadStart.js";
import { showToast } from "../lib/toast.js";
import { relativeTime } from "../lib/status.js";
import type { OutsideSession } from "@amo-studio/protocol";

/** 接续已有会话 runs on this profile only: the outside sessions are the local Claude Code login's. */
const CLAUDE_SUBSCRIPTION = "claude-subscription";

/** The same folder, case and slashes aside (Windows paths as the Host gives them). */
const sameDir = (a: string, b: string) => a.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() === b.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

interface NewTaskPageProps {
  link: HostLink;
  workspaces: readonly Workspace[];
  topics: readonly Topic[];
  tasks: readonly Task[];
  /** Sessions @ lists under their tasks. */
  sessions?: readonly Session[];
  profiles: readonly ModelProfile[];
  /** Where the page was opened from: preselects the project or the topic of a fresh draft. */
  scope: Scope;
  /** Opened from this topic's canvas: a task created in that topic always goes on it (S11-A). */
  canvasTopicId?: string;
  /** What "←" says: where it returns (看板 or 画布). */
  backLabel?: string;
  onBack(): void;
  /** `session` null: the task was only filed (放进待办). */
  onCreated(task: Task, session: Session | null): void;
  /** 远程创建 (2026-10-29): opened in 「在别的设备上」 with this device picked (the remote page's 「在它上面新建任务」). */
  remoteDevice?: { account: string; device: string };
  /** A task created on another device: its copy here, once it has come. */
  deskTab?: boolean;
  squadFirst?: boolean;
  onDesk?(): void;
  onSquad?(squadId: string, sessionId: string): void;
  onOpenRemote?(taskId: string, sessionId: string | null): void;
}

/**
 * 草稿任务页 (design/ui-directions/new-task.html): no dialog, the main area becomes an empty task. Projects and topics are
 * rows of chips (both may stay unpicked: no project runs in the common folder), the model is a tile, the effort a set
 * of bars, the permissions a segmented control. Enter starts, Ctrl+Enter files the task in 待办. The draft is kept.
 */
export function NewTaskPage({ link, workspaces, topics, tasks, sessions = [], profiles, scope, canvasTopicId, backLabel = "看板", onBack, onCreated, remoteDevice, onOpenRemote, deskTab = false, squadFirst = false, onDesk, onSquad }: NewTaskPageProps) {
  const { draft, update, reset } = useTaskDraft(profiles);
  // 「在这台电脑上 | 在别的设备上」 (4.1): shown with remote on, logged in, and a device that allowed this computer.
  const remote = useRemote(link);
  const [side, setSide] = useState<"here" | "remote" | "desk">(remoteDevice ? "remote" : deskTab ? "desk" : "here");
  const remoteShown = remoteModeShown(remote);
  const remoteMode = remoteShown && side === "remote" && !!remote;
  const rows = useDraftChoices({ draft, update, workspaces, topics, tasks });
  const projects = rows.projects;
  const [drawer, setDrawer] = useState(false);
  const [morePerms, setMorePerms] = useState(false);
  const [busy, setBusy] = useState(false);
  // 正在启动: the page is covered while the first session starts (filing in 待办 is quick).
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState("");
  // "显示在画布上" for a task in a topic: off unless the page was opened from that topic's canvas (then always on).
  const [showOnCanvas, setShowOnCanvas] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  // Images and files pasted, dropped or picked go with the first sentence (2026-10-19); they are not kept in the draft.
  const nativeAntigravityMedia = profiles.some((p) => p.id === draft.pick.profileId && p.runtime === "antigravity");
  const attach = useAttachments(link, nativeAntigravityMedia);
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const settings = useSettings(link);
  const deskShown = settings?.experimentalFeatures.includes("desk") ?? false;
  const deskMode = deskShown && side === "desk";
  const desk = useDesk(link, deskShown);
  const existingDesk = desk?.taskId ? tasks.find((task) => task.id === desk.taskId && !task.archivedAt) : undefined;
  const squadPicker = useSquadPick(link);
  const [squadOn, setSquadOn] = useState(squadFirst);
  const presets = settings?.presets ?? [];
  const { choices } = useProfileChoices(link, draft.pick.profileId);
  const model = choices ? activeModel(choices, draft.pick.model ? { model: draft.pick.model } : {}) : undefined;
  // MCP of the first session (2026-11-17: the same choices as 新会话 and 分支), for the project and model picked; what the
  // person changes is kept in the draft's options, and only names of the list as read now go.
  const mcpOffer = useMcpOffer(!remoteMode && draft.pick.profileId ? () => call(link, "GET /api/mcp/offer", {}, undefined, { profile: draft.pick.profileId, ...(draft.projectId ? { workspace: draft.projectId } : {}) }) : null, `${draft.projectId ?? ""} ${draft.pick.profileId}`);
  // 接续已有会话 (2026-11-05): the outside session picked; not kept in the draft (it may be taken on elsewhere meanwhile).
  const [resume, setResume] = useState<OutsideSession | null>(null);
  const [pickingResume, setPickingResume] = useState(false);
  const subscription = profiles.find((p) => p.id === CLAUDE_SUBSCRIPTION && !p.hidden && !p.unavailable);

  // A fresh draft starts where the page was opened from (in a topic, with its one preferred project); a draft with text
  // keeps its own choices.
  useEffect(() => {
    if (!draft.text.trim()) {
      const projectId = scope.kind === "workspace" ? scope.id : null;
      update({ projectId, ...rows.topicPatch(scope.kind === "topic" ? scope.id : null, projectId) });
    }
    input.current?.focus();
    // Only when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const topic = rows.topic;
  const fromCanvas = !!topic && topic.id === canvasTopicId;
  const onCanvas = !!topic && (fromCanvas || showOnCanvas);
  // 找文件 from the @ list: the picked project's files.
  const [finding, setFinding] = useState<{ query: string } | null>(null);

  // @ refers to a project, a task or one of its sessions, or (once a project is picked) a file, as in a session's
  // composer (2026-10-29); it never sets the task's own project or topic.
  const mentions = useComposerMentions({
    link,
    text: draft.text,
    setText: (text) => update({ text }),
    tasks,
    sessions,
    current: null,
    projects,
    projectsAlways: true,
    workspaceId: draft.projectId,
    picks: { value: new Map(Object.entries(draft.refs ?? {})), set: (next) => update({ refs: Object.fromEntries(next) }) },
    onFile: (path) => attach.addFiles([path]),
    onFind: (query) => setFinding({ query }),
    onMark: (ref) => attach.addRefs([ref]),
    // 2026-11-05: the task's first session may start sub-sessions, so 开子会话… is offered here too.
    subsession: true,
  });

  const squad = deskShown && !deskMode && squadOn && !resume ? squadPicker.body() : null;
  const where = deskMode ? "在工作台文件夹里运行" : `${draft.projectId ? `在 ${projects.find((w) => w.id === draft.projectId)?.name ?? "?"} 里运行` : "不指定项目：在公共目录里运行"}${topic ? ` · 放进「${topic.title}」` : ""}`;

  async function submit(file: boolean) {
    if (busy || (deskMode && existingDesk)) return;
    if (file && (deskMode || squadOn && deskShown)) return setError("工作台主控和小队需要直接启动。");
    if (!file && deskShown && squadOn && !deskMode && !resume && !squad) return setError("请先选择小队模板。");
    if (resume && file) return setError("接续的会话不能放进待办：直接点「接续」，第一句话可以不写。");
    if (resume && draft.pick.profileId !== CLAUDE_SUBSCRIPTION) return setError("接续已有会话只能用 Claude 订阅：先在下面选回它。");
    if (!resume && !draft.text.trim()) return setError(file ? "写一句话再放进待办。" : "写一句话再开始。");
    if (!file && !draft.pick.profileId) return setError("先选一个模型。");
    if (file && !attach.empty) return setError("放进待办不带图片和文件：先移除它们，或者直接开始。");
    // A 子会话设定 lives with the session it is sent to: a filed task has none yet (2026-11-05).
    if (file && Object.entries(draft.refs ?? {}).some(([name, r]) => r.kind === "subsession" && draft.text.includes(`@${name}`))) return setError("放进待办不带子会话设定：直接开始，或者先去掉 @子会话。");
    if (attach.uploading) return setError("附件还在上传，稍等一下。");
    if (attach.failed) return setError("有附件上传失败，移除后再开始。");
    setBusy(true);
    if (!file) setStarting(resume ? "正在接续会话…" : `正在启动 ${shortModel(profiles.find((p) => p.id === draft.pick.profileId))}…`);
    setError("");
    try {
      const refs = attach.files.map(attach.refOf);
      const images: string[] = [];
      for (const item of attach.images) {
        if (item.localPath && !nativeAntigravityMedia) refs.push({ path: item.localPath });
        else if (item.id) images.push(item.id);
      }
      const text = withFileRefs(draftText(draft), refs);
      const setups = draft.refs ? subSessionSetups(draft.text, new Map(Object.entries(draft.refs))) : [];
      const { refs: _refs, ...rest } = draft;
      const { mcp: _mcp, ...others } = rest.options;
      const mcp = file ? undefined : mcpToSend(mcpOffer, draft.options.mcp ?? {});
      const plain = { ...rest, options: { ...others, ...(mcp ? { mcp } : {}) }, text, ...(resume && !rest.title.trim() ? { title: resume.title } : {}) };
      if (squad) {
        const made = await startSquadDraft(link, plain, squad, images, setups);
        attach.reset();
        reset({ projectId: draft.projectId, topicId: draft.topicId });
        showToast(`小队「${made.squad.name}」已启动`);
        return onSquad ? onSquad(made.squad.id, made.session.id) : onBack();
      }
      const created = await submitDraft(link, deskMode ? await deskDraft(link, plain) : plain, file, !deskMode && onCanvas, images, resume?.id, setups);
      if (deskMode) await markDesk(link, created.task.id);
      setResume(null);
      attach.reset();
      reset({ projectId: draft.projectId, topicId: draft.topicId });
      if (deskMode && onDesk) {
        onDesk();
        openDeskLead();
      }
      else onCreated(created.task, created.session);
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
      setStarting(null);
    }
  }

  /** A session picked in 接续已有会话: the task's name and project from it, the Claude subscription as the model. */
  function pickResume(s: OutsideSession) {
    setPickingResume(false);
    setResume(s);
    setError("");
    update({ title: s.title.slice(0, 100), ...(subscription ? { pick: { profileId: subscription.id, model: null } } : {}) });
    if (s.workspaceId) rows.pickProject(s.workspaceId);
    requestAnimationFrame(() => input.current?.focus());
  }

  async function addProject(path?: string) {
    const dir = path ?? (await pickFolder());
    if (!dir) return;
    try {
      const ws = await call(link, "POST /api/workspaces", {}, { path: dir });
      rows.pickProject(ws.id);
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    }
  }

  // Alt 1–6: the 常用 tiles; Alt E: one effort up.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Not in 「在别的设备上」: its models are the other computer's.
      if (!e.altKey || e.ctrlKey || remoteMode) return;
      if (/^[1-6]$/.test(e.key)) {
        const t = tilePicks(profiles, draft.pick)[Number(e.key) - 1];
        if (t) {
          e.preventDefault();
          update({ pick: t });
        }
      } else if (e.key.toLowerCase() === "e" && model) {
        e.preventDefault();
        const next = nextEffort(model.efforts, draft.options.effort ?? model.defaultEffort);
        if (next) update({ options: { ...draft.options, effort: next } });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [profiles, draft, model, update, remoteMode]);

  return (
    <section className="draft-page flex-1 flex flex-col min-h-0 relative" aria-label="新任务">
      <div className="page-head flex items-center gap-3 [padding:10px_24px] [border-bottom:1px_solid_var(--border)] [background:var(--bg-header)] flex-wrap">
        <BackButton label={backLabel} onClick={onBack} />
        <span className="page-crumb [font-size:var(--fs-sm)] [color:var(--text-faint)]">/ 新任务</span>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <span className="page-crumb [font-size:var(--fs-sm)] [color:var(--text-faint)]">草稿自动保存，离开也不会丢</span>
      </div>
      <div className="draft-wrap flex-1 overflow-y-auto flex justify-center [padding:40px_24px_32px]">
        <div className="draft">
          <div className="draft-ask-row flex items-center [gap:12px_16px] flex-wrap">
            <h1 className="draft-ask m-0 [font-family:var(--font-display)] font-bold text-[30px] [line-height:1.25] [letter-spacing:0.01em]">要推进什么？</h1>
            {!remoteMode && !deskMode && !squadOn && subscription && (
              <button type="button" className="btn-ghost small draft-resume-btn ml-auto [.draft-side_+_&]:ml-0" onClick={() => setPickingResume(true)} title="把终端或 Claude 桌面版里开的 Claude 会话接过来，在这里接着做" data-testid="draft-resume-open">
                接续已有会话…
              </button>
            )}
            {(remoteShown || deskShown) && (
              <span className="perm inline-flex [height:var(--ctl)] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] overflow-hidden [&_button]:[border-width:medium] [&_button]:[border-style:none] [&_button]:[border-color:currentcolor] [&_button]:[border-right-width:1px] [&_button]:[border-right-style:solid] [&_button]:[border-right-color:var(--border)] [&_button]:bg-transparent [&_button]:[padding:0_10px] [&_button]:[font-size:var(--fs-cap)] [&_button]:[color:var(--text-dim)] [&_button]:cursor-pointer [&_button]:whitespace-nowrap [&_button:last-child]:[border-right:none] [&_button:hover:not(:disabled)]:[color:var(--text)] [&_button[aria-pressed='true']]:[background:var(--tint)] [&_button[aria-pressed='true']]:[color:var(--primary)] [&_button[aria-pressed='true']]:font-semibold [&_button.risky[aria-pressed='true']]:[background:var(--error-bg)] [&:not(amo-x)]:[&_button.risky[aria-pressed='true']]:[color:var(--error-text)] [&:not(amo-x)]:[&_button.more]:[color:var(--text-faint)] [&_button:disabled]:[opacity:0.45] [&_button:disabled]:cursor-default [html_&_button[aria-pressed='true']]:[background:var(--accent)] [html_&_button[aria-pressed='true']]:[color:var(--foreground)] [html_&_button[aria-pressed='true']]:font-medium draft-side ml-auto [.draft-resume-btn_+_&]:ml-0" role="group" aria-label="在哪台电脑上" data-testid="draft-side">
                <button type="button" aria-pressed={!remoteMode && !deskMode} onClick={() => setSide("here")}>
                  在这台电脑上
                </button>
                {remoteShown && <button type="button" aria-pressed={remoteMode} onClick={() => setSide("remote")} data-testid="draft-side-remote">
                  在别的设备上
                </button>}
                {deskShown && <button type="button" aria-pressed={deskMode} onClick={() => { setResume(null); setSide("desk"); }} data-testid="draft-side-desk">工作台</button>}
              </span>
            )}
          </div>
          <p className="draft-lede [margin:-8px_0_0] [color:var(--text-dim)]">
            {remoteMode ? "任务建在你的另一台电脑上，会话在那边跑、用那边的模型账号；能选什么、要不要那边点同意，由它的「远程设置」定。" : "写下第一句话就能开始。项目、模型和思考强度都在下面，点一下就换。"}
          </p>

          {remoteMode ? (
            <RemoteDraft
              link={link}
              remote={remote}
              {...(remoteDevice ? { initialDevice: remoteDevice } : {})}
              tasks={tasks}
              draft={draft}
              update={update}
              onDone={() => reset({ projectId: draft.projectId, topicId: draft.topicId })}
              onOpenTask={(taskId, sessionId) => onOpenRemote?.(taskId, sessionId)}
            />
          ) : (
          <>
          <div className="draft-where flex flex-col gap-2 [padding:12px_0] [border-top-width:1px] [border-top-style:solid] [border-top-color:var(--border)] [border-bottom-width:1px] [border-bottom-style:solid] [border-bottom-color:var(--border)]">
            <label className="pick-row flex items-center gap-1.5 flex-wrap">
              <span className="pick-lab w-11 flex-none [font-size:var(--fs-cap)] [color:var(--text-faint)] [letter-spacing:0.06em]">名称</span>
              <input
                className="draft-title flex-1 min-w-0 [height:var(--ctl)] [padding:0_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] [color:var(--text)] [font-family:var(--font-display)] [font-size:var(--fs-title)] font-semibold placeholder:[font-family:var(--font-ui)] placeholder:[font-size:var(--fs-sm)] placeholder:font-normal placeholder:[color:var(--text-faint)] focus:outline-none focus:[border-color:var(--border-strong)]"
                value={draft.title}
                onChange={(e) => update({ title: e.target.value })}
                placeholder="可不填，用第一句话当名字；之后随时可以改"
                aria-label="任务名"
                maxLength={100}
              />
            </label>
            {/* 2026-10-29: the topic first, then the project, its preferred ones first (plans/done/remote-page-and-new-task.md 4.2). */}
            {deskMode ? (
              existingDesk ? <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="draft-desk-exists">
                <span>已有工作台主控「{existingDesk.title}」</span>
                {onDesk && <button type="button" className="btn-ghost small" onClick={onDesk}>打开工作台</button>}
              </div> : <div data-testid="draft-desk-where">{desk && <DeskFolderRow link={link} info={desk} compact />}</div>
            ) : <>
            <ChoiceRow label="专题" noun="专题" choices={rows.topicChoices} selected={draft.topicId} onPick={rows.pickTopic} />
            <ChoiceRow label="项目" noun="项目" choices={rows.projectChoices} selected={draft.projectId} onPick={rows.pickProject}>
              {window.amo?.pickDirectory && (
                <button type="button" className="chip add" onClick={() => void addProject()}>
                  + 添加项目
                </button>
              )}
            </ChoiceRow>
            {topic && (
              <label className="pick-row flex items-center gap-1.5 flex-wrap draft-oncanvas [font-size:var(--fs-sm)] [color:var(--text-dim)] cursor-pointer" title="在专题的画布上显示这个任务的卡片；之后在任务页随时可以改">
                <span className="pick-lab w-11 flex-none [font-size:var(--fs-cap)] [color:var(--text-faint)] [letter-spacing:0.06em]" />
                <input type="checkbox" checked={onCanvas} disabled={fromCanvas} onChange={(e) => setShowOnCanvas(e.target.checked)} data-testid="draft-on-canvas" />
                显示在画布上
                {fromCanvas && <span className="drawer-note [font-size:var(--fs-cap)] [color:var(--text-faint)]">从画布新建，总在画布上</span>}
              </label>
            )}
            <label className="pick-row flex items-center gap-1.5 flex-wrap draft-oncanvas [font-size:var(--fs-sm)] [color:var(--text-dim)] cursor-pointer" title="主控负责协调它的专题（不在专题里时是它的项目）：拆任务、排画布、写专题文档；具体的活由各任务的会话做。之后在任务页随时可以改">
              <span className="pick-lab w-11 flex-none [font-size:var(--fs-cap)] [color:var(--text-faint)] [letter-spacing:0.06em]" />
              <input type="checkbox" checked={!!draft.lead} onChange={(e) => update({ lead: e.target.checked })} data-testid="draft-lead" />
              设为主控
              <span className="drawer-note [font-size:var(--fs-cap)] [color:var(--text-faint)]">协调{topic ? "这个专题" : "这个项目"}的任务</span>
            </label>
            {deskShown && !resume && <DraftSquadRow picker={squadPicker} on={squadOn} onToggle={setSquadOn} busy={busy} />}
            </>}
          </div>

          {resume && (
            <div className="draft-resume flex flex-col gap-1 [padding:10px_12px] [border-width:1px] [border-style:solid] [border-color:var(--border-strong)] [border-left-width:3px] [border-left-style:solid] [border-left-color:var(--primary)] [border-radius:var(--r-m)] [background:var(--tint)]" data-testid="draft-resume">
              <div className="draft-resume-head flex items-baseline gap-2 flex-wrap [&_.link-btn:first-of-type]:ml-auto">
                <span className="pick-lab w-11 flex-none [font-size:var(--fs-cap)] [color:var(--text-faint)] [letter-spacing:0.06em]">接续</span>
                <span className="draft-resume-title font-semibold wrap-anywhere">{resume.title}</span>
                <span className="draft-resume-sub [font-size:var(--fs-sm)] [color:var(--text-dim)]">
                  {SOURCE_LABEL[resume.source]} · {relativeTime(resume.lastModified)}
                </span>
                <button type="button" className="link-btn" onClick={() => setPickingResume(true)}>
                  换一个
                </button>
                <button type="button" className="link-btn" onClick={() => setResume(null)} data-testid="draft-resume-clear">
                  不接续了
                </button>
              </div>
              {(() => {
                const project = projects.find((w) => w.id === draft.projectId);
                if (project && sameDir(project.path, resume.cwd)) return null;
                return (
                  <span className="draft-resume-note [font-size:var(--fs-sm)] [color:var(--text-dim)] wrap-anywhere [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px]" data-testid="draft-resume-where">
                    原来在 <code>{resume.cwd}</code> 里工作，接过来后在{project ? <>项目目录 <code>{project.path}</code></> : "公共目录"}里继续。
                    {!resume.workspaceId && (
                      <>
                        {" "}
                        <button type="button" className="link-btn" onClick={() => void addProject(resume.cwd)} data-testid="draft-resume-add-project">
                          把原目录添加为项目
                        </button>
                      </>
                    )}
                  </span>
                );
              })()}
              <span className="draft-resume-note [font-size:var(--fs-sm)] [color:var(--text-dim)] wrap-anywhere [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px]">接过来的是一份副本，原会话不动。第一句话可以不写：不写就只接过来，等你发消息。</span>
            </div>
          )}

          <div
            className={dragging ? "draft-composer relative [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel)] [box-shadow:0_1px_0_var(--shadow-soft)] focus-within:[box-shadow:0_0_0_3px_var(--tint)] [&.dropping]:[border-style:dashed] [&.dropping]:[border-color:var(--attention-border)] [&.dropping]:[background:color-mix(in_srgb,var(--selection)_40%,var(--panel))] [&_textarea]:block [&_textarea]:w-full [&_textarea]:box-border [&_textarea]:min-h-24 [&_textarea]:[padding:14px_16px_6px] [&_textarea]:border-0 [&_textarea]:outline-none [&_textarea]:resize-none [&_textarea]:bg-transparent [&_textarea]:[color:var(--text)] [&_textarea]:[font-style:inherit] [&_textarea]:[font-variant:inherit] [&_textarea]:[font-weight:inherit] [&_textarea]:[font-family:inherit] [&_textarea]:text-[15px] [&_textarea]:[line-height:1.7] [&_textarea]:[field-sizing:content] [&_textarea]:max-h-80 [&_textarea::placeholder]:[color:var(--text-faint)] dropping" : "draft-composer relative [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel)] [box-shadow:0_1px_0_var(--shadow-soft)] focus-within:[box-shadow:0_0_0_3px_var(--tint)] [&.dropping]:[border-style:dashed] [&.dropping]:[border-color:var(--attention-border)] [&.dropping]:[background:color-mix(in_srgb,var(--selection)_40%,var(--panel))] [&_textarea]:block [&_textarea]:w-full [&_textarea]:box-border [&_textarea]:min-h-24 [&_textarea]:[padding:14px_16px_6px] [&_textarea]:border-0 [&_textarea]:outline-none [&_textarea]:resize-none [&_textarea]:bg-transparent [&_textarea]:[color:var(--text)] [&_textarea]:[font-style:inherit] [&_textarea]:[font-variant:inherit] [&_textarea]:[font-weight:inherit] [&_textarea]:[font-family:inherit] [&_textarea]:text-[15px] [&_textarea]:[line-height:1.7] [&_textarea]:[field-sizing:content] [&_textarea]:max-h-80 [&_textarea::placeholder]:[color:var(--text-faint)]"}
            onDragOver={(e) => {
              if (attach.onDragOver(e)) setDragging(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
            }}
            onDrop={(e) => {
              setDragging(false);
              attach.onDrop(e);
            }}
          >
            <AttachTray attach={attach} />
            <textarea
              ref={input}
              value={draft.text}
              rows={3}
              aria-label="第一句话"
              placeholder={resume ? "接过来后先说的话，可以不写。打 @ 引用项目、任务或文件。" : "比如：导入器遇到网络错误直接崩，给 fetch 加上失败重试，最多 3 次。打 @ 引用项目、任务或文件。"}
              onChange={(e) => {
                update({ text: e.target.value });
                mentions.track(e.target);
              }}
              onSelect={(e) => mentions.track(e.currentTarget)}
              onPaste={attach.onPaste}
              onKeyDown={(e) => {
                if (mentions.onKeyDown(e)) return;
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit(e.ctrlKey || e.metaKey);
                }
              }}
            />
            <MentionList mentions={mentions} />
            <div className="cbar flex items-center gap-2 flex-wrap [padding:8px_10px] [border-top:1px_solid_var(--border)] [&.presets]:pt-1.5 [&.presets]:pb-2 [.new-session-dialog_.new-session-model_&]:flex [.new-session-dialog_.new-session-model_&]:flex-wrap [.new-session-dialog_.new-session-model_&]:items-center [.new-session-dialog_.new-session-model_&]:gap-2">
              <button type="button" className="round-btn [.wb-tab-panel_.chat-bar_&.attach]:w-7 [.wb-tab-panel_.chat-bar_&.attach]:h-7 [.wb-tab-panel_.chat-bar_&.attach]:[border-radius:8px] [.wb-tab-panel_.chat-bar_&.attach]:[background:none] [.wb-tab-panel_.chat-bar_&.attach]:[color:var(--chat-foreground-faint)] [.wb-tab-panel_.chat-bar_&.attach:hover:not(:disabled)]:[background:var(--pill-hover-bg)] [.wb-tab-panel_.chat-bar_&.attach:hover:not(:disabled)]:[color:var(--chat-foreground)] [.wb-tab-panel_.chat-bar_&.send]:w-7.5 [.wb-tab-panel_.chat-bar_&.send]:h-7.5 [.wb-tab-panel_.chat-bar_&.stop]:w-7.5 [.wb-tab-panel_.chat-bar_&.stop]:h-7.5 [.wb-tab-panel_.chat-bar_&.send]:[background:var(--foreground)] [.wb-tab-panel_.chat-bar_&.send]:[color:var(--background)] [.wb-tab-panel_.chat-bar_&.send:disabled]:[background:color-mix(in_srgb,var(--foreground)_35%,var(--chat-canvas))] [.wb-tab-panel_.chat-bar_&.send:disabled]:[color:var(--chat-canvas)] [transition:color_150ms_cubic-bezier(0.4,0,0.2,1),background-color_150ms_cubic-bezier(0.4,0,0.2,1),border-color_150ms_cubic-bezier(0.4,0,0.2,1),opacity_150ms_cubic-bezier(0.4,0,0.2,1)] flex-none w-8 h-8 inline-flex items-center justify-center border-0 [border-radius:50%] cursor-pointer [&.send]:[background:var(--primary)] [&.send]:[color:var(--on-primary)] [&.send:disabled]:[background:var(--chat-hover)] [&.send:disabled]:[color:var(--chat-caption)] [&.send:disabled]:cursor-default [&.stop]:[background:var(--chat-hover)] [&.stop]:[color:var(--chat-label)] [&.stop:hover]:[background:color-mix(in_srgb,var(--chat-label)_18%,transparent)] [&:not(amo-x)]:[&.stop.stopping]:[background:var(--chat-hover)] [&.stop.stopping]:cursor-default [&.stop.stopping]:[color:var(--chat-caption)] [&.stop.stopping]:[animation:msg-delivery-pulse_1.4s_ease-in-out_infinite] [&:not(amo-x)]:[&.stop.stopping:hover]:[background:var(--chat-hover)] [&.stop.stopping:hover]:cursor-default [&:not(amo-x)]:[&.stop.stopping:hover]:[color:var(--chat-caption)] [&.stop.stopping:hover]:[animation:msg-delivery-pulse_1.4s_ease-in-out_infinite] [&:not(amo-x)]:[&.attach]:bg-transparent [&:not(amo-x)]:[&.attach]:[color:var(--chat-dim)] [&:not(amo-x)]:[&.attach:hover:not(:disabled)]:[background:var(--chat-hover)] [&:not(amo-x):not(amo-x)]:[&.attach:hover:not(:disabled)]:[color:var(--chat-label)] [&.attach:disabled]:cursor-default [&.attach:disabled]:[opacity:0.5] attach" aria-label="添加图片或文件" title="添加图片或文件（也可以粘贴或拖进来）" onClick={() => picker.current?.click()}>
                <IconPaperclip />
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                data-testid="draft-attach-input"
                onChange={(e) => {
                  attach.addDropped([...(e.currentTarget.files ?? [])]);
                  e.currentTarget.value = "";
                }}
              />
              <ModelRow link={link} profiles={profiles} pick={draft.pick} onPick={(pick) => update({ pick })} drawer={drawer} onToggleDrawer={() => setDrawer((v) => !v)} />
            </div>
            <div className="cbar flex items-center gap-2 flex-wrap [padding:8px_10px] [border-top:1px_solid_var(--border)] [&.presets]:pt-1.5 [&.presets]:pb-2 [.new-session-dialog_.new-session-model_&]:flex [.new-session-dialog_.new-session-model_&]:flex-wrap [.new-session-dialog_.new-session-model_&]:items-center [.new-session-dialog_.new-session-model_&]:gap-2">
              {model && model.efforts.length > 0 && (
                <EffortBars efforts={model.efforts} value={draft.options.effort ?? null} fallback={model.defaultEffort} onChange={(effort) => update({ options: { ...draft.options, effort } })} />
              )}
              <FastToggle fast={model?.fast} value={draft.options.fast} onChange={(fast) => update({ options: { ...draft.options, fast } })} />
              {choices ? (
                <PermissionSegments
                  choices={choices}
                  value={draft.options.permission ?? null}
                  onChange={(permission) => update({ options: { ...draft.options, permission } })}
                  expanded={morePerms}
                  onExpand={() => setMorePerms(true)}
                />
              ) : (
                <span className="drawer-note [font-size:var(--fs-cap)] [color:var(--text-faint)]">正在读取这个模型的选项…</span>
              )}
              <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
              <button type="button" className="btn-ghost" onClick={() => void submit(true)} disabled={busy || !!resume || deskMode || (deskShown && squadOn)} title={resume ? "接续的会话不能放进待办" : "只建任务，放进待办，不开会话"}>
                放进待办 <kbd>Ctrl ↵</kbd>
              </button>
              <button type="button" className="btn-primary" onClick={() => void submit(false)} disabled={busy || !draft.pick.profileId || (deskMode && !!existingDesk)} data-testid="draft-start">
                {busy ? (resume ? "正在接续…" : "正在开始…") : resume ? "接续" : "开始"} <kbd>↵</kbd>
              </button>
            </div>
            {/* DeepSeek · DSH with 工作区可写 in a project not set up for its sandbox (2026-10-23). */}
            <SandboxHint
              link={link}
              workspaceId={draft.projectId ?? workspaces.find((w) => w.builtin === "common")?.id}
              active={profiles.find((p) => p.id === draft.pick.profileId)?.runtime === "dsh" && !!choices && (draft.options.permission ?? choices.defaultPermission) === "workspace-write"}
              onUseFull={() => update({ options: { ...draft.options, permission: DSH_FULL_ACCESS } })}
            />
            <div className="cbar flex items-center gap-2 flex-wrap [padding:8px_10px] [border-top:1px_solid_var(--border)] [&.presets]:pt-1.5 [&.presets]:pb-2 [.new-session-dialog_.new-session-model_&]:flex [.new-session-dialog_.new-session-model_&]:flex-wrap [.new-session-dialog_.new-session-model_&]:items-center [.new-session-dialog_.new-session-model_&]:gap-2 draft-mcp" data-testid="draft-mcp">
              <span className="pick-lab w-11 flex-none [font-size:var(--fs-cap)] [color:var(--text-faint)] [letter-spacing:0.06em]">MCP</span>
              <McpPick state={mcpOffer} want={draft.options.mcp ?? {}} onWant={(mcp) => update({ options: { ...draft.options, mcp } })} disabled={busy} />
            </div>
            <PresetChips presets={presets} profiles={profiles} pick={draft.pick} options={draft.options} onPick={(pick, options) => update({ pick, options })} />
          </div>

          <div className="foot-hints flex items-center gap-3.5 flex-wrap [font-size:var(--fs-cap)] [color:var(--text-faint)] [&_>_span]:inline-flex [&_>_span]:items-center [&_>_span]:gap-1.25">
            <span>
              <kbd>@</kbd>引用项目、任务、文件
            </span>
            <span>
              <kbd>Alt 1–4</kbd>换常用模型
            </span>
            <span>
              <kbd>Alt E</kbd>思考强度加一档
            </span>
            <span className="foot-where ml-auto [color:var(--text-dim)]" data-testid="scope-hint">
              {where}
            </span>
          </div>
          {error && (
            <span className="form-error" role="alert">
              {error}
            </span>
          )}
          </>
          )}
        </div>
      </div>
      {finding && draft.projectId && (
        <FileSelector
          link={link}
          workspaceId={draft.projectId}
          initialQuery={finding.query}
          onPick={(path) => attach.addFiles([path])}
          onClose={() => {
            setFinding(null);
            requestAnimationFrame(() => input.current?.focus());
          }}
        />
      )}
      {mentions.askingTemplate && (
        <PromptTemplateDialog
          link={link}
          workspaceId={draft.projectId}
          projects={projects}
          onDone={(body) => {
            const caret = mentions.finishTemplate(body);
            requestAnimationFrame(() => {
              input.current?.focus();
              if (caret !== null) input.current?.setSelectionRange(caret, caret);
            });
          }}
        />
      )}
      {mentions.askingSubsession && (
        <SubSessionDialog
          link={link}
          profiles={profiles}
          defaultPick={draft.pick}
          notes={settings?.subsessionNotes ?? []}
          onDone={(spec) => {
            const caret = mentions.finishSubsession(spec);
            requestAnimationFrame(() => {
              input.current?.focus();
              if (caret !== null) input.current?.setSelectionRange(caret, caret);
            });
          }}
        />
      )}
      {pickingResume && <ResumePicker link={link} projects={projects} projectId={draft.projectId} onPick={pickResume} onClose={() => setPickingResume(false)} />}
      {starting && <StartingCover label={starting} />}
    </section>
  );
}
