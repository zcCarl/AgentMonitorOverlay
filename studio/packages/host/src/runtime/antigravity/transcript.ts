import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import type { FileDiff, Id, ToolFields, ToolKind, ToolStatus, TurnUsage } from "@amo-studio/protocol";
import { newId } from "../../store/store.js";
import { classifyCommand, fileDiff, formatInput, head, messageImage, shortPath, tail, textDiff } from "../items.js";
import type { RuntimeCore } from "../runtime.js";
import { namedServer, objectList, record, str } from "./protocol.js";
import { launchDetails } from "./subagent-records.js";
import type { NativeSubagents } from "./subagents.js";

const toolKinds: Record<string, ToolKind> = { read: "read", edit: "edit", delete: "edit", move: "edit", search: "search", execute: "command", think: "plan", fetch: "web", switch_mode: "plan" };
const toolStatuses: Record<string, ToolStatus> = { pending: "running", in_progress: "running", completed: "completed", failed: "failed", cancelled: "declined" };
const stopNotes: Record<string, string> = { max_tokens: "Antigravity 已达到此次回复的字数上限。", max_turn_requests: "Antigravity 已达到这一轮的请求次数上限。", refusal: "Antigravity 拒绝了此次请求。" };

export function textBlock(value: unknown): string | undefined {
  const content = record(value);
  return content.type === "text" ? str(content.text) : undefined;
}

function paths(update: Record<string, unknown>, cwd: string): FileDiff[] | undefined {
  const files = new Map<string, FileDiff>();
  for (const part of objectList(update.content)) {
    if (part.type !== "diff" || typeof part.path !== "string") continue;
    const before = str(part.oldText);
    const after = str(part.newText);
    const patch = record(part.patch);
    const diff = patch.format === "omitted" ? undefined : str(patch.text) ?? (before !== undefined || after !== undefined ? textDiff(before ?? "", after ?? "") : undefined);
    const path = shortPath(part.path, cwd);
    files.set(path, fileDiff(path, part.oldText === null ? "add" : part.newText === null ? "delete" : "update", diff));
  }
  for (const location of objectList(update.locations)) {
    if (typeof location.path !== "string") continue;
    const path = shortPath(location.path, cwd);
    if (!files.has(path)) files.set(path, fileDiff(path, update.kind === "delete" ? "delete" : "update", undefined));
  }
  return files.size ? [...files.values()] : undefined;
}

function outputImage(output: Record<string, unknown>): string | undefined {
  const path = str(output.imagePath);
  if (!path || path.length > 4096 || !/\.(bmp|png|jpe?g|webp|gif)$/i.test(path)) return undefined;
  if (/^file:\/\//i.test(path)) {
    try { return fileURLToPath(path); } catch { return undefined; }
  }
  return /^[a-z][a-z\d+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path) ? undefined : path;
}

export function toolFields(update: Record<string, unknown>, cwd: string): ToolFields {
  const input = record(update.rawInput);
  const output = record(update.rawOutput);
  const title = head(str(update.title) ?? "Antigravity 工具", 1024);
  const command = str(input.CommandLine) ?? str(input.commandLine) ?? str(input.command_line) ?? str(input.command);
  const workdir = str(input.Cwd) ?? str(input.WorkingDirectory) ?? str(input.workingDir) ?? str(input.cwd) ?? str(output.workingDir);
  const kind = namedServer(update) || record(update._meta).is_mcp_tool_call === true ? "mcp"
    : launchDetails(update) ? "subagent" : toolKinds[str(update.kind) ?? ""] ?? (command ? "command" : "other");
  const classification = kind === "command" && command ? classifyCommand(command) : null;
  const body = objectList(update.content).map((p) => p.type === "content" ? textBlock(p.content) : textBlock(p)).filter(Boolean).join("\n");
  const details = str(output.combinedOutput) ?? str(output.combined_output) ?? (body || formatInput(update.rawOutput));
  const exit = output.exitCode ?? output.exit_code;
  const image = outputImage(output);
  return { name: title, summary: classification?.target || (command ? head(command, 1024) : title), kind: classification?.kind ?? kind,
    status: toolStatuses[str(update.status) ?? ""] ?? "running", input: command ? head(command) : formatInput(update.rawInput),
    detail: details ? tail(details) : undefined, cwd: workdir, exitCode: typeof exit === "number" ? exit : undefined,
    files: kind === "edit" ? paths(update, cwd) : undefined, images: image ? [messageImage(image)] : undefined };
}

