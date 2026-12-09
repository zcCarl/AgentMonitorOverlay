import { useEffect, useRef, useState, type FormEvent } from "react";
import { call, serverLabel, type PlatformView, type ProfilePatch, type ProfileSaveResult } from "./bridge.js";
import { avatarColor, squareImage } from "./profile.js";

// 账号 (2026-10-28, the user: the account out of 设置 into a page of its own, and editing the nickname, picture and 负责什么
// moved here from the relay client, which now only shows them). The team server's GET / PATCH /api/me, through the main
// process (Platform.loadProfile / saveProfile); 退出登录 moved here from 设置.

/** A face: the picture, or the initial (of the nickname, else the name) on a colour picked from the account name. */
export function Face({ name, nick, avatar, size }: { name: string; nick: string; avatar: string | null; size: "small" | "big" }) {
  if (avatar) return <img className={`pf-face flex-none inline-flex items-center justify-center [border-radius:50%] [color:#fff] font-semibold [object-fit:cover] select-none [&.small]:w-6.5 [&.small]:h-6.5 [&.small]:text-[13px] [&:not(amo-x)]:[&.big]:w-18 [&:not(amo-x)]:[&.big]:h-18 [&:not(amo-x)]:[&.big]:text-[30px] ${size}`} src={avatar} alt="" />;
  return (
    <span className={`pf-face flex-none inline-flex items-center justify-center [border-radius:50%] [color:#fff] font-semibold [object-fit:cover] select-none [&.small]:w-6.5 [&.small]:h-6.5 [&.small]:text-[13px] [&:not(amo-x)]:[&.big]:w-18 [&:not(amo-x)]:[&.big]:h-18 [&:not(amo-x)]:[&.big]:text-[30px] ${size}`} style={{ background: avatarColor(name) }} aria-hidden="true">
      {(nick || name).slice(0, 1)}
    </span>
  );
}

