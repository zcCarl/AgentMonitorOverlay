import type { Id } from "@amo-studio/protocol";
import type { Store } from "../store/store.js";

export interface WorkbenchBotRole {
  name: string;
  instructions: string;
  memory: string;
}

const botRoleKey = (taskId: Id) => `workbench-bot-role:${taskId}`;

export function readWorkbenchBotRole(store: Store, taskId: Id | null): WorkbenchBotRole | null {
  if (!taskId) return null;
  const raw = store.getKv(botRoleKey(taskId))?.value;
  if (!raw) return null;
  try {
    return JSON.parse(raw) as WorkbenchBotRole;
  } catch {
    return null;
  }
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
