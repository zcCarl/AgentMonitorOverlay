import { useEffect, useRef, useState } from "react";
import { ArrowUp, Check, ChevronDown, Monitor, Plus, RotateCcw } from "lucide-react";
import { antigravityProfileId, type RemoteCatalog, type RemoteState, type Task } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { onHostEvent } from "../host/events.js";
import { StartingCover } from "../lib/StartingCover.js";
import { useAttachments } from "../attach/useAttachments.js";
import { AttachTray } from "../attach/AttachTray.js";
import { withFileRefs } from "../attach/refs.js";
import { MentionList, useComposerMentions } from "../attach/useMentions.js";
import { PromptTemplateDialog } from "../attach/PromptTemplateDialog.js";
import { topicProject } from "./choices.js";
import { ChoicePopover } from "./ChoicePopover.js";
import { McpPopover } from "./ComposerPickers.js";
import type { TaskDraft } from "./draft.js";
import {
  catalogProblem,
  catalogProjectChoices,
  catalogTopicChoices,
  defaultProject,
  keptPicks,
  PRESENCE_TAG,
  remoteTargets,
  targetKey,
} from "./remoteTargets.js";
import { readStored, writeStored } from "../lib/stored.js";
import { mcpToSend, useMcpOffer } from "../mcp/McpPick.js";
import { Mark } from "../chat/ModelMark.js";
import { Popover, PopoverContent, PopoverTrigger } from "../orca/components/ui/popover.js";
import { cn } from "../orca/lib/class-names.js";
import { LINE, stateDot } from "../chat/look.js";

// 新任务页的「在别的设备上」 (plans/done/remote-page-and-new-task.md 4.1, 2026-10-29): 设备 first (paired devices that allowed
// this computer; offline ones greyed), then 专题 / 项目 / 第一句话 / 模型 as on this computer, but from what that device
// allows (its catalog, fetched when it is picked).

const LAST_DEVICE = "amo.remoteDraftDevice";
/** How long to wait for the copy to show up here after the device made the task. */
const COPY_WAIT_MS = 15_000;

const message = (err: unknown) => (err instanceof HostApiError ? err.message : String(err));

const lastDevice = (): string | null => readStored(LAST_DEVICE);

const rememberDevice = (key: string): void => writeStored(LAST_DEVICE, key);

type Loaded = { key: string; catalog: RemoteCatalog | null; error: string | null };

