import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DshCheck, Id, McpServerSpec, ModelOption, ModelProfile } from "@amo-studio/protocol";
import type { RuntimeCore } from "../runtime.js";
import { shellHelpEnv, withoutHostEnv } from "../agent-env.js";
import { acpServer, mcpFits, type McpSkipped, type McpTransports } from "../mcp-launch.js";
import { AcpConnection, AcpError } from "./acp.js";
import type { DshRuntimeOptions } from "./options.js";
import {
  ACP_VERSION, DSH_ACP_ARGS, DSH_ACCOUNT_DEFAULT_MODEL, DSH_ACCOUNT_OPTIONS_KEY, DSH_ACCOUNT_PROVIDER, DSH_BASE_URL_ENV,
  DSH_CHECK_KEY, DSH_EFFORT_OPTION, DSH_HOME_ENV, DSH_IMAGE_MODELS, DSH_IMAGE_MODEL_LABEL, DSH_KEY_ENV, DSH_KEY_PLUGIN,
  DSH_MODEL_OPTION, DSH_OPTIONS_KEY, DSH_PERMISSION_ENV, accountPatchYaml, dshAccountFile, dshAccountSignedIn, readDshAuth,
  resolveDsh, retryPatchYaml, retryPolicyYaml, type DshPermissionMode,
} from "./install.js";

/** Starting a DeepSeek session that has no way to sign in (设置 → 模型 → DeepSeek). */
const ACCOUNT_SIGN_IN = "DSH 桌面版还没有登录 DeepSeek 账号：打开 DeepSeek Harness 桌面版登录，或者在 设置 → 模型 → DeepSeek 里改用 API Key";
const NO_KEY = "还没有 DeepSeek 的 API Key：在 设置 → 模型 → DeepSeek 里填上，或者改用 DSH 桌面版登录的账号";

export interface ConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: Array<{ value?: string; name?: string; description?: string; group?: string; options?: Array<{ value: string; name?: string; description?: string }> }>;
}

/** `logs/`: a log over LOG_MAX_BYTES is moved to `<label>.old.log` (the one before goes) when its process starts. */
const LOG_MAX_BYTES = 2 * 1024 * 1024;
const LOG_KEEP_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;

export function rotateLog(file: string, max = LOG_MAX_BYTES): void {
  try {
    if (statSync(file).size > max) renameSync(file, file.replace(/\.log$/, ".old.log"));
  } catch {
    // No log yet, or held by a process still writing it: it goes on growing until the next start.
  }
}

/**
 * DSH's stderr logs (`logs/`, one file per process label; 2026-11-04, 架构整理第 6 步): a file not written for
 * LOG_KEEP_DAYS goes, and an empty one (most `new-*.log`) after a day. A deleted session's log is not written again, so
 * it goes the same way. DSH's own records in `home/` are DSH's and never touched.
 */
export function pruneDshLogs(dir: string, now = Date.now()): number {
  if (!existsSync(dir)) return 0;
  let removed = 0;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".log")) continue;
    const file = join(dir, name);
    try {
      const st = statSync(file);
      const age = now - st.mtimeMs;
      if (age > LOG_KEEP_DAYS * DAY_MS || (st.size === 0 && age > DAY_MS)) {
        rmSync(file, { force: true });
        removed++;
      }
    } catch {
      // In use or gone: next start.
    }
  }
  return removed;
}

/**
 * A DSH model value is a JSON route (`["deepseek-official","deepseek-v4-pro"]`); Studio's model id is the route
 * joined with "/" (`deepseek-official/deepseek-v4-pro`), which session options accept.
 */
export function dshModelId(value: string): string {
  try {
    const route = JSON.parse(value) as unknown;
    if (Array.isArray(route) && route.every((p) => typeof p === "string")) return route.join("/");
  } catch {
    // a plain value
  }
  return value;
}

