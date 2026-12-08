import { DUTY_MIN_EVERY, WORKBENCH_BOT_CONTEXT_MAX, WORKBENCH_BOT_NAME_MAX, type DutyItem, type DutySchedule, type DutyState, type Id, type Task, type WorkbenchBot, type WorkbenchBotDraft, type WorkbenchBotSchedule, type WorkbenchBotScheduleInput, type WorkbenchBotSession } from "@amo-studio/protocol";
import { Feature } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import { writeWorkbenchBotRole } from "../../core/workbench-bot-role.js";
import { newId } from "../../store/store.js";

const BOTS_KEY = "workbench.bots";

interface StoredBot extends WorkbenchBotDraft {
  id: Id;
  taskId: Id | null;
  sessionId: Id | null;
  pendingTitle?: string;
  dutyId: Id | null;
  createdAt: string;
  updatedAt: string;
}

export class WorkbenchBotsFeature extends Feature<"duty" | "sessions" | "tasks"> {
  private readonly active = new Map<Id, Promise<void>>();

  list(): WorkbenchBot[] {
    const duty = this.f.duty.state();
    return this.rows().map((bot) => this.present(bot, duty));
  }

  async create(value: unknown): Promise<WorkbenchBot> {
    const draft = await this.checkDraft(value);
    const at = new Date().toISOString();
    const bot: StoredBot = { ...draft, id: newId("bot"), taskId: null, sessionId: null, dutyId: null, createdAt: at, updatedAt: at };
    this.save(bot);
    this.changed();
    return this.present(bot);
  }

  update(id: Id, value: unknown): Promise<WorkbenchBot> {
    return this.withBot(id, async () => {
      const before = this.requireBot(id);
      const draft = await this.checkDraft(value, before);
      const moved = draft.workspaceId !== before.workspaceId;
      const reconfigured = bindingChanged(before, draft);
      const bot: StoredBot = { ...before, ...draft, updatedAt: new Date().toISOString() };
      if (reconfigured) {
        bot.sessionId = null;
        delete bot.pendingTitle;
      }
      if (moved) bot.taskId = null;
      this.store.transaction(() => {
        // Approving a schedule for one project, model or permission must not enable runs for a different configuration.
        if (reconfigured && this.item(before)?.enabled && before.dutyId) this.f.duty.update(before.dutyId, { enabled: false });
        this.save(bot);
        if (bot.taskId && this.store.getTask(bot.taskId)) writeWorkbenchBotRole(this.store, bot.taskId, bot);
      });
      if (bot.name !== before.name && bot.sessionId) {
        const session = this.store.getSession(bot.sessionId);
        if (session?.title === before.name && !session.archivedAt) await this.f.sessions.renameSession(session.id, bot.name).catch(() => undefined);
      }
      this.changed();
      return this.present(bot);
    });
  }

  remove(id: Id): Promise<{ ok: true }> {
    return this.withBot(id, async () => {
      const bot = this.requireBot(id);
      this.store.transaction(() => {
        if (bot.dutyId && this.item(bot)) this.f.duty.remove(bot.dutyId);
        if (bot.taskId) writeWorkbenchBotRole(this.store, bot.taskId, null);
        this.store.setKv(BOTS_KEY, JSON.stringify(this.rows().filter((item) => item.id !== id)));
      });
      this.changed();
      return { ok: true };
    });
  }

