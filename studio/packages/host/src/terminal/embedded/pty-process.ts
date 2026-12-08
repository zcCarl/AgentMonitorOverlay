import type { IPty } from "node-pty";
import { TerminalOutput } from "./output.js";
import type { PtyCommand, PtyMessage, PtyStartRequest } from "./protocol.js";
import { terminalEnvironment, terminalShell } from "./shell.js";
import { SshStatus } from "./ssh-status.js";

let child: IPty | undefined;
let output: TerminalOutput | undefined;
let closing = false;
let initialized = false;
let ending = false;
let sshStatus: SshStatus | undefined;
let sshTimer: ReturnType<typeof setInterval> | undefined;

function end(message?: PtyMessage): void {
  if (ending) return;
  ending = true;
  output?.dispose();
  clearInterval(sshTimer);
  void (async () => {
    await sshStatus?.finish().catch(() => undefined);
    if (message && process.connected) process.send!(message, () => process.exit(0));
    else process.exit(0);
  })();
}

async function start({ id, cwd, cols, rows, program }: PtyStartRequest): Promise<void> {
  if (initialized) return;
  initialized = true;
  const pty = await import("node-pty");
  if (closing) return end();
  const { file, args } = program ?? terminalShell();
  if (program?.observeSsh) {
    sshStatus = await SshStatus.create(() => {
      if (!closing && process.connected) process.send!({ type: "connected", id } satisfies PtyMessage);
    });
    if (closing) return end();
    sshTimer = setInterval(() => { void sshStatus?.read().catch(() => undefined); }, 300);
  }
  const launchArgs = sshStatus ? ["-v", "-E", sshStatus.path, ...args] : args;
  child = pty.spawn(file, launchArgs, { name: "xterm-256color", cwd, cols, rows, env: { ...terminalEnvironment(), ...program?.env }, useConptyDll: process.platform === "win32" });
  output = new TerminalOutput(id, child, (message) => {
    if (message.type === "exit") {
      // A Windows ConPTY can leave its worker or input pipe referenced after the shell exits.
      end(message);
    } else if (process.connected) {
      process.send!(message);
    }
  });
  child.onExit(({ exitCode }) => {
    if (closing) return end();
    clearInterval(sshTimer);
    const code = exitCode ?? 1;
    void (async () => {
      const messages = await sshStatus?.finish().catch(() => undefined);
      if (code !== 0 && messages?.length) output?.append(`\r\n${messages.join("\r\n")}\r\n`);
      output?.exited(code);
    })();
  });
  process.send!({ type: "ready", pid: child.pid } satisfies PtyMessage);
}

function close(): void {
  if (closing) return;
  closing = true;
  if (!child) {
    if (!initialized) end();
    return;
  }
  output?.dispose();
  try {
    child.kill();
    setTimeout(() => end(), 2000);
  } catch {
    end();
  }
}

process.on("disconnect", close);
process.on("message", (message: PtyCommand) => {
  if (closing) return;
  if (message.type === "close") return close();
  if (message.type === "start") {
    void start(message.request).catch(() => end({ type: "start-error", error: "无法启动内嵌终端。请检查终端运行组件和工作目录。" }));
    return;
  }
  if (message.type === "ack") return output?.acknowledge(message.sequence);
  // On Windows ConPTY can exit before its final output arrives.
  try {
    if (message.type === "write") child?.write(message.data);
    else if (message.type === "resize" && child && (child.cols !== message.cols || child.rows !== message.rows)) child.resize(message.cols, message.rows);
  } catch (error) {
    if (!(error instanceof Error) || !/already exited/i.test(error.message)) close();
  }
});