/** The DSH value of a Studio model id: the offered value it stands for, else the route rebuilt from it. */
export function dshModelValue(id: string, config: readonly ConfigOption[] | null): string {
  const model = config?.find((c) => c.id === DSH_MODEL_OPTION);
  const offered = (model?.options ?? []).flatMap((o) => (o.options ? o.options.map((x) => x.value) : o.value ? [o.value] : []));
  // The route is the provider, then the model name, which may itself hold a "/" (a relay's `deepseek/deepseek-v4-pro`).
  const cut = id.indexOf("/");
  return offered.find((v) => dshModelId(v) === id) ?? (cut > 0 ? JSON.stringify([id.slice(0, cut), id.slice(cut + 1)]) : id);
}

/** The DSH patch that starts its ACP agent on `provider`/`model` (names JSON-quoted, which YAML reads as strings). */
export function modelPatchYaml(provider: string, model: string): string {
  return [
    "# Written by AMO Studio: the session's model as the ACP agent's default, so DSH says whether it takes images.",
    `- id: ${DSH_KEY_PLUGIN}`,
    "  config:",
    ...retryPolicyYaml(),
    "- id: acp",
    "  config:",
    `    provider: ${JSON.stringify(provider)}`,
    `    model: ${JSON.stringify(model)}`,
    "",
  ].join("\n");
}

/**
 * The DSH patch that makes a channel's model names DSH's catalog on its DeepSeek route (`llm-deepseek` has no config
 * of its own to lose) and `first` the ACP agent's default. Names are JSON-quoted, which YAML reads as strings. The
 * names in `images` (the channel's 能看图; by default the ones DSH's own catalog says take them) say so: in DSH an entry
 * without `inputModalities` is text only.
 */
export function catalogPatchYaml(label: string, models: readonly string[], first: string, images: ReadonlySet<string> = DSH_IMAGE_MODELS): string {
  return [
    `# Written by AMO Studio for the channel ${JSON.stringify(label)}: the site's own model names. Rewritten on every start.`,
    `- id: ${DSH_KEY_PLUGIN}`,
    "  config:",
    "    models:",
    ...models.flatMap((m) => [`      - id: ${JSON.stringify(m)}`, ...(images.has(m) ? ['        inputModalities: ["text", "image"]'] : [])]),
    ...retryPolicyYaml(),
    "- id: acp",
    "  config:",
    "    provider: deepseek-official",
    `    model: ${JSON.stringify(first)}`,
    "",
  ].join("\n");
}

/**
 * Why a picture was refused and what the person can do about it, where they do it. `models`: what the session's
 * picker offers; `switched`: the session changed models during the turn going on (its process starts again after it).
 * `takes`: whether a model id takes pictures (a channel's 能看图, else DSH's own catalog).
 * 2026-11-11: the old「换成能看图的型号，例如 DeepSeek-V4.1-Flash」named a model the person's channel did not list, and
 * not where to change it.
 */
export function noImagesMessage(profile: ModelProfile, models: readonly ModelOption[], model: string | undefined, switched: boolean, takes: (id: string) => boolean = (id) => DSH_IMAGE_MODELS.has(id.slice(id.indexOf("/") + 1))): string {
  const shown = (m: ModelOption) => (m.label === "deepseek-flash" ? `deepseek-flash（${DSH_IMAGE_MODEL_LABEL}）` : m.label);
  const current = model ? models.find((m) => m.id === model) : models.find((m) => m.isDefault);
  const name = current ? shown(current) : (model?.slice(model.indexOf("/") + 1) ?? "这个型号");
  const picker = "点输入框下面的型号（Alt M）";
  if (switched) return `型号刚换过：这一轮做完才用上「${name}」，现在这个不收图片；等这一轮做完再发图片`;
  // One DSH's catalog says it takes images, yet this DSH said no: nothing to pick, the DSH itself is the place to look.
  if (current && takes(current.id)) return `DSH 说「${name}」不收图片，图片没有发出去；到 设置 → 模型 → DeepSeek 点「检查」，看 DSH 是不是要更新`;
  const other = models.find((m) => takes(m.id));
  if (other) return `「${name}」不收图片；${picker}换成「${shown(other)}」再发（上下文不变）`;
  if (profile.custom)
    return `「${profile.label}」的型号都没标「能看图」：到 设置 → 模型 →「${profile.label}」→ 编辑，在「能看图」那一行点亮能看图的型号（DeepSeek 能看图的是 ${DSH_IMAGE_MODEL_LABEL}，官方叫 deepseek-flash；列表里没有就加一行，可以点「从网址读取」看这个网址叫它什么），保存后${picker}换过去再发`;
  return `「${name}」不收图片（DSH 说这个型号不支持图片输入）；${picker}换成 ${DSH_IMAGE_MODEL_LABEL} 再发`;
}

