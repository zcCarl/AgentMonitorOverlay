import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import type { Attachment, Id, ModelProfile, ProfileChoices, SlashCommand } from "@amo-studio/protocol";
import { MCP_SESSION_HEADER } from "../../mcp/identity.js";
import type { McpIdentities } from "../../mcp/identity.js";
import { AcpConnection, AcpError, type AcpSpawn } from "../dsh/acp.js";
import { acpServer, mcpFits, type AntigravityMcpConfig, type McpDraft, type McpSkipped, type McpSource } from "../mcp-launch.js";
import { httpMcpStdio } from "./mcp-bridge-spec.js";
import { AntigravityMcpState } from "./mcp-state.js";
import { advertisedCommands, amoMcpSpec, badRequest, explain, initialize, isUnsupported, LiveConfig, record, str, type AcpCapabilities } from "./protocol.js";
import { readClientFile } from "./prompt.js";

const AMO_INSTRUCTIONS = "你在 AMO Studio 的会话中工作。需要了解自己的任务、角色或工作区时，调用 AMO 的 amo_whoami；amo_guide 提供工具说明。";
export type AntigravitySpawn = AcpSpawn & { profileHome?: string };
export interface NativeOptions {
  spawnSpec(accountId: string, cwd: string, nativeMcp?: AntigravityMcpConfig): Promise<AntigravitySpawn>;
  authMethod?: (accountId: string) => string;
  mcp?: () => { url: string; token: string } | null;
  mcpServers?: McpSource;
  identities?: McpIdentities;
  attachmentsDir?: string;
}

export const CANCELLED = { outcome: { outcome: "cancelled" } } as const;
export const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });
export type PermissionResult = typeof CANCELLED | ReturnType<typeof selected>;

const ownAttach = (value: { id?: string | null; path: string }): boolean => !!value.id;

export class NativeAgent {
  readonly config: LiveConfig;
  sessionId = "";
  private commands?: SlashCommand[];
  private markCommandsReady?: () => void;
  private readonly firstCommands = new Promise<void>((ready) => { this.markCommandsReady = ready; });
  private readonly allowedAttachments = new Set<string>();
  private callbacks?: {
    update(update: Record<string, unknown>, sessionId: string): void;
    permission(params: Record<string, unknown>): Promise<PermissionResult>;
    fileRead(path: string): void;
    exit(): void;
  };
  private closing?: Promise<void>;

  constructor(readonly conn: AcpConnection, readonly cwd: string, private readonly attachmentsDir?: string) {
    this.config = new LiveConfig(conn, () => this.sessionId);
    conn.on("notification", (method, params) => {
      if (method !== "session/update") return;
      const { sessionId, update } = record(params);
      if (typeof sessionId !== "string") return;
      const payload = record(update);
      if (this.sessionId && sessionId !== this.sessionId) {
        this.callbacks?.update(payload, sessionId);
        return;
      }
      if (payload.sessionUpdate === "available_commands_update") {
        this.commands = advertisedCommands(payload.availableCommands);
        this.markCommandsReady?.();
      }
      if (payload.sessionUpdate === "config_option_update" || payload.sessionUpdate === "current_mode_update") this.config.absorb(payload);
      // session/load replays transcript rows before resolving. No callback is bound until setup finishes.
      this.callbacks?.update(payload, sessionId);
    });
    conn.on("exit", () => {
      this.markCommandsReady?.();
      this.callbacks?.exit();
    });
  }

  bind(callbacks: NonNullable<NativeAgent["callbacks"]>): void { this.callbacks = callbacks; }

  deactivate(): void { this.callbacks = undefined; }

