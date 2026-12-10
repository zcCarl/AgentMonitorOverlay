import type { Session } from "@amo-studio/protocol";

/** Shared by ordinary and compact menus; this does not replace Host validation. */
export function terminalBlockedReason(session: Pick<Session, "runtime" | "runtimeRef" | "status">, busy: boolean): string | undefined {
  if (busy) return "当前操作尚未完成，请稍后再打开终端";
  if (!session.runtimeRef) return "会话还没有运行记录，暂时不能在终端打开";
  if (session.runtime === "claude" && session.status === "running") return "Claude 正在运行，停止或等这一轮结束后才能交给终端";
  return undefined;
}