  open(id: Id): Promise<WorkbenchBotSession> {
    return this.withBot(id, async () => {
      let bot = this.requireBot(id);
      const linked = bot.sessionId ? this.store.getSession(bot.sessionId) : undefined;
      const existingTask = bot.taskId ? this.store.getTask(bot.taskId) : undefined;
      if (!existingTask || !linked || linked.taskId !== existingTask.id) this.requireAvailableProfile(bot.profileId);
      const bound = await this.ensureTask(bot);
      bot = bound.bot;
      const task = bound.task;
      let session = bot.sessionId ? this.store.getSession(bot.sessionId) : undefined;
      if (session?.taskId !== task.id) session = undefined;
      if (!session) {
        // A provider can create a session and fail on a later step. Persist the intended title first so retry can adopt
        // that exact session rather than creating another tab or adopting one the person started in parallel.
        if (!bot.pendingTitle) {
          bot = { ...bot, pendingTitle: "正在建立智能体会话 · " + newId("draft") };
          this.save(bot);
        }
        const title = bot.pendingTitle;
        session = this.store.listSessions({ taskId: task.id }).find((candidate) => candidate.title === title && candidate.profileId === bot.profileId)
          ?? await this.f.tasks.addSession(task.id, { title, profileId: bot.profileId, options: bot.options });
        bot = { ...bot, sessionId: session.id };
        this.save(bot);
      }
      if (session.archivedAt) await this.f.sessions.unarchive(session.id);
      if (bot.pendingTitle) {
        if (session.title === bot.pendingTitle) await this.f.sessions.renameSession(session.id, bot.name);
        delete bot.pendingTitle;
        this.save(bot);
      }
      this.changed();
      return { taskId: task.id, sessionId: session.id };
    });
  }

  schedule(id: Id, value: unknown): Promise<WorkbenchBot> {
    return this.withBot(id, async () => {
      let bot = this.requireBot(id);
      const input = scheduleInput(value);
      const existing = this.item(bot);
      const channel = this.profiles.find((profile) => profile.id === bot.profileId);
      const workspace = bot.workspaceId ? this.store.getWorkspace(bot.workspaceId) : this.commonWorkspace();
      if (!input.enabled && (!channel || channel.unavailable || !workspace || workspace.archivedAt) && existing && existing.action.kind === "session" && existing.action.prompt === input.prompt) {
        this.f.duty.update(existing.id, { enabled: false, schedule: input.cadence });
        this.changed();
        return this.present(bot);
      }
      this.requireAvailableProfile(bot.profileId);
      const bound = await this.ensureTask(bot);
      bot = bound.bot;
      const details = {
        title: "智能体 · " + bot.name,
        enabled: input.enabled,
        schedule: input.cadence,
        action: { kind: "session", profileId: bot.profileId, taskId: bound.task.id, prompt: input.prompt, options: bot.options } as const,
      };
      this.store.transaction(() => {
        if (existing) this.f.duty.update(existing.id, details);
        else {
          const before = new Set(this.f.duty.items().map((item) => item.id));
          const added = this.f.duty.create(details).items.find((item) => !before.has(item.id));
          if (!added) throw new HostError("internal", "未能创建此智能体的定时任务。");
          bot = { ...bot, dutyId: added.id };
        }
        this.save(bot);
      });
      this.changed();
      return this.present(bot);
    });
  }

  removeSchedule(id: Id): Promise<WorkbenchBot> {
    return this.withBot(id, async () => {
      const bot = this.requireBot(id);
      if (!bot.dutyId) return this.present(bot);
      const next = { ...bot, dutyId: null };
      this.store.transaction(() => {
        if (bot.dutyId && this.item(bot)) this.f.duty.remove(bot.dutyId);
        this.save(next);
      });
      this.changed();
      return this.present(next);
    });
  }

  runScheduled(id: Id): Promise<WorkbenchBot> {
    return this.withBot(id, async () => {
      const bot = this.requireBot(id);
      const item = this.item(bot);
      if (!item || item.action.kind !== "session") throw new HostError("not_found", "请先保存这个智能体的定时提示词。");
      if (item.action.taskId !== bot.taskId || item.action.profileId !== bot.profileId || bindingOptionsDiffer(item.action.options ?? {}, bot.options)) {
        throw new HostError("conflict", "智能体配置已改变，请重新保存定时任务后再运行。");
      }
      const task = bot.taskId ? this.store.getTask(bot.taskId) : undefined;
      if (!task || task.remote || task.archivedAt) throw new HostError("read_only", "请先打开智能体会话来恢复任务。");
      this.requireAvailableProfile(bot.profileId);
      this.f.duty.runNow(item.id);
      this.changed();
      return this.present(bot);
    });
  }