const count = (n: unknown): number | undefined => typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;

export class Transcript {
  private current: { id: Id; itemId: Id; usage?: TurnUsage; reportedUsage?: boolean } | undefined;
  private stream: { itemId: Id; type: "agent" | "reasoning"; text: string; messageId?: string; timer?: NodeJS.Timeout } | undefined;
  private readonly tools = new Map<string, { itemId: Id; data: Record<string, unknown>; running: boolean }>();
  private plan: Id | undefined;

  constructor(private readonly core: RuntimeCore, private readonly sessionId: Id, private readonly cwd: string, private readonly subagents: NativeSubagents) {}

  get turnId(): string | undefined { return this.current?.id; }

  raw(method: string, itemId?: string) { return { method, itemId, turnId: this.turnId }; }

  openTurn(snapshot?: { bindingId?: Id; profileId?: Id; runtime?: "antigravity"; model?: string; effort?: string }): void {
    if (this.current) return;
    const id = newId("t");
    const { id: itemId } = this.core.appendItem(this.sessionId, { type: "turn", turnId: id, state: "running", startedAt: this.core.now().toISOString(), ...(snapshot ?? {}) }, { method: "session/prompt", turnId: id });
    this.current = { id, itemId };
  }

  closeTurn(stopReason: string, error?: string): void {
    this.flush(true);
    this.subagents.flush();
    const turn = this.current;
    this.current = undefined;
    this.plan = undefined;
    if (!turn) return;
    const state = error ? "failed" : stopReason === "cancelled" ? "interrupted" : "completed";
    const endedAt = this.core.now().toISOString();
    this.core.updateItem(turn.itemId, (i) => i.type === "turn" ? { ...i, state, endedAt, usage: turn.usage, error } : i);
    for (const tool of this.tools.values()) {
      if (tool.running) this.core.updateItem(tool.itemId, (i) => i.type === "tool" && i.status === "running" ? { ...i, status: "failed" } : i);
    }
    this.tools.clear();
    const note = stopNotes[stopReason];
    if (note && !error) this.core.appendItem(this.sessionId, { type: "notice", level: "warning", message: note }, { method: "session/prompt", turnId: turn.id });
  }

  hasBackground(): boolean {
    return [...this.tools.values()].some(({ running, data }) => running && data.status === "in_progress" && ((data.kind === "execute" && record(data.rawInput).IsDaemon !== true) || launchDetails(data) !== undefined));
  }

  ruleSource(toolId: string): Record<string, unknown> | undefined { return this.tools.get(toolId)?.data; }

  hasTool(toolId: unknown): boolean { return typeof toolId === "string" && this.tools.has(toolId); }

  toolsRunning(): boolean { return [...this.tools.values()].some((tool) => tool.running && tool.data.status === "in_progress"); }

  routeChild(sessionId: unknown, update: Record<string, unknown>): boolean { return this.subagents.route(sessionId, update); }
  lateChildLaunch(update: Record<string, unknown>): void { this.subagents.lateTool(update); }

  approvalTool(tool: Record<string, unknown>): void {
    const id = str(tool.toolCallId);
    if (!id || this.routeChild(undefined, { ...tool, sessionUpdate: "tool_call_update" })) return;
    const existing = this.tools.get(id);
    // Some agy builds include launch arguments only in the approval update.
    if (!existing || launchDetails({ ...existing.data, ...tool })) this.tool(tool);
  }

  declineTool(toolCallId: string): void {
    const update = { toolCallId, status: "cancelled", sessionUpdate: "tool_call_update" };
    if (!this.routeChild(undefined, update) && this.tools.has(toolCallId)) this.tool(update);
  }

  fileRead(path: string): void {
    const target = resolve(this.cwd, path);
    for (const [toolCallId, tool] of this.tools) {
      if (!tool.running || tool.data.kind !== "read") continue;
      const input = record(tool.data.rawInput);
      const locations = objectList(tool.data.locations).map((location) => location.path);
      if ([input.AbsolutePath, input.FilePath, input.path, ...locations].some((entry) => typeof entry === "string" && resolve(this.cwd, entry) === target)) {
        this.tool({ toolCallId, status: "completed" });
      }
    }
  }

