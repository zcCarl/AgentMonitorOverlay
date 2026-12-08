import { existsSync } from "node:fs";
import { isIP } from "node:net";
import { win32 } from "node:path";
import type { PtyStartRequest } from "@amo-studio/host/embedded-terminal";

export interface SshTarget {
  host: string;
  user?: string;
  port?: number;
}

export function parseSshTarget(value: unknown): SshTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("SSH 连接参数无效。");
  const target = value as Record<string, unknown>;
  if (Object.keys(target).some((key) => key !== "host" && key !== "user" && key !== "port")) throw new Error("SSH 终端只接受地址、用户名、端口或已有配置别名。");
  const rawHost = typeof target.host === "string" ? target.host.trim() : "";
  const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
  const address = !host.includes("%") && isIP(host);
  if (!(address || /^[a-z0-9][a-z0-9._-]{0,252}$/i.test(rawHost))) throw new Error("请输入 SSH 主机名、IP 或配置别名。");
  const user = typeof target.user === "string" ? target.user.trim() : undefined;
  if (target.user !== undefined && (!user || !/^[a-z0-9_][a-z0-9_.+-]{0,63}$/i.test(user))) throw new Error("SSH 用户名无效。");
  const port = target.port;
  if (port !== undefined && (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)) throw new Error("SSH 端口须为 1 到 65535 的整数。");
  return { host, ...(user ? { user } : {}), ...(port !== undefined ? { port } : {}) };
}

/** Only the destination, username and port are configurable from the renderer. */
export function sshArguments(target: SshTarget): string[] {
  return ["-t", "-o", "ForkAfterAuthentication=no", ...(target.user ? ["-l", target.user] : []),
    ...(target.port !== undefined ? ["-p", String(target.port)] : []), "--", target.host];
}

export function sshProgram(target: SshTarget): NonNullable<PtyStartRequest["program"]> {
  const candidates = process.platform === "win32"
    ? [win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe")]
    : ["/usr/bin/ssh", "/bin/ssh"];
  const file = candidates.find((path) => existsSync(path));
  if (!file) throw new Error("未找到系统 OpenSSH 客户端。安装 OpenSSH 客户端后再连接。");
  return { file, args: sshArguments(target), env: { SSH_ASKPASS_REQUIRE: "never" }, observeSsh: true };
}
