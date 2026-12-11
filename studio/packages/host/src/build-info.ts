import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { BuildIdentity, RunningBuild } from "@amo-studio/protocol";

const root = dirname(fileURLToPath(import.meta.url));
function readIdentity(): BuildIdentity | null {
  try {
    const info = JSON.parse(readFileSync(join(root, "build-info.json"), "utf8"));
    return typeof info.sourceHash === "string" && typeof info.builtAt === "string" && typeof info.dirty === "boolean" ? info : null;
  } catch { return null; }
}
function verify(info: BuildIdentity | null): boolean {
  if (!info?.artifactHash) return false;
  const hash = createHash("sha256");
  const visit = (dir: string) => {
    for (const file of readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
      const path = join(dir, file.name);
      if (file.isDirectory()) visit(path);
      else if (file.name.endsWith(".js")) hash.update(relative(root, path).replaceAll("\\", "/")).update("\0").update(readFileSync(path)).update("\0");
    }
  };
  try { visit(root); return hash.digest("hex") === info.artifactHash; } catch { return false; }
}
// Captured once: replacing dist while the process lives must never rewrite the identity of code already loaded.
const diskAtStart = readIdentity();
const host = verify(diskAtStart) ? diskAtStart : null;
const startedAt = new Date().toISOString();
export function runningBuild(): RunningBuild {
  return { startedAt, host, disk: readIdentity(), ...(!host ? { reason: "未找到可核验构建身份，或 Host 编译文件已变化；不能仅凭 dev/包号认定当前代码版本。" } : {}) };
}
