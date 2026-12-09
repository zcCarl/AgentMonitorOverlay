import type { McpServerSpec, ModelOption, PermissionOption, SessionOptions, SlashCommand } from "@amo-studio/protocol";
import { AcpError, type AcpConnection } from "../dsh/acp.js";
import type { PromptCapabilities } from "./prompt.js";

export const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const str = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
export const objectList = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.map(record) : [];
export const isUnsupported = (err: unknown): boolean => err instanceof AcpError && err.code === -32601;

export function badRequest(message: string): Error {
  return Object.assign(new Error(message), { code: "bad_request" });
}

export function actionClosed(): Error {
  return Object.assign(new Error("这个 Antigravity 请求已经处理或取消"), { code: "conflict" });
}

const MODE_COMMANDS = new Set(["plan", "mode", "auto", "accept-edits", "yolo"]);
export function allowsCommand(name: string, permission?: string): boolean {
  return permission !== "read-only" || !MODE_COMMANDS.has(name.toLowerCase());
}

export function checkPrompt(text: string, permission?: string): void {
  const command = /^\s*\/([^\s]+)/.exec(text)?.[1];
  if (command?.toLowerCase() === "logout") throw badRequest("请在「设置 → 模型」中退出 Antigravity 账号。");
  if (command && !allowsCommand(command, permission)) throw badRequest("只读会话不能通过斜杠命令切换 Antigravity 模式。");
}

export function explain(error: unknown): Error {
  const text = error instanceof Error ? error.message : String(error);
  if ((error instanceof AcpError && error.code === -32000 && /auth/i.test(text)) || /AUTH_REQUIRED|not (?:logged|signed) in|log in to continue|authentication required|invalid_grant|requires.*sign.in/i.test(text)) {
    return badRequest("Antigravity 需要重新登录。请在「设置 → 模型」里检查这个 Antigravity 账号。");
  }
  return error instanceof Error ? error : new Error(text);
}

interface ConfigChoice { value: string; label: string; description?: string }
interface SelectConfig { id: string; current?: string; options: ConfigChoice[] }

interface ModelDefaults {
  fixedModel?: string | null;
  read(): Promise<readonly ModelOption[]>;
}

function select(value: unknown, id: string, category: string): SelectConfig | undefined {
  const cfg = objectList(value).find((item) => item.type === "select" && (item.id === id || item.category === category));
  if (!cfg || typeof cfg.id !== "string") return undefined;
  const options = objectList(cfg.options).flatMap((option) => Array.isArray(option.options) ? objectList(option.options) : [option]);
  return { id: cfg.id, current: str(cfg.currentValue), options: options.flatMap((o) => typeof o.value === "string" ? [{ value: o.value, label: str(o.name) || o.value, description: str(o.description) }] : []) };
}

const modeInfo: Record<string, PermissionOption> = {
  "read-only": { id: "read-only", label: "只读", description: "使用 Antigravity 的计划模式，只读项目并给出方案" },
  "approval-required": { id: "approval-required", label: "需要时审批", description: "Antigravity 的操作审批交给你确认" },
  "auto-accept-edits": { id: "auto-accept-edits", label: "自动接受编辑", description: "自动允许 Antigravity 编辑文件，其他审批仍由你确认" },
  auto: { id: "auto", label: "帮我审批", description: "Antigravity 自动评估操作；需要人工确认时仍会询问" },
  "full-access": { id: "full-access", label: "完全访问", description: "自动批准操作；模型提出的选项问题仍由你回答" },
};

export interface AcpCapabilities {
  images: PromptCapabilities;
  http: boolean;
  sse: boolean;
  resume: boolean;
  load: boolean;
  fork: boolean;
  deleteSession: boolean;
  setSessionInfo: boolean;
  appendInstructions: boolean;
}

function supportsEmbeddedVideo(version: string | undefined): boolean {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "");
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  // Google added embedded video in 1.5.27. ACP has no separate video capability.
  return major! > 1 || major === 1 && (minor! > 5 || minor === 5 && patch! >= 27);
}

