import type { Id, WorkbenchBotDraft } from "@amo-studio/protocol";
import type { Store } from "../store/store.js";

export interface WorkbenchBotRole {
  name: string;
  instructions: string;
  memory: string;
}

const botRoleKey = (taskId: Id) => `workbench-bot-role:${taskId}`;
export const BOTS_KEY = "workbench.bots";

export interface StoredBot extends WorkbenchBotDraft {
  id: Id;
  taskId: Id | null;
  sessionId: Id | null;
  pendingTitle?: string;
  dutyId: Id | null;
  createdAt: string;
  updatedAt: string;
}

export function readWorkbenchBotProfiles(store: Store): StoredBot[] | null {
  const raw = store.getKv(BOTS_KEY)?.value;
  if (!raw) return [];
  try {
    const profiles: unknown = JSON.parse(raw);
    if (Array.isArray(profiles)) return profiles as StoredBot[];
  } catch { /* The editor reports a corrupt registry and leaves it intact. */ }
  return null;
}

export function readWorkbenchBotRole(store: Store, taskId: Id | null): WorkbenchBotRole | null {
  if (!taskId) return null;
  // Older versions can leave a role entry after a move. Only the current profile can bind a task to a bot.
  const profile = readWorkbenchBotProfiles(store)?.find((bot) => bot?.taskId === taskId);
  if (!profile) return null;
  const { name, instructions, memory } = profile;
  return { name, instructions, memory };
}

export function writeWorkbenchBotRole(store: Store, taskId: Id, role: WorkbenchBotRole | null) {
  if (!role) store.deleteKv(botRoleKey(taskId));
  else store.setKv(botRoleKey(taskId), JSON.stringify({ name: role.name, instructions: role.instructions, memory: role.memory }));
}

export function workbenchBotRoleText(role: WorkbenchBotRole): string {
  return [
    "你的智能体身份：" + role.name,
    ...(role.instructions ? ["角色指令：\n" + role.instructions] : []),
    ...(role.memory ? ["用户保存的记忆：\n" + role.memory] : []),
  ].join("\n\n");
}
