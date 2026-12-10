import { useEffect, useRef, useState } from "react";
import { ArrowUp, BookmarkPlus, Check, History, Plus, RotateCcw, X } from "lucide-react";
import type { ModelProfile, OutsideSession, Session, Task, Topic, Workspace } from "@amo-studio/protocol";
import type { Scope } from "../board/Board.js";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { activeModel, useProfileChoices } from "../lib/choices.js";
import { pickFolder, shortModel } from "../lib/profiles.js";
import { StartingCover } from "../lib/StartingCover.js";
import { useSettings } from "../settings/useSettings.js";
import { EffortBars, FastToggle, nextEffort } from "../chat/pickers.js";
import { DSH_FULL_ACCESS, SandboxHint } from "../settings/SandboxHint.js";
import { draftText, startSquadDraft, submitDraft, useTaskDraft } from "./draft.js";
import { tilePicks } from "./ModelRow.js";
import { ChoicePopover } from "./ChoicePopover.js";
import { ModelPopover } from "./ModelPopover.js";
import { McpPopover, PermissionPopover, PresetPopover } from "./ComposerPickers.js";
import { mcpToSend, useMcpOffer } from "../mcp/McpPick.js";
import { useDraftChoices } from "./useDraftChoices.js";
import { MentionList, useComposerMentions } from "../attach/useMentions.js";
import { FileSelector } from "../attach/FileSelector.js";
import { PromptTemplateDialog } from "../attach/PromptTemplateDialog.js";
import { SubSessionDialog } from "../attach/SubSessionDialog.js";
import { subSessionSetups } from "../attach/mentions.js";
import { useAttachments } from "../attach/useAttachments.js";
import { AttachTray } from "../attach/AttachTray.js";
import { withFileRefs } from "../attach/refs.js";
import { useRemote } from "../remote/remote.js";
import { RemoteDraft } from "./RemoteDraft.js";
import { remoteModeShown } from "./remoteTargets.js";
import { ResumePicker, SOURCE_LABEL } from "./ResumePicker.js";
import { openDeskLead } from "../desk/LeadPop.js";
import { useDesk } from "../desk/useDesk.js";
import { deskDraft } from "../desk/newTask.js";
import { DeskFolderRow } from "../desk/DeskFolder.js";
import { DraftSquadRow, useSquadPick } from "../desk/SquadStart.js";
import { showToast } from "../lib/toast.js";
import { relativeTime } from "../lib/status.js";
import { cn } from "../orca/lib/class-names.js";
import { LINE, stateDot } from "../chat/look.js";

/** 接续已有会话 runs on this profile only: the outside sessions are the local Claude Code login's. */
const CLAUDE_SUBSCRIPTION = "claude-subscription";

/** The same folder, case and slashes aside (Windows paths as the Host gives them). */
const sameDir = (a: string, b: string) =>
  a.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase() === b.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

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
  /** Kept in props for view compatibility; the workbench tab strip replaces the legacy page header. */
  backLabel?: string;
  onBack(): void;
  /** `session` null: the task was only filed (放进待办). */
  onCreated(task: Task, session: Session | null): void;
  /** 远程创建 (2026-10-29): opened in 「在别的设备上」 with this device picked (the remote page's 「在它上面新建任务」). */
  remoteDevice?: { account: string; device: string };
  deskTab?: boolean;
  squadFirst?: boolean;
  onDesk?(): void;
  onSquad?(squadId: string, sessionId: string): void;
  /** A task created on another device: its copy here, once it has come. */
  onOpenRemote?(taskId: string, sessionId: string | null): void;
}

/**
 * Orca-styled new-task page (2026-12-09): centered canvas with a compact context pill bar (项目 / 专题 / 主控 / 画布 /
 * 预设) over an Orca-style composer card (optional task name, prompt textarea, single-row toolbar with attachment,
 * permission popover, MCP popover, searchable model popover, effort bars, file-to-todo and start).
 */
