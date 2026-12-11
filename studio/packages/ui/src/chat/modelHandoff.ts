import type { ModelProfile, ProfileChoices, Session, SessionOptions } from "@amo-studio/protocol";
import { inTurn } from "@amo-studio/protocol";
import { effortLabel } from "../lib/choices.js";
import type { TurnItem } from "./turns.js";

export function canSelectHandoff(session: Session, readOnly: boolean): boolean {
  return !readOnly && session.runtime !== "remote" && session.kind !== "sub" && session.writer === "workbench" && !session.archivedAt;
}

export function handoffSendHold(session: Session | null | undefined): string {
  return session?.pendingHandoff && inTurn(session.status) ? "已选择下一条消息交接；请等本轮结束后主动发送。草稿会保留，也可取消交接继续使用当前模型。" : "";
}

/** Keep compatible choices; a different runtime must not inherit unsupported permissions or speed. */
export function handoffOptions(choices: ProfileChoices, modelId: string, current: SessionOptions): SessionOptions {
  const model = choices.models.find((m) => m.id === modelId);
  if (!model) throw new Error("目标型号已不可用，请重新选择");
  const effort = current.effort && model.efforts.includes(current.effort) ? current.effort : model.defaultEffort;
  const permissions = choices.permissions.filter((p) => !p.unavailable);
  const permission = permissions.find((p) => p.id === current.permission)?.id ?? permissions.find((p) => p.id === choices.defaultPermission)?.id ?? permissions[0]?.id;
  return { model: model.id, ...(effort && model.efforts.includes(effort) ? { effort } : {}), ...(permission ? { permission } : {}), fast: !!model.fast && !!current.fast };
}

export function channelModelLabel(profiles: readonly ModelProfile[], profileId?: string, model?: string): string {
  const profile = profiles.find((p) => p.id === profileId);
  return `${profile?.label ?? profileId ?? "未知渠道"}/${model || "未知型号"}`;
}

/** Defaults can change after a turn: never resolve a recorded snapshot through today's profile model. */
export function turnModelLabel(turn: TurnItem | null, current: string, profiles: readonly ModelProfile[], switched: boolean): string {
  if (turn?.model || turn?.profileId || turn?.effort) {
    const name = turn.profileId ? channelModelLabel(profiles, turn.profileId, turn.model) : turn.model || "未知";
    return `${name}${turn.effort ? ` · ${effortLabel(turn.effort)}` : ""}`;
  }
  return switched || turn?.bindingId ? "未知" : current;
}
