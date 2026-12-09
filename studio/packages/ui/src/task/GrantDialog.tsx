import { useEffect, useRef, useState } from "react";
import { PEER_PRESENCE_LABEL, peerPresence, type RemoteState, type Task } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { Modal } from "../lib/Modal.js";

// 授权给… (远程 step 2, 2026-10-29): A lets one of the person's other devices work in this task — its sessions keep
// running here, on this computer's model accounts. Only devices this computer allowed to pair can be picked.

export function GrantDialog({ link, task, remote, onClose, onDone }: { link: HostLink; task: Task; remote: RemoteState | null; onClose(): void; onDone(text: string): void }) {
  const granted = new Set((remote?.grants ?? []).filter((g) => g.taskId === task.id).map((g) => `${g.account}\n${g.device}`));
  const peers = (remote?.peers ?? []).filter((p) => p.role === "owner" && !granted.has(`${p.account}\n${p.device}`));
  const [pick, setPick] = useState<string>(peers[0] ? `${peers[0].account}\n${peers[0].device}` : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  const connected = remote?.connection.state === "online";

  async function grant() {
    const p = peers.find((x) => `${x.account}\n${x.device}` === pick);
    if (!p) return;
    setBusy(true);
    setError(null);
    try {
      await call(link, "POST /api/remote/grants", {}, { taskId: task.id, account: p.account, device: p.device });
      onDone(`已授权给 ${p.name}：那边的看板上会出现这个任务`);
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <Modal portal backdropClassName="confirm-backdrop" className="confirm-modal grant-modal w-120" labelledBy="grant-title" testId="grant-dialog" busy={busy} onClose={onClose}>
      <span className="modal-title" id="grant-title">
        把「{task.title || "未命名任务"}」授权给…
      </span>
      {!remote || remote.connection.state === "off" || !remote.account ? (
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">远程功能要先在 AMO 平台里登录，再在顶栏的「远程」里和你的另一台电脑配对。</span>
      ) : !remote.enabled ? (
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]" data-testid="grant-disabled">
          远程功能没有打开：在顶栏的「远程」里打开后，才能授权给你的另一台电脑。
        </span>
      ) : peers.length === 0 ? (
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]" data-testid="grant-none">
          {granted.size ? "已经授权给所有可以授权的设备了。" : "还没有可以授权的设备：在你的另一台电脑上向这台发起配对，这台允许后它就会出现在这里（顶栏的「远程」）。"}
        </span>
      ) : (
        <div className="grant-peers flex flex-col gap-1.5" role="radiogroup" aria-label="设备">
          {peers.map((p) => {
            const key = `${p.account}\n${p.device}`;
            const presence = peerPresence(p);
            return (
              <label key={key} className="grant-peer flex items-center gap-2 [padding:6px_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] cursor-pointer [&:has(input:checked)]:[border-color:var(--primary)]" data-testid="grant-peer">
                <input type="radio" name="grant-peer" checked={pick === key} onChange={() => setPick(key)} />
                <span className="remote-card-title [font-size:var(--fs-sm)] font-semibold">{p.name}</span>
                <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">{p.account}</span>
                <span className={`remote-presence inline-flex items-center gap-1.25 text-[12px] [color:var(--text-dim)] whitespace-nowrap remote-presence-${presence}`}>
                  <span className="dot [.wb-statusbar_.usage-toggle_&]:w-1.5 [.wb-statusbar_.usage-toggle_&]:h-1.5 w-1.75 h-1.75 [border-radius:50%] flex-none [.usage-toggle_&]:w-1.75 [.usage-toggle_&]:h-1.75 [.usage-toggle_&]:[background:var(--muted-dot)] [.usage-toggle_&.live]:[background:var(--running)] [.bar-btn.track_&]:[fill:none] [.bar-btn.track.on_&]:[fill:currentColor] [&:not(amo-x)]:[.remote-presence_&]:[background:var(--text-faint)] [&:not(amo-x)]:[.remote-presence-online_&]:[background:var(--running)] [&:not(amo-x):not(amo-x)]:[.remote-presence-lost_&]:[background:var(--attention)]" aria-hidden="true" />
                  {PEER_PRESENCE_LABEL[presence]}
                </span>
              </label>
            );
          })}
        </div>
      )}
      <ul className="confirm-risks m-0 pl-4.5 flex flex-col gap-1.5 [font-size:var(--fs-sm)] [line-height:var(--lh)] [color:var(--text)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [&_code]:wrap-anywhere">
        <li>那台设备能看到这个任务的标题、说明和它的全部会话（委派的会话、子 agent 也算），能发消息、审批、打断，能在任务里开新会话（只能用顶栏「远程」→「远程设置」里允许的模型）。</li>
        <li>会话还在这台电脑上跑：命令以这台电脑上你的用户身份运行，用的是这台电脑的模型账号。只授权给你自己的其他设备。</li>
        <li>它在线时，这个任务的提醒和进行中只在它那边的 Focus 出现（任务页上勾「我也关心」，这台电脑也照常显示，agent 打开的查看包和 Review 也在这台电脑上弹）；它离开 5 分钟后交回这台电脑。随时可以在任务的 ⋯ 或顶栏的「远程」里收回。</li>
      </ul>
      {!connected && peers.length > 0 && <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">这台电脑现在没连上团队服务器：授权会先记下，那台设备要等两边都连上后才看得到。</span>}
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
        <button ref={cancel} type="button" className="btn-ghost small" onClick={onClose} disabled={busy}>
          取消
        </button>
        <button type="button" className="btn-primary small" onClick={() => void grant()} disabled={busy || !pick || peers.length === 0} data-testid="grant-confirm">
          授权
        </button>
      </div>
    </Modal>
  );
}
