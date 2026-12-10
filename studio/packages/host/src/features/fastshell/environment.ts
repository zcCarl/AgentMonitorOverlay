import { existsSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { gitOnPath } from "@amo-studio/locate";
import { withoutHostEnv } from "../../runtime/agent-env.js";

export function findBash(env: NodeJS.ProcessEnv): string | null {
  if (process.platform !== "win32") return ["/bin/bash", "/usr/bin/bash"].find(existsSync) ?? null;
  const git = gitOnPath(env);
  const gitDir = git ? dirname(git) : null;
  // Git\cmd\git.exe sits one level under the Git root; a PATH from Git Bash finds Git\mingw64\bin\git.exe first.
  const root = gitDir ? (/^(?:mingw64|mingw32|clangarm64)$/i.test(basename(dirname(gitDir))) ? dirname(dirname(gitDir)) : dirname(gitDir)) : null;
  const candidates = [
    env.CLAUDE_CODE_GIT_BASH_PATH,
    ...(root ? [join(root, "usr", "bin", "bash.exe")] : []),
    ...[env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs")]
      .filter((dir): dir is string => !!dir).map((dir) => join(dir, "Git", "usr", "bin", "bash.exe")),
  ];
  const found = candidates.find((file): file is string => !!file && isAbsolute(file) && existsSync(file));
  if (!found) return null;
  // The Git/bin wrapper has another PID. Use the actual shell so the process that owns the command is tracked.
  const inner = join(dirname(dirname(found)), "usr", "bin", "bash.exe");
  return existsSync(inner) ? inner : found;
}

export function bashEnvironment(bash: string, inherited: NodeJS.ProcessEnv, hints: Record<string, string>): NodeJS.ProcessEnv {
  const env = withoutHostEnv({ ...hints, ...inherited });
  for (const key of Object.keys(env)) {
    if (/^(BASH_ENV|ENV|SHELLOPTS|BASHOPTS|CDPATH|BASH_FUNC_.*|AMO_MCP_.*)$/i.test(key)) delete env[key];
  }
  if (process.platform === "win32") {
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "Path";
    const dir = dirname(bash);
    const git = join(dir, "..", "..", "mingw64", "bin");
    env[pathKey] = [git, dir, env[pathKey]].filter(Boolean).join(delimiter);
  }
  return env;
}