  promptUsage(value: unknown): void {
    const usage = record(value);
    const turn = this.current;
    if (!turn || count(usage.inputTokens) === undefined) return;
    const cachedInput = count(usage.cachedReadTokens) ?? 0;
    const output = count(usage.outputTokens) ?? 0;
    const prior = turn.usage;
    const total = turn.reportedUsage ? prior : undefined;
    turn.reportedUsage = true;
    turn.usage = { ...prior, input: (total?.input ?? 0) + count(usage.inputTokens)! + cachedInput,
      cachedInput: (total?.cachedInput ?? 0) + cachedInput, output: (total?.output ?? 0) + output,
      reasoning: (total?.reasoning ?? 0) + Math.min(output, count(usage.thoughtTokens) ?? 0) };
  }

  update(update: Record<string, unknown>): void {
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const text = textBlock(update.content);
        if (text) this.chunk(update.sessionUpdate === "agent_message_chunk" ? "agent" : "reasoning", text, str(update.messageId));
        break;
      }
      case "tool_call":
      case "tool_call_update": this.tool(update); break;
      case "plan": this.updatePlan(update.entries); break;
      case "usage_update": {
        const turn = this.current;
        if (!turn) break;
        const usage = record(update._meta);
        turn.usage = { ...(turn.usage ?? { input: count(usage.inputTokens) ?? 0, output: count(usage.outputTokens) ?? 0, cachedInput: 0, reasoning: 0 }),
          context: count(update.used), contextWindow: count(update.size) };
        break;
      }
    }
  }

  private chunk(type: "reasoning" | "agent", text: string, messageId: string | undefined): void {
    const active = this.stream;
    if (active && active.type === type && (!messageId || active.messageId === messageId)) {
      active.text += text;
      this.core.emitTransient({ type: "item.delta", sessionId: this.sessionId, itemId: active.itemId, append: text });
      // A reconnect can fetch the persisted prefix while an answer is still streaming.
      active.timer ??= setTimeout(() => this.flush(false), 250).unref();
      return;
    }
    this.flush(true);
    const body = type === "agent" ? { type, markdown: text, streaming: true } : { type, text, streaming: true };
    const { id: itemId } = this.core.appendItem(this.sessionId, body, this.raw(type === "agent" ? "agent_message_chunk" : "agent_thought_chunk", messageId));
    this.stream = { itemId, type, text, messageId };
  }

  private flush(final: boolean): void {
    const active = this.stream;
    if (!active) return;
    if (active.timer) clearTimeout(active.timer);
    active.timer = undefined;
    this.core.updateItem(active.itemId, (i) => i.type === "agent" ? { ...i, markdown: active.text, streaming: !final } : i.type === "reasoning" ? { ...i, text: active.text, streaming: !final } : i);
    if (final) this.stream = undefined;
  }

  private tool(update: Record<string, unknown>): void {
    const callId = str(update.toolCallId);
    if (!callId) return;
    this.flush(true);
    const prior = this.tools.get(callId);
    const data = { ...prior?.data, ...update };
    const fields = toolFields(data, this.cwd);
    const running = fields.status === "running";
    let itemId: Id;
    if (prior) {
      itemId = prior.itemId;
      this.core.updateItem(prior.itemId, (i) => i.type === "tool" ? { ...i, ...fields } : i);
    } else {
      itemId = this.core.appendItem(this.sessionId, { type: "tool", ...fields }, this.raw("tool_call", callId)).id;
    }
    this.tools.set(callId, { itemId, data, running });
    if (fields.kind === "subagent") this.subagents.launch(callId, itemId, data);
  }

  private updatePlan(value: unknown): void {
    const text = objectList(value).flatMap((entry) => typeof entry.content === "string" ? [`${entry.status === "completed" ? "[x]" : "[ ]"} ${entry.content}`] : []).join("\n");
    if (!text) return;
    this.flush(true);
    if (this.plan) this.core.updateItem(this.plan, (i) => i.type === "tool" ? { ...i, detail: head(text) } : i);
    else this.plan = this.core.appendItem(this.sessionId, { type: "tool", name: "计划", summary: "计划", kind: "plan", status: "completed", detail: head(text) }, this.raw("plan")).id;
  }
}