export function AccountPage({ view }: { view: PlatformView }) {
  const name = view.account?.name ?? "";
  const server = view.account ? serverLabel(view.account.server) : "";
  const p = view.profile;
  const data = p.data;
  const [nick, setNick] = useState(data?.nick ?? "");
  const [role, setRole] = useState(data?.role ?? "");
  const [avatar, setAvatar] = useState<string | null>(data?.avatar ?? null);
  /** Edited since the last save or read: what the server says no longer replaces the form. */
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  // Read again on coming here: someone may have changed it from another computer.
  useEffect(() => {
    void call("loadProfile").catch(() => undefined);
  }, []);
  useEffect(() => {
    if (touched || !data) return;
    setNick(data.nick);
    setRole(data.role);
    setAvatar(data.avatar);
  }, [data, touched]);

  const edit = () => {
    setTouched(true);
    setResult(null);
  };
  const patch: ProfilePatch = {};
  if (data && nick.trim() !== data.nick) patch.nick = nick.trim();
  if (data && role.trim() !== data.role) patch.role = role.trim();
  if (data && avatar !== data.avatar) patch.avatar = avatar;
  const changed = touched && Object.keys(patch).length > 0;

  const pickImage = async (f: File) => {
    try {
      setAvatar(await squareImage(f, 128));
      edit();
    } catch {
      setResult({ tone: "error", text: "这个文件读不出图片，换一张 PNG 或 JPEG 试试" });
    }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!changed || saving) return;
    setSaving(true);
    setResult(null);
    void call("saveProfile", patch)
      .catch((err: unknown): ProfileSaveResult => ({ ok: false, message: err instanceof Error ? err.message : String(err) }))
      .then((r) => {
        setSaving(false);
        if (!r.ok) return setResult({ tone: "error", text: r.message });
        setTouched(false);
        setResult({ tone: "ok", text: "已保存，团队里的人都会看到，AMO 中转里也是" });
      });
  };
  const undo = () => {
    setTouched(false);
    setResult(null);
    if (!data) return;
    setNick(data.nick);
    setRole(data.role);
    setAvatar(data.avatar);
  };
  const shown = nick.trim();

  return (
    <div className="pf-page flex flex-col gap-3.5 max-w-215">
      <div>
        <h1 className="pf-h1 m-0 [font-family:var(--font-display)] [font-size:var(--fs-h2)] font-semibold">账号</h1>
        <p className="pf-hint m-0 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&.pf-warn-text]:[color:var(--attention)]">团队服务器上的账号，AMO 中转里用的也是它。</p>
      </div>

      {p.state === "error" && (
        <div className="pf-banner flex items-center gap-3 [padding:10px_14px] [border-radius:var(--r-l)] [font-size:var(--fs-sm)] [&.warn]:[border:1px_solid_var(--attention-border)] [&.warn]:[background:var(--attention-bg)] [&.warn]:[color:var(--text)] [&_span]:flex-auto [&:not(amo-x)]:[&.ok]:[border:1px_solid_var(--border)] [&:not(amo-x)]:[&.ok]:[background:var(--tint)] [&.ok]:[color:var(--text)] [&:not(amo-x):not(amo-x)]:[&.error]:[border:1px_solid_var(--error-border)] [&:not(amo-x):not(amo-x)]:[&.error]:[background:var(--error-bg)] [&:not(amo-x)]:[&.error]:[color:var(--error-text)] [&.error]:font-semibold warn" role="status" data-testid="pf-profile-error">
          <span>! 读不到资料：{p.message}</span>
          <button type="button" className="btn-ghost pf-small [.btn-ghost&]:[height:var(--ctl-s)] [.btn-ghost&]:[padding:0_10px] [.btn-ghost&]:[font-size:var(--fs-cap)]" onClick={() => void call("loadProfile")}>
            重试
          </button>
        </div>
      )}

      <section className="pf-section pb-4 [border-bottom:1px_solid_var(--divider)] [&.last]:[border-bottom:none]" aria-label="资料">
        <h2 className="pf-h2 [margin:0_0_6px] [font-size:var(--fs-body)] font-semibold">资料</h2>
        <p className="pf-hint m-0 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&.pf-warn-text]:[color:var(--attention)] pf-section-hint mb-3">昵称、头像、负责什么，团队里的人都看得到；AMO 中转里也按这个显示，在那边改不了。</p>
        {data ? (
          <form className="pf-profile flex items-start gap-6 flex-wrap" onSubmit={save} aria-label="编辑资料">
            <div className="pf-profile-face flex-none flex flex-col items-center gap-1.5 w-27.5">
              <button type="button" className="pf-face-pick relative p-0 border-0 [border-radius:50%] bg-transparent cursor-pointer" onClick={() => file.current?.click()} title="换一张图片（会裁成正方形）" aria-label="换头像">
                <Face name={name} nick={shown} avatar={avatar} size="big" />
                <span className="pf-face-hint absolute [inset:auto_0_0_0] h-6 flex items-center justify-center [border-radius:0_0_36px_36px] [background:rgba(0,0,0,0.45)] [color:#fff] [font-size:var(--fs-cap)] opacity-0 [transition:opacity_120ms] [.pf-face-pick:hover_&]:opacity-100 [.pf-face-pick:focus-visible_&]:opacity-100" aria-hidden="true">
                  更换
                </span>
              </button>
              <div className="pf-face-acts flex flex-col items-center">
                <button type="button" className="pf-link h-6.5 [padding:0_8px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--primary)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] disabled:[color:var(--text-faint)] disabled:cursor-default [.pf-face-acts_&]:h-6 [.pf-face-acts_&]:[font-size:var(--fs-cap)]" onClick={() => file.current?.click()}>
                  上传图片
                </button>
                {avatar && (
                  <button
                    type="button"
                    className="pf-link h-6.5 [padding:0_8px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--primary)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] disabled:[color:var(--text-faint)] disabled:cursor-default [.pf-face-acts_&]:h-6 [.pf-face-acts_&]:[font-size:var(--fs-cap)]"
                    onClick={() => {
                      setAvatar(null);
                      edit();
                    }}
                  >
                    用文字头像
                  </button>
                )}
              </div>
              <input
                ref={file}
                type="file"
                accept="image/*"
                hidden
                data-testid="pf-avatar-file"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void pickImage(f);
                }}
              />
            </div>
            <div className="pf-profile-fields [flex:1_1_300px] min-w-0 max-w-115 flex flex-col gap-3">
              <div className="pf-profile-preview flex items-baseline gap-2 flex-wrap" data-testid="pf-profile-preview">
                <span className="pf-hint m-0 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&.pf-warn-text]:[color:var(--attention)]">别人看到的是</span>
                <b>
                  {shown || name}
                  {shown && <span className="pf-aka ml-0.5 [color:var(--text-faint)] font-normal">({name})</span>}
                </b>
              </div>
              <label className="pf-label [.pf-pair_&]:min-w-0 flex flex-col gap-1 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&_.field]:[height:var(--ctl-l)] [&_.field]:[font-size:var(--fs-body)]">
                <span>
                  昵称 <span className="pf-faint [color:var(--text-faint)] [font-size:var(--fs-cap)]">（不填就显示账号名）</span>
                </span>
                <input className="field" value={nick} onChange={(e) => (setNick(e.target.value), edit())} maxLength={32} placeholder={name} spellCheck={false} />
              </label>
              <label className="pf-label [.pf-pair_&]:min-w-0 flex flex-col gap-1 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&_.field]:[height:var(--ctl-l)] [&_.field]:[font-size:var(--fs-body)]">
                <span>
                  负责什么 <span className="pf-faint [color:var(--text-faint)] [font-size:var(--fs-cap)]">（AI 会看这个决定问谁）</span>
                </span>
                <input className="field" value={role} onChange={(e) => (setRole(e.target.value), edit())} maxLength={60} placeholder="比如：程序 · 战斗" spellCheck={false} />
              </label>
              <div className="pf-row flex items-center gap-3 flex-wrap">
                <button type="submit" className="btn-primary" disabled={!changed || saving}>
                  {saving ? "正在保存…" : "保存"}
                </button>
                {changed && !saving && (
                  <button type="button" className="pf-link h-6.5 [padding:0_8px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--primary)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] disabled:[color:var(--text-faint)] disabled:cursor-default [.pf-face-acts_&]:h-6 [.pf-face-acts_&]:[font-size:var(--fs-cap)]" onClick={undo}>
                    还原
                  </button>
                )}
                {result && (
                  <span className={`pf-status mt-0.5 [font-size:var(--fs-cap)] font-medium [&.ok]:[color:var(--running-text)] [&.warn]:[color:var(--attention)] [&:not(amo-x)]:[&.idle]:[color:var(--text-faint)] [&:not(amo-x):not(amo-x)]:[&.error]:[color:var(--error-text)] [.pf-status-row_&]:mt-0 ${result.tone === "ok" ? "ok" : "error"}`} role={result.tone === "error" ? "alert" : "status"} data-testid="pf-profile-result">
                    {result.tone === "ok" ? "✓ " : "! "}
                    {result.text}
                  </span>
                )}
              </div>
            </div>
          </form>
        ) : (
          <p className="pf-hint m-0 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&.pf-warn-text]:[color:var(--attention)]">{p.state === "error" ? "读到资料以后才能改。" : "◐ 正在读取资料…"}</p>
        )}
      </section>

      <section className="pf-section pb-4 [border-bottom:1px_solid_var(--divider)] [&.last]:[border-bottom:none] last" aria-label="登录">
        <h2 className="pf-h2 [margin:0_0_6px] [font-size:var(--fs-body)] font-semibold">登录</h2>
        <dl className="pf-facts grid [grid-template-columns:auto_minmax(0,1fr)] [gap:6px_16px] [margin:0_0_12px] items-baseline [&_dt]:[font-size:var(--fs-sm)] [&_dt]:[color:var(--text-dim)] [&_dd]:m-0 [&_dd]:min-w-0 [&_dd]:wrap-anywhere">
          <dt>服务器</dt>
          <dd>
            <code className="pf-path [.pf-env-command_&]:[user-select:all] [.pf-banner_&]:inline-block [.pf-banner_&]:mt-1 [.pf-banner_&.is-inline]:inline [.pf-banner_&.is-inline]:m-0 [.pf-banner_&.is-inline]:[padding:1px_4px] [.pf-banner_&.is-inline]:font-normal [font-family:var(--font-code)] [font-size:var(--fs-sm)] [background:var(--panel-raised)] [padding:4px_8px] [border-radius:var(--r-s)] wrap-anywhere [&.unset]:[color:var(--attention)] [&.unset]:[font-family:var(--font-ui)] [&.unset]:font-semibold is-inline" data-testid="pf-account-server">
              {server}
            </code>
            {data?.service ? <span className="pf-hint m-0 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&.pf-warn-text]:[color:var(--attention)]"> · 团队「{data.service}」</span> : null}
          </dd>
          <dt>账号名</dt>
          <dd data-testid="pf-account-name">
            {name} <span className="pf-hint m-0 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&.pf-warn-text]:[color:var(--attention)]">· 用来登录，不能改</span>
          </dd>
        </dl>
        <div className="pf-row flex items-center gap-3 flex-wrap">
          {confirmLogout ? (
            <>
              <span className="pf-hint m-0 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&.pf-warn-text]:[color:var(--attention)]">退出后要重新登录才能安装和更新。</span>
              <button type="button" className="btn-ghost pf-small [.btn-ghost&]:[height:var(--ctl-s)] [.btn-ghost&]:[padding:0_10px] [.btn-ghost&]:[font-size:var(--fs-cap)]" onClick={() => void call("logout")}>
                退出登录
              </button>
              <button type="button" className="pf-link h-6.5 [padding:0_8px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--primary)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] cursor-pointer whitespace-nowrap enabled:hover:[background:var(--tint)] disabled:[color:var(--text-faint)] disabled:cursor-default [.pf-face-acts_&]:h-6 [.pf-face-acts_&]:[font-size:var(--fs-cap)]" onClick={() => setConfirmLogout(false)}>
                取消
              </button>
            </>
          ) : (
            <button type="button" className="btn-ghost pf-small [.btn-ghost&]:[height:var(--ctl-s)] [.btn-ghost&]:[padding:0_10px] [.btn-ghost&]:[font-size:var(--fs-cap)]" onClick={() => setConfirmLogout(true)}>
              退出登录…
            </button>
          )}
        </div>
        <p className="pf-hint m-0 [font-size:var(--fs-sm)] [color:var(--text-dim)] [&.pf-warn-text]:[color:var(--attention)]">换服务器或账号：先退出登录，登录页上能选最近用过的 3 个服务器。已经装好的工具不受影响。</p>
      </section>
    </div>
  );
}
