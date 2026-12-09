import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { NativeSubagent, NativeSubagentStep } from "@amo-studio/protocol";
import { formatInput, head } from "../items.js";
import { namedServer, objectList, record, str } from "./protocol.js";
import { nativeId, readTrajectoryChildren, type ClassicLaunch } from "./subagent-trajectory.js";

const launchTitles = new Set(["Running start_subagent", "Run start_subagent?", "Run start_subagent", "Running invoke_subagent", "Run invoke_subagent?", "Run invoke_subagent"]);
const swarmTitles = new Set(["Running swarm", "Run swarm?", "Run swarm"]);
const MAX_CHILDREN = 64;
const MAX_LOG_BYTES = 256 * 1024;
const MAX_MESSAGES = 8192;
const MAX_VISIBLE_STEPS = 60;

export interface SubagentProfile { geminiHome: string; appDataDir: string; conversationId: string }
export type ProfileChild = Omit<NativeSubagent, "key" | "activity"> & { id: string };
export interface SubagentLookup { id?: string; role?: string; prompt?: string }

function clip(value: unknown, limit: number): string | undefined {
  const text = str(value);
  return text ? head(text, limit) : undefined;
}

function classicChildren(input: Record<string, unknown>): ClassicLaunch[] {
  return (Array.isArray(input.Subagents) ? objectList(input.Subagents) : [input]).slice(0, MAX_CHILDREN).flatMap((entry) => {
    const role = str(entry.Role);
    const prompt = str(entry.Prompt);
    return role === undefined && prompt === undefined ? [] : [{ role, prompt }];
  });
}

function swarmChildren(input: Record<string, unknown>): ClassicLaunch[] {
  const tasks = Array.isArray(input.tasks) ? input.tasks : [];
  const count = Math.min(Math.max(tasks.length, typeof input.n === "number" && Number.isFinite(input.n) ? Math.trunc(input.n) : 0, 1), MAX_CHILDREN);
  const name = str(input.name)?.trim().replace(/^@/, "");
  const brief = str(input.brief)?.trim();
  const role = str(input.role);
  return Array.from({ length: count }, (_, index) => {
    const task = str(tasks[index] ?? input.task)?.trim();
    const label = name ? `@${name}${count > 1 ? `-${index + 1}` : ""}` : role;
    return { role: label, prompt: [brief, task].filter(Boolean).join("\n\n") || undefined };
  });
}

export function launchDetails(tool: Record<string, unknown>): { children: NativeSubagent[]; classic: ClassicLaunch[] } | undefined {
  const meta = record(tool._meta);
  if (meta.is_mcp_tool_call === true || namedServer(tool) || (tool.kind !== undefined && tool.kind !== null && tool.kind !== "other")) return undefined;
  const title = str(tool.title) ?? "";
  const input = record(tool.rawInput);
  const output = record(tool.rawOutput);
  const swarm = record(record(meta.antigravity).swarm);
  const isSwarm = (swarm.tool === "swarm" || swarmTitles.has(title)) && str(input.action)?.toLowerCase() === "add";
  if (!isSwarm && !launchTitles.has(title)) return undefined;
  const classic = isSwarm ? [] : classicChildren(input);
  const specs = isSwarm ? swarmChildren(input) : classic;
  const ids = objectList(tool.content).flatMap((entry) => entry.type === "session" && nativeId(entry.sessionId) ? [entry.sessionId] : []);
  if (isSwarm && nativeId(output.conversation_id) && !ids.includes(output.conversation_id)) ids.push(output.conversation_id);
  const uniqueIds = Array.from(new Set(ids)).slice(0, MAX_CHILDREN);
  return { classic, children: Array.from({ length: Math.max(specs.length, uniqueIds.length) }, (_, index) => ({
    key: `launch:${index}`, id: uniqueIds.length === specs.length || specs.length === 0 ? uniqueIds[index] : undefined,
    role: clip(specs[index]?.role, 512), prompt: clip(specs[index]?.prompt, 8000), model: isSwarm ? clip(output.model ?? input.model, 512) : undefined,
  })).concat(uniqueIds.length && specs.length && specs.length !== uniqueIds.length ? uniqueIds.map((id) => ({ key: id, id, role: undefined, prompt: undefined, model: isSwarm ? clip(output.model ?? input.model, 512) : undefined })) : []) };
}

function json(text: unknown): Record<string, unknown> {
  try { return typeof text === "string" ? record(JSON.parse(text)) : {}; } catch { return {}; }
}

