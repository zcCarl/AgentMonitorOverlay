import type { MessageDelivery, Session, SessionItem } from "@amo-studio/protocol";
import { inTurn } from "@amo-studio/protocol";
import { delegationStatus } from "./delegation-delivery.js";

export function notificationReceipt(session: Session, item: SessionItem | undefined, heldReason?: string): MessageDelivery & { delivered: boolean } {
  const status = delegationStatus(item);
  const state = status === "queued" ? "queued" : status === "delivered" ? "delivered" : status === "unknown" ? "unknown" : "failed";
  const reason = state === "queued" ? heldReason || (inTurn(session.status) ? "等待当前轮次或用户审批结束" : session.writer !== "workbench" && session.writer !== "terminal-shared" ? "会话当前不可写，等待交回工作台" : "等待收件箱调度")
    : state === "unknown" ? "消息已保留，但无法确认运行时是否接收；先核对原会话，不要自动重发"
    : state === "failed" ? "消息未送达，已保留；可按原消息标识重试" : undefined;
  return { state, sessionId: session.id, ...(item ? { itemId: item.id } : {}), delivered: state === "delivered", ...(reason ? { reason } : {}) };
}
