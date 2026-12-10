import type { ApprovalDecision, ApprovalKind, Id, QuestionReply } from "@amo-studio/protocol";
import type { ApprovalRules } from "../../core/approval-rules.js";
import { newId } from "../../store/store.js";
import type { RuntimeCore } from "../runtime.js";
import { CANCELLED, selected, type PermissionResult } from "./native.js";
import { actionClosed, badRequest, namedServer, permissionOptions, record, str, type NativePermissionOption } from "./protocol.js";
import { agyAsk, agentOf, ownBrainFile, RuleLocations, type RuleSession } from "./rule-ask.js";
import { launchDetails } from "./subagent-records.js";
import { Transcript, toolFields } from "./transcript.js";

interface PermissionWait {
  itemId: Id;
  toolId: string;
  approvalId?: string;
  questionId?: string;
  labels: string[];
  options: NativePermissionOption[];
  answer(value: PermissionResult): void;
}

const cancelId = "amo:cancel";
const accept = (option: NativePermissionOption): boolean => option.kind === "allow_once" || option.kind === "allow_always";
const refuse = (option: NativePermissionOption): boolean => option.kind === "reject_once" || option.kind === "reject_always";

export class PendingRequests {
  private readonly waits = new Map<Id, PermissionWait>();
  private readonly locations = new RuleLocations();

  constructor(private readonly core: RuntimeCore, private readonly id: Id, private readonly cwd: string, private readonly transcript: Transcript, private readonly changed: () => void, private readonly rules?: ApprovalRules) {}

  get size(): number { return this.waits.size; }
  get hasApproval(): boolean { return [...this.waits.values()].some((item) => !!item.approvalId); }

  async request(params: Record<string, unknown>, permission: string | undefined, session: RuleSession, active: () => boolean): Promise<PermissionResult> {
    const tool = record(params.toolCall);
    const toolId = str(tool.toolCallId);
    const options = permissionOptions(params.options);
    if (!toolId || !options.length) return CANCELLED;
    if (toolId.startsWith("interaction_")) return this.question(toolId, tool, options);
    const nativeActivity = launchDetails(tool) || agentOf(toolId);
    if (nativeActivity) this.transcript.approvalTool(tool);
    const kind = str(tool.kind);
    const edit = kind === "edit" || kind === "move" || kind === "delete";
    const amo = namedServer(tool) === "amo" && typeof record(tool.rawInput).CommandLine !== "string";
    const allow = options.find((option) => option.kind === "allow_once");
    const deny = options.find(refuse);
    const result = (option: NativePermissionOption | undefined): PermissionResult => option ? selected(option.optionId) : CANCELLED;
    if (permission === "read-only") return result(kind === "read" || kind === "search" ? allow : deny);
    if (permission === "full-access" || (permission === "auto-accept-edits" && edit) || ((permission === "auto" || permission === "auto-accept-edits") && amo)) {
      if (allow) return result(allow);
    }
    const mcp = namedServer(tool) !== undefined || record(tool._meta).is_mcp_tool_call === true;
    const ask = allow && permission !== "auto" && !mcp ? agyAsk(tool, this.transcript.ruleSource(toolId)) : null;
    if (ask?.kind === "read" && !agentOf(toolId) && session.geminiHome && session.appDataDir && ownBrainFile(ask.path, session.geminiHome, session.conversationId, session.appDataDir)) {
      return result(allow);
    }
    if (!nativeActivity) this.transcript.approvalTool(tool);
    const fields = toolFields(tool, this.cwd);
    const approvalId = newId("approval");
    const category: ApprovalKind = edit ? "fileChange" : kind === "execute" ? "command" : "permissions";
    if (ask?.kind === "workflow") {
      fields.summary = ask.path;
      fields.input = ask.cwd;
    }
    const request = ask && this.rules ? await this.locations.ask(ask, toolId, session, this.cwd, this.id, approvalId) : null;
    if (!active()) return CANCELLED;
    const rules = request ? this.rules?.(request) : null;
    const cancel = options.some((o) => o.optionId === cancelId) ? [] : [{ id: cancelId, label: "取消操作" }];
    const choices = [...options.map((o) => ({ id: o.optionId, label: o.name, warning: o.warning })), ...cancel];
    const item = this.core.appendItem(this.id, {
      type: "approval", approvalId, kind: category, summary: fields.summary, detail: fields.input ?? fields.detail, state: rules ? "accepted" : "pending", ...(rules ? { rules } : { choices }),
    }, this.transcript.raw("session/request_permission", toolId));
    return rules ? result(allow) : this.wait({ itemId: item.id, toolId, approvalId, options, labels: [] });
  }