export async function initialize(conn: AcpConnection, authMethod: string): Promise<AcpCapabilities> {
  const clientInfo = { name: "amo-studio", title: "AMO Studio", version: "1.0.0" };
  const init = record(await conn.request("initialize", { protocolVersion: 2, clientInfo, clientCapabilities: { fs: { readTextFile: true, writeTextFile: false }, terminal: false } }, 20_000));
  const caps = record(init.agentCapabilities);
  const mcp = record(caps.mcpCapabilities);
  const prompt = record(caps.promptCapabilities);
  const sessions = record(caps.sessionCapabilities);
  const embeddedVideo = supportsEmbeddedVideo(str(record(init.agentInfo).version));
  await conn.request("authenticate", { methodId: authMethod }, 25_000);
  return {
    images: { image: prompt.image === true, audio: prompt.audio === true, embeddedContext: prompt.embeddedContext === true,
      video: prompt.embeddedContext === true && embeddedVideo,
      // The ACP runtime applies a shared limit to decoded image, audio and video bytes.
      inlineMediaLimit: embeddedVideo ? 30 * 1024 * 1024 : undefined },
    http: mcp.http === true, sse: mcp.sse === true, resume: sessions.resume != null, load: caps.loadSession === true,
    fork: sessions.fork != null, deleteSession: sessions.delete != null, setSessionInfo: sessions.update != null,
    appendInstructions: record(record(record(caps._meta).antigravity).systemPrompt).append === true,
  };
}

