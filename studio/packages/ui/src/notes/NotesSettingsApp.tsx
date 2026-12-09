import { useCallback, useEffect, useState, type KeyboardEvent } from "react";
import { DEFAULT_SCRATCHPAD_SHORTCUT, SCRATCHPAD_MAX_PAGES, TODO_KEEP_CHOICES, type TodoView } from "@amo-studio/protocol";
import { HostApiError, type HostLink, type NotesAbout } from "../host/client.js";
import { onHostEvent } from "../host/events.js";
import { useHostState } from "../host/useHostState.js";
import { ScratchpadIcon } from "../scratchpad/ScratchpadApp.js";
import { shortcutFromKey, shortcutLabel } from "../scratchpad/logic.js";
import { useScratchpad } from "../scratchpad/useScratchpad.js";
import { openPlatform, todoView } from "../todo/api.js";
import { formatBytes } from "../lib/bytes.js";
import { notesCall, type NotesInfo } from "./api.js";

// 便签设置 (2026-10-23): the 便签 program's own settings window, opened from its tray menu. The shortcut, the page count
// and 复制's line breaks (as 设置 → 便签 had them in Studio), starting with Windows, the work folder (where it is, what
// it takes, moving it, clearing its cache) and where the settings file is. 2026-11-01 (the user): its version in the title
// row, and 待办 (使用待办, on unless turned off; the account; 已完成保留).

const NEWLINE_CHOICES = [
  { safe: false, label: "常规换行", hint: "保留原来的分行（去掉行尾空格和末尾空行）。粘贴到输入框、文档、聊天软件都按原样分行。" },
  { safe: true, label: "安全换行", hint: "把多行合成一行、用空格连接，粘贴进终端里的 CLI 时不会一换行就发出去。" },
] as const;

/** 界面大小: the same steps as Studio's, set here for the 便签 alone (2026-10-23). */
const SCALES: Array<[number, string]> = [
  [0.9, "小"],
  [1, "标准"],
  [1.1, "大"],
  [1.25, "较大"],
  [1.4, "特大"],
];
const THEMES: Array<["light" | "dark" | "system", string]> = [
  ["light", "浅色"],
  ["dark", "深色"],
  ["system", "跟随系统"],
];

const message = (err: unknown) => (err instanceof HostApiError ? err.message : String(err));

export function NotesSettingsApp() {
  const host = useHostState();
  const [about, setAbout] = useState<NotesAbout | null>(null);
  useEffect(() => {
    void window.amo?.notes
      ?.aboutInfo?.()
      .then(setAbout)
      .catch(() => undefined);
  }, []);
  return (
    <div className="ns-root h-full flex flex-col [background:var(--panel)] [border:1px_solid_var(--border-strong)] [color:var(--text)]">
      <header className="pad-head flex items-center gap-2.5 h-9 [padding:0_8px_0_16px] [-webkit-app-region:drag] select-none [&_button]:[-webkit-app-region:no-drag] [.ns-root_>_&]:pl-5.5 [&:not(amo-x)]:[.ns-dialog_>_&]:pl-4.5">
        <span className="pad-name inline-flex items-center gap-1.5 [font-family:var(--font-display)] font-bold [font-size:var(--fs-sm)] [letter-spacing:var(--ls-label)]">
          <ScratchpadIcon />
          便签设置
        </span>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        {about && (
          <span className="ns-version [font-family:var(--font-code)] text-[11px] [color:var(--text-dim)] whitespace-nowrap [-webkit-app-region:no-drag] [user-select:text]" data-testid="ns-version" title={about.viaStudio ? `没有单独安装，随 AMO Studio ${about.viaStudio} 运行` : undefined}>
            {about.version ? `版本 ${about.version}` : "版本读不到"}
            {about.dev ? " · 开发版" : about.viaStudio ? " · 随 Studio" : ""}
          </span>
        )}
        <button type="button" className="pad-icon inline-flex items-center justify-center gap-1 min-w-6.5 h-6.5 [padding:0_4px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] text-[17px] [line-height:1] cursor-pointer hover:[background:var(--chip)] hover:[color:var(--text)] [.pad-notice_&]:text-[14px]" aria-label="关闭设置" title="关闭" onClick={() => window.amo?.notes?.closeSettings()}>
          ×
        </button>
      </header>
      <div className="pad-rule flex-none h-0.25 [margin:0_16px] [background:var(--border)] [.ns-root_>_&]:[margin:0_22px] [&:not(amo-x)]:[.ns-dialog_>_&]:[margin:0_18px]" aria-hidden="true" />
      {host.kind === "ready" ? <Settings link={host.link} /> : <div className="pad-empty flex-1 flex items-center justify-center [font-size:var(--fs-sm)] [color:var(--text-dim)]">{host.kind === "connecting" ? "正在读取…" : host.reason}</div>}
    </div>
  );
}