/** Only accept the provider's own files and reject symlinks, junctions and non-regular files. */
async function managedPath(home: string, parts: readonly string[], directory: boolean): Promise<string | undefined> {
  let path = home;
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    const stat = await lstat(path).catch(() => undefined);
    if (!stat || (index < parts.length - 1 || directory ? !stat.isDirectory() : !stat.isFile())) return undefined;
  }
  return path;
}

async function readBounded(path: string, limit: number, tail: boolean): Promise<{ contents: string; truncated: boolean } | undefined> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => undefined);
  if (!handle) return undefined;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || (!tail && stat.size > limit)) return undefined;
    const offset = Math.max(0, stat.size - limit);
    const buffer = Buffer.alloc(stat.size - offset);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    const firstNewline = offset ? buffer.indexOf(10, 0) : -1;
    const contents = offset && firstNewline < 0 ? "" : buffer.toString("utf8", offset ? firstNewline + 1 : 0, bytesRead);
    return { contents, truncated: offset > 0 };
  } finally { await handle.close(); }
}

const generated = (id: string, ...inside: string[]) => ["brain", id, ".system_generated", ...inside];

async function fileJson(home: string, parts: string[]): Promise<Record<string, unknown>> {
  const path = await managedPath(home, parts, false);
  return json(path ? (await readBounded(path, 1024 * 1024, false))?.contents : undefined);
}

async function inbox(home: string, id: string): Promise<Record<string, unknown>[]> {
  const parts = generated(id, "messages");
  const directory = await managedPath(home, parts, true);
  if (!directory) return [];
  const names = (await readdir(directory)).filter((name) => name.endsWith(".json") && name !== "read.json");
  const messages: Record<string, unknown>[] = [];
  // Read in small batches to keep file handles and peak memory bounded on a busy Host.
  for (let index = 0; index < Math.min(names.length, MAX_MESSAGES); index += 16) {
    messages.push(...await Promise.all(names.slice(index, index + 16).map((name) => fileJson(home, [...parts, name]))));
  }
  return messages;
}

const timestamp = (value: unknown, fallback: number) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : fallback;

function transcriptSteps(contents: string): NativeSubagentStep[] {
  const results = new Map<number, NativeSubagentStep>();
  for (const line of contents.split("\n")) {
    const step = json(line);
    const index = step.step_index;
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || typeof step.type !== "string" || step.type === "SYSTEM_MESSAGE" || step.type === "CHECKPOINT") continue;
    const tools = objectList(step.tool_calls).flatMap((tool) => typeof tool.name === "string" ? [{ name: head(tool.name, 512), input: formatInput(tool.args)?.slice(0, 1000) }] : []).slice(0, 12);
    const text = clip(step.content ?? step.error, 4000);
    const status = clip(step.status, 128);
    results.set(index, { index, type: head(step.type, 128), status, text, tools: tools.length ? tools : undefined });
  }
  return [...results.values()].sort((a, b) => a.index - b.index);
}

async function childSnapshot(home: string, id: string, byteLimit: number): Promise<Pick<ProfileChild, "steps" | "truncated">> {
  const path = await managedPath(home, generated(id, "logs", "transcript.jsonl"), false);
  const log = path ? await readBounded(path, byteLimit, true) : undefined;
  if (!log) return {};
  const results = transcriptSteps(log.contents);
  return { steps: results.slice(-MAX_VISIBLE_STEPS), truncated: log.truncated || results.length > MAX_VISIBLE_STEPS };
}

function launchedBy(message: Record<string, unknown>, parent: string) {
  const source = record(record(message.sourceMetadata).tool);
  const call = record(source.toolCall);
  return message.sender === parent && (source.conversationId === undefined || source.conversationId === parent) &&
    (call.name === "invoke_subagent" || call.name === "start_subagent" || call.name === "swarm") ? str(call.id) : undefined;
}

