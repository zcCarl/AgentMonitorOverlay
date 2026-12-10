import type { SQLInputValue } from "node:sqlite";
import type { Id, Session, SessionBinding, SessionHandoff, SessionItem, SessionOptions, SessionWake, Task, TaskColumn, TaskRemote, Topic, Workspace } from "@amo-studio/protocol";

// Rows of the store's tables as entities (stage 16 split out of store.ts).

export type Row = Record<string, SQLInputValue>;

export const str = (v: SQLInputValue | undefined): string => v as string;
export const ATTACHMENT_ID = /att-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
export const strOrNull = (v: SQLInputValue | undefined): string | null => (v === null || v === undefined ? null : (v as string));

export function toWorkspace(r: Row): Workspace {
  return {
    id: str(r.id),
    name: str(r.name),
    path: str(r.path),
    ...(r.builtin === "common" ? { builtin: "common" as const } : {}),
    createdAt: str(r.created_at),
    ...(typeof r.archived_at === "string" ? { archivedAt: r.archived_at } : {}),
    ...(typeof r.description === "string" && r.description ? { description: r.description } : {}),
  };
}

export function toTask(r: Row): Task {
  return {
    ...(r.lead_session ? { leadSessionId: str(r.lead_session) } : {}),
    id: str(r.id),
    title: str(r.title),
    // NULL only for tasks of the old cross-workspace area until the Host resolves them at start-up.
    workspaceId: strOrNull(r.workspace_id) ?? "",
    topicId: strOrNull(r.topic_id),
    column: str(r.column_name) as TaskColumn,
    ...(typeof r.description === "string" && r.description ? { description: r.description } : {}),
    ...(typeof r.first_message === "string" && r.first_message ? { firstMessage: r.first_message } : {}),
    ...(Number(r.lead) === 1 ? { lead: true } : {}),
    ...(Number(r.relay_auto) === 1 ? { relayAuto: true } : {}),
    ...parseRemote(r.remote),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
    archivedAt: strOrNull(r.archived_at),
  };
}

/** 远程 step 2: only a copy of a paired device's task carries the field; a damaged value reads as none. */
function parseRemote(v: unknown): { remote?: TaskRemote } {
  if (typeof v !== "string" || !v) return {};
  try {
    const r = JSON.parse(v) as TaskRemote;
    return r && typeof r === "object" && typeof r.device === "string" ? { remote: r } : {};
  } catch {
    return {};
  }
}

export function toTopic(r: Row): Topic {
  let workspaceIds: Id[] = [];
  try {
    const parsed = JSON.parse(str(r.workspace_ids)) as unknown;
    if (Array.isArray(parsed)) workspaceIds = parsed.filter((x): x is string => typeof x === "string");
  } catch {
    // a damaged list reads as empty
  }
  return {
    id: str(r.id),
    title: str(r.title),
    workspaceIds,
    ...(typeof r.description === "string" && r.description ? { description: r.description } : {}),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
    archivedAt: strOrNull(r.archived_at),
  };
}

export function toSession(r: Row): Session {
  return {
    id: str(r.id),
    taskId: strOrNull(r.task_id),
    topicId: strOrNull(r.topic_id),
    ...(r.squad_id ? { squadId: str(r.squad_id) } : {}),
    parentId: strOrNull(r.parent_id),
    kind: str(r.kind) as Session["kind"],
    ...(r.started_by ? { startedBy: str(r.started_by) } : {}),
    ...(r.report_to ? { reportTo: str(r.report_to) } : {}),
    runtime: str(r.runtime) as Session["runtime"],
    profileId: str(r.profile_id),
    workspaceId: str(r.workspace_id),
    title: str(r.title),
    status: str(r.status) as Session["status"],
    writer: str(r.writer) as Session["writer"],
    runtimeRef: strOrNull(r.runtime_ref),
    options: parseOptions(r.options),
    ...(r.active_binding_id ? { activeBindingId: str(r.active_binding_id) } : {}),
    generation: Number(r.generation ?? 1),
    pendingHandoff: r.pending_handoff ? JSON.parse(str(r.pending_handoff)) as Session["pendingHandoff"] : null,
    ...parseWake(r.wake),
    ...parseForkOf(r.fork_of),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
    archivedAt: strOrNull(r.archived_at),
    endedAt: strOrNull(r.ended_at),
    ...(typeof r.rank === "number" ? { rank: r.rank } : {}),
  };
}