function Settings({ link }: { link: HostLink }) {
  const [info, setInfo] = useState<NotesInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState<string | null>(null);
  const [freed, setFreed] = useState<number | null>(null);

  const load = useCallback(() => {
    notesCall(link, "GET", "")
      .then(setInfo)
      .catch((err: unknown) => setError(message(err)));
  }, [link]);
  useEffect(() => {
    load();
    // Sizes change as pages and images are added: read again whenever the window comes forward.
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);

  async function run(fn: () => Promise<NotesInfo | (NotesInfo & { freed: number })>) {
    setBusy(true);
    setError(null);
    try {
      setInfo(await fn());
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }
  const patch = (body: Record<string, unknown>) => run(() => notesCall(link, "PATCH", "/settings", body));
  const open = (what: "folder" | "cache" | "home") => void notesCall(link, "POST", "/open", { what }).catch((err: unknown) => setError(message(err)));

  if (!info) return <div className="pad-empty flex-1 flex items-center justify-center [font-size:var(--fs-sm)] [color:var(--text-dim)]">{error ?? "正在读取…"}</div>;
  const s = info.settings;
  const total = info.usage.pages + info.usage.images + info.usage.cache;

  return (
    <div className="ns-body flex-1 min-h-0 overflow-y-auto [padding:4px_22px_18px] flex flex-col [font-size:var(--fs-sm)] [line-height:var(--lh)]">
      <ShortcutSection info={info} busy={busy} onSave={(shortcut) => void patch({ shortcut })} />
      <TodoSection link={link} info={info} busy={busy} onPatch={(body) => void patch(body)} />
      <PagesSection link={link} />

      <section className="ns-section flex flex-col gap-2 [padding:14px_0] [border-bottom:1px_solid_var(--divider)] [&.last]:[border-bottom:none]" aria-label="界面大小">
        <h2 className="ns-heading m-0 [font-size:var(--fs-body)] font-semibold">界面大小</h2>
        <div role="radiogroup" aria-label="界面大小" className="ns-seg flex [&_button]:h-7 [&_button]:[padding:0_12px] [&_button]:[border:1px_solid_var(--border)] [&_button]:bg-transparent [&_button]:[color:var(--text-dim)] [&_button]:[font-style:inherit] [&_button]:[font-variant:inherit] [&_button]:[font-weight:inherit] [&_button]:[line-height:inherit] [&_button]:[font-family:inherit] [&_button]:[font-size:var(--fs-cap)] [&_button]:cursor-pointer [&_button:first-child]:[border-radius:var(--r-m)_0_0_var(--r-m)] [&_button:last-child]:[border-radius:0_var(--r-m)_var(--r-m)_0] [&_button_+_button]:-ml-0.25 [&_button[aria-checked='true']]:relative [&_button[aria-checked='true']]:[border-color:var(--border-strong)] [&_button[aria-checked='true']]:[background:var(--selected)] [&_button[aria-checked='true']]:[color:var(--text)] [&_button[aria-checked='true']]:font-semibold">
          {SCALES.map(([scale, label]) => (
            <button key={scale} type="button" role="radio" aria-checked={Math.abs(s.uiScale - scale) < 0.001} disabled={busy} onClick={() => Math.abs(s.uiScale - scale) >= 0.001 && void patch({ uiScale: scale })} data-testid={`ns-scale-${scale}`}>
              {label}
            </button>
          ))}
        </div>
        <p className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">便签自己的文字和按钮大小，和 AMO Studio 的界面大小分开设。</p>
      </section>

      <section className="ns-section flex flex-col gap-2 [padding:14px_0] [border-bottom:1px_solid_var(--divider)] [&.last]:[border-bottom:none]" aria-label="主题">
        <h2 className="ns-heading m-0 [font-size:var(--fs-body)] font-semibold">主题</h2>
        <div role="radiogroup" aria-label="主题" className="ns-seg flex [&_button]:h-7 [&_button]:[padding:0_12px] [&_button]:[border:1px_solid_var(--border)] [&_button]:bg-transparent [&_button]:[color:var(--text-dim)] [&_button]:[font-style:inherit] [&_button]:[font-variant:inherit] [&_button]:[font-weight:inherit] [&_button]:[line-height:inherit] [&_button]:[font-family:inherit] [&_button]:[font-size:var(--fs-cap)] [&_button]:cursor-pointer [&_button:first-child]:[border-radius:var(--r-m)_0_0_var(--r-m)] [&_button:last-child]:[border-radius:0_var(--r-m)_var(--r-m)_0] [&_button_+_button]:-ml-0.25 [&_button[aria-checked='true']]:relative [&_button[aria-checked='true']]:[border-color:var(--border-strong)] [&_button[aria-checked='true']]:[background:var(--selected)] [&_button[aria-checked='true']]:[color:var(--text)] [&_button[aria-checked='true']]:font-semibold">
          {THEMES.map(([theme, label]) => (
            <button key={theme} type="button" role="radio" aria-checked={s.theme === theme} disabled={busy} onClick={() => s.theme !== theme && void patch({ theme })} data-testid={`ns-theme-${theme}`}>
              {label}
            </button>
          ))}
        </div>
        <p className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">便签、它的设置和托盘菜单都跟着变，和 AMO Studio 的主题分开设。</p>
      </section>

      <section className="ns-section flex flex-col gap-2 [padding:14px_0] [border-bottom:1px_solid_var(--divider)] [&.last]:[border-bottom:none]" aria-label="复制时的换行">
        <h2 className="ns-heading m-0 [font-size:var(--fs-body)] font-semibold">复制时的换行</h2>
        <div role="radiogroup" aria-label="复制时的换行" className="ns-seg flex [&_button]:h-7 [&_button]:[padding:0_12px] [&_button]:[border:1px_solid_var(--border)] [&_button]:bg-transparent [&_button]:[color:var(--text-dim)] [&_button]:[font-style:inherit] [&_button]:[font-variant:inherit] [&_button]:[font-weight:inherit] [&_button]:[line-height:inherit] [&_button]:[font-family:inherit] [&_button]:[font-size:var(--fs-cap)] [&_button]:cursor-pointer [&_button:first-child]:[border-radius:var(--r-m)_0_0_var(--r-m)] [&_button:last-child]:[border-radius:0_var(--r-m)_var(--r-m)_0] [&_button_+_button]:-ml-0.25 [&_button[aria-checked='true']]:relative [&_button[aria-checked='true']]:[border-color:var(--border-strong)] [&_button[aria-checked='true']]:[background:var(--selected)] [&_button[aria-checked='true']]:[color:var(--text)] [&_button[aria-checked='true']]:font-semibold">
          {NEWLINE_CHOICES.map((c) => (
            <button key={c.label} type="button" role="radio" aria-checked={s.safeNewlines === c.safe} disabled={busy} onClick={() => s.safeNewlines !== c.safe && void patch({ safeNewlines: c.safe })} data-testid={c.safe ? "ns-newlines-safe" : "ns-newlines-normal"}>
              {c.label}
            </button>
          ))}
        </div>
        <p className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">{NEWLINE_CHOICES.find((c) => c.safe === s.safeNewlines)!.hint}</p>
      </section>

      <section className="ns-section flex flex-col gap-2 [padding:14px_0] [border-bottom:1px_solid_var(--divider)] [&.last]:[border-bottom:none]" aria-label="启动">
        <h2 className="ns-heading m-0 [font-size:var(--fs-body)] font-semibold">启动</h2>
        <label className="ns-check flex items-center gap-2 cursor-pointer [&_input]:w-3.75 [&_input]:h-3.75 [&_input]:m-0 [&_input]:[accent-color:var(--primary)]">
          <input type="checkbox" checked={s.openAtLogin} disabled={busy} onChange={(e) => void patch({ openAtLogin: e.target.checked })} data-testid="ns-login" />
          开机时启动便签
        </label>
        <p className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">只在托盘里待着，不弹出窗口；按快捷键或点托盘图标呼出。</p>
      </section>

      <section className="ns-section flex flex-col gap-2 [padding:14px_0] [border-bottom:1px_solid_var(--divider)] [&.last]:[border-bottom:none]" aria-label="工作文件夹">
        <h2 className="ns-heading m-0 [font-size:var(--fs-body)] font-semibold">工作文件夹</h2>
        <div className="ns-row flex items-center gap-2 min-w-0">
          <span className="ns-path flex-1 min-w-0 h-7 box-border flex items-center [padding:0_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--panel-raised)] [font-family:var(--font-code)] text-[12px] overflow-hidden whitespace-nowrap text-ellipsis [&.plain]:h-auto [&.plain]:p-0 [&.plain]:border-0 [&.plain]:[background:none] [&.plain]:[color:var(--text-dim)] [&.plain]:block [.ns-fromto_&]:text-[12px] [.ns-fromto_&]:wrap-anywhere [.ns-fromto_&]:whitespace-normal" title={info.folder} data-testid="ns-folder">
            {info.folder}
          </span>
          <button
            type="button"
            className="btn-ghost small"
            disabled={busy || !window.amo?.notes}
            onClick={() =>
              void window.amo?.notes
                ?.pickFolder(info.folder)
                .then((dir) => dir && setMoving(dir))
                .catch(() => undefined)
            }
          >
            更改…
          </button>
          <button type="button" className="btn-ghost small dim" onClick={() => open("folder")}>
            打开
          </button>
        </div>
        <p className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">便签的每页内容和粘贴的图片都存在这里。默认在你的用户目录；换到别处时可以一键把现有内容迁移过去。</p>
        <div className="ns-usage flex items-center gap-2 mt-1 [padding:10px_12px] [border:1px_solid_var(--divider)] [border-radius:var(--r-m)] [background:var(--panel-raised)] [&_strong]:[font-family:var(--font-code)] [&_strong]:font-semibold">
          <div className="ns-usage-text flex-1 min-w-0 flex flex-col gap-0.5">
            <span>
              共占用 <strong data-testid="ns-total">{formatBytes(total)}</strong>
            </span>
            <span className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">
              便签内容 {formatBytes(info.usage.pages)} · 图片 {formatBytes(info.usage.images)} · 缓存 <span data-testid="ns-cache">{formatBytes(info.usage.cache)}</span>
            </span>
          </div>
          <button type="button" className="btn-ghost small dim" title={info.cacheDir} onClick={() => open("cache")}>
            打开临时文件夹
          </button>
          <button
            type="button"
            className="btn-ghost small"
            disabled={busy || info.usage.cache === 0}
            onClick={() =>
              void run(async () => {
                const r = await notesCall<NotesInfo & { freed: number }>(link, "POST", "/cache/clear");
                setFreed(r.freed);
                return r;
              })
            }
            data-testid="ns-clear-cache"
          >
            清理缓存
          </button>
        </div>
        <p className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">
          {freed !== null ? `清理了 ${formatBytes(freed)}。` : ""}缓存是已经不在任何一页里的图片（删掉的、清空页面时留下的）和临时文件。清理不会动现有的便签和图片。
        </p>
      </section>

      <section className="ns-section flex flex-col gap-2 [padding:14px_0] [border-bottom:1px_solid_var(--divider)] [&.last]:[border-bottom:none] last" aria-label="设置文件">
        <h2 className="ns-heading m-0 [font-size:var(--fs-body)] font-semibold">设置文件</h2>
        <div className="ns-row flex items-center gap-2 min-w-0">
          <span className="ns-path flex-1 min-w-0 h-7 box-border flex items-center [padding:0_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--panel-raised)] [font-family:var(--font-code)] text-[12px] overflow-hidden whitespace-nowrap text-ellipsis [&.plain]:h-auto [&.plain]:p-0 [&.plain]:border-0 [&.plain]:[background:none] [&.plain]:[color:var(--text-dim)] [&.plain]:block [.ns-fromto_&]:text-[12px] [.ns-fromto_&]:wrap-anywhere [.ns-fromto_&]:whitespace-normal plain" title={info.settingsFile}>
            {info.settingsFile}
          </span>
          <button type="button" className="link-btn primary" onClick={() => open("home")}>
            打开所在文件夹
          </button>
        </div>
        <p className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">设置总是存在用户目录里，换工作文件夹也不变。</p>
      </section>

      {error && (
        <p className="form-error ns-error mt-2.5" role="alert">
          {error}
        </p>
      )}
      {moving && (
        <MoveDialog
          from={info.folder}
          to={moving}
          onCancel={() => setMoving(null)}
          onConfirm={(move) =>
            void run(async () => {
              const next = await notesCall(link, "POST", "/folder", { path: moving, move });
              setMoving(null);
              return next;
            })
          }
          busy={busy}
          error={error}
        />
      )}
    </div>
  );
}

function ShortcutSection({ info, busy, onSave }: { info: NotesInfo; busy: boolean; onSave(shortcut: string): void }) {
  const [capturing, setCapturing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const shortcut = info.settings.shortcut;

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Tab") return;
    e.preventDefault();
    if (e.key === "Escape") {
      e.currentTarget.blur();
      return;
    }
    const got = shortcutFromKey(e);
    if ("pending" in got) return;
    if ("invalid" in got) {
      setInvalid(true);
      return;
    }
    e.currentTarget.blur();
    if (got.shortcut !== shortcut) onSave(got.shortcut);
  }

  const status = info.shortcut;
  const line = invalid
    ? { text: "需要 Ctrl、Alt 或 Win 加一个键，或者单独的 F1–F24", alert: true }
    : status.error
      ? { text: status.error, alert: true }
      : { text: status.active ? `已生效：${shortcutLabel(status.active)}` : "快捷键已关闭，可以点托盘图标打开便签。", alert: false };

  return (
    <section className="ns-section flex flex-col gap-2 [padding:14px_0] [border-bottom:1px_solid_var(--divider)] [&.last]:[border-bottom:none]" aria-label="快捷键">
      <h2 className="ns-heading m-0 [font-size:var(--fs-body)] font-semibold">快捷键</h2>
      <div className="ns-row flex items-center gap-2 min-w-0">
        <label htmlFor="ns-key" className="ns-label [color:var(--text-dim)] whitespace-nowrap">
          呼出 / 隐藏
        </label>
        <input
          id="ns-key"
          className="field [html.dark_&]:[background:color-mix(in_srgb,var(--input)_30%,transparent)] [html_&:focus-visible]:[border-color:var(--ring)] [html_&:focus]:[border-color:var(--ring)] pad-shortcut [font-family:var(--font-code)] cursor-pointer [caret-color:transparent] focus:[border-color:var(--primary)] focus:[background:var(--tint)] ns-grow flex-1 min-w-0"
          readOnly
          value={capturing ? "请按下新的组合键…" : shortcutLabel(shortcut)}
          disabled={busy}
          data-testid="ns-shortcut"
          onFocus={() => {
            setCapturing(true);
            setInvalid(false);
          }}
          onBlur={() => setCapturing(false)}
          onKeyDown={onKey}
        />
        <button type="button" className="btn-ghost small" disabled={busy || shortcut === DEFAULT_SCRATCHPAD_SHORTCUT} onClick={() => onSave(DEFAULT_SCRATCHPAD_SHORTCUT)}>
          恢复默认
        </button>
        <button type="button" className="btn-ghost small" disabled={busy || !shortcut} onClick={() => onSave("")}>
          关闭
        </button>
      </div>
      <p className={line.alert ? "form-error" : "ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]"} role={line.alert ? "alert" : "status"} data-testid="ns-shortcut-status">
        点一下输入框再按新的组合键。{line.text}
      </p>
    </section>
  );
}

const KEEP_LABEL = (days: number) => (days ? `${days} 天` : "一直留着");

/** 待办 (2026-11-01): 使用待办 (on unless turned off), who it belongs to, how long done items stay. */
function TodoSection({ link, info, busy, onPatch }: { link: HostLink; info: NotesInfo; busy: boolean; onPatch(body: Record<string, unknown>): void }) {
  const s = info.settings;
  const [todo, setTodo] = useState<TodoView | null>(null);
  const [platformMissing, setPlatformMissing] = useState(false);
  useEffect(() => {
    void todoView(link)
      .then(setTodo)
      .catch(() => undefined);
    return onHostEvent((e) => {
      const ev = e as unknown as { type: string; todo?: TodoView };
      if (ev.type === "todo.updated" && ev.todo) setTodo(ev.todo);
    });
  }, [link]);
  const account = todo?.account;
  return (
    <section className="ns-section flex flex-col gap-2 [padding:14px_0] [border-bottom:1px_solid_var(--divider)] [&.last]:[border-bottom:none]" aria-label="待办">
      <h2 className="ns-heading m-0 [font-size:var(--fs-body)] font-semibold">待办</h2>
      <label className="ns-check flex items-center gap-2 cursor-pointer [&_input]:w-3.75 [&_input]:h-3.75 [&_input]:m-0 [&_input]:[accent-color:var(--primary)]">
        <input type="checkbox" checked={s.useTodo} disabled={busy} onChange={(e) => onPatch({ useTodo: e.target.checked })} data-testid="ns-use-todo" />
        使用待办
      </label>
      <p className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">{s.useTodo ? "托盘菜单里有「显示待办」。每台设备一张表，另有一张同账号设备共通的表，都存在团队服务器上。" : "关着：托盘里没有「显示待办」，也不连服务器。服务器上的待办不删，再打开时会同步回来。"}</p>
      {s.useTodo && (
        <>
          <div className="ns-row flex items-center gap-2 min-w-0">
            <span className="ns-label [color:var(--text-dim)] whitespace-nowrap">账号</span>
            {account ? (
              <span className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]" data-testid="ns-todo-account">
                {account.name} · {account.server.replace(/^https?:\/\//, "")}（换账号去 AMO 平台）
              </span>
            ) : (
              <>
                <span className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]" data-testid="ns-todo-account">
                  未登录
                </span>
                <button type="button" className="link-btn primary" onClick={() => void openPlatform(link).then((ok) => setPlatformMissing(!ok))}>
                  在 AMO 平台里登录
                </button>
              </>
            )}
          </div>
          {platformMissing && <p className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">这台电脑上没找到 AMO 平台：先从团队服务器下载安装平台。</p>}
          <div className="ns-row flex items-center gap-2 min-w-0">
            <span className="ns-label [color:var(--text-dim)] whitespace-nowrap">已完成保留</span>
            <div role="radiogroup" aria-label="已完成保留" className="ns-seg flex [&_button]:h-7 [&_button]:[padding:0_12px] [&_button]:[border:1px_solid_var(--border)] [&_button]:bg-transparent [&_button]:[color:var(--text-dim)] [&_button]:[font-style:inherit] [&_button]:[font-variant:inherit] [&_button]:[font-weight:inherit] [&_button]:[line-height:inherit] [&_button]:[font-family:inherit] [&_button]:[font-size:var(--fs-cap)] [&_button]:cursor-pointer [&_button:first-child]:[border-radius:var(--r-m)_0_0_var(--r-m)] [&_button:last-child]:[border-radius:0_var(--r-m)_var(--r-m)_0] [&_button_+_button]:-ml-0.25 [&_button[aria-checked='true']]:relative [&_button[aria-checked='true']]:[border-color:var(--border-strong)] [&_button[aria-checked='true']]:[background:var(--selected)] [&_button[aria-checked='true']]:[color:var(--text)] [&_button[aria-checked='true']]:font-semibold">
              {TODO_KEEP_CHOICES.map((days) => (
                <button key={days} type="button" role="radio" aria-checked={s.todoKeepDays === days} disabled={busy} onClick={() => s.todoKeepDays !== days && onPatch({ todoKeepDays: days })} data-testid={`ns-keep-${days}`}>
                  {KEEP_LABEL(days)}
                </button>
              ))}
            </div>
          </div>
          <p className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">做完超过这么久的自动删掉（所有设备一起）；也可以随时在待办里点「清除已完成」。</p>
        </>
      )}
    </section>
  );
}

function PagesSection({ link }: { link: HostLink }) {
  const pad = useScratchpad(link);
  const count = pad.doc?.pages.length ?? 0;
  const kept = pad.doc?.keptPages ?? [];
  return (
    <section className="ns-section flex flex-col gap-2 [padding:14px_0] [border-bottom:1px_solid_var(--divider)] [&.last]:[border-bottom:none]" aria-label="页数">
      <h2 className="ns-heading m-0 [font-size:var(--fs-body)] font-semibold">页数</h2>
      <div className="ns-row flex items-center gap-2 min-w-0">
        <span className="pad-count inline-flex items-center gap-1.5 [font-size:var(--fs-sm)] [color:var(--text)] whitespace-nowrap">
          <button type="button" className="pad-step w-5 h-5 p-0 [border:1px_solid_var(--border)] [border-radius:var(--r-s)] [background:var(--panel)] [color:var(--text)] text-[12px] [line-height:1] cursor-pointer disabled:[opacity:0.4] disabled:cursor-default" aria-label="减少一页" disabled={!pad.doc || count <= 1} onClick={() => pad.setPageCount(count - 1)}>
            −
          </button>
          <span className="pad-count-value [min-width:1.5em] text-center [font-family:var(--font-code)]" data-testid="ns-page-count">
            {pad.doc ? count : "…"}
          </span>
          <button type="button" className="pad-step w-5 h-5 p-0 [border:1px_solid_var(--border)] [border-radius:var(--r-s)] [background:var(--panel)] [color:var(--text)] text-[12px] [line-height:1] cursor-pointer disabled:[opacity:0.4] disabled:cursor-default" aria-label="增加一页" disabled={!pad.doc || count >= SCRATCHPAD_MAX_PAGES} onClick={() => pad.setPageCount(count + 1)}>
            +
          </button>
        </span>
        <span className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">最多 {SCRATCHPAD_MAX_PAGES} 页，便签里用 Alt+1…9 切换。减少页数不会删掉内容。</span>
      </div>
      {kept.length > 0 && <p className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">第 {kept.join("、")} 页还有内容，现在藏着。</p>}
    </section>
  );
}

function MoveDialog({ from, to, busy, error, onCancel, onConfirm }: { from: string; to: string; busy: boolean; error: string | null; onCancel(): void; onConfirm(move: boolean): void }) {
  const [move, setMove] = useState(true);
  return (
    <div className="ns-scrim fixed inset-0 z-50 flex items-center justify-center p-4 [background:var(--overlay,rgba(34,32,28,0.25))]" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="ns-dialog [width:min(480px,100%)] flex flex-col [background:var(--panel)] [border:1px_solid_var(--border-strong)] [box-shadow:0_14px_36px_var(--shadow)]" role="dialog" aria-label="更换工作文件夹" data-testid="ns-move">
        <header className="pad-head flex items-center gap-2.5 h-9 [padding:0_8px_0_16px] [-webkit-app-region:drag] select-none [&_button]:[-webkit-app-region:no-drag] [.ns-root_>_&]:pl-5.5 [&:not(amo-x)]:[.ns-dialog_>_&]:pl-4.5">
          <span className="pad-name inline-flex items-center gap-1.5 [font-family:var(--font-display)] font-bold [font-size:var(--fs-sm)] [letter-spacing:var(--ls-label)]">更换工作文件夹</span>
          <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
          <button type="button" className="pad-icon inline-flex items-center justify-center gap-1 min-w-6.5 h-6.5 [padding:0_4px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text-dim)] text-[17px] [line-height:1] cursor-pointer hover:[background:var(--chip)] hover:[color:var(--text)] [.pad-notice_&]:text-[14px]" aria-label="取消" onClick={onCancel}>
            ×
          </button>
        </header>
        <div className="pad-rule flex-none h-0.25 [margin:0_16px] [background:var(--border)] [.ns-root_>_&]:[margin:0_22px] [&:not(amo-x)]:[.ns-dialog_>_&]:[margin:0_18px]" aria-hidden="true" />
        <div className="ns-dialog-body flex flex-col gap-3 [padding:16px_18px] [font-size:var(--fs-sm)] [line-height:var(--lh)]">
          <div className="ns-fromto grid [grid-template-columns:32px_minmax(0,1fr)] [gap:6px_8px] items-baseline">
            <span className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">从</span>
            <span className="ns-path flex-1 min-w-0 h-7 box-border flex items-center [padding:0_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--panel-raised)] [font-family:var(--font-code)] text-[12px] overflow-hidden whitespace-nowrap text-ellipsis [&.plain]:h-auto [&.plain]:p-0 [&.plain]:border-0 [&.plain]:[background:none] [&.plain]:[color:var(--text-dim)] [&.plain]:block [.ns-fromto_&]:text-[12px] [.ns-fromto_&]:wrap-anywhere [.ns-fromto_&]:whitespace-normal plain">{from}</span>
            <span className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">到</span>
            <span className="ns-path flex-1 min-w-0 h-7 box-border flex items-center [padding:0_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [background:var(--panel-raised)] [font-family:var(--font-code)] text-[12px] overflow-hidden whitespace-nowrap text-ellipsis [&.plain]:h-auto [&.plain]:p-0 [&.plain]:border-0 [&.plain]:[background:none] [&.plain]:[color:var(--text-dim)] [&.plain]:block [.ns-fromto_&]:text-[12px] [.ns-fromto_&]:wrap-anywhere [.ns-fromto_&]:whitespace-normal plain">{to}</span>
          </div>
          <fieldset className="ns-choices m-0 p-0 border-0 flex flex-col gap-2 [&_legend]:p-0 [&_legend]:mb-1 [&_legend]:font-semibold [&_label]:flex [&_label]:items-start [&_label]:gap-2 [&_label]:cursor-pointer [&:not(amo-x)]:[&_input]:[margin:4px_0_0] [&_input]:[accent-color:var(--primary)] [&_label_>_span]:flex [&_label_>_span]:flex-col">
            <legend>现有内容怎么办</legend>
            <label>
              <input type="radio" name="ns-move" checked={move} onChange={() => setMove(true)} />
              <span>
                迁移过去（推荐）
                <span className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">复制到新文件夹再切换；旧文件夹里的留着，你可以自己删。</span>
              </span>
            </label>
            <label>
              <input type="radio" name="ns-move" checked={!move} onChange={() => setMove(false)} data-testid="ns-move-none" />
              <span>
                不迁移
                <span className="ns-hint m-0 [font-size:var(--fs-cap)] [color:var(--text-dim)]">新文件夹已有便签就用它的，没有就从空白开始。</span>
              </span>
            </label>
          </fieldset>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="pad-rule flex-none h-0.25 [margin:0_16px] [background:var(--border)] [.ns-root_>_&]:[margin:0_22px] [&:not(amo-x)]:[.ns-dialog_>_&]:[margin:0_18px]" aria-hidden="true" />
        <footer className="pad-foot flex items-center gap-1.5 h-10 [padding:0_10px_0_16px] ns-dialog-foot pr-3.5">
          <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
          <button type="button" className="btn-ghost small" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="btn-primary small" disabled={busy} onClick={() => onConfirm(move)} data-testid="ns-move-confirm">
            {move ? "迁移并切换" : "切换"}
          </button>
        </footer>
      </div>
    </div>
  );
}
