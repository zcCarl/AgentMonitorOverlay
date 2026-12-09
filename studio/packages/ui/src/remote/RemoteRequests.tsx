import { useEffect, useRef, useState, type ReactNode } from "react";
import { isCommon, peerPresence, REMOTE_PERMISSION_LABEL, type ModelProfile, type RemotePeer, type RemoteState, type RemoteTaskRequest, type Topic, type Workspace } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { relativeTime } from "../lib/status.js";
import { Modal } from "../lib/Modal.js";
import { profileLabel } from "../lib/profiles.js";

// 远程 step 4 (2026-10-29, plans/done/remote-session.md 方式 2): B asks one of the person's other computers (A) to run a task;
// A's person picks where it goes and the model, and allows or refuses it. On B: the requests sent (等它同意 / 拒绝了 /
// 同意了) under the remote page's 「在别的设备上跑的」. On A: the requests to answer, under 「等你处理」. Since 远程创建
// (2026-10-29) a new B creates tasks on A from its new-task page instead (no yes on A, 远端允许的项目 limits it), so
// the request dialog is gone; A still answers requests from an older B here, and B keeps showing what it sent before.

export function Dialog({ title, testId, busy, onClose, children, head, className = "" }: { title: string; testId: string; busy: boolean; onClose(): void; children: ReactNode; /** Beside the title, on the right. */ head?: ReactNode; className?: string }) {
  return (
    <Modal portal backdropClassName="confirm-backdrop" className={`confirm-modal remote-request-modal w-125 [max-width:calc(100vw_-_32px)] ${className}`} label={title} testId={testId} busy={busy} onClose={onClose}>
      {head ? (
        <div className="remote-dialog-head flex items-center gap-2">
          <span className="modal-title">{title}</span>
          <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
          {head}
        </div>
      ) : (
        <span className="modal-title">{title}</span>
      )}
      {children}
    </Modal>
  );
}

const message = (err: unknown) => (err instanceof HostApiError ? err.message : String(err));

/** On B: the requests this computer sent (the remote page's 「在别的设备上跑的」), with 撤回 / 知道了. */
export function AskRows({ asks, peers, busy, onWithdraw }: { asks: readonly RemoteTaskRequest[]; peers: readonly RemotePeer[]; busy: boolean; onWithdraw(r: RemoteTaskRequest): void }) {
  return (
    <>
      {asks.map((r) => {
        const peer = peers.find((p) => p.account === r.account && p.device === r.device && p.role === "guest");
        const name = peer?.name ?? r.name;
        const online = !!peer && peerPresence(peer) === "online";
        return (
          <div key={r.id} className="remote-row flex items-center gap-2 [padding:5px_0] [border-top:1px_solid_var(--border)] [font-size:var(--fs-sm)] [.remote-group-title_+_&]:[border-top:none] first:[border-top:none] [.remote-section_>_&]:[padding:6px_2px] [.remote-list_>_&]:flex-none [.remote-list_>_&]:[height:var(--remote-row-h)]" data-testid="remote-ask" data-state={r.state} data-device={name}>
            <span className={r.state === "refused" ? "remote-row-main flex-1 min-w-0 flex items-baseline flex-wrap [gap:2px_10px] wrap-anywhere remote-ask-refused [color:var(--attention)]" : "remote-row-main flex-1 min-w-0 flex items-baseline flex-wrap [gap:2px_10px] wrap-anywhere"}>
              {r.state === "pending"
                ? `等 ${name} 同意 ·「${r.title}」· ${relativeTime(r.createdAt)}发出`
                : r.state === "refused"
                  ? `${name} 拒绝了「${r.title}」${r.reason ? `：${r.reason}` : "（没写原因）"}`
                  : `${name} 同意了「${r.title}」，任务已经在看板上`}
            </span>
            <button type="button" className="btn-ghost small" disabled={busy} title={r.state === "pending" ? (online ? "撤回这个请求" : `${name} 不在线，撤回要等它在线`) : undefined} onClick={() => onWithdraw(r)} data-testid="remote-ask-withdraw">
              {r.state === "pending" ? "撤回" : "知道了"}
            </button>
          </div>
        );
      })}
    </>
  );
}