/** A channel's own model names as Studio's models (`deepseek-official/<name>`), with the efforts DSH offers. */
export function channelModels(models: readonly string[], profileModel: string | null | undefined, config: readonly ConfigOption[] | null): ModelOption[] {
  const effort = config?.find((c) => c.id === DSH_EFFORT_OPTION);
  const efforts = (effort?.options ?? []).map((o) => o.value).filter((v): v is string => !!v);
  const ids = models.map((m) => `deepseek-official/${m}`);
  const def = profileModel && ids.includes(profileModel) ? profileModel : ids[0];
  return ids.map((id, i) => ({ id, label: models[i]!, efforts, ...(effort?.currentValue ? { defaultEffort: effort.currentValue } : {}), ...(id === def ? { isDefault: true } : {}) }));
}

/** DSH's model option as Studio's models; each gets the efforts DSH offers (it lists them for the current model). */
export function dshModels(config: readonly ConfigOption[]): ModelOption[] {
  const model = config.find((c) => c.id === DSH_MODEL_OPTION);
  const effort = config.find((c) => c.id === DSH_EFFORT_OPTION);
  const efforts = (effort?.options ?? []).map((o) => o.value).filter((v): v is string => !!v);
  const flat = (model?.options ?? []).flatMap((o) => (o.options ? o.options : o.value ? [{ value: o.value, name: o.name, description: o.description }] : []));
  return flat.map((o) => ({
    id: dshModelId(o.value),
    label: o.name ?? o.value,
    ...(o.description ? { description: o.description } : {}),
    efforts,
    ...(effort?.currentValue ? { defaultEffort: effort.currentValue } : {}),
    ...(o.value === model?.currentValue ? { isDefault: true } : {}),
  }));
}

/** Owns the ACP process launch, its sign-in and the model configuration reported by DSH. */
export class DshLaunch {
  constructor(
    private readonly core: RuntimeCore,
    private readonly options: DshRuntimeOptions,
    private readonly onRequest: (method: string, params: unknown) => Promise<unknown>,
  ) {}

  /**
   * 设置 → 模型 →「检查」: starts DSH, initializes, opens a session in a scratch folder and closes it. No model call.
   * The result (and the models DSH offers) is kept.
   */
  async check(): Promise<DshCheck> {
    const resolved = this.options.agent ? null : resolveDsh(this.core.store);
    const launch = resolved && !("error" in resolved) ? resolved : null;
    const at = this.core.now().toISOString();
    const result = (ok: boolean, message: string): DshCheck => {
      const c: DshCheck = { ok, at, message, version: launch?.version ?? null, commit: launch?.commit ?? null, ...(launch ? { kind: launch.kind } : {}) };
      this.core.store.setKv(DSH_CHECK_KEY, JSON.stringify(c));
      return c;
    };
    if (resolved && "error" in resolved) return result(false, resolved.error);
    try {
      const { protocolVersion, models } = await this.probe(null);
      const how = this.usesAccount(null) ? " · 用桌面版登录的 DeepSeek 账号" : "";
      return result(true, `可用 · ACP ${protocolVersion} · ${models} 个型号${how}`);
    } catch (err) {
      return result(false, `不能用：${this.explain(err).message}`);
    }
  }

  /** Starts DSH for `profile` (null: the built-in one) and opens a session, no model call; keeps the models it offers. */
  async probe(profile: ModelProfile | null): Promise<{ protocolVersion: number; models: number }> {
    const probe = join(this.options.dir, "probe");
    mkdirSync(probe, { recursive: true });
    let conn: AcpConnection | null = null;
    try {
      conn = this.spawn(probe, profile, "workspace-write", "check");
      const init = await this.initialize(conn);
      const created = await conn.request<{ sessionId: string; configOptions?: ConfigOption[] }>("session/new", { cwd: probe, mcpServers: [] }, 60_000);
      this.remember(created.configOptions, profile);
      await conn.request("session/close", { sessionId: created.sessionId }, 30_000).catch(() => undefined);
      return { protocolVersion: init.protocolVersion, models: created.configOptions ? this.modelsOf(profile, created.configOptions).length : 0 };
    } finally {
      await conn?.close(5_000);
    }
  }

