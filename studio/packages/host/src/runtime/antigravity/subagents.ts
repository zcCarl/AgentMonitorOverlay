import type { Id, NativeSubagent, NativeSubagentActivity, NativeSubagentBatch } from "@amo-studio/protocol";
import { head, tail } from "../items.js";
import type { RuntimeCore } from "../runtime.js";
import { record, str } from "./protocol.js";
import { agentOf } from "./rule-ask.js";
import { launchDetails, readSubagentRecords, type ProfileChild, type SubagentLookup, type SubagentProfile } from "./subagent-records.js";
import { nativeId, type ClassicLaunch } from "./subagent-trajectory.js";
import { textBlock, toolFields } from "./transcript.js";

const RECENT_ACTIVITY = 48;
const MAX_QUEUED_CHILDREN = 128;
const POLL_MS = 1750;
const COLD_POLL_MS = 15_000;

interface Launch {
  call: string;
  batch: NativeSubagentBatch;
  classic: ClassicLaunch[];
  persist(): void;
}

interface ChildContext { child: NativeSubagent; launch: Launch }
interface ActiveText { kind: "reply" | "reasoning" | "instruction"; messageId?: string; entry: NativeSubagentActivity }

export class NativeSubagents {
  private root: string | undefined;
  private home: Omit<SubagentProfile, "conversationId"> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private generation = 0;
  private readonly launches = new Map<string, Map<string, Launch>>();
  private readonly children = new Map<string, ChildContext>();
  private readonly queued = new Map<string, Record<string, unknown>[]>();
  private readonly toolData = new Map<string, Record<string, unknown>>();
  private readonly activeText = new Map<string, ActiveText>();
  private nextKey = 0;
  private readonly changed = new Set<Launch>();
  private flushTimer: NodeJS.Timeout | undefined;

  constructor(private readonly core: RuntimeCore, private readonly session: Id, private readonly cwd: string) {}

  bind(root: string, home?: Omit<SubagentProfile, "conversationId">): void {
    this.close();
    this.root = root;
    this.home = home;
    for (const item of this.core.store.findItems(this.session, "tool", { "raw.runtime": "antigravity", kind: "subagent" })) {
      if (item.type !== "tool" || !item.raw?.itemId) continue;
      const saved = item.nativeSubagents;
      // Historical launch rows can predate these fields. Their original call ID can still match a CLI record.
      if (saved ? saved.conversationId !== root : this.core.store.getSession(this.session)?.runtimeRef !== root) continue;
      const batch: NativeSubagentBatch = saved ?? { conversationId: root, children: [] };
      const launch: Launch = { call: item.raw.itemId, batch, classic: [], persist: () => this.persist(item.id, batch) };
      this.register(launch);
    }
    this.schedule(30);
  }

  close(persist = true): void {
    if (persist) this.flush();
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.root = undefined;
    this.home = undefined;
    this.launches.clear();
    this.children.clear();
    this.queued.clear();
    this.toolData.clear();
    this.activeText.clear();
  }

  launch(call: string, itemId: Id, tool: Record<string, unknown>): void {
    const details = launchDetails(tool);
    if (!this.root || !details) return;
    const parent = this.root;
    const existing = this.launches.get(parent)?.get(call);
    const batch = existing?.batch ?? { conversationId: parent, children: [] };
    const launch: Launch = existing ?? { call, batch, classic: [], persist: () => this.persist(itemId, batch) };
    if (details.classic.length) launch.classic = details.classic;
    this.mergeChildren(launch, details.children);
    this.register(launch);
    launch.persist();
    this.schedule(30);
  }

  lateTool(update: Record<string, unknown>): void {
    const call = str(update.toolCallId);
    const launch = this.root && call ? this.launches.get(this.root)?.get(call) : undefined;
    if (!launch) return;
    const prior = this.core.store.findItems(this.session, "tool", { "raw.runtime": "antigravity", "raw.itemId": call! }, { newest: true, limit: 1 })[0];
    if (prior?.type !== "tool") return;
    const details = launchDetails({ title: prior.name, kind: "other", ...update });
    if (!details) return;
    this.mergeChildren(launch, details.children);
    this.register(launch);
    const fields = toolFields(update, this.cwd);
    this.core.updateItem(prior.id, (item) => item.type === "tool" ? { ...item, nativeSubagents: launch.batch,
      ...(update.status === undefined ? {} : { status: fields.status }), ...(fields.detail === undefined ? {} : { detail: fields.detail }) } : item);
    this.schedule(30);
  }

