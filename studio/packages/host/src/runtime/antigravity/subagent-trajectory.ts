import { DatabaseSync } from "node:sqlite";

export interface ClassicLaunch { role?: string; prompt?: string }
export interface TrajectoryChild extends ClassicLaunch { id: string }

const FIELD_LIMIT = 1024 * 1024;
const TRAJECTORY_LIMIT = 8 * FIELD_LIMIT;
const INVOKE_STEP_TYPE = 127;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export const nativeId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9-]{1,64}$/i.test(value);

function fields(bytes: Uint8Array | undefined, wanted: number): Uint8Array[] {
  if (!bytes) return [];
  let position = 0;
  const result: Uint8Array[] = [];
  const read = () => {
    let value = 0;
    for (let scale = 1; scale <= 2 ** 63; scale *= 128) {
      const byte = bytes[position++];
      if (byte === undefined) break;
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
    throw new Error("Invalid Antigravity trajectory varint");
  };
  while (position < bytes.length) {
    const tag = read();
    switch (tag % 8) {
      case 0: read(); break;
      case 1: position += 8; break;
      case 5: position += 4; break;
      case 2: {
        const length = read();
        const end = position + length;
        if (end > bytes.length) throw new Error("Incomplete Antigravity trajectory field");
        if (Math.floor(tag / 8) === wanted) result.push(bytes.subarray(position, end));
        position = end;
        break;
      }
      default: throw new Error("Unknown Antigravity trajectory wire type");
    }
  }
  if (position > bytes.length) throw new Error("Incomplete Antigravity trajectory field");
  return result;
}

const field = (bytes: Uint8Array | undefined, at: number) => fields(bytes, at)[0];
const string = (bytes: Uint8Array | undefined, at: number) => {
  const value = field(bytes, at);
  return value === undefined ? undefined : decoder.decode(value);
};

function invocation(bytes: Uint8Array) {
  // Older agy stores the invocation, original tool call and ordered child results as protobuf in the trajectory.
  // Field numbers observed in T3's AntigravityChildWork.ts and the agy conversations/<id>.db schema.
  const invoke = field(bytes, 143);
  const callId = string(field(field(bytes, 5), 4), 1);
  const launch = fields(invoke, 9).map((spec) => ({ role: string(spec, 2), prompt: string(spec, 3) }));
  const ids = fields(invoke, 10).map((result) => string(result, 1));
  const children = ids.length && ids.length === launch.length && ids.every(nativeId) ? ids.map((id, index) => ({ ...launch[index], id })) : [];
  return { callId, launch, children };
}

function plannerCalls(bytes: unknown): string[] {
  if (!(bytes instanceof Uint8Array)) return [];
  return fields(field(bytes, 20), 7).flatMap((call) => {
    const id = string(call, 1);
    return id && string(call, 2) === "invoke_subagent" ? [id] : [];
  });
}

const sameLaunch = (a: readonly ClassicLaunch[], b: readonly ClassicLaunch[]) => a.length === b.length &&
  a.every(({ role, prompt }, index) => role === b[index]?.role && prompt === b[index]?.prompt);

/** Resolve a tool id or an unambiguous exact launch. Missing/ambiguous data never assigns a child by arrival order. */
export function readTrajectoryChildren(path: string, parentId: string, launches: ReadonlyMap<string, readonly ClassicLaunch[]>): Map<string, TrajectoryChild[]> {
  const found = new Map<string, TrajectoryChild[]>();
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const rows = db.prepare(`SELECT length(step_payload) AS size, CASE WHEN step_format = 0 AND length(step_payload) <= ? THEN step_payload END AS payload
      FROM steps WHERE step_type = ? ORDER BY idx`);
    const records: ReturnType<typeof invocation>[] = [];
    let scanned = 0;
    let complete = true;
    for (const { size, payload } of rows.iterate(FIELD_LIMIT, INVOKE_STEP_TYPE)) {
      scanned += Number(size);
      if (scanned > TRAJECTORY_LIMIT || records.length >= 1024) { complete = false; break; }
      if (!(payload instanceof Uint8Array)) { complete = false; continue; }
      try { records.push(invocation(payload)); } catch { complete = false; }
    }
    const pairs = new Map<string, string>();
    const step = db.prepare("SELECT step_payload FROM steps WHERE idx = ? AND step_format = 0 AND length(step_payload) <= ?");
    for (const key of launches.keys()) {
      const index = key.startsWith(`${parentId}:`) ? key.slice(parentId.length + 1) : "";
      if (/^\d{1,9}$/.test(index)) {
        const calls = plannerCalls(step.get(Number(index), FIELD_LIMIT)?.step_payload);
        if (calls.length === 1) pairs.set(key, calls[0]!);
        else complete = false;
      } else pairs.set(key, key);
    }
    const claimed = new Set(pairs.values());
    for (const [key, launch] of launches) {
      const exact = records.filter((row) => row.callId && row.callId === pairs.get(key));
      if (exact.length === 1 && exact[0]!.children.length) found.set(key, exact[0]!.children);
      if (exact.length || !complete || !pairs.has(key) || !launch.length ||
          [...launches].some(([other, value]) => other !== key && (!value.length || sameLaunch(launch, value)))) continue;
      const possible = records.filter((row) => (!row.callId || !claimed.has(row.callId)) && sameLaunch(launch, row.launch));
      if (possible.length === 1 && possible[0]!.children.length) found.set(key, possible[0]!.children);
    }
  } catch { /* A missing, busy or unsupported trajectory does not prevent ACP activity. */ }
  finally { db?.close(); }
  return found;
}
