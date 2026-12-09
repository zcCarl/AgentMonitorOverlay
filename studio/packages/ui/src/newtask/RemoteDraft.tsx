import { useEffect, useRef, useState } from "react";
import { antigravityProfileId, type RemoteCatalog, type RemoteState, type Task } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { onHostEvent } from "../host/events.js";
import { StartingCover } from "../lib/StartingCover.js";
import { IconPaperclip } from "../attach/icons.js";
import { useAttachments } from "../attach/useAttachments.js";
import { AttachTray } from "../attach/AttachTray.js";
import { withFileRefs } from "../attach/refs.js";
import { MentionList, useComposerMentions } from "../attach/useMentions.js";
import { PromptTemplateDialog } from "../attach/PromptTemplateDialog.js";
import { topicProject } from "./choices.js";
import { ChoiceRow } from "./ChoiceRow.js";
import type { TaskDraft } from "./draft.js";
import { catalogProblem, catalogProjectChoices, catalogTopicChoices, defaultProject, keptPicks, PRESENCE_TAG, remoteTargets, targetKey } from "./remoteTargets.js";
import { readStored, writeStored } from "../lib/stored.js";
import { McpPick, mcpToSend, useMcpOffer } from "../mcp/McpPick.js";
import { Mark } from "../chat/ModelMark.js";

