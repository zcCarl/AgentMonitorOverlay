import { useEffect, useState } from "react";
import iconUrl from "./icon.svg";
import type { Health, ShellBuild } from "./shared.js";
import { shell } from "./env.js";
import { errorText } from "./Messages.js";
import { macLights, ownTitleBar, WindowControls } from "./Window.js";

// 更新桌面程序: the content updates itself, but the desktop program around it (the exe, its title bar, writing the
// usage file…) only changes when a new one is put in place. The service hands out its desktop program with a build
// stamp (/api/health `shell`); a program that can update itself downloads it, checks it, swaps its own files and
// restarts — one click, nothing to unpack. A program from before that (no updateShell) is shown how to switch once.

export type ShellUpdateKind = "auto" | "manual";

export interface ShellUpdate {
  kind: ShellUpdateKind;
  current: string | undefined;
  target: ShellBuild | null;
}

const EVERY = 30 * 60_000;

/** Whether this desktop program is behind the service's. `health` reads /api/health (again every half hour). */
export function useShellUpdate(health: () => Promise<Health>): ShellUpdate | null {
  const [state, setState] = useState<ShellUpdate | null>(null);
  useEffect(() => {
    if (!shell) return;
    let gone = false;
    const check = async () => {
      try {
        const [h, info] = await Promise.all([health(), shell!.info()]);
        if (gone) return;
        // Installed by AMO 平台 (2026-10-28): the platform updates this program; the service's zip is for the unpacked
        // ones, and swapping files here would change the Electron files the platform shares between its tools.
        if (info.updatedBy === "platform") return setState(null);
        const target = h.shell ?? null;
        if (!shell!.updateShell) setState({ kind: "manual", current: info.shellBuild, target });
        else setState(target && target.build !== info.shellBuild ? { kind: "auto", current: info.shellBuild, target } : null);
      } catch {
        // the service away: asked again next time
      }
    };
    void check();
    const timer = setInterval(() => void check(), EVERY);
    return () => ((gone = true), clearInterval(timer));
  }, [health]);
  return state;
}

type Step = { step: "download" | "check" | "unpack" | "replace" | "restart"; done: number; total: number };

