import type { Id, Session } from "@amo-studio/protocol";
import type { Store } from "../store/store.js";

export const FOR_PERSON_KEY = "sessions.for-person:";
export const SQUADS_KEY = "desk:squads";
export const SQUAD_MEMBERS_KEY = "desk:squad-members";

type Owned = Pick<Session, "taskId" | "topicId"> & { squadId?: Id | null };

export function sameRetentionOwner(a: Owned, b: Owned): boolean {
  return a.taskId === b.taskId && (a.topicId ?? null) === (b.topicId ?? null) && (a.squadId ?? null) === (b.squadId ?? null);
}

type DeskGroup = { id: Id; leadSessionId: Id; endedAt?: string | null };
type DeskMemberships = Record<Id, { squad: Id }>;
type Metadata = Pick<Store, "getKv">;

const read = <T,>(store: Metadata, key: string, fallback: T): T => {
  try {
    const value = store.getKv(key)?.value;
    return value ? JSON.parse(value) as T : fallback;
  } catch {
    return fallback;
  }
};

const groups = (store: Metadata) => read<DeskGroup[]>(store, SQUADS_KEY, []).filter((squad) => !squad.endedAt);
const memberships = (store: Metadata) => read<DeskMemberships>(store, SQUAD_MEMBERS_KEY, {});

export function retentionPeer(from: Owned & { id: Id }, s: Owned & { startedBy?: Id }): boolean {
  return s.startedBy === from.id && (sameRetentionOwner(from, s) || !!s.squadId);
}

/** May a leader include one of its squad's members in a bulk archive? */
export function ledBy(store: Metadata, session: Owned & { id: Id }, leadId: Id): boolean {
  const id = session.squadId ?? memberships(store)[session.id]?.squad;
  return !!id && groups(store).some((squad) => squad.id === id && squad.leadSessionId === leadId);
}

/** The Desk persists the memberships even when its page is closed or the feature switch is off. */
export function liveDeskMembers(store: Pick<Store, "getKv">, sessions: readonly (Owned & { id: Id })[]): Map<Id, "lead" | "member"> {
  const active = groups(store);
  const ids = new Set(active.map((squad) => squad.id));
  const members = memberships(store);
  const roles = new Map<Id, "lead" | "member">(active.map((squad) => [squad.leadSessionId, "lead"]));
  for (const session of sessions) {
    if (ids.has(session.squadId ?? members[session.id]?.squad ?? "") && !roles.has(session.id)) roles.set(session.id, "member");
  }
  return roles;
}
