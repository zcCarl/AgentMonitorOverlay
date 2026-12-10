import type { SessionItem } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";

export function delegationStatus(item:SessionItem|undefined):"missing"|"queued"|"delivered"|"not-sent"|"unknown" {
  if(item?.type!=="user")return "missing";
  if(item.delegationDelivery==="sending"||item.delegationDelivery==="unknown")return "unknown";
  if(item.delegationDelivery==="not-sent")return "not-sent";
  if(item.delivery==="held"||item.delivery==="waiting")return "queued";
  if(item.delivery==="unsent"||item.delivery==="withdrawn")return "unknown";
  return "delivered";
}
export function assertDelegationAccepted(item:SessionItem|undefined):"queued"|"delivered" {
  const state=delegationStatus(item);
  if(state==="unknown")throw new HostError("conflict","delivery_unknown：这条消息可能已被运行时接收，不能自动重发。请核对原会话及消息状态后再处理。");
  if(state==="not-sent"||state==="missing")throw new HostError("conflict","delivery_failed：首消息尚未发送，保留原 requestId 重试即可恢复。");
  return state;
}