  route(envelope: unknown, update: Record<string, unknown>): boolean {
    if (!this.root) return false;
    const prefix = agentOf(str(update.toolCallId));
    const id = str(envelope) ?? this.root;
    const owner = id !== this.root ? id : prefix && prefix !== this.root ? prefix : undefined;
    if (update.sessionUpdate === "subagent_update") {
      if (id === this.root || this.children.has(id)) this.association(id, update);
      return true;
    }
    if (!owner) return false;
    if (!nativeId(owner)) return true;
    if (!this.children.has(owner)) {
      // A child can start before agy writes the launch link. Only reveal queued activity after that link is proven.
      if (!this.queued.has(owner) && this.queued.size >= MAX_QUEUED_CHILDREN) return true;
      if (!this.queued.has(owner)) this.queued.set(owner, []);
      const queue = this.queued.get(owner)!;
      if (queue.length >= RECENT_ACTIVITY) queue.shift();
      const content = record(update.content);
      if (typeof content.text === "string") update = { ...update, content: { ...content, text: tail(content.text, 8000) } };
      queue.push(update);
      return true;
    }
    this.activity(owner, update);
    return true;
  }

  private association(parent: string, update: Record<string, unknown>): void {
    if (!nativeId(update.sessionId) || update.sessionId === parent || update.sessionId === this.root) return;
    const id = update.sessionId;
    const kind = record(update.state).state;
    const state = kind === "running" ? "working" : kind === "idle" || kind === "unknown" ? kind : update.state === null ? "unknown" : undefined;
    const role = str(update.title);
    const known = this.children.get(id);
    if (known) {
      if (state) known.child.state = state;
      if (role) known.child.role = head(role, 512);
      this.markChildChanged(known);
      return;
    }
    // ACP can announce children without a tool call. Keep the association visible on its own row in the parent.
    const call = `association:${id}`;
    const member: NativeSubagent = { key: id, id, role: role ? head(role, 512) : undefined, state };
    const batch = { conversationId: parent, children: [member] };
    const context = this.children.get(parent);
    if (context) {
      const entry: NativeSubagentActivity = { key: call, kind: "tool", title: "Antigravity 子代理", batch };
      this.appendActivity(context.child, entry);
      this.register({ call, batch, classic: [], persist: context.launch.persist });
      this.markChanged(context.launch);
    } else if (parent === this.root) {
      const item = this.core.appendItem(this.session, { type: "tool", name: "Antigravity 子代理", summary: member.role ?? "子代理", kind: "subagent", status: "completed", nativeSubagents: batch }, { method: "subagent_update", itemId: call });
      this.register({ call, batch, classic: [], persist: () => this.persist(item.id, batch) });
    }
    this.schedule(30);
  }

  private register(launch: Launch): void {
    const parent = launch.batch.conversationId;
    const group = this.launches.get(parent) ?? new Map();
    group.set(launch.call, launch);
    this.launches.set(parent, group);
    for (const child of launch.batch.children) {
      if (!child.id || child.id === parent || child.id === this.root) continue;
      const existing = this.children.get(child.id);
      if (existing && existing.launch !== launch) {
        // A tool reference to an announced child should keep the same transcript wherever it is opened.
        if (existing.launch.batch.conversationId !== parent) continue;
        const index = launch.batch.children.indexOf(child);
        Object.assign(existing.child, { role: child.role ?? existing.child.role, prompt: child.prompt ?? existing.child.prompt, model: child.model ?? existing.child.model });
        launch.batch.children[index] = existing.child;
        continue;
      }
      this.children.set(child.id, { child, launch });
      for (const entry of child.activity ?? []) if (entry.batch && entry.batch.conversationId === child.id) this.register({ call: entry.key, batch: entry.batch, classic: [], persist: launch.persist });
      const queued = this.queued.get(child.id);
      this.queued.delete(child.id);
      for (const update of queued ?? []) this.activity(child.id, update);
    }
  }