  private async question(id: string, tool: Record<string, unknown>, options: NativePermissionOption[]): Promise<PermissionResult> {
    const counts = new Map<string, number>();
    for (const option of options) counts.set(option.name, (counts.get(option.name) ?? 0) + 1);
    const used = new Set<string>();
    const labels = options.map((o, index) => {
      let label = (counts.get(o.name) ?? 0) > 1 ? `${o.name}（${index + 1}）` : o.name;
      while (used.has(label)) label += "·";
      used.add(label);
      return label;
    });
    const item = this.core.appendItem(this.id, { type: "question", source: "antigravity-input", state: "pending",
      questions: [{ id, question: str(tool.title)?.slice(0, 8000) || "请选择一项", options: labels.map((label) => ({ label })), multiSelect: false, other: false }],
    }, this.transcript.raw("session/request_permission", id));
    return this.wait({ itemId: item.id, toolId: id, options, labels, questionId: id });
  }

  private wait(waiting: Omit<PermissionWait, "answer">): Promise<PermissionResult> {
    return new Promise((answer) => {
      this.waits.set(waiting.itemId, { ...waiting, answer });
      this.changed();
    });
  }

  respondApproval(approvalId: string, decision: ApprovalDecision): void {
    const pending = [...this.waits.values()].find((w) => w.approvalId === approvalId);
    if (!pending) throw actionClosed();
    const custom = typeof decision === "object" ? decision.optionId : undefined;
    const option = custom !== undefined ? pending.options.find((o) => o.optionId === custom) : (decision === "accept"
      ? pending.options.find((o) => o.kind === "allow_once") ?? pending.options.find(accept)
      : pending.options.find(refuse));
    if ((custom !== undefined && custom !== cancelId && !option) || (decision === "accept" && !option)) throw badRequest("Antigravity 没有提供这个审批选项");
    this.waits.delete(pending.itemId);
    this.core.updateItem(pending.itemId, (i) => i.type === "approval" ? { ...i, state: option && accept(option) ? "accepted" : "declined" } : i);
    if (!option || !accept(option)) this.transcript.declineTool(pending.toolId);
    pending.answer(option ? selected(option.optionId) : CANCELLED);
    this.changed();
  }

  answerQuestion(itemId: Id, reply: QuestionReply): void {
    const pending = this.waits.get(itemId);
    if (!pending?.questionId) throw actionClosed();
    if (reply.action === "dismiss") {
      this.waits.delete(itemId);
      this.core.updateItem(itemId, (i) => i.type === "question" ? { ...i, state: "dismissed" } : i);
      pending.answer(CANCELLED);
      this.changed();
      return;
    }
    const answer = reply.action === "answer" && reply.answers.length === 1 ? reply.answers[0] : undefined;
    const label = answer?.selected.length === 1 && !answer?.other && !answer?.skipped && answer?.id === pending.questionId ? answer.selected[0] : undefined;
    const option = label === undefined ? undefined : pending.options[pending.labels.indexOf(label)];
    if (!answer || !option) throw badRequest("请从 Antigravity 提供的选项中选择一项");
    this.waits.delete(itemId);
    this.core.updateItem(itemId, (i) => i.type === "question" ? { ...i, state: "answered", answers: [answer] } : i);
    pending.answer(selected(option.optionId));
    this.changed();
  }

  cancel(persist = true): void {
    const pending = [...this.waits.values()];
    this.waits.clear();
    for (const wait of pending) {
      if (persist) this.core.updateItem(wait.itemId, (i) => i.type === "question" ? { ...i, state: "cancelled" } : i.type === "approval" ? { ...i, state: "resolved-elsewhere" } : i);
      wait.answer(CANCELLED);
    }
    if (persist) this.changed();
  }
}
