import type { Id, Session } from "@amo-studio/protocol";
import type { Store } from "../store/store.js";

export const SQUADS_KEY = "desk:squads";
export const SQUAD_MEMBERS_KEY = "desk:squad-members";

type Owned = Pick<Session, "taskId" | "topicId"> & { squadId?: Id | null };

export function sameRetentionOwner(a: Owned, b: Owned): boolean {
  return a.taskId === b.taskId && (a.topicId ?? null) === (b.topicId ?? null) && (a.squadId ?? null) === (b.squadId ?? null);
}

/** The Desk persists the memberships even when its page is closed or the feature switch is off. */
export function liveDeskMembers(store: Pick<Store, "getKv">, sessions: readonly (Owned & { id: Id })[]): Map<Id, "lead" | "member"> {
  const read = <T,>(key: string, fallback: T): T => {
    try {
      return JSON.parse(store.getKv(key)?.value ?? JSON.stringify(fallback)) as T;
    } catch {
      return fallback;
    }
  };
  const active = read<Array<{ id: Id; leadSessionId: Id; endedAt?: string | null }>>(SQUADS_KEY, []).filter((squad) => !squad.endedAt);
  const ids = new Set(active.map((squad) => squad.id));
  const members = read<Record<Id, { squad: Id }>>(SQUAD_MEMBERS_KEY, {});
  const roles = new Map<Id, "lead" | "member">(active.map((squad) => [squad.leadSessionId, "lead"]));
  for (const session of sessions) {
    if (ids.has(session.squadId ?? members[session.id]?.squad ?? "") && !roles.has(session.id)) roles.set(session.id, "member");
  }
  return roles;
}