  private mergeChildren(launch: Launch, incoming: readonly (NativeSubagent | ProfileChild)[]): boolean {
    let changed = false;
    for (const value of incoming) {
      const { id, role, prompt } = value;
      if (id === launch.batch.conversationId || id === this.root) continue;
      const key = "key" in value ? value.key : id;
      if (!key) continue;
      const children = launch.batch.children;
      const exact = children.find((member) => (id && member.id === id) || (member.key === key && (!id || !member.id)));
      const matching = id ? children.filter((member) => !member.id && !!role && member.role === role && (!prompt || !member.prompt || prompt === member.prompt)) : [];
      const child = exact ?? (matching.length === 1 ? matching[0] : undefined);
      if (!child) {
        if (children.length < 128) { children.push({ ...value, key }); changed = true; }
        continue;
      }
      const next = { ...child, ...Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)), key: child.key };
      if (JSON.stringify(child) !== JSON.stringify(next)) {
        Object.assign(child, next);
        changed = true;
      }
    }
    return changed;
  }

  private activity(id: string, update: Record<string, unknown>): void {
    const { child, launch } = this.children.get(id)!;
    const kind = update.sessionUpdate;
    if (kind === "tool_call" || kind === "tool_call_update") {
      const call = str(update.toolCallId);
      if (!call) return;
      this.activeText.delete(id);
      const dataId = `${id}/${call}`;
      const prior = child.activity?.find((entry) => entry.kind === "tool" && entry.key === call);
      const data = { ...this.toolData.get(dataId), ...update };
      const fields = toolFields(data, this.cwd);
      const entry: NativeSubagentActivity = prior ?? { key: call, kind: "tool" };
      entry.title = str(data.title) ? fields.summary : prior?.title;
      entry.text = fields.detail === undefined ? prior?.text : tail(fields.detail, 4000);
      entry.input = fields.input === undefined ? prior?.input : head(fields.input, 2000);
      if (update.status !== undefined || !prior) entry.status = fields.status;
      if (!prior) this.appendActivity(child, entry);
      const details = launchDetails(data);
      if (details) {
        const batch = entry.batch ??= { conversationId: id, children: [] };
        const nested = this.launches.get(id)?.get(call) ?? { call, batch, classic: details.classic, persist: launch.persist };
        this.mergeChildren(nested, details.children);
        this.register(nested);
        this.schedule(30);
      }
      if (entry.status !== "running") this.toolData.delete(dataId);
      else if (this.toolData.size < 512 || this.toolData.has(dataId)) this.toolData.set(dataId, data);
    } else if (kind === "agent_message_chunk" || kind === "agent_thought_chunk" || kind === "user_message_chunk") {
      const text = textBlock(update.content);
      if (!text) return;
      const type = kind === "agent_message_chunk" ? "reply" : kind === "agent_thought_chunk" ? "reasoning" : "instruction";
      const messageId = str(update.messageId);
      const active = this.activeText.get(id);
      if (active?.kind === type && active.messageId === messageId) active.entry.text = tail((active.entry.text ?? "") + text, 8000);
      else {
        const entry: NativeSubagentActivity = { key: `text:${Date.now()}:${this.nextKey++}`, kind: type, text: tail(text, 8000) };
        this.appendActivity(child, entry);
        this.activeText.set(id, { kind: type, messageId, entry });
      }
    } else return;
    this.markChildChanged({ child, launch });
  }

  private appendActivity(child: NativeSubagent, entry: NativeSubagentActivity): void {
    child.activity ??= [];
    child.activity.push(entry);
    if (child.activity.length > RECENT_ACTIVITY) {
      child.truncated = true;
      child.activity.splice(0, child.activity.length - RECENT_ACTIVITY);
    }
  }

  private persist(item: Id, batch: NativeSubagentBatch): void {
    if (!this.core.store.getItem(item)) return;
    this.core.updateItem(item, (entry) => entry.type === "tool" ? { ...entry, nativeSubagents: batch } : entry);
  }

  private markChanged(launch: Launch): void {
    this.changed.add(launch);
    this.flushTimer ??= setTimeout(() => this.flush(), 200).unref();
  }

  private markChildChanged(context: ChildContext): void {
    this.markChanged(context.launch);
    for (const launch of this.launches.get(context.launch.batch.conversationId)?.values() ?? []) {
      if (launch !== context.launch && launch.batch.children.includes(context.child)) this.markChanged(launch);
    }
  }

  flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    // A nested activity and its enclosing child persist through the same row callback.
    for (const persist of new Set([...this.changed].map((launch) => launch.persist))) persist();
    this.changed.clear();
  }

  private schedule(delay: number): void {
    if (!this.home || !this.launches.size || this.timer) return;
    const generation = this.generation;
    this.timer = setTimeout(() => { this.timer = undefined; void this.poll(generation); }, delay).unref();
  }

  private async poll(generation: number): Promise<void> {
    const home = this.home;
    if (!home || generation !== this.generation) return;
    let active = false;
    for (const [conversationId, launches] of [...this.launches]) {
      const lookup = new Map<string, readonly SubagentLookup[]>([...launches].map(([call, launch]) => [call,
        launch.classic.length ? launch.classic.map((entry, index) => ({ ...entry, id: launch.batch.children[index]?.id })) : launch.batch.children]));
      const records = await readSubagentRecords({ ...home, conversationId }, lookup);
      if (generation !== this.generation) return;
      for (const [call, children] of records) {
        const launch = launches.get(call);
        if (launch && this.mergeChildren(launch, children)) {
          this.register(launch);
          this.markChanged(launch);
        }
        if (children.some((child) => child.state === "working")) active = true;
      }
    }
    this.schedule(active ? POLL_MS : COLD_POLL_MS);
  }
}