const MB = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/** The page of its own (over everything) where the desktop program is updated. */
export function ShellUpdatePage({ update, server, onClose }: { update: ShellUpdate; server: string; onClose: () => void }) {
  const [progress, setProgress] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The program could not swap itself this time: switching by hand is the way.
  const [manual, setManual] = useState(false);
  const running = !!progress && !error;
  useEffect(() => {
    shell?.onShellProgress?.((p) => setProgress(p));
  }, []);
  const start = async () => {
    setError(null);
    setProgress({ step: "download", done: 0, total: update.target?.size ?? 0 });
    try {
      await shell!.updateShell!();
    } catch (err) {
      const text = errorText(err).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
      const at = text.indexOf("MANUAL:");
      setManual(at >= 0);
      setError(at >= 0 ? text.slice(at + "MANUAL:".length) : text);
    }
  };
  // Downloading is most of the wait, replacing the files the rest.
  const pct = !progress
    ? 0
    : progress.step === "download"
      ? Math.round((progress.total ? progress.done / progress.total : 0) * 70)
      : progress.step === "replace"
        ? 75 + Math.round((progress.total ? progress.done / progress.total : 0) * 24)
        : { check: 72, unpack: 74, restart: 100 }[progress.step];
  const stepText = !progress
    ? null
    : {
        download: `正在下载 ${MB(progress.done)} / ${MB(progress.total)}`,
        check: "正在校验下载的文件",
        unpack: "正在解压",
        replace: `正在换文件 ${progress.done} / ${progress.total}`,
        restart: "马上关闭并换上新版，几秒后会自己重新打开",
      }[progress.step];
  return (
    <div className="login-page [min-height:100%] flex items-center justify-center [padding:24px_16px] [background:var(--bg)] relative shell-page [&:not(amo-x)]:fixed inset-0 z-200" role="dialog" aria-label="更新桌面程序">
      {ownTitleBar && (
        <div className={`login-titlebar absolute top-0 left-0 right-0 h-10 flex [-webkit-app-region:drag] ${macLights ? "mac" : ""}`}>
          <span className="grow flex-1 [.group-box_&]:min-w-0 [.group-box_&]:flex [.group-box_&]:flex-col [.group-box_&]:gap-0.25 [.float-head_&]:flex-1" />
          <WindowControls />
        </div>
      )}
      <div className="login-card w-105 max-w-full [background:var(--panel)] [border:1px_solid_var(--border-strong)] [border-radius:calc(var(--r-l)_+_4px)] [padding:26px_28px_18px] [box-shadow:0_14px_36px_var(--shadow)] shell-card w-115">
        <div className="brand flex gap-3 items-center mb-3.5 [&_h1]:[font-family:var(--font-display)] [&_h1]:[font-size:var(--fs-h2)] [&_h1]:m-0 [&_p]:m-0 [&_p]:[font-size:var(--fs-sm)] [@media(max-width:_860px)]:[.topbar_&]:min-w-0 [.topbar_&]:m-0 [.topbar_&]:gap-2.25 [.topbar_&]:flex-none [.topbar_&]:min-w-0">
          <img className="brand-mark w-8.5 h-8.5 flex-none grid [place-items:center] [border:2px_solid_var(--text)] [border-radius:var(--r-m)] [font-family:var(--font-display)] font-bold text-[16px] [img&]:border-0 [img&]:[border-radius:0] [img&]:[object-fit:contain] [.topbar_img&]:w-5.5 [.topbar_img&]:h-5.5" src={iconUrl} alt="" />
          <div>
            <h1>更新桌面程序</h1>
            <p className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">界面平时自己更新；窗口、标题栏这些外壳要换新的桌面程序</p>
          </div>
        </div>

        {update.kind === "auto" ? (
          <>
            <div className="shell-versions flex items-center gap-3.5 [padding:12px_14px] [margin:4px_0_12px] [border:1px_solid_var(--border)] [border-radius:var(--r-l)] [background:var(--panel-raised)] [&_>_div]:flex [&_>_div]:flex-col [&_>_div]:gap-0.5 [&_>_div]:min-w-0 [&_b]:[font-family:var(--font-mono)] [&_b]:[font-size:var(--fs-sm)] [&_b]:font-semibold">
              <div>
                <span className="tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5 muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">现在</span>
                <b>{update.current ?? "旧版"}</b>
              </div>
              <span className="shell-arrow [color:var(--text-faint)]">→</span>
              <div>
                <span className="tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5 muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">新版</span>
                <b>{update.target?.build}</b>
              </div>
            </div>
            <ul className="shell-notes [margin:0_0_12px] pl-4.5 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&_li]:[margin:3px_0]">
              <li>点下面的按钮，会自动下载（约 {MB(update.target?.size ?? 0)}）、换掉这个程序的文件，再重新打开。</li>
              <li>账号、密码、聊天记录都在原来的地方，不用重新登录。</li>
              <li>还没发出去的草稿会丢，先发掉或复制一下。</li>
            </ul>
            {progress && (
              <div className="shell-progress flex flex-col gap-1.5 [margin:0_0_12px]" aria-live="polite">
                <div className="bar h-1 [border-radius:2px] [background:var(--chip)] overflow-hidden mt-1 [&_>_div]:h-full [&_>_div]:[background:var(--primary)] [&_>_div]:[transition:width_0.2s] [.shell-progress_&]:h-1.5 [.shell-progress_&]:[border-radius:3px] [.shell-progress_&]:[background:var(--border)] [.shell-progress_&]:overflow-hidden [.shell-progress_&_span]:block [.shell-progress_&_span]:h-full [.shell-progress_&_span]:[background:var(--accent)] [.shell-progress_&_span]:[transition:width_0.2s]">
                  <span style={{ width: `${pct}%` }} />
                </div>
                <span className="tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">{error ? "没有更新成功" : stepText}</span>
              </div>
            )}
            {error && (
              <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&:not(amo-x)]:[&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] error [.notice&]:[border-color:var(--error-border)] [.strip&:hover:not(:disabled)]:[background:var(--error-bg)]">
                ! {error}
                {manual && <div className="tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">这一次请手动换：打开下载页下载新版，解压后直接打开新的 AMO Relay.exe，它会接替现在这个。</div>}
              </div>
            )}
            <div className="shell-acts flex justify-end gap-2 mt-4 pt-3 [border-top:1px_solid_var(--border)]">
              <button type="button" onClick={onClose} disabled={running}>
                以后再说
              </button>
              {manual ? (
                <button type="button" className="primary" onClick={() => shell?.openExternal(server)}>
                  打开下载页
                </button>
              ) : (
                <button type="button" className="primary" onClick={() => void start()} disabled={running}>
                  {error ? "重试" : running ? "正在更新…" : "更新并重启"}
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <p className="lead-p m-0">你在用的桌面程序还不会自己更新，这一次要手动换一下；换上之后，以后在这里点一下就能更新。</p>
            <ol className="steps [margin:8px_0_0] pl-5 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&_li]:[margin:4px_0]">
              <li>点「打开下载页」，下载新的客户端，解压到任意文件夹。</li>
              <li>直接打开新解压的 AMO Relay.exe。要是只弹出了现在这个窗口，就在右下角托盘图标上右键 →「退出」，再打开一次。</li>
              <li>账号、密码和记录都在原来的地方，不用重新登录。</li>
            </ol>
            <div className="shell-acts flex justify-end gap-2 mt-4 pt-3 [border-top:1px_solid_var(--border)]">
              <button type="button" onClick={onClose}>
                以后再说
              </button>
              <button type="button" className="primary" onClick={() => shell?.openExternal(server)}>
                打开下载页
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