  spawn(cwd: string, profile: ModelProfile | null, permission: DshPermissionMode, label: string, model?: string): AcpConnection {
    const env: NodeJS.ProcessEnv = { ...shellHelpEnv(this.core.store), ...withoutHostEnv(this.options.env ?? process.env), [DSH_HOME_ENV]: join(this.options.dir, "home"), [DSH_PERMISSION_ENV]: permission };
    // A model of the other sign-in (picked before 设置 changed it) is not asked for: the agent starts on its default.
    const usable = model && this.routeAllowed(profile, model) ? model : undefined;
    let patch: string | null;
    if (this.usesAccount(profile)) {
      // The DSH desktop app's DeepSeek account (2026-11-03): its credentials file, no key.
      const file = dshAccountFile(this.options.env ?? process.env);
      if (!dshAccountSignedIn(file)) throw Object.assign(new Error(ACCOUNT_SIGN_IN), { code: "bad_request" });
      patch = this.accountPatch(file, usable);
    } else {
      const credentialId = this.credentialOf(profile);
      const key = credentialId ? this.options.credentials.read(credentialId) : null;
      if (key) env[DSH_KEY_ENV] = key;
      else if (profile?.credentialId) throw Object.assign(new Error(profile.custom ? `这个渠道还没有 Key（设置 → 模型 →「${profile.label}」→ 编辑）` : NO_KEY), { code: "bad_request" });
      // A third-party channel: its address. (DSH reads it from the launch environment, which outranks a project's .env.)
      const baseUrl = profile?.provider ? this.options.providers?.[profile.provider]?.baseUrl : undefined;
      if (baseUrl) env[DSH_BASE_URL_ENV] = baseUrl;
      patch = (profile ? (this.catalogPatch(profile, usable) ?? (usable ? this.modelPatch(usable) : null)) : null) ?? this.retryPatch();
    }
    let command: string;
    let args: string[];
    if (this.options.agent) {
      command = this.options.agent.command;
      args = [...this.options.agent.args];
    } else {
      const launch = resolveDsh(this.core.store, env);
      if ("error" in launch) throw Object.assign(new Error(launch.error), { code: "bad_request" });
      command = launch.command;
      args = [...launch.args, ...DSH_ACP_ARGS];
      Object.assign(env, launch.env);
    }
    if (patch) args.push("--patch", patch);
    const logFile = join(this.options.dir, "logs", `${label}.log`);
    rotateLog(logFile);
    return new AcpConnection({ command, args, cwd, env, logFile }, (method, params) => this.onRequest(method, params));
  }