  async listCommands(): Promise<SlashCommand[]> {
    if (!this.commands && this.conn.alive) {
      // agy may send the first command list just after replying to session/new or resume.
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([this.firstCommands, new Promise<void>((done) => { timer = setTimeout(done, 1500).unref(); })]);
      } finally {
        clearTimeout(timer);
      }
    }
    return this.commands ?? [];
  }

  async allowAttachments(attachments: readonly { id?: string | null; path: string }[]): Promise<void> {
    // These are stored by the Host and explicit in a user message, even when its model takes a resource_link.
    const directory = this.attachmentsDir ? await realpath(this.attachmentsDir).catch(() => null) : null;
    if (this.attachmentsDir && !directory) return;
    const files = await Promise.all(attachments.filter(ownAttach).map(async (attachment) => {
      const path = await realpath(attachment.path).catch(() => null);
      if (!path) return null;
      const within = directory ? relative(directory, path) : null;
      if (within !== null && (!within || within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within))) return null;
      return path;
    }));
    for (const path of files) if (path) this.allowedAttachments.add(path);
  }

  async onRequest(method: string, params: unknown): Promise<unknown> {
    const value = record(params);
    if (method === "session/request_permission") return value.sessionId === this.sessionId && this.callbacks ? this.callbacks.permission(value) : CANCELLED;
    if (method === "fs/read_text_file" && this.sessionId && value.sessionId === this.sessionId) {
      const result = await readClientFile(value, this.cwd, this.allowedAttachments);
      if (typeof value.path === "string") this.callbacks?.fileRead(value.path);
      return result;
    }
    throw new AcpError(`AMO Studio 未提供 ACP 操作 ${method}`, -32601);
  }

  close(): Promise<void> {
    this.deactivate();
    return this.closing ??= this.conn.close(1000);
  }
}

export interface Opened {
  agent: NativeAgent;
  capabilities: AcpCapabilities;
  mcpKey: string;
  skippedMcp: McpSkipped[];
  mcpNames: string[];
  nativeMcpState?: AntigravityMcpState;
  forked: boolean;
  ruleHome?: { geminiHome: string; appDataDir: string };
}

export class NativeSessions {
  private readonly active = new Map<string, Set<NativeAgent>>();
  private readonly generations = new Map<string, number>();
  private closed = false;

  constructor(private readonly options: NativeOptions) {}

  mcpKey(target: Id | McpDraft): string {
    return this.extraMcp(target).key;
  }

  private extraMcp(target: Id | McpDraft) {
    const launch = this.options.mcpServers?.launch(target, false);
    const extra = launch?.explicit ?? {};
    const nativeMcp = launch?.antigravity ?? {};
    const specs = Object.keys(extra).sort().filter((key) => key !== "amo").map((key) => [key, extra[key]!] as const);
    const key = createHash("sha256").update(JSON.stringify([specs, nativeMcp])).digest("hex");
    return { specs, nativeMcp, key };
  }

  private async spawn(accountId: string, cwd: string, nativeMcp?: AntigravityMcpConfig): Promise<{ agent: NativeAgent; capabilities: AcpCapabilities; ruleHome?: Opened["ruleHome"]; nativeMcpState?: AntigravityMcpState }> {
    const generation = this.generations.get(accountId);
    if (this.closed) throw badRequest("AMO Studio 正在关闭");
    const spec = await this.options.spawnSpec(accountId, cwd, nativeMcp);
    if (this.closed || this.generations.get(accountId) !== generation) {
      spec.release?.();
      throw badRequest("Antigravity 账号已经关闭");
    }
    let agent: NativeAgent;
    const conn = new AcpConnection({ ...spec, label: "Antigravity" }, (method, params) => agent.onRequest(method, params));
    agent = new NativeAgent(conn, cwd, this.options.attachmentsDir);
    const active = this.active.get(accountId) ?? new Set<NativeAgent>();
    this.active.set(accountId, active);
    active.add(agent);
    conn.once("exit", () => {
      active.delete(agent);
      if (this.active.get(accountId) === active && active.size === 0) this.active.delete(accountId);
    });
    try {
      const capabilities = await initialize(conn, this.options.authMethod?.(accountId) ?? "oauth-personal");
      const appDir = spec.args.indexOf("--app-data-dir");
      const appDataDir = appDir === -1 ? "antigravity-cli" : spec.args[appDir + 1];
      const geminiHome = spec.profileHome ?? spec.env?.GEMINI_HOME;
      const logArg = spec.args.indexOf("--log-file");
      const logFile = logArg === -1 ? undefined : spec.args[logArg + 1];
      const names = Object.keys(nativeMcp ?? {});
      return { agent, capabilities, ...(geminiHome && appDataDir ? { ruleHome: { geminiHome, appDataDir } } : {}),
        ...(logFile && names.length ? { nativeMcpState: new AntigravityMcpState(logFile, names) } : {}) };
    } catch (error) {
      await agent.close();
      throw explain(error);
    }
  }

