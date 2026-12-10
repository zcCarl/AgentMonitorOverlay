import { DESK_CAPABILITIES, type DeskCapability } from "@amo-studio/protocol";

export interface SquadPick {
  template: string;
  grants: DeskCapability[];
  name: string;
}

/** Drafts are user-local storage, not trusted configuration; the current template is checked again by the picker. */
export function readSquadPick(value: unknown): SquadPick | null {
  if (!value || typeof value !== "object") return null;
  const pick = value as Partial<SquadPick>;
  if (typeof pick.template !== "string" || typeof pick.name !== "string" || !Array.isArray(pick.grants)) return null;
  return { template: pick.template, name: pick.name, grants: [...new Set(pick.grants.filter(g => DESK_CAPABILITIES.includes(g)))] };
}