/** Only a session something will wake carries the field. */
function parseForkOf(v: unknown): { forkOf?: { sessionId: string; turn: number } } {
  if (typeof v !== "string" || !v) return {};
  try {
    const o = JSON.parse(v) as { sessionId?: unknown; turn?: unknown };
    return typeof o.sessionId === "string" && typeof o.turn === "number" ? { forkOf: { sessionId: o.sessionId, turn: o.turn } } : {};
  } catch {
    return {};
  }
}

function parseWake(v: unknown): { wake?: SessionWake } {
  if (typeof v !== "string" || !v) return {};
  try {
    const o = JSON.parse(v) as SessionWake;
    return o.loop || o.limit ? { wake: o } : {};
  } catch {
    return {};
  }
}

function parseOptions(v: unknown): SessionOptions {
  if (typeof v !== "string" || !v) return {};
  try {
    const o = JSON.parse(v) as Record<string, unknown>;
    const out: SessionOptions = {};
    for (const k of ["model", "effort", "permission"] as const) if (typeof o[k] === "string" && o[k]) out[k] = o[k] as string;
    if (typeof o.fast === "boolean") out.fast = o.fast;
    if(typeof o.governanceReady === "boolean") out.governanceReady=o.governanceReady;
    if (o.governance && typeof o.governance === "object" && typeof (o.governance as { callerId?: unknown }).callerId === "string") out.governance = o.governance as SessionOptions["governance"];
    // MCP 设置 (2026-11-04): the session's own choices by server name.
    if (o.mcp && typeof o.mcp === "object" && !Array.isArray(o.mcp)) {
      const mcp = Object.fromEntries(Object.entries(o.mcp as Record<string, unknown>).filter(([, x]) => typeof x === "boolean")) as Record<string, boolean>;
      if (Object.keys(mcp).length) out.mcp = mcp;
    }
    return out;
  } catch {
    return {};
  }
}

export function toItem(r: Row): SessionItem {
  return { ...(JSON.parse(str(r.body)) as object), seq: Number(r.seq) } as SessionItem;
}

export function toSessionBinding(r: Row): SessionBinding {
  return { bindingId: str(r.binding_id), sessionId: str(r.session_id), profileId: str(r.profile_id), runtime: str(r.runtime) as SessionBinding["runtime"], runtimeRef: strOrNull(r.runtime_ref), generation: Number(r.generation), namespaceFingerprint: strOrNull(r.namespace_fingerprint), status: str(r.status) as SessionBinding["status"], scannedSeq: Number(r.scanned_seq), coveredItemVersions: JSON.parse(str(r.covered_item_versions_json)), createdAt: str(r.created_at), updatedAt: str(r.updated_at) };
}

export function toSessionHandoff(r: Row): SessionHandoff {
  return { handoffId: str(r.handoff_id), requestId: str(r.request_id), sessionId: str(r.session_id), sourceBindingId: strOrNull(r.source_binding_id), targetBindingId: strOrNull(r.target_binding_id), generation: Number(r.generation), inputItemId: strOrNull(r.input_item_id), strategy: str(r.strategy) as SessionHandoff["strategy"], deliveryMode: str(r.delivery_mode) as SessionHandoff["deliveryMode"], phase: str(r.phase) as SessionHandoff["phase"], includedItemIds: JSON.parse(str(r.included_item_ids_json)), omittedItemIds: JSON.parse(str(r.omitted_item_ids_json)), payloadHash: strOrNull(r.payload_hash), error: strOrNull(r.error), createdAt: str(r.created_at), updatedAt: str(r.updated_at) };
}

export interface BoundedItemsOptions { itemId?: Id; afterSeq?: number; limit?: number; maxCharsPerItem?: number; textOffset?: number }
export interface BoundedItemsResult { items: SessionItem[]; nextAfterSeq: number | null; nextTextOffset?: number }
/** Text fields share one budget; identifiers, timestamps and runtime metadata stay intact. */
export function boundItemText(item: SessionItem, maxChars: number, offset: number): { item: SessionItem; nextTextOffset?: number } {
  const textFields = new Set(["text", "markdown", "message", "summary", "detail", "input", "output", "diff", "error", "progress", "prompt", "description", "content", "label", "warning"]);
  let position = 0;
  const walk = (value: unknown, key = ""): unknown => {
    if (typeof value === "string" && textFields.has(key)) {
      const start = position;
      position += value.length;
      return value.slice(Math.max(0, Math.min(value.length, offset - start)), Math.max(0, Math.min(value.length, offset + maxChars - start)));
    }
    if (Array.isArray(value)) return value.map(v => walk(v, key));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
    return value;
  };
  const result = walk(item) as SessionItem;
  return { item: result, ...(position > offset + maxChars ? { nextTextOffset: offset + maxChars } : {}) };
}
