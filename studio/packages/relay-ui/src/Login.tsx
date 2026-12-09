import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import iconUrl from "./icon.svg";
import { browserAccounts, browserServer, rememberBrowserAccount, shell } from "./env.js";
import type { Identity } from "./session.js";
import { RelayClient, RelayClientError, type Health, type SavedAccount, type ShellInfo } from "./shared.js";
import { spanText, useSecondTick, useServerStatus, useUpdates, type ServerStatus, type Updates } from "./update.js";
import { ShellUpdatePage, useShellUpdate } from "./ShellUpdate.js";
import { macLights, ownTitleBar, WindowControls } from "./Window.js";

// The first screen after the loader: who to log in as (saved accounts, password filled in), or a new account, and
// whether the service is there (checked again every few seconds while it is not). A newer client found here is
// applied at once unless something was typed; the window reloads into it — no restart.

const errorText = (err: unknown) => (err instanceof RelayClientError || err instanceof Error ? err.message : String(err));

export function Login({ onSignedIn }: { onSignedIn: (me: Identity) => void }) {
  const [info, setInfo] = useState<ShellInfo | null>(null);
  const server = info?.server ?? (shell ? "" : browserServer());
  const status = useServerStatus(server);
  const health = status.health;
  const offline = !!status.error;
  // Typed something: an update waits for the button instead of reloading under their hands.
  const touched = useRef(false);
  const updates = useUpdates(health?.client ?? null, () => !touched.current);
  const checkHealth = useCallback(async (): Promise<Health> => {
    if (!server) throw new Error("no server");
    const res = await fetch(`${server}/api/health`);
    return (await res.json()) as Health;
  }, [server]);
  const shellUpdate = useShellUpdate(checkHealth);
  const [shellOpen, setShellOpen] = useState(false);
  const [accounts, setAccounts] = useState<SavedAccount[]>([]);
  // None saved for this address: the ones saved for others, so a service that moved to another machine (its data
  // copied along, 2026-10-28) still finds them; a login here saves them under this address.
  const [borrowed, setBorrowed] = useState(false);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [role, setRole] = useState("");
  const [invite, setInvite] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (shell) void shell.info().then(setInfo);
  }, []);

  useEffect(() => {
    if (!server) return;
    const client = new RelayClient(server);
    void (shell ? shell.accounts() : Promise.resolve(browserAccounts())).then((all) => {
      let here = all.filter((a) => a.server === client.server).sort((a, b) => b.lastUsed - a.lastUsed);
      setBorrowed(!here.length && all.length > 0);
      if (!here.length) here = [...all].sort((a, b) => b.lastUsed - a.lastUsed).filter((a, i, list) => list.findIndex((x) => x.name === a.name) === i);
      setAccounts(here);
      const last = here[0];
      if (last) {
        setName(last.name);
        setPassword(last.password ?? "");
      }
    });
  }, [server]);

  const pick = (a: SavedAccount) => {
    setMode("login");
    setName(a.name);
    setPassword(a.password ?? "");
    setError(null);
  };

  const forget = async (a: SavedAccount) => {
    await shell?.forgetAccount(a.server, a.name);
    setAccounts((list) => list.filter((x) => x !== a));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === "register" && password !== password2) return setError("两次输入的密码不一样");
    setBusy(true);
    try {
      const client = new RelayClient(server);
      const res = mode === "register" ? await client.register(name.trim(), password, { role: role.trim(), passphrase: invite || undefined }) : await client.login(name.trim(), password);
      const me: Identity = { server: client.server, name: res.name, role: res.role, key: res.key, service: health?.name ?? "AMO 中转" };
      if (shell) {
        await shell.saveAccount({ server: client.server, name: res.name, password: remember ? password : null });
        await shell.signedIn({ server: client.server, name: res.name, key: res.key });
      } else {
        rememberBrowserAccount(client.server, res.name);
      }
      onSignedIn(me);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (shellOpen && shellUpdate) return <ShellUpdatePage update={shellUpdate} server={server} onClose={() => setShellOpen(false)} />;
  return (
    <div className="login-page [min-height:100%] flex items-center justify-center [padding:24px_16px] [background:var(--bg)] relative">
      {ownTitleBar && (
        <div className={`login-titlebar absolute top-0 left-0 right-0 h-10 flex [-webkit-app-region:drag] ${macLights ? "mac" : ""}`}>
          <span className="grow flex-1 [.group-box_&]:min-w-0 [.group-box_&]:flex [.group-box_&]:flex-col [.group-box_&]:gap-0.25 [.float-head_&]:flex-1" />
          <WindowControls />
        </div>
      )}
      <div className="login-card w-105 max-w-full [background:var(--panel)] [border:1px_solid_var(--border-strong)] [border-radius:calc(var(--r-l)_+_4px)] [padding:26px_28px_18px] [box-shadow:0_14px_36px_var(--shadow)]">
        <div className="brand flex gap-3 items-center mb-3.5 [&_h1]:[font-family:var(--font-display)] [&_h1]:[font-size:var(--fs-h2)] [&_h1]:m-0 [&_p]:m-0 [&_p]:[font-size:var(--fs-sm)] [@media(max-width:_860px)]:[.topbar_&]:min-w-0 [.topbar_&]:m-0 [.topbar_&]:gap-2.25 [.topbar_&]:flex-none [.topbar_&]:min-w-0">
          <img className="brand-mark w-8.5 h-8.5 flex-none grid [place-items:center] [border:2px_solid_var(--text)] [border-radius:var(--r-m)] [font-family:var(--font-display)] font-bold text-[16px] [img&]:border-0 [img&]:[border-radius:0] [img&]:[object-fit:contain] [.topbar_img&]:w-5.5 [.topbar_img&]:h-5.5" src={iconUrl} alt="" />
          <div>
            <h1>{health?.name ?? "AMO 中转"}</h1>
            <p className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">和团队直接沟通，AI 也能把要确认的事发给对方</p>
          </div>
        </div>

        <ServerLine server={server} status={status} />

        {updates.update && <UpdateBanner updates={updates} server={server} auto={touched.current ? null : "马上自动更新"} />}

        {shellUpdate && (
          <button type="button" className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] shell-notice flex flex-col items-start [&:not(amo-x)]:gap-0.5 w-full text-left [&:not(amo-x)]:[margin:0_0_10px] cursor-pointer h-auto [padding:8px_12px] [color:var(--attention)]" onClick={() => setShellOpen(true)}>
            <b>桌面程序可更新</b>
            <span className="tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">{shellUpdate.kind === "auto" ? `新版 ${shellUpdate.target?.build} · 点这里一键更新` : "点这里看怎么换新版"}</span>
          </button>
        )}

        {mode === "login" && accounts.length > 0 && borrowed && <div className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">这些账号是在别的服务器地址上记住的，服务器搬过家的话照样能登录。</div>}
        {mode === "login" && accounts.length > 0 && (
          <div className="saved flex flex-wrap gap-1.5 [margin:10px_0_2px]">
            {accounts.map((a) => (
              <span key={a.name} className={`saved-chip inline-flex items-center [border:1px_solid_var(--border)] [border-radius:999px] [background:var(--panel-raised)] [&.on]:[border-color:var(--primary)] [&.on]:[background:var(--tint)] [&_>_button:first-child]:h-6.5 [&_>_button:first-child]:border-0 [&_>_button:first-child]:[background:none] [&_>_button:first-child]:inline-flex [&_>_button:first-child]:gap-1.5 [&_>_button:first-child]:items-center [&_>_button:first-child]:[padding:0_6px_0_3px] [&_>_button:first-child]:[border-radius:999px] [&_.x]:w-5.5 [&_.x]:h-5.5 [&_.x]:text-[14px] ${a.name === name ? "on" : ""}`}>
                <button type="button" onClick={() => pick(a)}>
                  <span className="avatar inline-grid [place-items:center] flex-none w-7 h-7 [border-radius:50%] [color:#fff] font-semibold text-[13px] [&.small]:w-5 [&.small]:h-5 [&.small]:text-[11px] [img&]:[object-fit:cover] [img&]:[background:var(--chip)] [&:not(amo-x)]:[&.big]:w-18 [&:not(amo-x)]:[&.big]:h-18 [&:not(amo-x)]:[&.big]:text-[30px] [.face_&]:[box-shadow:0_0_0_2px_var(--bg-header)] [.rail_.me-chip_&]:w-8 [.rail_.me-chip_&]:h-8 [.rail_.me-chip_&]:text-[13px] [&:not(amo-x)]:[.list-row-av_&]:w-8.5 [&:not(amo-x)]:[.list-row-av_&]:h-8.5 [&:not(amo-x)]:[.list-row-av_&]:text-[13px] [&.sq]:[border-radius:8px] [&.group]:[background:var(--muted-dot)] [&.group]:[color:#fff] [&:not(amo-x)]:[.msg-av_&]:w-8 [&:not(amo-x)]:[.msg-av_&]:h-8 [&:not(amo-x)]:[.msg-av_&]:text-[13px] [&.ai]:[border-radius:8px] [&:not(amo-x)]:[&.ai]:[background:var(--ai-bg)] [&:not(amo-x)]:[&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:[font-family:var(--font-code)] [&:not(amo-x):not(amo-x)]:[&.ai]:text-[11px] [&.ai]:font-semibold [&:not(amo-x)]:[.person-head_&.big]:w-11 [&:not(amo-x)]:[.person-head_&.big]:h-11 [&:not(amo-x)]:[.person-head_&.big]:text-[17px] [&:not(amo-x):not(amo-x)]:[.group-box_&]:w-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:h-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:text-[12px] [.bd-viewers_&]:-mr-1 [.bd-viewers_&]:[border:2px_solid_var(--panel)] small [button&]:[height:var(--ctl-s)] [button&]:[font-size:var(--fs-cap)] [.avatar&]:w-5 [.avatar&]:h-5 [.avatar&]:text-[11px] [&:not(amo-x):not(amo-x)]:[.att-pick_>_button&]:h-8.5">{a.name.slice(0, 1)}</span>
                  {a.name}
                  {a.password ? <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">已存密码</span> : null}
                </button>
                {shell && (
                  <button type="button" className="x [button&]:h-7 [button&]:w-7 [button&]:p-0 [button&]:border-0 [button&]:bg-transparent [button&]:[color:var(--text-dim)] [button&]:text-[18px] [button&]:[line-height:1] [button&:hover:not(:disabled)]:[background:var(--chip)] [button&:hover:not(:disabled)]:[color:var(--text)]" title="不再记住这个账号" onClick={() => void forget(a)}>
                    ×
                  </button>
                )}
              </span>
            ))}
          </div>
        )}

        <form onSubmit={(e) => void submit(e)} onInput={() => (touched.current = true)} className="form flex flex-col gap-2.5 mt-3 [&_label]:flex [&_label]:flex-col [&_label]:gap-1 [&_label]:[font-size:var(--fs-cap)] [&_label]:[color:var(--text-dim)] [&_label.check]:flex-row [&_label.check]:items-center [&_label.check]:gap-1.5 [&_label.check]:[color:var(--text)] [&_label.check]:[font-size:var(--fs-sm)] [.login-card_&_button.primary]:[height:var(--ctl-l)] [.login-card_&_button.primary]:mt-1">
          <label>
            名字
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" placeholder="团队里大家认得的名字" autoFocus required maxLength={32} />
          </label>
          <label>
            密码
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "register" ? "new-password" : "current-password"} required minLength={4} />
          </label>
          {mode === "register" && (
            <>
              <label>
                再输一次密码
                <input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" required minLength={4} />
              </label>
              <label>
                负责什么 <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">（可不填，AI 会看这个来决定问谁）</span>
                <input value={role} onChange={(e) => setRole(e.target.value)} placeholder="比如：程序 · 战斗" maxLength={60} />
              </label>
              {health?.invite && (
                <label>
                  邀请口令
                  <input value={invite} onChange={(e) => setInvite(e.target.value)} required />
                </label>
              )}
            </>
          )}
          {shell && (
            <label className="check">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              记住密码
            </label>
          )}
          {error && <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&:not(amo-x)]:[&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] error [.notice&]:[border-color:var(--error-border)] [.strip&:hover:not(:disabled)]:[background:var(--error-bg)]">{error}</div>}
          <button className="primary" disabled={busy || !server || offline || !health}>
            {busy ? "请稍候…" : offline ? "服务器离线，连上后再登录" : mode === "login" ? "登录" : "注册并登录"}
          </button>
        </form>

        <div className="login-foot flex justify-between items-center mt-4 pt-3 [border-top:1px_solid_var(--border)] gap-2 flex-wrap">
          {mode === "login" ? (
            <button type="button" className="link" onClick={() => ((touched.current = true), setMode("register"), setError(null), setPassword(""))}>
              没有账号？注册一个
            </button>
          ) : (
            <button type="button" className="link" onClick={() => (setMode("login"), setError(null))}>
              已有账号，去登录
            </button>
          )}
          <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">
            {server || "未设置服务器"}
            {shell && (
              <>
                {" · "}
                <button type="button" className="link tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5" onClick={() => shell!.changeServer()}>
                  更换
                </button>
                {" · 客户端 "}
                {info?.contentVersion}
              </>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * A client installed by AMO 平台 with nobody logged in there (2026-10-29, AGENTS.md rule 7: login lives in the platform):
 * no form here, only where to log in. The app looks again every few seconds and signs in by itself once there is one.
 */
export function PlatformLogin({ server, problem, onRetry }: { server: string; problem: string | null; onRetry: () => void }) {
  const status = useServerStatus(server);
  return (
    <div className="login-page [min-height:100%] flex items-center justify-center [padding:24px_16px] [background:var(--bg)] relative">
      {ownTitleBar && (
        <div className={`login-titlebar absolute top-0 left-0 right-0 h-10 flex [-webkit-app-region:drag] ${macLights ? "mac" : ""}`}>
          <span className="grow flex-1 [.group-box_&]:min-w-0 [.group-box_&]:flex [.group-box_&]:flex-col [.group-box_&]:gap-0.25 [.float-head_&]:flex-1" />
          <WindowControls />
        </div>
      )}
      <div className="login-card w-105 max-w-full [background:var(--panel)] [border:1px_solid_var(--border-strong)] [border-radius:calc(var(--r-l)_+_4px)] [padding:26px_28px_18px] [box-shadow:0_14px_36px_var(--shadow)]" data-testid="platform-login">
        <div className="brand flex gap-3 items-center mb-3.5 [&_h1]:[font-family:var(--font-display)] [&_h1]:[font-size:var(--fs-h2)] [&_h1]:m-0 [&_p]:m-0 [&_p]:[font-size:var(--fs-sm)] [@media(max-width:_860px)]:[.topbar_&]:min-w-0 [.topbar_&]:m-0 [.topbar_&]:gap-2.25 [.topbar_&]:flex-none [.topbar_&]:min-w-0">
          <img className="brand-mark w-8.5 h-8.5 flex-none grid [place-items:center] [border:2px_solid_var(--text)] [border-radius:var(--r-m)] [font-family:var(--font-display)] font-bold text-[16px] [img&]:border-0 [img&]:[border-radius:0] [img&]:[object-fit:contain] [.topbar_img&]:w-5.5 [.topbar_img&]:h-5.5" src={iconUrl} alt="" />
          <div>
            <h1>{status.health?.name ?? "AMO 中转"}</h1>
            <p className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">和团队直接沟通，AI 也能把要确认的事发给对方</p>
          </div>
        </div>
        {server && <ServerLine server={server} status={status} />}
        <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag]">
          <b>在 AMO 平台里登录</b>
          <span className="tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">AMO 中转用 AMO 平台的账号。打开 AMO 平台，在「账号」里登录或注册，登录后这里会自动连上。</span>
        </div>
        {problem && <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&:not(amo-x)]:[&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] error [.notice&]:[border-color:var(--error-border)] [.strip&:hover:not(:disabled)]:[background:var(--error-bg)]">{problem}</div>}
        <button type="button" className="primary" onClick={onRetry} data-testid="platform-login-retry">
          已经登录了，再试一次
        </button>
      </div>
    </div>
  );
}

/** Whether the service is there: online with its name, or unreachable with the next try and a way to try now. */
function ServerLine({ server, status }: { server: string; status: ServerStatus }) {
  const now = useSecondTick(!!status.error);
  if (!server) return <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&:not(amo-x)]:[&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] error [.notice&]:[border-color:var(--error-border)] [.strip&:hover:not(:disabled)]:[background:var(--error-bg)]">没有设置服务器地址。</div>;
  if (!status.error)
    return (
      <div className={`server-line flex items-center gap-1.75 [font-size:var(--fs-cap)] [color:var(--text-faint)] [margin:0_0_10px] ${status.health ? "online" : "checking"}`}>
        <span className="conn-dot w-1.75 h-1.75 [border-radius:50%] [background:var(--muted-dot)] flex-none [.online_>_&]:[background:var(--running)] [&:not(amo-x)]:[.offline_>_&]:[background:var(--error)] [.connecting_>_&]:[animation:pulse_1.2s_ease-in-out_infinite] [.checking_>_&]:[animation:pulse_1.2s_ease-in-out_infinite]" />
        {status.health ? `服务器在线 · ${server}` : `正在连接 ${server}…`}
      </div>
    );
  return (
    <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&:not(amo-x)]:[&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] error [.notice&]:[border-color:var(--error-border)] [.strip&:hover:not(:disabled)]:[background:var(--error-bg)] server-down" role="status">
      <div>
        <b>! 服务器离线</b>
        <span className="tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">
          {" "}
          · {server} · {status.error}
          {status.offlineSince && now - status.offlineSince > 10_000 ? ` · 已离线 ${spanText(now - status.offlineSince)}` : ""}
        </span>
      </div>
      <div className="tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">
        {status.checking ? "正在重试…" : `${spanText((status.nextAt ?? now) - now)}后自动重试`}
        {" · "}
        <button type="button" className="link tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5" onClick={status.retry} disabled={status.checking}>
          立即重试
        </button>
        {shell && (
          <>
            {" · "}
            <button type="button" className="link tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5" onClick={() => shell!.changeServer()}>
              换一个地址
            </button>
          </>
        )}
      </div>
      <div className="tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5 muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">服务开着的那台电脑关机、睡眠或断网时会这样；它恢复后这里会自动连上。</div>
    </div>
  );
}

/** A newer client on the service: it updates by itself when nothing would be lost (`auto` says when); or right now. */
export function UpdateBanner({ updates, server, auto, compact = false }: { updates: Updates; server: string; auto: string | null; compact?: boolean }) {
  const { update, progress, error } = updates;
  if (!update) return null;
  if (update.needShell && update.updatedBy === "platform") return <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] update">新版本 {update.latest} 要新的桌面程序：在 AMO 平台的「工具」里更新 AMO 中转。</div>;
  if (update.needShell) {
    return (
      <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] update">
        新版本 {update.latest} 需要重新下载客户端。
        <button type="button" className="link" onClick={() => shell?.openExternal(server)}>
          打开下载页
        </button>
      </div>
    );
  }
  return (
    <div className={`notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] update ${compact ? "compact" : ""}`}>
      {progress ? (
        <div className="update-progress flex-1">
          正在更新到 {update.latest}…
          <div className="bar h-1 [border-radius:2px] [background:var(--chip)] overflow-hidden mt-1 [&_>_div]:h-full [&_>_div]:[background:var(--primary)] [&_>_div]:[transition:width_0.2s] [.shell-progress_&]:h-1.5 [.shell-progress_&]:[border-radius:3px] [.shell-progress_&]:[background:var(--border)] [.shell-progress_&]:overflow-hidden [.shell-progress_&_span]:block [.shell-progress_&_span]:h-full [.shell-progress_&_span]:[background:var(--accent)] [.shell-progress_&_span]:[transition:width_0.2s]">
            <div style={{ width: `${Math.round((progress.done / Math.max(progress.total, 1)) * 100)}%` }} />
          </div>
        </div>
      ) : (
        <>
          <span>
            有新版本 <b>{update.latest}</b>
            {!compact && update.current && <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">（现在是 {update.current}）</span>}
            {auto && !error && <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5"> · {auto}</span>}
          </span>
          <button type="button" className="primary small" onClick={() => void updates.apply()}>
            立即更新
          </button>
        </>
      )}
      {error && <div className="error tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">更新失败：{error}</div>}
    </div>
  );
}