/** Match each child to its recorded launch. Roles and prompts do not substitute for a missing link. */
export async function readSubagentRecords(profile: SubagentProfile, launches: ReadonlyMap<string, readonly SubagentLookup[]>): Promise<Map<string, ProfileChild[]>> {
  const result = new Map<string, ProfileChild[]>();
  const parent = profile.conversationId;
  if (!nativeId(parent) || !/^[\w-]{1,64}$/.test(profile.appDataDir) || !launches.size) return result;
  try {
    const home = await managedPath(profile.geminiHome, [profile.appDataDir], true);
    if (!home) return result;
    const directory = await managedPath(home, generated(parent, "subagents"), true);
    const names = directory ? await readdir(directory) : [];
    const children = new Map<string, Map<string, ProfileChild>>();
    const owners = new Map<string, Set<string>>();
    for (const [call, specs] of launches) {
      for (const { id, role, prompt } of specs) {
        if (!nativeId(id) || id === parent) continue;
        const claims = owners.get(id) ?? new Set();
        claims.add(call);
        owners.set(id, claims);
        const members = children.get(call) ?? new Map();
        members.set(id, { id, role, prompt });
        children.set(call, members);
      }
    }
    const reports = new Map<string, number>();
    for (const message of await inbox(home, parent)) {
      const sender = message.sender === "system" ? record(message.sourceMetadata).conversationId : message.sender;
      if (!nativeId(sender)) continue;
      reports.set(sender, Math.max(reports.get(sender) ?? -Infinity, timestamp(message.timestamp, Infinity)));
    }
    const roster = record((await fileJson(home, generated(parent, "swarm", "members.json"))).members);
    const swarm = new Map<string, { name: string; data: Record<string, unknown> }>(Object.entries(roster).flatMap(([name, value]) => {
      const member = record(value);
      return nativeId(member.conversation_id) && member.role !== "coordinator" ? [[member.conversation_id, { name, data: member }] as const] : [];
    }));
    const registered = names.flatMap((name) => name.endsWith(".json") && nativeId(name.slice(0, -5)) ? [name.slice(0, -5)] : []);
    const ids = [...new Set([...owners.keys(), ...registered, ...swarm.keys()])];
    for (const id of ids) {
      const child = await fileJson(home, generated(parent, "subagents", `${id}.json`));
      const member = swarm.get(id);
      if (child.conversationId !== undefined && child.conversationId !== id) continue;
      if (!Object.keys(child).length && !member && !owners.has(id)) continue;
      const messages = await inbox(home, id);
      const launch = messages.find((message) => {
        const callId = launchedBy(message, parent);
        return callId && launches.has(callId);
      });
      const callId = launch && launchedBy(launch, parent);
      const role = clip(member ? `@${member.name}` : record(child.subagentDescriptor).role, 512);
      const lastReport = reports.get(id);
      const reactivated = lastReport !== undefined && messages.some((message) => message.sender === parent && timestamp(message.timestamp, -Infinity) > lastReport);
      const swarmState = member?.data;
      const stopped = child.state === "SUBAGENT_STATE_KILLED" || swarmState?.killed === true || [swarmState?.phase, swarmState?.desired_state].some((value) => value === "KILLED" || value === "STOPPED");
      const state = stopped ? "stopped" : (lastReport !== undefined && !reactivated) || swarmState?.wake_mode === "mentions" || swarmState?.wake_mode === "anything" ? "idle" : child.state === "SUBAGENT_STATE_ALIVE" ? "working" : undefined;
      for (const call of new Set([...(owners.get(id) ?? []), ...(callId ? [callId] : [])])) {
        const entries = children.get(call) ?? new Map();
        const known = entries.get(id);
        entries.set(id, { id, role: role ?? known?.role, prompt: known?.prompt ?? clip(launch?.content, 8000), state });
        children.set(call, entries);
      }
    }
    const missing = new Map([...launches].filter(([call, specs]) => !children.has(call) || children.get(call)!.size < specs.length));
    const trajectory = missing.size ? await managedPath(home, ["conversations", `${parent}.db`], false) : undefined;
    if (trajectory) for (const [call, matches] of readTrajectoryChildren(trajectory, parent, launches)) {
      if (!missing.has(call)) continue;
      const entries = children.get(call) ?? new Map();
      for (const { id, role, prompt } of matches) if (id !== parent && !entries.has(id)) entries.set(id, { id, role: clip(role, 512), prompt: clip(prompt, 8000) });
      children.set(call, entries);
    }
    const byteLimit = Math.min(MAX_LOG_BYTES, Math.floor((2 * 1024 * 1024) / Math.max(1, ids.length)));
    const snapshots = new Map<string, Pick<ProfileChild, "steps" | "truncated">>();
    for (const [call, entries] of children) {
      const batch: ProfileChild[] = [];
      for (const child of [...entries.values()].slice(0, MAX_CHILDREN)) {
        if (!snapshots.has(child.id)) snapshots.set(child.id, await childSnapshot(home, child.id, byteLimit).catch(() => ({})));
        batch.push({ ...child, ...snapshots.get(child.id) });
      }
      result.set(call, batch);
    }
  } catch { /* A file may be appearing or being replaced by the CLI. Keep the last proven snapshot until the next read. */ }
  return result;
}
