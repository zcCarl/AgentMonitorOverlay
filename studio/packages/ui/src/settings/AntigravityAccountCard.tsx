import { useState } from "react";
import { antigravityProfileId, type AntigravityAccount, type AntigravityLogin, type ModelProfile, type StudioSettings } from "@amo-studio/protocol";
import { copyText, type HostLink } from "../host/client.js";
import { Mark } from "../chat/pickers.js";
import { ModelDefaultsSection } from "./ModelDefaultsSection.js";
import { AUTH_LABELS, browserLogin } from "./AntigravityAccountForm.js";

export const pendingLogin = (login: AntigravityLogin | undefined): login is AntigravityLogin =>
  login?.phase === "starting" || login?.phase === "waiting" || login?.phase === "verifying";

async function openSignIn(url: string) {
  if (new URL(url).protocol !== "https:") throw new Error("登录地址必须使用 HTTPS");
  if (window.amo?.openExternal) await window.amo.openExternal(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

export type AccountAction = "toggle" | "visibility" | "login" | "complete" | "cancel" | "logout" | "refresh" | "remove";

export function AccountCard({ link, account, profile, settings, runtimeReady, busy, onEdit, onAction }: {
  link: HostLink;
  account: AntigravityAccount;
  profile: ModelProfile | undefined;
  settings: StudioSettings | null;
  runtimeReady: boolean;
  busy: string | null;
  onEdit(): void;
  onAction(action: AccountAction, code?: string): void;
}) {
  const [confirm, setConfirm] = useState<"logout" | "remove" | null>(null);
  const [showModels, setShowModels] = useState(false);
  const login = pendingLogin(account.login) ? account.login : null;
  const browser = browserLogin(account.method);
  const enterprise = account.method === "oauth-business";
  const canConnect = runtimeReady && (account.method !== "gemini-api-key" || account.keySaved);
  const canRefresh = account.enabled && runtimeReady && (account.signedIn || (!browser && canConnect));
  const status = !account.enabled ? "已停用" : account.signedIn ? browser ? "已登录" : "已连接" : browser ? "未登录" : "未连接";
  const error = account.runtime?.error ?? account.login?.error ?? account.error;
  return (
    <section className="agy-box" aria-label={account.label} data-testid="antigravity-account" data-account={account.id}>
      <div className="agy-line">
        <div className="agy-inline">
          <Mark profile={profile ?? { id: antigravityProfileId(account.id), label: account.label, runtime: "antigravity", provider: null, model: null }} small />
          <b>{account.label}</b>
        </div>
        <span className={account.signedIn && account.enabled ? "agy-hint agy-status-ready" : "agy-hint"}>{status}</span>
      </div>
      {enterprise && <span className="agy-hint">Gemini Enterprise 使用 Windows 当前的 Google 企业登录。可在 Google 官方 CLI 中切换账号。</span>}
      <div className="agy-inline agy-hint">
        <span>{AUTH_LABELS[account.method]}</span>
        {account.email && <span>{account.email}</span>}
        {account.keySaved && <span>Key 已保存</span>}
        {account.project && <span>{[account.project, account.location].filter(Boolean).join(" / ")}</span>}
      </div>
      {account.binaryPath && <code className="agy-path" title={account.binaryPath}>{[account.runtime?.version, account.binaryPath].filter(Boolean).join(" · ")}</code>}
      {error && <span className="form-error" role="alert">{error}</span>}
      {account.enabled && !runtimeReady && !error && <span className="agy-hint">{account.binaryPath ? "检查自定义 agy 路径，确认程序可运行。" : "安装运行时后即可登录。"}</span>}
      {profile && account.enabled && account.signedIn && (
        <label className="agy-inline agy-hint">
          <input type="checkbox" checked={!!profile.hidden} disabled={!!busy} onChange={() => onAction("visibility")} />
          在模型选择里隐藏
        </label>
      )}
      <div className="agy-actions">
        {account.enabled && !login && !account.signedIn && (
          <button type="button" className="btn-primary small" disabled={!!busy || !canConnect} onClick={() => onAction("login")}>
            {busy === "login" ? "正在连接…" : enterprise ? "连接 Google 企业账号" : browser ? "登录 Google" : "连接"}
          </button>
        )}
        {canRefresh && (
          <button type="button" className="btn-ghost small" disabled={!!busy || !!login} onClick={() => onAction("refresh")}>
            {busy === "refresh" ? "正在刷新…" : "刷新账号和模型"}
          </button>
        )}
        {!!profile && account.enabled && account.signedIn && (
          <button type="button" className="btn-ghost small" aria-expanded={showModels} onClick={() => setShowModels((value) => !value)}>
            {showModels ? "收起模型设置" : "模型设置"}
          </button>
        )}
        <button type="button" className="btn-ghost small" disabled={!!busy || !!login} onClick={onEdit}>编辑</button>
        <button type="button" className="btn-ghost small" disabled={!!busy} onClick={() => onAction("toggle")}>{account.enabled ? "停用" : "启用"}</button>
        {account.signedIn && !login && confirm !== "logout" && (
          <button type="button" className="btn-ghost small" disabled={!!busy} onClick={() => setConfirm("logout")}>{browser && !enterprise ? "退出登录" : "断开连接"}</button>
        )}
        {confirm !== "remove" && <button type="button" className="btn-ghost small" disabled={!!busy} onClick={() => setConfirm("remove")}>移除账号</button>}
      </div>
      {confirm && (
        <div className="agy-actions">
          <span className="agy-hint">{enterprise ? "此账号在 AMO 的会话会停止，Windows 中的企业登录和聊天记录会保留。" : confirm === "remove" ? "移除账号会清除其登录凭据并停止会话，聊天记录会保留。" : "此账号的会话会停止，再次使用时需要验证。"}</span>
          <button type="button" className="btn-danger small" disabled={!!busy} onClick={() => { onAction(confirm); setConfirm(null); }}>{confirm === "remove" ? "确认移除账号" : browser && !enterprise ? "确认退出登录" : "确认断开连接"}</button>
          <button type="button" className="btn-ghost small" disabled={!!busy} onClick={() => setConfirm(null)}>取消</button>
        </div>
      )}
      {login && <LoginForm key={login.id} login={login} browser={browser} busy={busy} onComplete={(code) => onAction("complete", code)} onCancel={() => onAction("cancel")} />}
      {showModels && profile && account.enabled && account.signedIn && <ModelDefaultsSection link={link} settings={settings} profileId={profile.id} />}
    </section>
  );
}

function LoginForm({ login, browser, busy, onComplete, onCancel }: {
  login: AntigravityLogin;
  browser: boolean;
  busy: string | null;
  onComplete(code: string): void;
  onCancel(): void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const showCode = login.needsCode && login.phase === "waiting";
  const url = login.url;
  return (
    <form className="agy-login" onSubmit={(event) => { event.preventDefault(); if (showCode && code.trim() && !busy) onComplete(code.trim()); }}>
      <div className="agy-inline">
        <span className="agy-hint" role="status">{login.phase === "waiting" && browser ? "在浏览器里确认登录" : login.phase === "starting" && browser ? "正在准备登录…" : "正在验证账号…"}</span>
        {url && (
          <>
            <button type="button" className="btn-ghost small" onClick={() => void openSignIn(url).catch((err: unknown) => setError(String(err)))}>打开登录页面</button>
            <button type="button" className="btn-ghost small" onClick={() => void copyText(url).then(() => setCopied(true)).catch(() => setError("复制登录链接失败"))}>{copied ? "已复制链接" : "复制登录链接"}</button>
          </>
        )}
      </div>
      {showCode && (
        <label className="agy-field">
          授权码或回调地址
          <input className="field" type="password" autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} placeholder="粘贴 Google 登录页给出的授权码或完整地址" />
        </label>
      )}
      {error && <span className="form-error" role="alert">{error}</span>}
      <div className="agy-actions">
        {showCode && <button type="submit" className="btn-primary small" disabled={!!busy || !code.trim()}>完成登录</button>}
        <button type="button" className="btn-ghost small" disabled={!!busy} onClick={onCancel}>取消登录</button>
      </div>
    </form>
  );
}
