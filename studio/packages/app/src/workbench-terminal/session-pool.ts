import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { PtyProxy, type TerminalEvent } from "@amo-studio/host/embedded-terminal";
import { terminalId, terminalSize, terminalStart } from "./protocol.js";
import { sshProgram } from "./ssh.js";
export { terminalEnvironment } from "@amo-studio/host/embedded-terminal";

const MAX_TERMINALS_PER_WINDOW = 32;

interface TerminalSlot {
  process?: PtyProxy;
}

export class TerminalSessions {
  private readonly windows = new Map<number, Map<string, TerminalSlot>>();

  async start(owner: number, value: unknown, send: (message: TerminalEvent) => void): Promise<{ pid: number; cwd: string }> {
    const request = terminalStart(value);
    const { id } = request;
    let slots = this.windows.get(owner);
    if (!slots) {
      slots = new Map();
      this.windows.set(owner, slots);
    }
    if (slots.has(id)) throw new Error("这个终端已经打开。");
    if (slots.size >= MAX_TERMINALS_PER_WINDOW) throw new Error("这个窗口打开的终端太多了，请先关闭一个。");
    const slot: TerminalSlot = {};
    slots.set(id, slot);

    try {
      const cwd = await workingDirectory(request.ssh && !request.cwd ? homedir() : request.cwd);
      if (this.windows.get(owner)?.get(id) !== slot) throw new Error("终端已经关闭。");
      const proxy = new PtyProxy({ id, cwd, cols: request.cols, rows: request.rows, ...(request.ssh ? { program: sshProgram(request.ssh) } : {}) }, (message) => {
        if (message.type === "exit") this.remove(owner, id, slot);
        send(message);
      });
      slot.process = proxy;
      return { pid: await proxy.ready, cwd };
    } catch (error) {
      this.remove(owner, id, slot);
      slot.process?.close();
      throw error;
    }
  }

  write(owner: number, id: unknown, input: unknown): void {
    if (typeof input !== "string" || input.length > 1024 * 1024) throw new Error("终端输入超过长度限制。");
    const proxy = this.windows.get(owner)?.get(terminalId(id))?.process;
    if (!proxy) throw new Error("终端没有运行。");
    proxy.send({ type: "write", data: input });
  }

  resize(owner: number, id: unknown, cols: unknown, rows: unknown): void {
    const dimensions = terminalSize(cols, rows);
    this.windows.get(owner)?.get(terminalId(id))?.process?.send({ type: "resize", ...dimensions });
  }

  ack(owner: number, id: unknown, sequence: unknown): void {
    if (typeof sequence !== "number" || !Number.isSafeInteger(sequence)) return;
    this.windows.get(owner)?.get(terminalId(id))?.process?.send({ type: "ack", sequence });
  }

  close(owner: number, id: unknown): void {
    const key = terminalId(id);
    const slot = this.windows.get(owner)?.get(key);
    if (!slot) return;
    this.remove(owner, key, slot);
    slot.process?.close();
  }

  closeOwner(owner: number): void {
    const terminals = this.windows.get(owner);
    if (!terminals) return;
    for (const id of terminals.keys()) this.close(owner, id);
  }

  private remove(owner: number, id: string, slot: TerminalSlot): void {
    const slots = this.windows.get(owner);
    if (slots?.get(id) !== slot) return;
    slots.delete(id);
    if (!slots.size) this.windows.delete(owner);
  }
}

function localPath(path: string): boolean {
  if (path.length > 32_767 || path.includes("\0")) return false;
  return process.platform === "win32" ? /^[a-z]:[\\/]/i.test(path) : isAbsolute(path);
}

async function workingDirectory(path: string): Promise<string> {
  if (!localPath(path)) throw new Error("请选择本地绝对目录。");
  const resolved = await realpath(path).catch(() => "");
  if (!resolved || !localPath(resolved) || !(await stat(resolved).catch(() => null))?.isDirectory()) throw new Error("无法打开终端目录，请检查目录是否存在且可以访问。");
  return resolved;
}