export function RemoteDraft({
  link,
  remote,
  initialDevice,
  tasks,
  draft,
  update,
  onDone,
  onOpenTask,
}: {
  link: HostLink;
  remote: RemoteState;
  /** The device card's 「在它上面新建任务」: that device picked. */
  initialDevice?: { account: string; device: string };
  /** To see the copy arrive. */
  tasks: readonly Task[];
  /** The task's name and first sentence are the shared draft's (switching back and forth keeps them). */
  draft: TaskDraft;
  update(patch: Partial<TaskDraft>): void;
  /** Created there: the draft is emptied. */
  onDone(): void;
  onOpenTask(taskId: string, sessionId: string | null): void;
}) {
  const targets = remoteTargets(remote);
  const [deviceKey, setDeviceKey] = useState<string | null>(() => {
    const keys = targets.map((t) => t.key);
    const wanted = initialDevice ? targetKey(initialDevice) : null;
    if (wanted && keys.includes(wanted)) return wanted;
    const last = lastDevice();
    const online = targets.filter((t) => t.presence === "online");
    if (last && online.some((t) => t.key === last)) return last;
    return online[0]?.key ?? null;
  });
  const target = targets.find((t) => t.key === deviceKey) ?? null;
  const online = target?.presence === "online";
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const catalog = loaded && loaded.key === deviceKey ? loaded.catalog : null;
  const loadError = loaded && loaded.key === deviceKey ? loaded.error : null;
  const [topicId, setTopicId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const pickedByHand = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [opening, setOpening] = useState<{ taskId: string; sessionId: string | null; name: string } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Pictures and files go along (2026-10-29 evening): this computer's Host sends them to the device before the task.
  const attach = useAttachments(link, profileId?.startsWith(antigravityProfileId("")));
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  // The device's catalog, each time it is picked (or comes online).
  useEffect(() => {
    if (!target || !online) return;
    let cancelled = false;
    const key = target.key;
    setLoaded(null);
    call(link, "GET /api/remote/catalog", {}, undefined, { account: target.account, device: target.device })
      .then((c) => {
        if (cancelled) return;
        setLoaded({ key, catalog: c, error: null });
        setTopicId(null);
        setProjectId(defaultProject(c));
        setProfileId(c.models[0]?.id ?? null);
        pickedByHand.current = false;
      })
      .catch((err: unknown) => !cancelled && setLoaded({ key, catalog: null, error: message(err) }));
    return () => {
      cancelled = true;
    };
    // By the device and whether it is online; `attempt` asks again (重试).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.key, online, attempt, link.url]);

  // 2026-10-30: the device pushes its catalog when it changes; what is still there stays picked.
  const picks = useRef({ topicId, projectId, profileId });
  picks.current = { topicId, projectId, profileId };
  useEffect(
    () =>
      onHostEvent((e) => {
        if (e.type !== "remote.catalog" || targetKey(e) !== deviceKey) return;
        const next = keptPicks(e.catalog, picks.current);
        setLoaded({ key: deviceKey, catalog: e.catalog, error: null });
        setTopicId(next.topicId);
        setProjectId(next.projectId);
        setProfileId(next.profileId);
      }),
    [deviceKey],
  );

  useEffect(() => input.current?.focus(), []);

  // The copy is here: open it. Not after a while: say so (it still comes with the next sync).
  const open = useRef(onOpenTask);
  open.current = onOpenTask;
  const arrived = !!opening && tasks.some((t) => t.id === opening.taskId);
  useEffect(() => {
    if (!opening) return;
    if (arrived) {
      open.current(opening.taskId, opening.sessionId);
      return;
    }
    const t = setTimeout(() => {
      setOpening(null);
      setBusy(false);
      setError(`任务已经在 ${opening.name} 上建好并开跑了，但还没同步到这台电脑：稍后会出现在看板上（状态栏「远程」→「在别的设备上跑的」里也有）。`);
    }, COPY_WAIT_MS);
    return () => clearTimeout(t);
  }, [opening, arrived]);

  const pickDevice = (key: string) => {
    if (key === deviceKey) return;
    setDeviceKey(key);
    rememberDevice(key);
    setError("");
  };

  const pickTopic = (id: string | null) => {
    setTopicId(id);
    if (pickedByHand.current || !catalog) return;
    // The topic's one allowed project, as on this computer (4.2); none or several: the person picks.
    const only = topicProject(catalog.topics.find((t) => t.id === id)?.workspaceIds ?? []);
    setProjectId(only ?? defaultProject(catalog));
  };

  const problem = catalog ? catalogProblem(catalog) : null;
  const [mcpWant, setMcpWant] = useState<Record<string, boolean>>({});
  const mcpKey = `${deviceKey} ${projectId ?? ""} ${profileId ?? ""}`;
  const mcp = useMcpOffer(
    target && catalog?.mcp && !problem && profileId
      ? () =>
          call(link, "GET /api/remote/catalog/mcp", {}, undefined, {
            account: target.account,
            device: target.device,
            profile: profileId,
            ...(projectId ? { workspace: projectId } : {}),
          })
      : null,
    mcpKey,
  );
  useEffect(() => setMcpWant({}), [mcpKey]);
  const noCommon = catalog && !catalog.allowCommon ? `${catalog.name} 不允许不选项目（公共文件夹）：选一个项目` : undefined;

  // @: only 提示词模板… (no tasks, sessions or files of this computer), once the device's catalog is here.
  const mentions = useComposerMentions({
    link,
    text: draft.text,
    setText: (text) => update({ text }),
    tasks: [],
    sessions: [],
    current: null,
    workspaceId: null,
    onFile: () => undefined,
    onFind: () => undefined,
    templates: !!catalog && !problem,
  });

  async function submit() {
    if (busy) return;
    if (!target) return setError("先选一台设备。");
    if (!online) return setError(`${target.name} 不在线：要它开着 Studio、连上团队服务器才能在它上面建任务。`);
    if (!catalog) return setError(loadError ?? `还在从 ${target.name} 读取能选的项目和模型，稍等一下。`);
    if (problem) return setError(problem);
    if (!draft.text.trim()) return setError("写一句话再开始。");
    if (projectId === null && noCommon) return setError(`先选一个项目：${noCommon}。`);
    if (!profileId) return setError("先选一个模型。");
    if (attach.uploading) return setError("附件还在准备，稍等一下。");
    if (attach.failed) return setError("有附件没能加上，移除后再开始。");
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const images = attach.images.flatMap((i) => (i.id ? [i.id] : []));
      const text = withFileRefs(draft.text.trim(), attach.files.map(attach.refOf));
      const made = await call(
        link,
        "POST /api/remote/create",
        {},
        {
          account: target.account,
          device: target.device,
          title: draft.title.trim(),
          text,
          topicId,
          workspaceId: projectId,
          profileId,
          ...(images.length ? { attachments: images } : {}),
          ...(catalog.mcp && mcpToSend(mcp, mcpWant) ? { mcp: mcpToSend(mcp, mcpWant)! } : {}),
        },
      );
      rememberDevice(target.key);
      attach.reset();
      onDone();
      if (made.waiting || !made.taskId) {
        setBusy(false);
        setNotice(
          `已发给 ${catalog.name}：要那边同意后才建任务、开跑（${catalog.name} 的 Focus 和「远程」里会提示）。同意后它出现在这台电脑的看板上；等的时候可以在「远程」里看到和撤回。`,
        );
        return;
      }
      if (made.error) {
        setBusy(false);
        setError(`任务已经在 ${catalog.name} 上建好，但会话没能启动：${made.error}。它会出现在看板上，可以在任务页里再开会话。`);
        return;
      }
      setOpening({ taskId: made.taskId, sessionId: made.sessionId, name: catalog.name });
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  const projectName = catalog?.projects.find((p) => p.id === projectId)?.name;
  const topicTitle = catalog?.topics.find((t) => t.id === topicId)?.title;
  const where =
    target && catalog
      ? `在 ${catalog.name} 上${projectName ? `的 ${projectName} 里` : "的公共目录里"}运行${topicTitle ? ` · 放进那边的「${topicTitle}」` : ""}`
      : target
        ? `在 ${target.name} 上运行`
        : "";
  const models = catalog && !problem ? catalog.models : [];
  const activeModel = models.find((m) => m.id === profileId) ?? null;

  return (
    <>
      {/* Context pill bar: 设备 / 项目 / 专题 */}
      <div className="flex flex-col gap-2 px-0.5" data-testid="remote-draft">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="设备">
            {targets.map((t) => {
              const active = t.key === deviceKey;
              return (
                <button
                  key={t.key}
                  type="button"
                  aria-pressed={active}
                  disabled={t.presence !== "online"}
                  title={
                    t.presence === "online"
                      ? `${t.name}（${t.account}）`
                      : `${t.name} ${PRESENCE_TAG[t.presence]}：要它开着 Studio、连上团队服务器才能在它上面建任务`
                  }
                  onClick={() => pickDevice(t.key)}
                  data-testid="remote-draft-device"
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer",
                    active
                      ? "border-border bg-background text-foreground shadow-2xs"
                      : "border-transparent bg-muted/65 text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground",
                    "disabled:opacity-45 disabled:cursor-default",
                  )}
                >
                  <Monitor className="size-3.5 shrink-0 opacity-75" />
                  <span>{t.name}</span>
                  {t.presence !== "online" && (
                    <span className="rounded bg-muted px-1 py-px text-[10px] font-normal text-muted-foreground">
                      {PRESENCE_TAG[t.presence]}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {catalog && !problem && (
            <>
              <ChoicePopover
                kind="project"
                noun="项目"
                choices={catalogProjectChoices(catalog, topicId)}
                selected={projectId}
                noneLabel="不选"
                noneHint="公共目录"
                noneDisabled={noCommon}
                onPick={(id) => {
                  pickedByHand.current = true;
                  setProjectId(id);
                }}
                testId="draft-project"
              />
              <ChoicePopover
                kind="topic"
                noun="专题"
                choices={catalogTopicChoices(catalog)}
                selected={topicId}
                noneLabel="不选"
                onPick={pickTopic}
                testId="draft-topic"
              />
            </>
          )}
        </div>

        {!target ? (
          <div className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground" data-testid="remote-draft-state">
            {targets.length
              ? "上面的设备都不在线：要那台电脑开着 Studio、连上团队服务器才能在它上面建任务。"
              : "还没有允许了这台电脑的设备。"}
          </div>
        ) : !online ? (
          <div className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground" data-testid="remote-draft-state">
            {target.name} {PRESENCE_TAG[target.presence]}：要它开着 Studio、连上团队服务器才能在它上面建任务。
          </div>
        ) : loadError ? (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs" data-testid="remote-draft-state">
            <span className="text-destructive" role="alert">
              {loadError}
            </span>
            <button
              type="button"
              className="ml-auto inline-flex h-6 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs text-foreground hover:bg-accent cursor-pointer"
              onClick={() => setAttempt((n) => n + 1)}
              data-testid="remote-draft-retry"
            >
              <RotateCcw className="size-3" />
              重试
            </button>
          </div>
        ) : !catalog ? (
          <div className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground" role="status" data-testid="remote-draft-state">
            ◐ 正在从 {target.name} 读取能选的专题、项目和模型…
          </div>
        ) : problem ? (
          <div
            className="rounded-lg border border-agent-working/35 bg-agent-working/10 px-3 py-2 text-xs text-agent-working-text"
            role="alert"
            data-testid="remote-draft-state"
          >
            ! {problem}
          </div>
        ) : null}
      </div>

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
        <div className="border-b border-border/50 px-3.5">
          <input
            className="draft-title h-9 w-full bg-transparent text-[13px] font-medium text-foreground outline-none placeholder:font-normal placeholder:text-chat-hint"
            value={draft.title}
            onChange={(e) => update({ title: e.target.value })}
            placeholder="任务名称（可不填，用第一句话当名字）"
            aria-label="任务名"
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
            target
              ? `发给 ${target.name} 上新开会话的第一句话… 打 @ 用那台电脑上的提示词模板`
              : "第一句话"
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
              void submit();
            }
          }}
          data-testid="remote-draft-text"
        />
        <MentionList mentions={mentions} />

        {/* Single-row Orca toolbar */}
        <div className="flex flex-wrap items-center gap-1 px-2 pb-2 pt-1">
          <button
            type="button"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-chat-foreground-faint transition-colors hover:bg-pill-hover-bg hover:text-chat-foreground cursor-pointer"
            aria-label="添加图片或文件"
            title="添加图片或文件（也可以粘贴截图或拖进来）：开始时一起传到那台电脑"
            onClick={() => picker.current?.click()}
            data-testid="remote-draft-attach"
          >
            <Plus className="size-4" strokeWidth={2} />
          </button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            data-testid="remote-draft-attach-input"
            onChange={(e) => {
              attach.addDropped([...(e.currentTarget.files ?? [])]);
              e.currentTarget.value = "";
            }}
          />

          {catalog && !problem && profileId && (
            <McpPopover
              where={catalog.name}
              state={mcp}
              want={mcpWant}
              onWant={setMcpWant}
              old={!catalog.mcp}
              disabled={busy}
              testId="remote-draft-mcp"
            />
          )}

          <div className="flex-1 min-w-2" />

          {models.length > 0 && (
            <Popover open={modelOpen} onOpenChange={setModelOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  disabled={busy}
                  className={cn(
                    "inline-flex h-7 max-w-[260px] items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-chat-foreground-faint transition-colors cursor-pointer",
                    "hover:bg-pill-hover-bg hover:text-chat-foreground",
                    "data-[state=open]:bg-pill-hover-bg data-[state=open]:text-chat-foreground",
                  )}
                  title={`只列 ${catalog?.name ?? "对方"} 远端允许的模型`}
                  data-testid="remote-draft-model-trigger"
                >
                  {activeModel && <Mark profile={activeModel} small />}
                  <span className="truncate text-chat-foreground">{activeModel?.label ?? "选择模型"}</span>
                  <ChevronDown className="size-3 shrink-0 opacity-65" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" side="top" sideOffset={8} tone="menu" className="w-[260px] p-1.5">
                <div className="px-2 pt-1 pb-1.5 text-[11px] font-medium text-muted-foreground">
                  {catalog?.name} 远端允许的模型
                </div>
                <div className="flex flex-col gap-0.5" role="group" aria-label="模型">
                  {models.map((m) => {
                    const active = m.id === profileId;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setProfileId(m.id);
                          setModelOpen(false);
                        }}
                        data-testid="remote-draft-model"
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors cursor-pointer",
                          active ? "bg-accent font-medium text-accent-foreground" : "hover:bg-accent/70 text-foreground",
                        )}
                      >
                        <Mark profile={m} small />
                        <span className="min-w-0 flex-1 truncate">{m.label}</span>
                        <Check className={cn("size-3.5 shrink-0", active ? "opacity-100" : "opacity-0")} />
                      </button>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>
          )}

          <button
            type="button"
            className="inline-flex h-7.5 items-center gap-1 rounded-full bg-foreground px-3 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-35 disabled:cursor-default cursor-pointer"
            onClick={() => void submit()}
            disabled={busy || !online || !catalog || !!problem}
            data-testid="remote-draft-start"
          >
            <span>{busy ? (catalog?.confirm ? "发送中…" : "启动中…") : catalog?.confirm ? "发给那边确认" : "开始"}</span>
            <ArrowUp className="size-3.5 shrink-0" strokeWidth={2.25} />
          </button>
        </div>
      </div>

      {/* Subtle footer metadata line */}
      <div className="flex flex-col gap-1 px-1 text-[11.5px] text-chat-hint">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <span className="text-muted-foreground" data-testid="scope-hint">
            {where}
          </span>
          <span data-testid="remote-draft-attach-note">
            图片和文件开始时一起传到那台电脑（每个最多 20 MB）；权限照那边「远端允许的模型」定
          </span>
        </div>
        <span data-testid="remote-draft-how">
          {catalog?.confirm
            ? `要 ${catalog.name} 那边同意后才建任务、开跑（它的远程设置 → 安全）；同意后这台电脑的看板上出现远程任务卡`
            : "任务建在那台电脑上，会话在那边跑；这台电脑的看板上出现远程任务卡"}
        </span>
      </div>

      {notice && (
        <div className="px-1 text-xs text-agent-done" role="status" data-testid="remote-draft-waiting">
          ✓ {notice}
        </div>
      )}
      {error && (
        <div className={cn(LINE.row("error"), "px-1")} role="alert" data-testid="remote-draft-error">
          <span className={stateDot("error")} aria-hidden="true" />
          <span className={LINE.text}>{error}</span>
        </div>
      )}

      {mentions.askingTemplate && target && catalog && (
        <PromptTemplateDialog
          link={link}
          workspaceId={null}
          projects={[]}
          remote={{
            name: catalog.name,
            key: `${target.key}\n${projectId ?? ""}`,
            load: () =>
              call(link, "GET /api/remote/catalog/prompt-templates", {}, undefined, {
                account: target.account,
                device: target.device,
                ...(projectId ? { workspace: projectId } : {}),
              }),
            projectLabel: projectName ?? "这个项目",
            only: true,
          }}
          onDone={(body) => {
            const caret = mentions.finishTemplate(body);
            requestAnimationFrame(() => {
              input.current?.focus();
              if (caret !== null) input.current?.setSelectionRange(caret, caret);
            });
          }}
        />
      )}
      {busy && (
        <StartingCover
          label={
            opening
              ? `正在把 ${opening.name} 上的任务同步过来…`
              : catalog?.confirm
                ? `正在发给 ${target?.name ?? "那台电脑"}${attach.empty ? "" : "（连同图片和文件）"}…`
                : `正在 ${target?.name ?? "那台电脑"} 上建任务、启动会话${attach.empty ? "" : "（先传图片和文件）"}…`
          }
        />
      )}
    </>
  );
}
