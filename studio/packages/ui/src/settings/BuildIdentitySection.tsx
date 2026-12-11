import { useEffect, useState } from "react";
import type { BuildIdentity, RunningBuild } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { buildState } from "./buildState.js";
import { Button } from "../orca/components/ui/button.js";

declare const __AMO_UI_BUILD__: BuildIdentity;
const ui = typeof __AMO_UI_BUILD__ === "undefined" ? null : __AMO_UI_BUILD__;

export function BuildIdentitySection({ link }: { link: HostLink }) {
  const [running, setRunning] = useState<RunningBuild>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = async () => {
    setLoading(true); setError("");
    try { setRunning((await call(link, "GET /api/health", {}, undefined, { verifyBuild: "1" })).build); }
    catch (err) { setRunning(undefined); setError(err instanceof Error ? err.message : String(err)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [link]);
  const status = buildState(ui, running);
  const identity = (label: string, value: BuildIdentity | null | undefined) => <div className="min-w-0 rounded-lg border border-border bg-card px-3 py-2">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="ml-0 mt-1 break-all font-mono text-xs leading-relaxed">{value ? <><span>{value.commit?.slice(0, 12) ?? "提交未知"}{value.dirty ? " · 含工作区改动" : ""}</span><br /><span title={value.sourceHash}>内容 {value.sourceHash.slice(0, 16)}</span><br /><span className="text-muted-foreground">{value.builtAt}</span></> : "身份未知"}</dd>
  </div>;
  return <section className="@container mt-3 space-y-3 border-t border-border pt-4 text-foreground" aria-label="当前生效构建" data-testid="build-identity">
    <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-semibold">当前生效构建</h3><Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void load()}>{loading ? "核对中…" : "重新核对"}</Button></div>
    <p aria-live="polite" className="text-xs leading-relaxed text-muted-foreground">{loading ? "正在读取运行实例…" : status.text}</p>
    <dl className="grid grid-cols-1 gap-2 @min-[540px]:grid-cols-3">{identity("本窗口已加载界面", ui)}{identity("Host 已加载代码", running?.host)}{identity("磁盘 Host 构建记录", running?.diskVerified ? running.disk : null)}</dl>
    {running?.startedAt && <p className="text-xs text-muted-foreground">Host 身份读取时间：{running.startedAt}</p>}
    {error && <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">核对失败：{error}；请重新核对，当前状态未确认。</p>}
  </section>;
}
