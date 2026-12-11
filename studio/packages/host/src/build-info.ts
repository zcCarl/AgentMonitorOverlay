import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { BuildIdentity, RunningBuild } from "@amo-studio/protocol";

const root = dirname(fileURLToPath(import.meta.url));
function parseIdentity(body: string): BuildIdentity | null {
  const info = JSON.parse(body);
  return info && (info.commit === null || typeof info.commit === "string") && typeof info.sourceHash === "string" && typeof info.builtAt === "string" && typeof info.dirty === "boolean" && typeof info.artifactHash === "string" ? info : null;
}
function captureHost(root: string): BuildIdentity | null {
  const hash = createHash("sha256");
  const visit = (dir: string) => {
    for (const file of readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
      const path = join(dir, file.name);
      if (file.isDirectory()) visit(path);
      else if (file.name.endsWith(".js")) hash.update(relative(root, path).replaceAll("\\", "/")).update("\0").update(readFileSync(path)).update("\0");
    }
  };
  try {
    const info = parseIdentity(readFileSync(join(root, "build-info.json"), "utf8"));
    if (!info) return null;
    visit(root);
    return hash.digest("hex") === info.artifactHash ? info : null;
  } catch { return null; }
}

/** Use the build script's directory order. Include inode and change time so replacements invalidate the cached digest. */
async function inventory(root: string) {
  const paths: string[] = [];
  const visit = async (dir: string) => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const file of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, file.name);
      if (file.isDirectory()) await visit(path);
      else if (file.name.endsWith(".js")) paths.push(path);
    }
  };
  await visit(root);
  const stamps: string[] = [];
  for (let i = 0; i < paths.length; i += 16) {
    stamps.push(...await Promise.all(paths.slice(i, i + 16).map(async path => {
      const s = await stat(path, { bigint: true });
      return JSON.stringify([path, String(s.dev), String(s.ino), String(s.size), String(s.mode), String(s.ctimeNs), String(s.mtimeNs)]);
    })));
  }
  return { paths, stamp: stamps.join("\n") };
}

export function captureRunningBuild(root: string) {
  const host = captureHost(root);
  const startedAt = new Date().toISOString();
  let cache: { stamp: string; hash: string } | undefined;
  let pending: Promise<BuildIdentity | null> | undefined;
  async function verifiedDisk(force: boolean) {
    try {
      const record = join(root, "build-info.json");
      const body = await readFile(record, "utf8");
      const info = parseIdentity(body);
      if (!info) return null;
      const files = await inventory(root);
      if (force || !cache || files.stamp !== cache.stamp) {
        const hash = createHash("sha256");
        for (const path of files.paths) {
          hash.update(relative(root, path).replaceAll("\\", "/")).update("\0").update(await readFile(path)).update("\0");
        }
        // The compiler can run alongside this scan. Don't cache a digest of two generations.
        if ((await inventory(root)).stamp !== files.stamp) return null;
        cache = { stamp: files.stamp, hash: hash.digest("hex") };
      }
      return cache.hash === info.artifactHash && await readFile(record, "utf8") === body ? info : null;
    } catch { cache = undefined; return null; }
  }
  // Settings explicitly checks the bytes. Keepalives share an in-flight scan and reuse the digest of unchanged files.
  let pendingFull: Promise<BuildIdentity | null> | undefined;
  return async (force = false): Promise<RunningBuild> => {
    if (force && !pendingFull) {
      pendingFull = (pending ?? Promise.resolve()).then(() => verifiedDisk(true)).finally(() => { pendingFull = undefined; });
    }
    if (!pendingFull && !pending) pending = verifiedDisk(false).finally(() => { pending = undefined; });
    const disk = await (pendingFull ?? pending!);
    const reason = !host ? "未找到可核验构建身份，或 Host 编译文件已变化；不能仅凭 dev/包号认定当前代码版本。" : !disk ? "磁盘 Host 编译文件无法核验，可能正在构建、文件不可读或内容与构建记录不符。" : undefined;
    return { startedAt, host, disk, diskVerified: !!disk, ...(reason ? { reason } : {}) };
  };
}

const current = captureRunningBuild(root);
export function runningBuild(force = false): Promise<RunningBuild> {
  return current(force);
}
