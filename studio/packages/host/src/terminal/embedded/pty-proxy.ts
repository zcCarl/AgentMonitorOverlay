import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PtyCommand, PtyMessage, TerminalEvent, PtyStartRequest } from "./protocol.js";

function helper(): string {
  const compiled = fileURLToPath(new URL("./pty-process.js", import.meta.url));
  return existsSync(compiled) ? compiled : fileURLToPath(new URL("../../../dist/terminal/embedded/pty-process.js", import.meta.url));
}

export class PtyProxy {
  readonly ready: Promise<number>;
  readonly completion: Promise<void>;
  private readonly child: ChildProcess;
  private closed = false;

  constructor(request: PtyStartRequest, emit: (message: TerminalEvent) => void) {
    this.child = spawn(process.execPath, [helper()], { windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"], env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
    this.completion = new Promise((resolve) => this.child.once("close", () => resolve()));
    this.ready = new Promise<number>((resolve, reject) => {
      const startup = setTimeout(() => {
        reject(new Error("打开内嵌终端超时。"));
        this.close();
      }, 10_000);
      let ready = false;
      this.child.on("message", (payload) => {
        const message = payload as PtyMessage;
        if (message.type === "ready") {
          if (!this.closed) {
            ready = true;
            clearTimeout(startup);
            resolve(message.pid);
          }
        } else if (message.type === "start-error") {
          clearTimeout(startup);
          reject(new Error(message.error));
        } else if (!this.closed) {
          if (message.type === "exit") this.closed = true;
          emit(message);
        }
      });
      this.child.once("error", () => {
        clearTimeout(startup);
        this.closed = true;
        reject(new Error("无法启动内嵌终端。"));
      });
      this.child.once("exit", (code) => {
        clearTimeout(startup);
        if (!ready) reject(new Error(this.closed ? "终端已经关闭。" : "无法启动内嵌终端。"));
        else if (!this.closed) emit({ id: request.id, type: "exit", exitCode: code ?? 1 });
        this.closed = true;
      });
    });
    this.send({ type: "start", request });
  }

  send(command: PtyCommand): void {
    if (!this.closed && this.child.connected) this.child.send(command, () => undefined);
  }

  close(): void {
    if (this.closed) return;
    this.send({ type: "close" });
    this.closed = true;
    const timer = setTimeout(() => {
      if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill();
    }, 3500);
    timer.unref();
    this.child.once("exit", () => clearTimeout(timer));
    this.child.once("error", () => clearTimeout(timer));
  }
}