  /**
   * ACP's handshake; `image`: whether the agent takes inline images (for the model it starts on); `mcp`: the MCP
   * connections it takes besides stdio (2026-11-09: DSH says http only, and refuses a whole session/new with an SSE one).
   */
  async initialize(conn: AcpConnection): Promise<{ protocolVersion: number; image: boolean; mcp: McpTransports }> {
    const init = await conn.request<{ protocolVersion: number; agentCapabilities?: { promptCapabilities?: { image?: boolean }; mcpCapabilities?: { http?: boolean; sse?: boolean } } }>("initialize", { protocolVersion: ACP_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, 120_000);
    if (init.protocolVersion !== ACP_VERSION) throw new Error(`DSH 说的是 ACP ${init.protocolVersion}，Studio 只会 ACP ${ACP_VERSION}`);
    const mcp = init.agentCapabilities?.mcpCapabilities;
    return { protocolVersion: init.protocolVersion, image: init.agentCapabilities?.promptCapabilities?.image === true, mcp: { http: mcp?.http === true, sse: mcp?.sse === true } };
  }

  /** Keeps what DSH offers, for the pickers; not from a channel with its own catalog (that is not DSH's own list). */
  remember(config: ConfigOption[] | undefined, profile: ModelProfile | null): void {
    if (config?.length && !(profile && this.ownModels(profile))) this.core.store.setKv(this.optionsKey(profile), JSON.stringify(config));
  }

  /** Where the options DSH offers are kept: on the desktop app's account they are other models than with a key. */
  private optionsKey(profile: ModelProfile | null): string {
    return this.usesAccount(profile) ? DSH_ACCOUNT_OPTIONS_KEY : DSH_OPTIONS_KEY;
  }

  /** DSH's models on the profile's sign-in: the account's route on the account, the others with a key. */
  modelsOf(profile: ModelProfile | null, config: readonly ConfigOption[]): ModelOption[] {
    return dshModels(config).filter((m) => this.routeAllowed(profile, m.id));
  }

  /** The site's own model names of a channel profile, or null (DSH's built-in catalog). */
  ownModels(profile: ModelProfile): string[] | null {
    const models = profile.provider ? this.options.providers?.[profile.provider]?.models : undefined;
    return models?.length ? models : null;
  }

  /** Which of a channel's own names take pictures: its 能看图 (2026-11-11), else DSH_IMAGE_MODELS among them. */
  ownImages(profile: ModelProfile): ReadonlySet<string> {
    const def = profile.provider ? this.options.providers?.[profile.provider] : undefined;
    const models = def?.models ?? [];
    return new Set(def?.imageModels ? def.imageModels.filter((m) => models.includes(m)) : models.filter((m) => DSH_IMAGE_MODELS.has(m)));
  }

  /**
   * A channel's catalog as a DSH patch file (written fresh for each process), or null when it has none. The ACP agent
   * starts on the session's `model` when the channel lists it, else on the channel's default: DSH tells at initialize
   * whether that one takes images (2026-11-11: it always started on the default, so a session switched to a model that
   * takes images was still refused them). One file per starting model: two sessions may start at once.
   */
  private catalogPatch(profile: ModelProfile, model?: string): string | null {
    const models = this.ownModels(profile);
    if (!models) return null;
    const asked = model?.replace(/^deepseek-official\//, "");
    const own = profile.model?.replace(/^deepseek-official\//, "");
    const first = asked && models.includes(asked) ? asked : own && models.includes(own) ? own : models[0]!;
    const dir = join(this.options.dir, "patches");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${profile.provider}-${first.replace(/[^A-Za-z0-9._-]+/g, "_")}.yml`);
    writeFileSync(file, catalogPatchYaml(profile.label, models, first, this.ownImages(profile)));
    return file;
  }

  /** The key of `profile` (null: 「检查」, which checks the first DSH profile, the built-in one). */
  private credentialOf(profile: ModelProfile | null): string | undefined {
    return profile?.credentialId ?? this.options.profiles.find((p) => p.runtime === "dsh" && p.credentialId)?.credentialId;
  }

  /**
   * Whether `profile` signs in with the DSH desktop app's account (设置 → 模型 → DeepSeek, 2026-11-03): only the
   * built-in DeepSeek (null: 「检查」, which checks it); a third-party channel always uses its own key.
   */
  usesAccount(profile: ModelProfile | null): boolean {
    if (profile?.custom) return false;
    const credentialId = this.credentialOf(profile);
    let keySaved = false;
    try {
      keySaved = !!(credentialId && this.options.credentials.read(credentialId));
    } catch {
      keySaved = false;
    }
    return readDshAuth(this.core.store, keySaved) === "account";
  }

  /** Whether a model id belongs to the profile's sign-in: the account's route on the account, any other with a key. */
  routeAllowed(profile: ModelProfile | null, id: string): boolean {
    return id.startsWith(`${DSH_ACCOUNT_PROVIDER}/`) === this.usesAccount(profile);
  }

  /** The desktop app's credentials and the ACP agent on the account's `model` (its default when none), as a DSH patch file. */
  private accountPatch(file: string, model: string | undefined): string {
    const name = model ? model.slice(DSH_ACCOUNT_PROVIDER.length + 1) : DSH_ACCOUNT_DEFAULT_MODEL;
    const dir = join(this.options.dir, "patches");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `account-${name.replace(/[^A-Za-z0-9._-]+/g, "_")}.yml`);
    writeFileSync(path, accountPatchYaml(file, name));
    return path;
  }

  /** The session's model as the ACP agent's default (DSH then says whether it takes images), as a DSH patch file. */
  private modelPatch(model: string): string | null {
    const cut = model.indexOf("/");
    if (cut <= 0) return null;
    const dir = join(this.options.dir, "patches");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `model-${model.replace(/[^A-Za-z0-9._-]+/g, "_")}.yml`);
    writeFileSync(file, modelPatchYaml(model.slice(0, cut), model.slice(cut + 1)));
    return file;
  }

  /** Only the retry policy (every patch above carries it too), as a DSH patch file. */
  private retryPatch(): string {
    const dir = join(this.options.dir, "patches");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "retry.yml");
    writeFileSync(file, retryPatchYaml());
    return file;
  }

  cachedOptions(profile: ModelProfile | null): ConfigOption[] | null {
    try {
      const v = JSON.parse(this.core.store.getKv(this.optionsKey(profile))?.value ?? "null") as unknown;
      return Array.isArray(v) ? (v as ConfigOption[]) : null;
    } catch {
      return null;
    }
  }

  /** What the channel says takes pictures, to tell when a process started before it changed. */
  imageKey(profile: ModelProfile | null): string {
    return profile && this.ownModels(profile) ? [...this.ownImages(profile)].join("\n") : "";
  }

  /** The models the session's picker offers on `profile` (as `choices` lists them), from what is known now. */
  pickable(profile: ModelProfile): ModelOption[] {
    const config = this.cachedOptions(profile);
    const own = this.ownModels(profile);
    return own ? channelModels(own, profile.model, config) : config ? this.modelsOf(profile, config) : [];
  }

  /** A readable error: DSH's own message, or what went wrong talking to it. */
  explain(err: unknown): Error {
    if (err instanceof Error && (err as { code?: unknown }).code === "bad_request") return err;
    // DSH's details go with its message (2026-11-09, ybf's report: only「Internal error」showed, and what failed —
    // `mcp-client(figma): …` in data.details — was nowhere, not in the logs either).
    const details = err instanceof AcpError ? acpDetails(err).slice(0, 300) : "";
    const message = (err instanceof Error ? err.message : String(err)) + (details && !(err as Error).message?.includes(details) ? `（${details}）` : "");
    return Object.assign(new Error(message.startsWith("DSH") ? message : `DSH：${message}`), { code: "runtime_error" });
  }

  profile(id: Id): ModelProfile {
    const p = this.options.profiles.find((x) => x.id === id);
    if (!p || p.runtime !== "dsh") throw new Error(`profile ${id} is not a DSH profile`);
    return p;
  }
}

/** The servers DSH can take in ACP's shape, and the ones it cannot (it refuses the whole session for one, 2026-11-09). */
export function fitMcp(specs: ReadonlyArray<[string, McpServerSpec]>, transports: McpTransports): { list: Array<Record<string, unknown>>; skipped: McpSkipped[] } {
  const list: Array<Record<string, unknown>> = [];
  const skipped: McpSkipped[] = [];
  for (const [name, spec] of specs) {
    if (mcpFits(spec, transports)) list.push(acpServer(name, spec));
    else skipped.push({ name, type: spec.type });
  }
  return { list, skipped };
}

/**
 * The MCP server DSH names when it could not connect to one: it fails the whole session/new (or resume) with
 * `{code: -32603, message: "Internal error", data: {details: "mcp-client(figma): initial connection or tool synchronization
 * failed"}}` (DSH 0.2.1-rc.5, 2026-11-09, ybf's report). Only a name the session was given counts.
 */
export function failingMcpOf(err: unknown, names: readonly string[]): { name: string; why: string } | null {
  if (!(err instanceof AcpError)) return null;
  const details = acpDetails(err);
  const hit = /mcp-client\(([^)]+)\):?\s*(.*)/.exec(details);
  if (!hit || !names.includes(hit[1]!)) return null;
  return { name: hit[1]!, why: hit[2]!.trim().slice(0, 200) };
}

/** `data.details` of a DSH error, the part that says what failed ("" when there is none). */
function acpDetails(err: AcpError): string {
  const data = err.data as { details?: unknown } | undefined;
  return data && typeof data.details === "string" ? data.details : "";
}