  private async ensureTask(current: StoredBot): Promise<{ task: Task; bot: StoredBot }> {
    const workspace = current.workspaceId ? this.requireLiveWorkspace(current.workspaceId) : this.commonWorkspace();
    const existing = current.taskId ? this.store.getTask(current.taskId) : undefined;
    if (existing && !existing.remote && existing.workspaceId === workspace.id) {
      const task = existing.archivedAt ? await this.f.tasks.unarchiveTask(existing.id) : existing;
      writeWorkbenchBotRole(this.store, task.id, current);
      return { task, bot: current };
    }
    // Write the new task and its owner in one transaction. A later model error leaves an addressable task for retry.
    const result = this.store.transaction(() => {
      const task = this.store.createTask({ title: "智能体 · " + current.name, workspaceId: workspace.id, column: "todo" });
      const bot = { ...current, taskId: task.id, sessionId: null };
      delete bot.pendingTitle;
      this.save(bot);
      writeWorkbenchBotRole(this.store, task.id, bot);
      return { task, bot };
    });
    this.publish({ type: "task.upserted", task: result.task });
    return result;
  }

  private requireAvailableProfile(id: Id) {
    const profile = this.profiles.find((item) => item.id === id);
    if (!profile) throw new HostError("not_found", "此模型渠道已移除，请在智能体档案里重新选择。");
    if (profile.unavailable) throw new HostError("conflict", profile.unavailable);
    return profile;
  }

  private async checkDraft(value: unknown, before?: StoredBot): Promise<WorkbenchBotDraft> {
    const input = asRecord(value);
    const name = readText(input.name, "智能体名称", WORKBENCH_BOT_NAME_MAX);
    if (!name) throw new HostError("bad_request", "请填写智能体名称。");
    const profileId = readText(input.profileId, "模型渠道", 256);
    if (!profileId) throw new HostError("bad_request", "请选择模型渠道。");
    const workspaceId = input.workspaceId === null ? null : readText(input.workspaceId, "项目", 256);
    if (workspaceId === "") throw new HostError("bad_request", "请选择项目或公共目录。");
    if (workspaceId && workspaceId !== before?.workspaceId) this.requireLiveWorkspace(workspaceId);
    const selection = asRecord(input.options);
    const model = selection.model === undefined ? "" : readText(selection.model, "型号", 256);
    const permission = selection.permission === undefined ? "" : readText(selection.permission, "权限", 128);
    const options = { ...(model ? { model } : {}), ...(permission ? { permission } : {}) };
    if (profileId !== before?.profileId || bindingOptionsDiffer(options, before?.options ?? {})) {
      const profile = this.requireAvailableProfile(profileId);
      if (profile.hidden && profileId !== before?.profileId) throw new HostError("bad_request", "此模型渠道已设为隐藏。");
      if (model || permission) {
        const choices = await this.wrap(() => this.runtime.choices(profileId));
        if (model && !choices.models.some((choice) => choice.id === model)) throw new HostError("bad_request", "所选型号在这个渠道中不可用。");
        if (permission && !choices.permissions.some((choice) => choice.id === permission && !choice.unavailable)) throw new HostError("bad_request", "所选权限在这个渠道中不可用。");
      }
    }
    return {
      name, profileId, workspaceId, options,
      instructions: readText(input.instructions, "角色指令", WORKBENCH_BOT_CONTEXT_MAX),
      memory: readText(input.memory, "记忆", WORKBENCH_BOT_CONTEXT_MAX),
    };
  }

  private rows(): StoredBot[] {
    const raw = this.store.getKv(BOTS_KEY)?.value;
    if (!raw) return [];
    try {
      const bots: unknown = JSON.parse(raw);
      if (Array.isArray(bots)) return bots as StoredBot[];
    } catch { /* Corrupt persisted data must not be silently replaced by a later mutation. */ }
    throw new HostError("internal", "智能体档案无法读取。");
  }