  async open(input: {
    accountId: string; cwd: string; target: Id | McpDraft; sessionToken?: string; resume?: string; fork?: string; preserveErrors?: boolean;
    attachments?: readonly (Pick<Attachment, "id" | "path"> | { id: null; path: string })[];
  }): Promise<Opened> {
    const { specs, nativeMcp, key: mcpKey } = this.extraMcp(input.target);
    const { agent, capabilities, ruleHome, nativeMcpState } = await this.spawn(input.accountId, input.cwd, nativeMcp);
    try {
      const amo = this.options.mcp?.();
      if (amo && input.sessionToken) specs.unshift(["amo", amoMcpSpec(amo, MCP_SESSION_HEADER, input.sessionToken)]);
      const skippedMcp: McpSkipped[] = [];
      const mcpNames = Object.keys(nativeMcp);
      const mcpServers = specs.flatMap(([name, spec]) => {
        const transport = mcpFits(spec, capabilities) ? spec : httpMcpStdio(spec);
        if (!mcpFits(transport, capabilities)) { skippedMcp.push({ name, type: spec.type }); return []; }
        mcpNames.push(name);
        return [acpServer(name, transport)];
      });
      const common = { cwd: input.cwd, mcpServers,
        ...(capabilities.appendInstructions && amo ? { _meta: { antigravity: { systemPrompt: { append: AMO_INSTRUCTIONS } } } } : {}) };
      const call = (method: string, params: unknown) => agent.conn.request(method, params, 30_000);
      let result: unknown;
      let forked = false;
      await agent.allowAttachments(input.attachments ?? []);
      if (input.resume) {
        const resume = { ...common, sessionId: input.resume };
        agent.sessionId = input.resume;
        if (capabilities.resume) {
          try { result = await call("session/resume", resume); } catch (error) { if (!isUnsupported(error)) throw error; }
        }
        if (result === undefined && capabilities.load) result = await call("session/load", resume);
        if (result === undefined) throw badRequest("这个 Antigravity 运行时无法恢复已有会话，请更新运行时后重试。");
      } else {
        if (input.fork && capabilities.fork) {
          try {
            result = await call("session/fork", { ...common, sessionId: input.fork });
            forked = true;
          } catch (error) { if (!isUnsupported(error)) throw error; }
        }
        if (!forked) result = await call("session/new", common);
      }
      agent.config.absorb(result);
      const id = str(record(result).sessionId) ?? input.resume;
      if (!id) throw new AcpError("Antigravity 未返回会话编号", -32000);
      agent.sessionId = id;
      await nativeMcpState?.waitUntilSettled(() => agent.conn.alive);
      return { agent, capabilities, mcpKey, skippedMcp, mcpNames, forked, ...(ruleHome ? { ruleHome } : {}), ...(nativeMcpState ? { nativeMcpState } : {}) };
    } catch (error) {
      await agent.close();
      throw input.preserveErrors ? error : explain(error);
    }
  }

  async choices(profile: ModelProfile, accountId: string): Promise<ProfileChoices> {
    const cwd = await mkdtemp(join(tmpdir(), "amo-antigravity-models-"));
    let agent: NativeAgent | undefined;
    try {
      const opened = await this.spawn(accountId, cwd);
      agent = opened.agent;
      const created = await agent.conn.request("session/new", { cwd, mcpServers: [] }, 25_000);
      agent.sessionId = str(record(created).sessionId) ?? "";
      if (!agent.sessionId) throw new AcpError("Antigravity 未返回模型查询的会话编号", -32000);
      agent.config.absorb(created);
      const models = await agent.config.models();
      const permissions = agent.config.permissionOptions();
      if (opened.capabilities.deleteSession) await agent.conn.request("session/delete", { sessionId: agent.sessionId }, 3000).catch(() => undefined);
      return { profileId: profile.id, models, permissions, defaultPermission: "approval-required", source: "cli" };
    } finally {
      await agent?.close();
      await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async closeAccount(accountId: string): Promise<void> {
    this.generations.set(accountId, (this.generations.get(accountId) ?? 0) + 1);
    await Promise.all([...(this.active.get(accountId) ?? [])].map((agent) => agent.close()));
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.active.keys()].map((id) => this.closeAccount(id)));
  }
}