// 新任务页的「在别的设备上」 (plans/done/remote-page-and-new-task.md 4.1, 2026-10-29): 设备 first (paired devices that allowed
// this computer; offline ones greyed), then 专题 / 项目 / 第一句话 / 模型 as on this computer, but from what that device
// allows (its catalog, fetched when it is picked). Enter creates the task there: it is granted to this computer and its
// session starts there; the page opens its copy here once the copy has come. @ offers only 提示词模板…, listing that
// device's templates (问题 #1, 2026-10-31, the user: 只列被控端的): tasks, sessions and files here are not there.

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

  // 2026-10-30 (the user: A saved 远端允许的项目, this page kept the old ones): the device pushes its catalog when it
  // changes; it is taken as it is, and what is still there stays picked.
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
      setError(`任务已经在 ${opening.name} 上建好并开跑了，但还没同步到这台电脑：稍后会出现在看板上（顶栏「远程」→「在别的设备上跑的」里也有）。`);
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
  // 远程选 MCP (2026-11-17): which of that computer's MCP servers the task's session gets, read there for the project and
  // model picked; what is changed here goes with the task (an older Studio there lists none: greyed).
  const [mcpWant, setMcpWant] = useState<Record<string, boolean>>({});
  const mcpKey = `${deviceKey} ${projectId ?? ""} ${profileId ?? ""}`;
  const mcp = useMcpOffer(
    target && catalog?.mcp && !problem && profileId ? () => call(link, "GET /api/remote/catalog/mcp", {}, undefined, { account: target.account, device: target.device, profile: profileId, ...(projectId ? { workspace: projectId } : {}) }) : null,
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
      const made = await call(link, "POST /api/remote/create", {}, { account: target.account, device: target.device, title: draft.title.trim(), text, topicId, workspaceId: projectId, profileId, ...(images.length ? { attachments: images } : {}), ...(catalog.mcp && mcpToSend(mcp, mcpWant) ? { mcp: mcpToSend(mcp, mcpWant)! } : {}) });
      rememberDevice(target.key);
      attach.reset();
      onDone();
      // 安全 (2026-10-29): that computer wants a yes there first — nothing is made yet; 远程 shows it waiting.
      if (made.waiting || !made.taskId) {
        setBusy(false);
        setNotice(`已发给 ${catalog.name}：要那边同意后才建任务、开跑（${catalog.name} 的 Focus 和「远程」里会提示）。同意后它出现在这台电脑的看板上；等的时候可以在顶栏「远程」里看到和撤回。`);
        return;
      }
      if (made.error) {
        // The task is there and granted (its card comes to the board): its session can be started from its page.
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
  const where = target && catalog ? `在 ${catalog.name} 上${projectName ? `的 ${projectName} 里` : "的公共目录里"}运行${topicTitle ? ` · 放进那边的「${topicTitle}」` : ""}` : target ? `在 ${target.name} 上运行` : "";

  return (
    <>
      <div className="draft-where flex flex-col gap-2 [padding:12px_0] [border-top-width:1px] [border-top-style:solid] [border-top-color:var(--border)] [border-bottom-width:1px] [border-bottom-style:solid] [border-bottom-color:var(--border)]" data-testid="remote-draft">
        <div className="pick-row flex items-center gap-1.5 flex-wrap" role="group" aria-label="设备">
          <span className="pick-lab w-11 flex-none [font-size:var(--fs-cap)] [color:var(--text-faint)] [letter-spacing:0.06em]">设备</span>
          {targets.map((t) => (
            <button
              key={t.key}
              type="button"
              className="chip"
              aria-pressed={t.key === deviceKey}
              disabled={t.presence !== "online"}
              title={t.presence === "online" ? `${t.name}（${t.account}）` : `${t.name} ${PRESENCE_TAG[t.presence]}：要它开着 Studio、连上团队服务器才能在它上面建任务`}
              onClick={() => pickDevice(t.key)}
              data-testid="remote-draft-device"
            >
              {t.name}
              {t.presence !== "online" && <span className="chip-tag">{PRESENCE_TAG[t.presence]}</span>}
            </button>
          ))}
        </div>
        <label className="pick-row flex items-center gap-1.5 flex-wrap">
          <span className="pick-lab w-11 flex-none [font-size:var(--fs-cap)] [color:var(--text-faint)] [letter-spacing:0.06em]">名称</span>
          <input className="draft-title flex-1 min-w-0 [height:var(--ctl)] [padding:0_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] [color:var(--text)] [font-family:var(--font-display)] [font-size:var(--fs-title)] font-semibold placeholder:[font-family:var(--font-ui)] placeholder:[font-size:var(--fs-sm)] placeholder:font-normal placeholder:[color:var(--text-faint)] focus:outline-none focus:[border-color:var(--border-strong)]" value={draft.title} onChange={(e) => update({ title: e.target.value })} placeholder="可不填，用第一句话当名字" aria-label="任务名" maxLength={100} />
        </label>
        {!target ? (
          <span className="drawer-note [font-size:var(--fs-cap)] [color:var(--text-faint)] remote-draft-note pl-12.5" data-testid="remote-draft-state">
            {targets.length ? "上面的设备都不在线：要那台电脑开着 Studio、连上团队服务器才能在它上面建任务。" : "还没有允许了这台电脑的设备。"}
          </span>
        ) : !online ? (
          <span className="drawer-note [font-size:var(--fs-cap)] [color:var(--text-faint)] remote-draft-note pl-12.5" data-testid="remote-draft-state">
            {target.name} {PRESENCE_TAG[target.presence]}：要它开着 Studio、连上团队服务器才能在它上面建任务。
          </span>
        ) : loadError ? (
          <span className="pick-row flex items-center gap-1.5 flex-wrap" data-testid="remote-draft-state">
            <span className="pick-lab w-11 flex-none [font-size:var(--fs-cap)] [color:var(--text-faint)] [letter-spacing:0.06em]" />
            <span className="form-error" role="alert">
              {loadError}
            </span>
            <button type="button" className="btn-ghost small" onClick={() => setAttempt((n) => n + 1)} data-testid="remote-draft-retry">
              重试
            </button>
          </span>
        ) : !catalog ? (
          <span className="drawer-note [font-size:var(--fs-cap)] [color:var(--text-faint)] remote-draft-note pl-12.5" role="status" data-testid="remote-draft-state">
            ◐ 正在从 {target.name} 读取能选的专题、项目和模型…
          </span>
        ) : problem ? (
          <span className="pick-row flex items-center gap-1.5 flex-wrap" data-testid="remote-draft-state">
            <span className="pick-lab w-11 flex-none [font-size:var(--fs-cap)] [color:var(--text-faint)] [letter-spacing:0.06em]" />
            <span className="remote-draft-problem [color:var(--attention)] [font-size:var(--fs-sm)]" role="alert">
              ! {problem}
            </span>
          </span>
        ) : (
          <>
            <ChoiceRow label="专题" noun="专题" choices={catalogTopicChoices(catalog)} selected={topicId} onPick={pickTopic} />
            <ChoiceRow
              label="项目"
              noun="项目"
              choices={catalogProjectChoices(catalog, topicId)}
              selected={projectId}
              noneDisabled={noCommon}
              onPick={(id) => {
                pickedByHand.current = true;
                setProjectId(id);
              }}
            />
          </>
        )}
      </div>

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
          placeholder={target ? `比如：把掉落表的说明整理一遍。会作为第一句话发给 ${target.name} 上新开的会话。打 @ 用那台电脑上的提示词模板。` : "第一句话"}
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
        <div className="cbar flex items-center gap-2 flex-wrap [padding:8px_10px] [border-top:1px_solid_var(--border)] [&.presets]:pt-1.5 [&.presets]:pb-2 [.new-session-dialog_.new-session-model_&]:flex [.new-session-dialog_.new-session-model_&]:flex-wrap [.new-session-dialog_.new-session-model_&]:items-center [.new-session-dialog_.new-session-model_&]:gap-2">
          <button type="button" className="round-btn [.wb-tab-panel_.chat-bar_&.attach]:w-7 [.wb-tab-panel_.chat-bar_&.attach]:h-7 [.wb-tab-panel_.chat-bar_&.attach]:[border-radius:8px] [.wb-tab-panel_.chat-bar_&.attach]:[background:none] [.wb-tab-panel_.chat-bar_&.attach]:[color:var(--chat-foreground-faint)] [.wb-tab-panel_.chat-bar_&.attach:hover:not(:disabled)]:[background:var(--pill-hover-bg)] [.wb-tab-panel_.chat-bar_&.attach:hover:not(:disabled)]:[color:var(--chat-foreground)] [.wb-tab-panel_.chat-bar_&.send]:w-7.5 [.wb-tab-panel_.chat-bar_&.send]:h-7.5 [.wb-tab-panel_.chat-bar_&.stop]:w-7.5 [.wb-tab-panel_.chat-bar_&.stop]:h-7.5 [.wb-tab-panel_.chat-bar_&.send]:[background:var(--foreground)] [.wb-tab-panel_.chat-bar_&.send]:[color:var(--background)] [.wb-tab-panel_.chat-bar_&.send:disabled]:[background:color-mix(in_srgb,var(--foreground)_35%,var(--chat-canvas))] [.wb-tab-panel_.chat-bar_&.send:disabled]:[color:var(--chat-canvas)] [transition:color_150ms_cubic-bezier(0.4,0,0.2,1),background-color_150ms_cubic-bezier(0.4,0,0.2,1),border-color_150ms_cubic-bezier(0.4,0,0.2,1),opacity_150ms_cubic-bezier(0.4,0,0.2,1)] flex-none w-8 h-8 inline-flex items-center justify-center border-0 [border-radius:50%] cursor-pointer [&.send]:[background:var(--primary)] [&.send]:[color:var(--on-primary)] [&.send:disabled]:[background:var(--chat-hover)] [&.send:disabled]:[color:var(--chat-caption)] [&.send:disabled]:cursor-default [&.stop]:[background:var(--chat-hover)] [&.stop]:[color:var(--chat-label)] [&.stop:hover]:[background:color-mix(in_srgb,var(--chat-label)_18%,transparent)] [&:not(amo-x)]:[&.stop.stopping]:[background:var(--chat-hover)] [&.stop.stopping]:cursor-default [&.stop.stopping]:[color:var(--chat-caption)] [&.stop.stopping]:[animation:msg-delivery-pulse_1.4s_ease-in-out_infinite] [&:not(amo-x)]:[&.stop.stopping:hover]:[background:var(--chat-hover)] [&.stop.stopping:hover]:cursor-default [&:not(amo-x)]:[&.stop.stopping:hover]:[color:var(--chat-caption)] [&.stop.stopping:hover]:[animation:msg-delivery-pulse_1.4s_ease-in-out_infinite] [&:not(amo-x)]:[&.attach]:bg-transparent [&:not(amo-x)]:[&.attach]:[color:var(--chat-dim)] [&:not(amo-x)]:[&.attach:hover:not(:disabled)]:[background:var(--chat-hover)] [&:not(amo-x):not(amo-x)]:[&.attach:hover:not(:disabled)]:[color:var(--chat-label)] [&.attach:disabled]:cursor-default [&.attach:disabled]:[opacity:0.5] attach" aria-label="添加图片或文件" title="添加图片或文件（也可以粘贴截图或拖进来）：开始时一起传到那台电脑" onClick={() => picker.current?.click()} data-testid="remote-draft-attach">
            <IconPaperclip />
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
          <div className="model-row [.session-list_.new-session_&]:gap-1 flex items-center gap-1.5 flex-wrap min-w-0 [.subsession-field_>_&]:flex-1 [.subsession-field_>_&]:min-w-0" role="group" aria-label="模型">
            {(catalog && !problem ? catalog.models : []).map((m) => (
              <button key={m.id} type="button" className="chip" aria-pressed={m.id === profileId} onClick={() => setProfileId(m.id)} data-testid="remote-draft-model">
                <Mark profile={m} small />
                {m.label}
              </button>
            ))}
            {catalog && !problem && <span className="drawer-note [font-size:var(--fs-cap)] [color:var(--text-faint)]">只列 {catalog.name} 远端允许的模型</span>}
          </div>
          {catalog && !problem && profileId && (
            <div className="model-row [.session-list_.new-session_&]:gap-1 flex items-center gap-1.5 flex-wrap min-w-0 [.subsession-field_>_&]:flex-1 [.subsession-field_>_&]:min-w-0 remote-draft-mcp" data-testid="remote-draft-mcp">
              <span className="drawer-note [font-size:var(--fs-cap)] [color:var(--text-faint)]">MCP</span>
              <McpPick where={catalog.name} state={mcp} want={mcpWant} onWant={setMcpWant} old={!catalog.mcp} disabled={busy} />
            </div>
          )}
        </div>
        <div className="cbar flex items-center gap-2 flex-wrap [padding:8px_10px] [border-top:1px_solid_var(--border)] [&.presets]:pt-1.5 [&.presets]:pb-2 [.new-session-dialog_.new-session-model_&]:flex [.new-session-dialog_.new-session-model_&]:flex-wrap [.new-session-dialog_.new-session-model_&]:items-center [.new-session-dialog_.new-session-model_&]:gap-2">
          <span className="drawer-note [font-size:var(--fs-cap)] [color:var(--text-faint)]" data-testid="remote-draft-attach-note">
            图片和文件开始时一起传到那台电脑（每个最多 20 MB，文件夹先打包）；权限照那台电脑「远端允许的模型」里定的。
          </span>
          <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
          <button type="button" className="btn-primary" onClick={() => void submit()} disabled={busy || !online || !catalog || !!problem} data-testid="remote-draft-start">
            {busy ? (catalog?.confirm ? "正在发送…" : "正在开始…") : catalog?.confirm ? "发给那边确认" : "开始"} <kbd>↵</kbd>
          </button>
        </div>
      </div>

      <div className="foot-hints flex items-center gap-3.5 flex-wrap [font-size:var(--fs-cap)] [color:var(--text-faint)] [&_>_span]:inline-flex [&_>_span]:items-center [&_>_span]:gap-1.25">
        <span data-testid="remote-draft-how">{catalog?.confirm ? `要 ${catalog.name} 那边同意后才建任务、开跑（它的远程设置 → 安全）；同意后这台电脑的看板上出现远程任务卡` : "任务建在那台电脑上，会话在那边跑；这台电脑的看板上出现远程任务卡"}</span>
        <span className="foot-where ml-auto [color:var(--text-dim)]" data-testid="scope-hint">
          {where}
        </span>
      </div>
      {notice && (
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] remote-draft-notice [color:var(--running-text)]" role="status" data-testid="remote-draft-waiting">
          ✓ {notice}
        </span>
      )}
      {error && (
        <span className="form-error" role="alert" data-testid="remote-draft-error">
          {error}
        </span>
      )}
      {mentions.askingTemplate && target && catalog && (
        <PromptTemplateDialog
          link={link}
          workspaceId={null}
          projects={[]}
          remote={{
            name: catalog.name,
            key: `${target.key}\n${projectId ?? ""}`,
            load: () => call(link, "GET /api/remote/catalog/prompt-templates", {}, undefined, { account: target.account, device: target.device, ...(projectId ? { workspace: projectId } : {}) }),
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
      {busy && <StartingCover label={opening ? `正在把 ${opening.name} 上的任务同步过来…` : catalog?.confirm ? `正在发给 ${target?.name ?? "那台电脑"}${attach.empty ? "" : "（连同图片和文件）"}…` : `正在 ${target?.name ?? "那台电脑"} 上建任务、启动会话${attach.empty ? "" : "（先传图片和文件）"}…`} />}
    </>
  );
}