export function advertisedCommands(value: unknown): SlashCommand[] {
  return objectList(value).flatMap((item) => {
    const name = str(item.name)?.replace(/^\//, "");
    if (!name || !/^[\w:-]+$/.test(name) || name === "logout") return [];
    return [{ name, description: str(item.description) ?? "", argumentHint: str(record(item.input).hint), group: "runtime" }];
  });
}

export class LiveConfig {
  model: SelectConfig | undefined;
  thought: SelectConfig | undefined;
  private mode: SelectConfig | undefined;
  private modes: string[] = [];
  private currentMode: string | undefined;
  private applied: SessionOptions | undefined;

  constructor(private readonly conn: AcpConnection, private readonly sessionId: () => string) {}

  absorb(value: unknown): void {
    const { configOptions, models, modes } = record(value);
    const legacy = record(models);
    if (Array.isArray(configOptions)) {
      this.model = select(configOptions, "model", "model");
      this.thought = select(configOptions, "thought_level", "thought_level");
    }
    if (!this.model && Array.isArray(legacy.availableModels)) {
      this.model = { id: "", current: str(legacy.currentModelId), options: objectList(legacy.availableModels).flatMap((m) => typeof m.modelId === "string" ? [{ value: m.modelId, label: str(m.name) || m.modelId, description: str(m.description) }] : []) };
    }
    this.mode = select(configOptions, "mode", "mode") ?? this.mode;
    if (this.mode) {
      this.modes = this.mode.options.map((o) => o.value);
      this.currentMode = this.mode.current;
    } else if (Array.isArray(record(modes).availableModes)) {
      this.modes = objectList(record(modes).availableModes).flatMap((m) => typeof m.id === "string" ? [m.id] : []);
      this.currentMode = str(record(modes).currentModeId);
    }
    this.currentMode = str(record(value).currentModeId) ?? this.currentMode;
  }

  permissionOptions(): PermissionOption[] {
    const result = Object.values(modeInfo).filter((p) => p.id !== "auto" || this.modes.includes("auto"));
    return this.modes.includes("plan") ? result : result.map((p) => p.id === "read-only" ? { ...p, unavailable: "这个 Antigravity 运行时未提供计划模式" } : p);
  }

  async models(): Promise<ModelOption[]> {
    const choices = this.model?.options ?? [];
    const initial = this.model?.current;
    const pickable: ModelOption[] = [];
    for (const option of choices) {
      let thought: SelectConfig | undefined;
      try {
        await this.setModel(option.value);
        thought = this.thought;
      } catch (error) {
        if (!this.conn.alive) throw error;
        // The account may list a model which can no longer be selected; leave it out.
        continue;
      }
      pickable.push({ id: option.value, label: option.label, description: option.description, efforts: thought?.options.map((o) => o.value) ?? [], defaultEffort: thought?.current, isDefault: option.value === initial });
    }
    return pickable;
  }

  private async setConfig(configId: string, value: string): Promise<void> {
    this.absorb(await this.conn.request("session/set_config_option", { sessionId: this.sessionId(), configId, value }, 20_000));
  }

  private async setModel(modelId: string): Promise<void> {
    const model = this.model;
    if (model?.current === modelId) return;
    const allowed = model?.options.some((o) => o.value === modelId || modelId.startsWith(`${o.value}-`));
    if (model?.options.length && !allowed) throw badRequest(`这个 Antigravity 账号已无法使用模型「${modelId}」，请选择另一个模型。`);
    if (model?.id) await this.setConfig(model.id, modelId);
    else {
      await this.conn.request("session/set_model", { sessionId: this.sessionId(), modelId }, 20_000);
      if (model) model.current = modelId;
    }
  }

  async apply(options: SessionOptions, defaults: ModelDefaults, restored = false): Promise<void> {
    const permission = options.permission ?? "approval-required";
    if (!modeInfo[permission]) throw badRequest(`Antigravity 不支持权限「${permission}」`);
    let native = "default";
    if (permission === "read-only") {
      if (!this.modes.includes("plan")) throw badRequest("这个 Antigravity 运行时未提供只读的计划模式");
      native = "plan";
    } else if (permission === "auto" && this.modes.includes("auto")) native = "auto";
    else if (permission === "auto-accept-edits" && this.modes.includes("accept-edits")) native = "accept-edits";
    // Unchanged permissions leave a native /plan command in control, unless a read-only session must stay in plan.
    if (native !== this.currentMode && (permission === "read-only" || !this.applied || this.applied.permission !== options.permission) && (native !== "default" || this.modes.includes("default"))) {
      if (this.mode) await this.setConfig(this.mode.id, native);
      else await this.conn.request("session/set_mode", { sessionId: this.sessionId(), modeId: native }, 20_000);
      this.currentMode = native;
    }
    await this.applyModelOptions(options, defaults, restored);
    this.applied = options;
  }

  private async applyModelOptions(options: SessionOptions, defaults: ModelDefaults, restored: boolean): Promise<void> {
    const previous = this.applied;
    let model = options.model === "default" ? undefined : options.model ?? defaults.fixedModel;
    let catalog: readonly ModelOption[] | undefined;
    // A loaded ACP conversation can still carry the value set in a previous Studio turn.
    const clearedModel = previous?.model && previous.model !== "default";
    if (!model && (clearedModel || restored)) {
      catalog = await defaults.read();
      model = catalog.find((item) => item.isDefault)?.id;
      if (!model) throw badRequest("无法读取 Antigravity 账号的默认模型，请在设置中刷新模型。");
    }
    if (model) await this.setModel(model);
    const thought = this.thought;
    let effort = options.effort;
    if (!effort && thought?.options.length && (previous?.effort || restored)) {
      catalog ??= await defaults.read();
      effort = catalog.find((item) => item.id === (model ?? this.model?.current))?.defaultEffort;
    }
    if (effort && effort !== thought?.current) {
      if (!thought?.options.some((o) => o.value === effort)) throw badRequest(`当前 Antigravity 模型不支持思考档「${effort}」`);
      await this.setConfig(thought.id, effort);
    }
  }

  /** The permission applied to the native CLI for the current turn. */
  permission(): string | undefined { return this.applied?.permission; }
  leftReadOnly(): boolean { return this.permission() === "read-only" && this.currentMode !== "plan"; }

  /** Use the current native selection, including a default reported by the agent. */
  acceptsVideo(): boolean {
    const id = this.model?.current;
    if (!id) return false;
    const label = this.model?.options.find((model) => model.value === id)?.label;
    return /^gemini[-_]/i.test(id) || /^gemini\b/i.test(label ?? "");
  }
}

export type NativePermissionOption = { optionId: string; name: string; kind: string; warning?: string };

export function permissionOptions(value: unknown): NativePermissionOption[] {
  const seen = new Set<string>();
  return objectList(value).flatMap((o) => {
    if (typeof o.optionId !== "string" || !o.optionId || seen.has(o.optionId)) return [];
    seen.add(o.optionId);
    const warning = record(record(o._meta)["agy.security.warning"]);
    const kind = str(o.kind) ?? "";
    const label: Record<string, string> = { allow_once: "仅允许这次", allow_always: "对此会话始终允许", reject_once: "拒绝", reject_always: "对此会话始终拒绝" };
    return [{ optionId: o.optionId, name: str(o.name)?.slice(0, 512) || label[kind] || o.optionId, kind, warning: (str(warning.message) ?? str(warning.title))?.slice(0, 512) }];
  });
}

export function namedServer(tool: Record<string, unknown>): string | undefined {
  const input = record(tool.rawInput);
  if (typeof input.ServerName === "string") return input.ServerName;
  return /^Run mcp_([^_]+)_[A-Za-z0-9_]+\??$/i.exec(str(tool.title) ?? "")?.[1];
}

export function amoMcpSpec(config: { url: string; token: string }, header: string, sessionToken: string): McpServerSpec {
  return { type: "http", url: config.url, headers: { Authorization: `Bearer ${config.token}`, [header]: sessionToken } };
}
