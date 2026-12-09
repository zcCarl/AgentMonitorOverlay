import { useEffect, useState } from "react";
import type { CrashDumpsInfo } from "../host/client.js";

// 设置 → 维护 → 崩溃转储 (2026-11-10, the user's call): Crashpad minidumps of Studio's own processes, kept on this
// machine (never uploaded), the newest 5. On by default on the AMO platform's test channel, off on the stable one; the
// switch here overrides that for this Studio, from its next start (Crashpad cannot be stopped in a running process).
// Electron only: in a browser there is no window.amo.crashDumps and the section is not shown.

const DEFAULT_TEXT: Record<CrashDumpsInfo["next"]["why"], string> = {
  "test-channel": "按默认：AMO 平台是测试通道，默认开着。",
  "stable-channel": "按默认：AMO 平台是正式通道，默认关着。",
  "no-platform": "按默认：这台电脑没有设置过 AMO 平台，按正式通道算，默认关着。",
  setting: "",
  env: "这次由环境变量 AMO_CRASH_DUMPS 决定。",
};

const time = (ms: number) => new Date(ms).toLocaleString("zh-CN", { hour12: false });

export function CrashDumpsSection() {
  const api = window.amo?.crashDumps;
  const [info, setInfo] = useState<CrashDumpsInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void api?.get().then(setInfo, (err: unknown) => setMessage(String(err)));
  }, [api]);

  if (!api) return null;

  async function set(on: boolean | null) {
    setBusy(true);
    setMessage(null);
    try {
      setInfo(await api!.set(on));
    } catch (err) {
      setMessage(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function open() {
    const err = await api!.open();
    setMessage(err || null);
  }

  const changed = info && info.running !== info.next.on;
  return (
    <section className="settings-section flex flex-col gap-2 pt-3 [border-top:1px_solid_var(--border)] [.settings-page_>_&:first-child]:[border-top:none] [.settings-page_>_&:first-child]:pt-0 [.models-detail_>_&:first-of-type]:[border-top:none] [.models-detail_>_&:first-of-type]:pt-0 [.channel-page_>_&:first-child]:[border-top:none] [.channel-page_>_&:first-child]:pt-0 [&_>_.chips]:justify-start" aria-label="崩溃转储">
      <span className="settings-heading [font-family:var(--font-display)] font-bold">崩溃转储</span>
      {!info ? (
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">读取中…</span>
      ) : (
        <>
          <label className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 feature-row items-start cursor-pointer [&_input]:mt-0.75 [&.off]:[opacity:0.55] [&.off]:cursor-default">
            <input type="checkbox" checked={info.next.on} disabled={busy || info.next.why === "env"} onChange={(e) => void set(e.target.checked)} data-testid="crash-dumps" />
            <span className="feature-text flex flex-col gap-0.5 flex-1 min-w-0">
              <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">Studio 崩溃时留下转储文件</span>
              <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">
                Studio 突然整个消失、或者某个窗口白掉时，把当时的内存快照写成一个 .dmp 文件，查原因用。只存在这台电脑上，不上传，只留最近 5 个。平时不占性能：只多一个几 MB 的后台小进程，崩溃时才写文件。文件里可能有当时的会话文字和路径，发给别人之前先想一下。改了之后下次打开 Studio 时生效。
              </span>
              <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]" data-testid="crash-dumps-state">
                {info.next.why === "setting" ? (
                  <>
                    你自己{info.setting ? "打开" : "关掉"}了它（默认是测试通道开、正式通道关）。{" "}
                    <button type="button" className="btn-ghost small" disabled={busy} onClick={() => void set(null)} data-testid="crash-dumps-default">
                      恢复默认
                    </button>
                  </>
                ) : (
                  DEFAULT_TEXT[info.next.why]
                )}
                {changed ? ` 现在这次运行${info.running ? "开着" : "没开"}，下次打开 Studio 后${info.next.on ? "开启" : "关闭"}。` : ""}
              </span>
            </span>
          </label>
          <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
            <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">文件夹</span>
            <code className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] maintenance-path min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [font-family:var(--font-code)] text-[12px]" title={info.dir}>
              {info.dir}
            </code>
            <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
            <button type="button" className="btn-ghost small" onClick={() => void open()} data-testid="crash-dumps-open">
              打开文件夹
            </button>
          </div>
          <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]" data-testid="crash-dumps-count">
            {info.count ? `现在有 ${info.count} 个转储，最新的是 ${time(info.newest!)}。` : "还没有转储。"}
          </span>
        </>
      )}
      {message && (
        <span className="form-error" role="alert">
          {message}
        </span>
      )}
    </section>
  );
}