export function NewTaskPage({
  link,
  workspaces,
  topics,
  tasks,
  sessions = [],
  profiles,
  scope,
  canvasTopicId,
  onBack,
  onCreated,
  remoteDevice,
  onOpenRemote,
  deskTab = false,
  squadFirst = false,
  onDesk,
  onSquad,
}: NewTaskPageProps) {
  const { draft, update, reset } = useTaskDraft(profiles);
  // 「在这台电脑上 | 在别的设备上 | 工作台」 (4.1): shown with remote on or desk enabled.
  const remote = useRemote(link);
  const [side, setSide] = useState<"here" | "remote" | "desk">(remoteDevice ? "remote" : deskTab ? "desk" : "here");
  const remoteShown = remoteModeShown(remote);
  const remoteMode = remoteShown && side === "remote" && !!remote;
  const rows = useDraftChoices({ draft, update, workspaces, topics, tasks });
  const projects = rows.projects;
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
  const squadPicker = useSquadPick(link, undefined, {
    pick: draft.squadPick ?? null,
    setPick: next => update({ squadPick: typeof next === "function" ? next(draft.squadPick ?? null) : next }),
  });
  const [squadOn, setSquadOn] = useState(squadFirst);
  const squadSessionTitle = draft.squadTitle ?? "";
  const setSquadSessionTitle = (value: string) => update({ squadTitle: value });
  const presets = settings?.presets ?? [];
  const { choices } = useProfileChoices(link, draft.pick.profileId);
  const model = choices ? activeModel(choices, draft.pick.model ? { model: draft.pick.model } : {}) : undefined;
  // MCP of the first session (2026-11-17: the same choices as 新会话 and 分支), for the project and model picked.
  const mcpOffer = useMcpOffer(
    !remoteMode && draft.pick.profileId
      ? () =>
          call(link, "GET /api/mcp/offer", {}, undefined, {
            profile: draft.pick.profileId,
            ...(draft.projectId ? { workspace: draft.projectId } : {}),
          })
      : null,
    `${draft.projectId ?? ""} ${draft.pick.profileId}`,
  );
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

  const squadMode = deskShown && !deskMode && !remoteMode && squadOn && !resume;
  const squad = squadMode ? squadPicker.body() : null;
  const where = deskMode
    ? "在工作台文件夹里运行"
    : `${squadMode ? "将新建小队和领队会话，不建任务。 " : ""}${draft.projectId ? `在 ${projects.find((w) => w.id === draft.projectId)?.name ?? "?"} 里运行` : "不指定项目：在公共目录里运行"}${!squadMode && topic ? ` · 放进「${topic.title}」` : ""}`;

  async function submit(file: boolean) {
    if (busy || (deskMode && existingDesk)) return;
    if (file && (deskMode || (squadOn && deskShown))) return setError("工作台主控和小队需要直接启动。");
    if (!file && deskShown && squadOn && !deskMode && !resume && !squad) return setError("请先选择小队模板。");
    if (resume && file) return setError("接续的会话不能放进待办：直接点「接续」，第一句话可以不写。");
    if (resume && draft.pick.profileId !== CLAUDE_SUBSCRIPTION) return setError("接续已有会话只能用 Claude 订阅：先在下面选回它。");
    if (!resume && !draft.text.trim()) return setError(file ? "写一句话再放进待办。" : "写一句话再开始。");
    if (!file && !draft.pick.profileId) return setError("先选一个模型。");
    if (file && !attach.empty) return setError("放进待办不带图片和文件：先移除它们，或者直接开始。");
    // A 子会话设定 lives with the session it is sent to: a filed task has none yet (2026-11-05).
    if (file && Object.entries(draft.refs ?? {}).some(([name, r]) => r.kind === "subsession" && draft.text.includes(`@${name}`)))
      return setError("放进待办不带子会话设定：直接开始，或者先去掉 @子会话。");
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
      const plain = {
        ...rest,
        ...(squad ? { title: squadSessionTitle } : {}),
        options: { ...others, ...(mcp ? { mcp } : {}) },
        text,
        ...(resume && !rest.title.trim() ? { title: resume.title } : {}),
      };
      if (squad) {
        const made = await startSquadDraft(link, plain, squad, images, setups);
        attach.reset();
        reset({ projectId: draft.projectId, topicId: draft.topicId, title: draft.title, squadTitle: "", squadPick: null });
        showToast(`小队「${made.squad.name}」已启动`);
        return onSquad ? onSquad(made.squad.id, made.session.id) : onBack();
      }
      const created = await submitDraft(
        link,
        deskMode ? await deskDraft(link, plain) : plain,
        file,
        !deskMode && onCanvas,
        images,
        resume?.id,
        setups,
        deskMode,
      );
      setResume(null);
      attach.reset();
      reset({ projectId: draft.projectId, topicId: draft.topicId });
      if (deskMode && onDesk) {
        onDesk();
        openDeskLead();
      } else {
        onCreated(created.task, created.session);
      }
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

  const canStart = !busy && !attach.uploading && !attach.failed && profiles.some(p => p.id === draft.pick.profileId && !p.unavailable) && !(deskMode && !!existingDesk) && (!deskShown || !squadOn || deskMode || !!resume || squadPicker.valid);

  return (
    <section
      data-orca=""
      className="draft-page relative flex min-h-0 flex-1 flex-col bg-chat-canvas text-foreground"
      aria-label="新任务"
    >
      <div className="draft-wrap scrollbar-sleek flex flex-1 flex-col items-center overflow-y-auto px-6 py-8">
        <div className="draft my-auto flex w-full max-w-[720px] flex-col gap-3">
          {/* Header row: concise Orca heading + quiet secondary controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <h1 className="text-[22px] font-semibold tracking-tight text-foreground">{squad ? "小队要做什么？" : "要推进什么？"}</h1>
            <div className="flex items-center gap-1.5">
              {!remoteMode && !deskMode && !squadOn && subscription && (
                <button
                  type="button"
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-pill-hover-bg hover:text-foreground cursor-pointer"
                  onClick={() => setPickingResume(true)}
                  title="把终端或 Claude 桌面版里开的 Claude 会话接过来，在这里接着做"
                  data-testid="draft-resume-open"
                >
                  <History className="size-3.5 shrink-0 opacity-75" />
                  <span>接续已有会话</span>
                </button>
              )}
              {(remoteShown || deskShown) && (
                <div
                  className="inline-flex items-center rounded-lg bg-muted/80 p-0.5 border border-border/60"
                  role="group"
                  aria-label="在哪台电脑上"
                  data-testid="draft-side"
                >
                  <button
                    type="button"
                    aria-pressed={!remoteMode && !deskMode}
                    onClick={() => setSide("here")}
                    className={cn(
                      "h-6 rounded-md px-2.5 text-xs transition-colors cursor-pointer whitespace-nowrap",
                      !remoteMode && !deskMode
                        ? "bg-background font-medium text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    在这台电脑上
                  </button>
                  {remoteShown && (
                    <button
                      type="button"
                      aria-pressed={remoteMode}
                      onClick={() => setSide("remote")}
                      data-testid="draft-side-remote"
                      className={cn(
                        "h-6 rounded-md px-2.5 text-xs transition-colors cursor-pointer whitespace-nowrap",
                        remoteMode
                          ? "bg-background font-medium text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      在别的设备上
                    </button>
                  )}
                  {deskShown && (
                    <button
                      type="button"
                      aria-pressed={deskMode}
                      onClick={() => {
                        setResume(null);
                        setSide("desk");
                      }}
                      data-testid="draft-side-desk"
                      className={cn(
                        "h-6 rounded-md px-2.5 text-xs transition-colors cursor-pointer whitespace-nowrap",
                        deskMode
                          ? "bg-background font-medium text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      工作台
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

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
              {/* Context pill bar: 工作台 folder OR 项目 / 专题 + 预设 / 画布 / 主控 + 小队 */}
              {deskMode ? (
                existingDesk ? (
                  <div
                    className="flex items-center gap-2 rounded-xl border border-border/80 bg-muted/45 px-3 py-2 text-xs text-muted-foreground"
                    data-testid="draft-desk-exists"
                  >
                    <span>已有工作台主控「{existingDesk.title}」</span>
                    {onDesk && (
                      <button
                        type="button"
                        className="ml-auto inline-flex h-6 items-center rounded-md border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-accent cursor-pointer"
                        onClick={onDesk}
                      >
                        打开工作台
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="px-0.5" data-testid="draft-desk-where">
                    {desk && <DeskFolderRow link={link} info={desk} compact />}
                  </div>
                )
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-1.5 px-0.5">
                    <ChoicePopover
                      kind="project"
                      noun="项目"
                      choices={rows.projectChoices}
                      selected={draft.projectId}
                      noneLabel="不选"
                      noneHint="公共目录"
                      onPick={rows.pickProject}
                      {...(window.amo?.pickDirectory ? { onAdd: () => void addProject(), addLabel: "添加项目" } : {})}
                      testId="draft-project"
                    />
                    {!squadOn && <ChoicePopover
                      kind="topic"
                      noun="专题"
                      choices={rows.topicChoices}
                      selected={draft.topicId}
                      noneLabel="不选"
                      onPick={rows.pickTopic}
                      testId="draft-topic"
                    />}
                    <div className="ml-auto flex flex-wrap items-center gap-1.5">
                      <PresetPopover
                        presets={presets}
                        profiles={profiles}
                        pick={draft.pick}
                        options={draft.options}
                        onPick={(pick, options) => update({ pick, options })}
                      />
                      {!squadOn && topic && (
                        <label
                          className={cn(
                            "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors select-none",
                            onCanvas
                              ? "border-border bg-background text-foreground shadow-2xs"
                              : "border-transparent bg-muted/65 text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground",
                            fromCanvas ? "opacity-75 cursor-default" : "cursor-pointer",
                          )}
                          title={
                            fromCanvas
                              ? "从画布新建，总在画布上"
                              : "在专题的画布上显示这个任务的卡片；之后在任务页随时可以改"
                          }
                        >
                          <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
                            <input
                              type="checkbox"
                              className="peer appearance-none size-3.5 rounded-[4px] border border-muted-foreground/45 bg-background transition-colors checked:border-foreground checked:bg-foreground disabled:cursor-default cursor-pointer"
                              checked={onCanvas}
                              disabled={fromCanvas}
                              onChange={(e) => setShowOnCanvas(e.target.checked)}
                              data-testid="draft-on-canvas"
                            />
                            <Check
                              className="pointer-events-none absolute size-2.5 text-background opacity-0 transition-opacity peer-checked:opacity-100"
                              strokeWidth={3}
                            />
                          </span>
                          <span>显示在画布上</span>
                        </label>
                      )}
                      {!squadOn && <label
                        className={cn(
                          "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer select-none",
                          draft.lead
                            ? "border-border bg-background text-foreground shadow-2xs"
                            : "border-transparent bg-muted/65 text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground",
                        )}
                        title={`主控负责协调${topic ? "这个专题" : "这个项目"}的任务：拆任务、排画布、写专题文档；具体的活由各任务的会话做。之后在任务页随时可以改`}
                      >
                        <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
                          <input
                            type="checkbox"
                            className="peer appearance-none size-3.5 rounded-[4px] border border-muted-foreground/45 bg-background transition-colors checked:border-foreground checked:bg-foreground cursor-pointer"
                            checked={!!draft.lead}
                            onChange={(e) => update({ lead: e.target.checked })}
                            data-testid="draft-lead"
                          />
                          <Check
                            className="pointer-events-none absolute size-2.5 text-background opacity-0 transition-opacity peer-checked:opacity-100"
                            strokeWidth={3}
                          />
                        </span>
                        <span>设为主控</span>
                      </label>}
                    </div>
                  </div>
                  {deskShown && !resume && <DraftSquadRow picker={squadPicker} on={squadOn} onToggle={setSquadOn} busy={busy} />}
                </>
              )}

              {/* Resume banner when continuing an external Claude session */}
              {resume && (
                <div
                  className="flex flex-col gap-1 rounded-xl border border-border bg-muted/50 px-3.5 py-2.5 text-xs"
                  data-testid="draft-resume"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-md bg-background px-1.5 py-0.5 text-[11px] font-medium text-foreground border border-border/80">
                      <History className="size-3" />
                      接续
                    </span>
                    <span className="font-semibold text-foreground wrap-anywhere">{resume.title}</span>
                    <span className="text-muted-foreground">
                      {SOURCE_LABEL[resume.source]} · {relativeTime(resume.lastModified)}
                    </span>
                    <div className="ml-auto flex items-center gap-1">
                      <button
                        type="button"
                        className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
                        onClick={() => setPickingResume(true)}
                      >
                        <RotateCcw className="size-3" />
                        换一个
                      </button>
                      <button
                        type="button"
                        className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
                        onClick={() => setResume(null)}
                        data-testid="draft-resume-clear"
                      >
                        <X className="size-3" />
                        不接续了
                      </button>
                    </div>
                  </div>
                  {(() => {
                    const project = projects.find((w) => w.id === draft.projectId);
                    if (project && sameDir(project.path, resume.cwd)) return null;
                    return (
                      <span className="text-muted-foreground wrap-anywhere" data-testid="draft-resume-where">
                        原来在 <code className="rounded bg-muted px-1 py-px font-mono text-[11px]">{resume.cwd}</code> 里工作，接过来后在
                        {project ? (
                          <>
                            项目目录 <code className="rounded bg-muted px-1 py-px font-mono text-[11px]">{project.path}</code>
                          </>
                        ) : (
                          "公共目录"
                        )}
                        里继续。
                        {!resume.workspaceId && (
                          <>
                            {" "}
                            <button
                              type="button"
                              className="text-foreground underline underline-offset-2 hover:opacity-80 cursor-pointer"
                              onClick={() => void addProject(resume.cwd)}
                              data-testid="draft-resume-add-project"
                            >
                              把原目录添加为项目
                            </button>
                          </>
                        )}
                      </span>
                    );
                  })()}
                  <span className="text-muted-foreground">
                    接过来的是一份副本，原会话不动。第一句话可以不写：不写就只接过来，等你发消息。
                  </span>
                </div>
              )}

              {/* Orca Composer Card */}
              <div
                className={cn(
                  "draft-composer relative flex flex-col rounded-[14px] border border-chat-composer-border bg-chat-composer-surface shadow-[var(--chat-elevation)] transition-colors focus-within:border-chat-focus-ring",
                  dragging && "dropping border-dashed border-agent-working bg-accent/40",
                )}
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
                {/* Quiet optional task title row */}
                <div className="border-b border-border/50 px-3.5">
                  <input
                    className="draft-title h-9 w-full bg-transparent text-[13px] font-medium text-foreground outline-none placeholder:font-normal placeholder:text-chat-hint"
                    value={squadMode ? squadSessionTitle : draft.title}
                    onChange={(e) => squadMode ? setSquadSessionTitle(e.target.value) : update({ title: e.target.value })}
                    placeholder={squadMode ? "领队会话名（可不填，用第一句话当名字）" : "任务名称（可不填，用第一句话当名字）"}
                    aria-label={squadMode ? "领队会话名" : "任务名"}
                    maxLength={100}
                  />
                </div>

                <AttachTray attach={attach} />

                <textarea
                  ref={input}
                  value={draft.text}
                  rows={3}
                  aria-label="第一句话"
                  placeholder={
                    resume
                      ? "接过来后先说的话，可以不写。打 @ 引用项目、任务或文件。"
                      : squad ? "交代领队这个小队要做什么… 打 @ 引用项目、任务、文件或模板"
                      : "描述你想推进的任务… 打 @ 引用项目、任务、文件或模板"
                  }
                  className="block w-full min-h-[104px] max-h-72 resize-none bg-transparent px-3.5 pt-3 pb-2 text-[14px] leading-[22px] text-chat-foreground-strong outline-none [field-sizing:content] placeholder:text-chat-hint"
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

                {/* Single-row Orca composer bar */}
                <div className="flex items-center gap-0.5 px-2 pb-2 pt-1 @max-[560px]/pane:flex-wrap">
                  <button
                    type="button"
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-chat-foreground-faint transition-colors hover:bg-pill-hover-bg hover:text-chat-foreground cursor-pointer"
                    aria-label="添加图片或文件"
                    title="添加图片或文件（也可以粘贴或拖进来）"
                    onClick={() => picker.current?.click()}
                  >
                    <Plus className="size-4" strokeWidth={2} />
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

                  <PermissionPopover
                    choices={choices}
                    value={draft.options.permission ?? null}
                    onChange={(permission) => update({ options: { ...draft.options, permission } })}
                    disabled={busy}
                  />

                  <McpPopover
                    state={mcpOffer}
                    want={draft.options.mcp ?? {}}
                    onWant={(mcp) => update({ options: { ...draft.options, mcp } })}
                    disabled={busy}
                    testId="draft-mcp"
                  />

                  <div className="flex-1 min-w-1" />

                  <ModelPopover
                    link={link}
                    profiles={profiles}
                    pick={draft.pick}
                    onPick={(pick) => update({ pick })}
                    disabled={busy}
                  />

                  <div className="status-line inline-flex shrink-0 items-center gap-0.5 [&_.effort]:!h-7 [&_.effort]:!rounded-lg [&_.effort]:!border-transparent [&_.effort]:!bg-transparent [&_.effort]:!px-1.5 [&_.effort]:hover:!bg-pill-hover-bg [&_.fast-toggle]:!h-7 [&_.fast-toggle]:!rounded-lg [&_.fast-toggle]:!border-transparent [&_.fast-toggle]:!bg-transparent [&_.fast-toggle]:!px-1.5 [&_.fast-toggle]:hover:!bg-pill-hover-bg">
                    {model && model.efforts.length > 0 && (
                      <EffortBars
                        efforts={model.efforts}
                        value={draft.options.effort ?? null}
                        fallback={model.defaultEffort}
                        onChange={(effort) => update({ options: { ...draft.options, effort } })}
                        disabled={busy}
                        small
                      />
                    )}

                    <FastToggle
                      fast={model?.fast}
                      value={draft.options.fast}
                      onChange={(fast) => update({ options: { ...draft.options, fast } })}
                      disabled={busy}
                      small
                    />
                  </div>

                  <button
                    type="button"
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted-foreground whitespace-nowrap transition-colors hover:bg-pill-hover-bg hover:text-foreground disabled:opacity-40 disabled:cursor-default cursor-pointer"
                    onClick={() => void submit(true)}
                    disabled={busy || !!resume || deskMode || (deskShown && squadOn)}
                    title={resume ? "接续的会话不能放进待办" : "只建任务，放进待办，不开会话（Ctrl+Enter）"}
                  >
                    <BookmarkPlus className="size-3.5 shrink-0" />
                    <span>放进待办</span>
                  </button>

                  <button
                    type="button"
                    className="ml-0.5 inline-flex h-7.5 shrink-0 items-center gap-1 rounded-full bg-foreground px-3 text-xs font-medium text-background whitespace-nowrap transition-opacity hover:opacity-90 disabled:opacity-35 disabled:cursor-default cursor-pointer"
                    onClick={() => void submit(false)}
                    disabled={!canStart}
                    title={resume ? "接续会话（Enter）" : squadMode ? "启动小队和领队会话（不建任务）" : "创建任务并开始（Enter）"}
                    data-testid="draft-start"
                  >
                    <span>{busy ? (resume ? "接续中…" : "启动中…") : resume ? "接续" : squadOn ? "启动小队" : "开始任务"}</span>
                    <ArrowUp className="size-3.5 shrink-0" strokeWidth={2.25} />
                  </button>
                </div>
              </div>

              {/* DeepSeek · DSH with 工作区可写 in a project not set up for its sandbox (2026-10-23). */}
              <SandboxHint
                link={link}
                workspaceId={draft.projectId ?? workspaces.find((w) => w.builtin === "common")?.id}
                active={
                  profiles.find((p) => p.id === draft.pick.profileId)?.runtime === "dsh" &&
                  !!choices &&
                  (draft.options.permission ?? choices.defaultPermission) === "workspace-write"
                }
                onUseFull={() => update({ options: { ...draft.options, permission: DSH_FULL_ACCESS } })}
              />

              {/* Subtle footer metadata line */}
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 text-[11.5px] text-chat-hint">
                <span className="text-muted-foreground" data-testid="scope-hint">
                  {where}
                </span>
                <span className="flex flex-wrap items-center gap-2.5">
                  <span>@ 引用</span>
                  <span>Alt 1–4 常用模型</span>
                  <span>Alt E 思考强度</span>
                  <span>Ctrl+↵ 待办</span>
                  <span>草稿自动保存</span>
                </span>
              </div>

              {error && (
                <div className={cn(LINE.row("error"), "px-1")} role="alert">
                  <span className={stateDot("error")} aria-hidden="true" />
                  <span className={LINE.text}>{error}</span>
                </div>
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
      {pickingResume && (
        <ResumePicker
          link={link}
          projects={projects}
          projectId={draft.projectId}
          onPick={pickResume}
          onClose={() => setPickingResume(false)}
        />
      )}
      {starting && <StartingCover label={starting} />}
    </section>
  );
}