/** On A: the requests to answer, with 同意… (where it goes, the model) and 拒绝… (why). */
export function IncomingTaskRequests({
  link,
  remote,
  workspaces,
  topics,
  profiles,
  busy,
  run,
}: {
  link: HostLink;
  remote: RemoteState;
  workspaces: readonly Workspace[];
  topics: readonly Topic[];
  profiles: readonly ModelProfile[];
  busy: boolean;
  run(fn: () => Promise<unknown>, done?: string): Promise<void>;
}) {
  const [accepting, setAccepting] = useState<RemoteTaskRequest | null>(null);
  const [refusing, setRefusing] = useState<RemoteTaskRequest | null>(null);
  const [reason, setReason] = useState("");
  if (!remote.taskRequests.length) return null;
  return (
    <div className="remote-cards flex flex-col gap-1.5" aria-label="请这台电脑跑的任务" data-testid="remote-task-requests">
      {remote.taskRequests.map((r) => (
        <div key={r.id} className="remote-card flex flex-col gap-1 [padding:8px_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--panel)] [&.attention]:[border-color:var(--attention-border)] [&.attention]:[background:var(--attention-bg)] attention" data-testid="remote-task-request">
          <span className="remote-card-title [font-size:var(--fs-sm)] font-semibold">
            {r.preset ? `${r.name}（${r.account}）想在这台电脑上建任务：「${r.title}」` : `${r.name}（${r.account}）请这台电脑跑：「${r.title}」`}
          </span>
          <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] remote-request-text [display:-webkit-box] [-webkit-line-clamp:4] [-webkit-box-orient:vertical] overflow-hidden whitespace-pre-wrap wrap-anywhere [&:not(amo-x)]:[color:var(--text)]">{r.text}</span>
          {r.preset && (
            <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]" data-testid="remote-task-request-preset">
              {presetText(r.preset, workspaces, topics, profiles)}
            </span>
          )}
          {r.attached && <AttachedLine attached={r.attached} />}
          <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">
            {relativeTime(r.createdAt)}发来 · {r.preset ? "远程设置 → 安全 要你先确认（别的账号的设备）。" : ""}同意后在这台电脑上建任务、开会话，并授权给 {r.name}。
          </span>
          <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
            <button
              type="button"
              className="btn-ghost small"
              disabled={busy}
              onClick={() => {
                setReason("");
                setRefusing(r);
              }}
              data-testid="remote-task-refuse"
            >
              拒绝…
            </button>
            <button type="button" className="btn-primary small" disabled={busy} onClick={() => setAccepting(r)} data-testid="remote-task-accept">
              同意…
            </button>
          </div>
        </div>
      ))}
      {accepting && (
        <AcceptDialog
          link={link}
          request={accepting}
          remote={remote}
          workspaces={workspaces}
          topics={topics}
          profiles={profiles}
          onClose={() => setAccepting(null)}
          onDone={(text) => {
            setAccepting(null);
            void run(() => Promise.resolve(), text);
          }}
        />
      )}
      {refusing && (
        <Dialog title={`拒绝 ${refusing.name} 的请求「${refusing.title}」？`} testId="remote-refuse-dialog" busy={busy} onClose={() => setRefusing(null)}>
          <label className="remote-request-field flex flex-col gap-1 [&_>_.field]:w-full [&_>_.field]:box-border [&_>_select]:w-full [&_>_select]:box-border [&_>_textarea]:[resize:vertical] [&_>_textarea]:min-h-16 [&_>_textarea]:[font:inherit]">
            <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">原因</span>
            <textarea className="field" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="可以不写；写了对方会看到" data-testid="remote-refuse-reason" />
          </label>
          <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
            <button type="button" className="btn-ghost small" onClick={() => setRefusing(null)} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className="btn-danger small"
              disabled={busy}
              onClick={() => {
                const r = refusing;
                void run(() => call(link, "POST /api/remote/task-requests/:id/refuse", { id: r.id }, { reason }), `已拒绝 ${r.name} 的请求`).then(() => setRefusing(null));
              }}
              data-testid="remote-refuse-confirm"
            >
              拒绝
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** What a task waiting for a yes brought along (2026-10-29 evening): kept here until it is allowed or refused. */
function AttachedLine({ attached }: { attached: NonNullable<RemoteTaskRequest["attached"]> }) {
  const names = [...attached.images.map((i) => i.name), ...attached.files.map((f) => f.name)];
  if (!names.length) return null;
  const media = attached.images.filter((i) => i.mime && !i.mime.startsWith("image/")).length;
  const images = attached.images.length - media;
  const what = [images ? `${images} 张图片` : "", media ? `${media} 个附件` : "", attached.files.length ? `${attached.files.length} 个文件` : ""].filter(Boolean).join("、");
  return (
    <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] remote-attached" title={names.join("\n")} data-testid="remote-task-request-attached">
      带了 {what}：{names.join("、")}（同意后随第一句话发给会话，拒绝就删掉）
    </span>
  );
}

/** 安全 (2026-10-29): where a task created from another device would go and its model, as that device picked them. */
function presetText(preset: NonNullable<RemoteTaskRequest["preset"]>, workspaces: readonly Workspace[], topics: readonly Topic[], profiles: readonly ModelProfile[]): string {
  const ws = preset.workspaceId ? workspaces.find((w) => w.id === preset.workspaceId) : null;
  const topic = preset.topicId ? topics.find((t) => t.id === preset.topicId) : null;
  const model = profiles.find((p) => p.id === preset.profileId);
  return `那边选的：${ws ? `项目 ${ws.name}` : "公共目录"}${topic ? ` · 专题「${topic.title}」` : ""} · ${model ? profileLabel(model) : "（这个模型已经没有了）"}`;
}

/** On A: where an allowed request's task goes and the model its session runs on (only 远端允许的模型). */
function AcceptDialog({
  link,
  request,
  remote,
  workspaces,
  topics,
  profiles,
  onClose,
  onDone,
}: {
  link: HostLink;
  request: RemoteTaskRequest;
  remote: RemoteState;
  workspaces: readonly Workspace[];
  topics: readonly Topic[];
  profiles: readonly ModelProfile[];
  onClose(): void;
  onDone(text: string): void;
}) {
  const places = workspaces.filter((w) => !w.archivedAt);
  const common = places.find(isCommon);
  const models = remote.allowed.profiles.flatMap((id) => {
    const p = profiles.find((x) => x.id === id);
    return p && !p.unavailable ? [p] : [];
  });
  // A task created from another device (安全): where it picked; a request: the common folder and the default model.
  const preset = request.preset;
  const presetPlace = preset?.workspaceId && places.some((w) => w.id === preset.workspaceId) ? preset.workspaceId : null;
  const [workspaceId, setWorkspaceId] = useState(presetPlace ?? common?.id ?? places[0]?.id ?? "");
  const [topicId, setTopicId] = useState(preset?.topicId && topics.some((t) => t.id === preset.topicId && !t.archivedAt) ? preset.topicId : "");
  const [profileId, setProfileId] = useState(
    preset && models.some((m) => m.id === preset.profileId) ? preset.profileId : remote.allowed.defaultProfile && models.some((m) => m.id === remote.allowed.defaultProfile) ? remote.allowed.defaultProfile : (models[0]?.id ?? ""),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function accept() {
    setBusy(true);
    setError(null);
    try {
      await call(link, "POST /api/remote/task-requests/:id/accept", { id: request.id }, { workspaceId, topicId: topicId || null, profileId });
      onDone(`已同意：「${request.title}」开始跑了，${request.name} 那边能看到`);
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }
  const permission = remote.allowed.permission ? REMOTE_PERMISSION_LABEL[remote.allowed.permission] : "模型自己的默认";
  return (
    <Dialog title={`同意 ${request.name} 的请求「${request.title}」`} testId="remote-accept-dialog" busy={busy} onClose={onClose}>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] remote-request-text [display:-webkit-box] [-webkit-line-clamp:4] [-webkit-box-orient:vertical] overflow-hidden whitespace-pre-wrap wrap-anywhere [&:not(amo-x)]:[color:var(--text)]">{request.text}</span>
      {request.attached && <AttachedLine attached={request.attached} />}
      <label className="remote-request-field flex flex-col gap-1 [&_>_.field]:w-full [&_>_.field]:box-border [&_>_select]:w-full [&_>_select]:box-border [&_>_textarea]:[resize:vertical] [&_>_textarea]:min-h-16 [&_>_textarea]:[font:inherit]">
        <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">项目</span>
        <select value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)} data-testid="remote-accept-workspace">
          {places.map((w) => (
            <option key={w.id} value={w.id}>
              {isCommon(w) ? "公共目录（不属于任何项目）" : w.name}
            </option>
          ))}
        </select>
      </label>
      <label className="remote-request-field flex flex-col gap-1 [&_>_.field]:w-full [&_>_.field]:box-border [&_>_select]:w-full [&_>_select]:box-border [&_>_textarea]:[resize:vertical] [&_>_textarea]:min-h-16 [&_>_textarea]:[font:inherit]">
        <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">专题</span>
        <select value={topicId} onChange={(e) => setTopicId(e.target.value)} data-testid="remote-accept-topic">
          <option value="">不放进专题</option>
          {topics
            .filter((t) => !t.archivedAt)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
        </select>
      </label>
      <label className="remote-request-field flex flex-col gap-1 [&_>_.field]:w-full [&_>_.field]:box-border [&_>_select]:w-full [&_>_select]:box-border [&_>_textarea]:[resize:vertical] [&_>_textarea]:min-h-16 [&_>_textarea]:[font:inherit]">
        <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">模型</span>
        <select value={profileId} onChange={(e) => setProfileId(e.target.value)} disabled={!models.length} data-testid="remote-accept-model">
          {models.map((p) => (
            <option key={p.id} value={p.id}>
              {profileLabel(p)}
            </option>
          ))}
        </select>
      </label>
      {!models.length && (
        <span className="form-error" data-testid="remote-accept-no-model">
          还没有选远端允许的模型：先关掉这个对话框，在「远程」→「远程设置」→「远端允许的模型」里勾上可以给远程任务用的模型并保存。
        </span>
      )}
      <ul className="confirm-risks m-0 pl-4.5 flex flex-col gap-1.5 [font-size:var(--fs-sm)] [line-height:var(--lh)] [color:var(--text)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [&_code]:wrap-anywhere">
        <li>{preset ? `建任务「${request.title}」，授权给 ${request.name}，用选的模型开会话，把上面这句话作为第一句话发出。` : `建任务「${request.title}」（说明就是请求的内容），授权给 ${request.name}，用选的模型开会话，把请求的内容作为第一句话发出。`}</li>
        <li>会话的权限：{permission}（在「远程」→「远程设置」里改）。命令以这台电脑上你的用户身份运行，用的是这台电脑的模型账号。</li>
      </ul>
      {error && (
        <span className="form-error" role="alert" data-testid="remote-accept-error">
          {error}
        </span>
      )}
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
        <button type="button" className="btn-ghost small" onClick={onClose} disabled={busy}>
          取消
        </button>
        <button type="button" className="btn-primary small" onClick={() => void accept()} disabled={busy || !workspaceId || !profileId} data-testid="remote-accept-confirm">
          同意并开始
        </button>
      </div>
    </Dialog>
  );
}
