import { useState } from "react";
import type { AntigravityStatus } from "@amo-studio/protocol";

export type RuntimeAction = "check" | "install" | "cancel" | "remove";
type Runtime = AntigravityStatus["runtime"];

const PHASE: Record<NonNullable<Runtime["phase"]>, string> = {
  idle: "",
  checking: "正在检查运行时…",
  downloading: "正在下载运行时…",
  verifying: "正在验证下载…",
  installing: "正在安装运行时…",
  failed: "运行时操作失败",
};

export function AntigravityRuntime({ runtime, accounts, busy, onAction }: {
  runtime: Runtime;
  accounts: AntigravityStatus["accounts"];
  busy: RuntimeAction | "other" | null;
  onAction(action: RuntimeAction): void;
}) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const installing = runtime.installing || busy === "install" || busy === "cancel";
  const update = !!runtime.managedVersion && !!runtime.latestVersion && runtime.managedVersion !== runtime.latestVersion;
  const canRemove = !!runtime.managedVersion && !installing;
  const source = runtime.source === "managed" ? "AMO 托管" : runtime.source === "path" ? "系统 PATH" : null;
  const phase = runtime.phase ? PHASE[runtime.phase] : "";
  const removeBlocked = canRemove && runtime.source === "managed" && accounts.some((a) => a.enabled && !a.binaryPath);
  return (
    <section className="agy-box" aria-label="Antigravity 运行时">
      <div className="agy-line">
        <b>运行时</b>
        <span className="agy-hint">{source ? [source, runtime.version].filter(Boolean).join(" · ") : "未找到 agy"}</span>
      </div>
      {runtime.path && <code className="agy-path" title={runtime.path}>{runtime.path}</code>}
      {update && <span className="agy-hint">可更新到 {runtime.latestVersion}</span>}
      {busy === "remove" && <span className="agy-hint" role="status">正在卸载运行时…</span>}
      {installing && busy !== "remove" && <span className="agy-hint" role="status">{phase || "正在准备安装…"}</span>}
      {runtime.error && <span className="form-error" role="alert">{runtime.error}</span>}
      <div className="agy-actions">
        <button type="button" className="btn-ghost small" disabled={!!busy || installing} onClick={() => onAction("check")}>{busy === "check" ? "检查中…" : "检查运行时"}</button>
        {installing ? (
          <button type="button" className="btn-ghost small" disabled={!!busy && busy !== "install"} onClick={() => onAction("cancel")}>取消安装</button>
        ) : (
          <button type="button" className={!runtime.managedVersion || update ? "btn-primary small" : "btn-ghost small"} disabled={!!busy} onClick={() => onAction("install")}>
            {!runtime.managedVersion ? "安装 Antigravity" : update ? "更新 Antigravity" : "重新安装"}
          </button>
        )}
        {canRemove && !confirmRemove && (
          <button type="button" className="btn-ghost small" disabled={!!busy || removeBlocked} onClick={() => setConfirmRemove(true)}>卸载托管运行时</button>
        )}
      </div>
      {removeBlocked && <span className="agy-hint">卸载前请停用正在使用托管运行时的账号。</span>}
      {canRemove && !removeBlocked && confirmRemove && (
        <div className="agy-actions">
          <span className="agy-hint">卸载运行时会保留账号和聊天记录。</span>
          <button type="button" className="btn-danger small" disabled={!!busy} onClick={() => { setConfirmRemove(false); onAction("remove"); }}>确认卸载</button>
          <button type="button" className="btn-ghost small" disabled={!!busy} onClick={() => setConfirmRemove(false)}>取消</button>
        </div>
      )}
    </section>
  );
}
