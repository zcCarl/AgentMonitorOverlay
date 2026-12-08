import { win32 } from "node:path";

const NOT_PASSED_ON = /^(?:ELECTRON_.*|AMO_.*|CLAUDE.*|ANTHROPIC_.*|CODEX_.*|NO_COLOR|FORCE_COLOR|COLOR|CLICOLOR|CLICOLOR_FORCE|TERM|COLORTERM)$/i;

export function terminalEnvironment(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env = Object.fromEntries(Object.entries(source).filter((entry): entry is [string, string] => entry[1] !== undefined && !NOT_PASSED_ON.test(entry[0])));
  return { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" };
}

export function terminalShell(): { file: string; args: string[] } {
  if (process.platform === "win32") {
    return { file: win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), args: ["-NoLogo", "-NoProfile"] };
  }
  return { file: "/bin/sh", args: [] };
}
