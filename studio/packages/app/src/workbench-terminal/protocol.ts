export type { TerminalEvent } from "@amo-studio/host/embedded-terminal";
import { parseSshTarget, type SshTarget } from "./ssh.js";

export interface TerminalStartRequest {
  id: string;
  cwd: string;
  cols: number;
  rows: number;
  ssh?: SshTarget;
}

export function terminalId(value: unknown): string {
  if (typeof value !== "string" || !/^[\w-]{1,80}$/.test(value)) throw new Error("终端标识无效。");
  return value;
}

export function terminalSize(cols: unknown, rows: unknown): { cols: number; rows: number } {
  if (typeof cols !== "number" || typeof rows !== "number" || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1 || cols > 1000 || rows > 400) {
    throw new Error("终端尺寸无效。");
  }
  return { cols, rows };
}

export function terminalStart(value: unknown): TerminalStartRequest {
  if (!value || typeof value !== "object") throw new Error("终端参数无效。");
  const { id, cwd, cols, rows, ssh } = value as Record<string, unknown>;
  if (typeof cwd !== "string") throw new Error("请选择本地绝对目录。");
  return { id: terminalId(id), cwd, ...terminalSize(cols, rows), ...(ssh === undefined ? {} : { ssh: parseSshTarget(ssh) }) };
}