  private save(bot: StoredBot) {
    const list = this.rows();
    const index = list.findIndex((item) => item.id === bot.id);
    if (index < 0) list.push(bot);
    else list[index] = bot;
    this.store.setKv(BOTS_KEY, JSON.stringify(list));
  }

  private requireBot(id: Id): StoredBot {
    const bot = this.rows().find((item) => item.id === id);
    if (!bot) throw new HostError("not_found", "这个智能体已经删除。");
    return bot;
  }

  private changed() {
    this.publish({ type: "workbench-bots.updated" });
  }

  private item(bot: StoredBot, duty = this.f.duty.state()): DutyItem | undefined {
    return duty.items.find((item) => item.id === bot.dutyId);
  }

  private present(bot: StoredBot, duty = this.f.duty.state()): WorkbenchBot {
    const { dutyId: _, pendingTitle: _pending, ...profile } = bot;
    const item = this.item(bot, duty);
    const schedule: WorkbenchBotSchedule | null = item?.action.kind === "session" ? {
      enabled: item.enabled, cadence: item.schedule, prompt: item.action.prompt,
      nextRunAt: duty.next[item.id] ?? null, lastRun: duty.runs.find((run) => run.itemId === item.id) ?? null, running: duty.running.includes(item.id),
    } : null;
    return { ...profile, schedule };
  }

  private withBot<T>(id: Id, action: () => Promise<T>): Promise<T> {
    const result = (this.active.get(id) ?? Promise.resolve()).then(action);
    const completion = result.then(() => undefined, () => undefined);
    this.active.set(id, completion);
    void completion.then(() => { if (this.active.get(id) === completion) this.active.delete(id); });
    return result;
  }
}

function bindingOptionsDiffer(previous: WorkbenchBot["options"], next: WorkbenchBot["options"]): boolean {
  return previous.model !== next.model || previous.permission !== next.permission;
}

function bindingChanged(previous: WorkbenchBotDraft, next: WorkbenchBotDraft): boolean {
  return previous.workspaceId !== next.workspaceId || previous.profileId !== next.profileId || bindingOptionsDiffer(previous.options, next.options);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HostError("bad_request", "智能体请求无效。");
  return value as Record<string, unknown>;
}

function readText(value: unknown, field: string, limit: number): string {
  if (typeof value !== "string") throw new HostError("bad_request", field + "格式不正确。");
  const result = value.trim();
  if (result.length > limit || result.includes("\0")) throw new HostError("bad_request", field + "不得超过 " + limit + " 字或包含空字符。");
  return result;
}

function scheduleInput(value: unknown): WorkbenchBotScheduleInput {
  const input = asRecord(value);
  if (typeof input.enabled !== "boolean") throw new HostError("bad_request", "请选择定时任务是否启用。");
  const prompt = readText(input.prompt, "定时提示词", WORKBENCH_BOT_CONTEXT_MAX);
  if (!prompt) throw new HostError("bad_request", "请填写到点要执行的任务。");
  const proposed = asRecord(input.cadence);
  let cadence: DutySchedule;
  const daily = typeof proposed.daily === "string" ? /^(\d{1,2}):([0-5]\d)$/.exec(proposed.daily.trim()) : null;
  const lastDateDelta = (8.64e15 - Date.now()) / 1000;
  if (daily && Number(daily[1]) < 24) cadence = { daily: daily[1]!.padStart(2, "0") + ":" + daily[2] };
  else if (typeof proposed.every === "number" && proposed.every >= DUTY_MIN_EVERY && proposed.every < lastDateDelta) cadence = { every: Math.floor(proposed.every) };
  else throw new HostError("bad_request", "请输入每日时间或有效的运行间隔。");
  return { enabled: input.enabled, cadence, prompt };
}
