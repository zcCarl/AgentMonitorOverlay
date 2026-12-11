import type { BuildIdentity, RunningBuild } from "@amo-studio/protocol";

export function buildState(ui: BuildIdentity | null, running?: RunningBuild): { tone: "unknown" | "waiting" | "current"; text: string } {
  if (!ui) return { tone: "unknown", text: "当前界面未提供固定构建身份（可能是实时开发服务），不能把源码或包号当作已加载构建。" };
  if (!running?.host) return { tone: "unknown", text: running?.reason ?? "当前 Host 未提供可核验构建身份，不能仅凭包版本或 dev 判断修复是否生效。" };
  if (!running.diskVerified || !running.disk?.artifactHash) return { tone: "unknown", text: running.reason ?? "磁盘 Host 编译文件尚未核验，无法确认与运行实例一致。" };
  if (running.disk.artifactHash !== running.host.artifactHash) return { tone: "waiting", text: "磁盘 Host 构建与运行实例不同；需在会话结束、用户确认维护窗口后启用。刷新界面不会更新 Host。" };
  if (ui.sourceHash !== running.host.sourceHash) return { tone: "waiting", text: "当前界面与 Host 来自不同源码构建，请核对交付。已构建不等于已加载；更新 Host 需安排维护窗口。" };
  return { tone: "current", text: "当前界面与 Host 的源码内容指纹一致。功能仍以对应验收结果为准，源码之后的修改不会自动生效。" };
}
