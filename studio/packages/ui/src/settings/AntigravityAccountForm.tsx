import { useState } from "react";
import type { AntigravityAccount, AntigravityAccountInput, AntigravityAuthMethod } from "@amo-studio/protocol";

export const AUTH_LABELS: Record<AntigravityAuthMethod, string> = {
  "oauth-personal": "个人 Google 账号",
  "oauth-business": "Gemini Enterprise",
  "gemini-api-key": "Gemini API Key",
  "agent-platform": "Agent Platform / Vertex AI",
};

export const browserLogin = (method: AntigravityAuthMethod): boolean => method === "oauth-personal" || method === "oauth-business";

export function AccountForm({ account, busy, onSave, onCancel }: {
  account: AntigravityAccount | null;
  busy: boolean;
  onSave(input: AntigravityAccountInput): void;
  onCancel(): void;
}) {
  const [label, setLabel] = useState(account?.label ?? "");
  const [method, setMethod] = useState(account?.method ?? "oauth-personal");
  const [binaryPath, setBinaryPath] = useState(account?.binaryPath ?? "");
  const [project, setProject] = useState(account?.project ?? "");
  const [location, setLocation] = useState(account?.location ?? "");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const signedInWithGoogle = !!account?.signedIn && browserLogin(account.method);
  const showKey = method === "gemini-api-key" || method === "agent-platform";
  const savedKey = !!account?.keySaved && account.method === method;
  const hasKey = !!apiKey.trim() || (savedKey && !clearKey);
  const cloudFields = method === "oauth-business" || (method === "agent-platform" && !hasKey);
  const valid = !!label.trim() && (method !== "gemini-api-key" || hasKey) && (!cloudFields || (!!project.trim() && !!location.trim()));

  function save() {
    if (!valid || busy) return;
    onSave({
      ...(account ? { id: account.id, enabled: account.enabled } : {}),
      label: label.trim(),
      method,
      binaryPath: binaryPath.trim() || null,
      project: cloudFields ? project.trim() : null,
      location: cloudFields ? location.trim() : null,
      ...(showKey && apiKey.trim() ? { apiKey: apiKey.trim() } : clearKey || (account && account.method !== method) ? { apiKey: null } : {}),
    });
  }

  return (
    <form className="agy-box agy-form" onSubmit={(event) => { event.preventDefault(); save(); }}>
      <label className="agy-field">
        账号名称
        <input className="field" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="例如：个人 Google" maxLength={40} required />
      </label>
      <label className="agy-field">
        登录方式
        <select className="field" value={method} disabled={signedInWithGoogle} onChange={(e) => {
          setMethod(e.target.value as AntigravityAuthMethod);
          setApiKey("");
          setClearKey(false);
        }}>
          {Object.entries(AUTH_LABELS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      {signedInWithGoogle && <span className="agy-hint">退出登录后可更改登录方式和 Google Cloud 项目。</span>}
      {account && account.method !== method && <span className="agy-hint">更改登录方式会停止此账号的会话，需要重新验证账号。</span>}
      {showKey && (
        <div className="agy-field">
          <label className="agy-field">
            API Key
            <input className="field" type="password" value={apiKey} autoComplete="off" spellCheck={false} onChange={(e) => setApiKey(e.target.value)} placeholder={savedKey && !clearKey ? "已保存，留空保留" : method === "agent-platform" ? "留空使用应用默认凭据" : "输入 Gemini API Key"} />
          </label>
          {method === "agent-platform" && savedKey && (
            <label className="agy-inline">
              <input type="checkbox" checked={clearKey} onChange={(e) => { setClearKey(e.target.checked); if (e.target.checked) setApiKey(""); }} />
              移除已保存的 Key，使用应用默认凭据
            </label>
          )}
        </div>
      )}
      {cloudFields && (
        <div className="agy-columns">
          <label className="agy-field">
            Google Cloud 项目 ID
            <input className="field" value={project} disabled={signedInWithGoogle} onChange={(e) => setProject(e.target.value)} placeholder="my-gcp-project" required />
          </label>
          <label className="agy-field">
            Google Cloud 区域
            <input className="field" value={location} disabled={signedInWithGoogle} onChange={(e) => setLocation(e.target.value)} placeholder="us-central1" required />
          </label>
        </div>
      )}
      {method === "agent-platform" && !hasKey && <span className="agy-hint">使用运行 Studio 的电脑上已有的 Google Cloud 应用默认凭据。</span>}
      <label className="agy-field">
        自定义 agy.exe 路径
        <input className="field" value={binaryPath} onChange={(e) => setBinaryPath(e.target.value)} placeholder="留空自动选用 AMO 托管或系统 PATH 中的 agy.exe" spellCheck={false} />
      </label>
      <div className="agy-actions justify-end">
        <button type="button" className="btn-ghost small" onClick={onCancel} disabled={busy}>取消</button>
        <button type="submit" className="btn-primary small" disabled={!valid || busy}>保存账号</button>
      </div>
    </form>
  );
}
