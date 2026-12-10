import { constants, closeSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, unlinkSync, type Stats } from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { DESK_SERVICE_DIR, DESK_SERVICE_FILE, type DeskServiceApproval, type DeskServiceApprovalField } from "@amo-studio/protocol";

/** A service.json as read; `problem`: why it cannot be started. */
export interface Def {
  name: string;
  title: string;
  brief: string;
  command: string;
  dir: string;
  cwd: string;
  port: number | null;
  health: string | null;
  autostart: boolean;
  restart: "on-failure" | "never";
  connect: string | null;
  identity: ServiceIdentity | null;
  problem: string | null;
}

export interface ServiceIdentity {
  command: string;
  cwd: string;
  port: number | null;
  connect: string | null;
  fingerprint: string;
}

const NAME = /^[a-z0-9-]+$/;
const SCHEMA = 1;
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u;
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const keyPath = (p: string) => process.platform === "win32" ? p.toLowerCase() : p;
const relPath = (root: string, path: string) => relative(root, path).split(sep).join("/");
const errorText = (err: unknown) => err instanceof Error ? err.message : String(err);

function inside(root: string, at: string): boolean {
  const path = relative(keyPath(root), keyPath(at));
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

/** Walk the existing ancestors without following symlinks or junctions. A missing output path is valid before launch. */
function plainPath(root: string, at: string, allowMissing = false): Stats | undefined {
  if (!inside(root, at)) throw new Error("路径必须在服务文件夹内");
  let current = root;
  let found = lstatSync(root);
  if (found.isSymbolicLink() || keyPath(realpathSync(root)) !== keyPath(root)) throw new Error("服务文件夹不能是符号链接或目录联接");
  const parts = relative(root, at);
  if (!parts) return found;
  for (const part of parts.split(sep)) {
    current = join(current, part);
    try {
      found = lstatSync(current);
    } catch (err) {
      if (allowMissing && (err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw err;
    }
    if (found.isSymbolicLink() || keyPath(realpathSync(current)) !== keyPath(current)) throw new Error("不能经过符号链接或目录联接：" + relPath(root, current));
  }
  return found;
}

const unchanged = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

function fileDigest(path: string, before: Stats, buffer: Buffer): string {
  const fd = openSync(path, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW));
  const hash = createHash("sha256");
  try {
    if (!unchanged(before, fstatSync(fd))) throw new Error("文件在检查期间发生变化");
    let read: number;
    while ((read = readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, read));
    if (!unchanged(before, fstatSync(fd)) || !unchanged(before, lstatSync(path))) throw new Error("文件在检查期间发生变化");
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

/** Include ordinary files, names, folders and execute bits. Exclude only Studio's configuration and the exact connection output. */
function codeDigest(dir: string, config: string, connect: string | null): string {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(128 * 1024);
  const excluded = new Set([keyPath(config), ...(connect ? [keyPath(connect)] : [])]);
  function walk(parent: string, before: Stats): void {
    if (keyPath(realpathSync(parent)) !== keyPath(parent)) throw new Error("不能经过目录联接：" + relPath(dir, parent));
    for (const name of readdirSync(parent).sort()) {
      const path = join(parent, name);
      const st = lstatSync(path);
      const rel = relPath(dir, path);
      if (st.isSymbolicLink() || keyPath(realpathSync(path)) !== keyPath(path)) throw new Error("服务文件夹有符号链接或目录联接：" + rel);
      if (excluded.has(keyPath(path))) {
        if (!st.isFile()) throw new Error("服务配置和连接输出必须是普通文件：" + rel);
      } else if (st.isDirectory()) {
        hash.update(JSON.stringify(["dir", rel]));
        walk(path, st);
      } else if (st.isFile()) {
        hash.update(JSON.stringify(["file", rel, st.mode & 0o111, fileDigest(path, st, buffer)]));
      } else throw new Error("服务文件夹有不支持的文件类型：" + rel);
    }
    if (!unchanged(before, lstatSync(parent))) throw new Error("服务文件夹在检查期间发生变化");
  }
  walk(dir, lstatSync(dir));
  return hash.digest("hex");
}

/** The approved paths are relative to the service directory, so a move preserves approval when everything agrees. */
export function readServiceDef(root: string, name: string): Def {
  const dir = join(root, DESK_SERVICE_DIR, name);
  const def: Def = { name, title: name, brief: "", command: "", dir, cwd: dir, port: null, health: null, autostart: false, restart: "on-failure", connect: null, identity: null, problem: null };
  const bad = (problem: string): Def => ({ ...def, problem });
  if (!NAME.test(name)) return bad("文件夹名只能用小写字母、数字和 -：" + name);
  let raw: Record<string, unknown>;
  let config: string;
  try {
    const canonicalRoot = realpathSync(root);
    def.dir = def.cwd = join(canonicalRoot, DESK_SERVICE_DIR, name);
    config = join(def.dir, DESK_SERVICE_FILE);
    if (!plainPath(canonicalRoot, config)?.isFile()) return bad("service.json 要是普通文件");
    const v = JSON.parse(readFileSync(config, "utf8").replace(/^\uFEFF/, "")) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return bad("service.json 要是一个 JSON 对象");
    raw = v as Record<string, unknown>;
  } catch (err) {
    return bad("service.json 读不了：" + errorText(err));
  }
  def.title = text(raw.title) || name;
  def.brief = text(raw.brief);
  const command = typeof raw.command === "string" ? raw.command : "";
  const invisible = INVISIBLE.exec(command)?.[0];
  if (invisible) return bad("command 含有控制或不可见字符 U+" + invisible.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0"));
  def.command = command;
  def.autostart = raw.autostart === true;
  if (raw.schema !== undefined && raw.schema !== SCHEMA) return bad(typeof raw.schema === "number" && raw.schema > SCHEMA ? "说明文件的格式太新，更新 AMO" : "schema 要写 1");
  if (raw.name !== name) return bad("name（" + (text(raw.name) || "没写") + "）要和文件夹名 " + name + " 一样");
  if (!command.trim()) return bad("没有写 command");
  if (raw.port !== undefined && raw.port !== null) {
    if (typeof raw.port !== "number" || !Number.isInteger(raw.port) || raw.port < 1 || raw.port > 65535) return bad("port 要是 1–65535 的整数");
    def.port = raw.port;
  }
  if (text(raw.health)) {
    if (!text(raw.health).startsWith("/")) return bad("health 要是 / 开头的路径");
    if (!def.port) return bad("写了 health 就要写 port");
    def.health = text(raw.health);
  }
  if (raw.restart !== undefined && raw.restart !== "on-failure" && raw.restart !== "never") return bad('restart 只能是 "on-failure" 或 "never"');
  if (raw.restart === "never") def.restart = "never";
  def.cwd = resolve(def.dir, text(raw.cwd) || ".");
  try {
    if (!plainPath(def.dir, def.cwd)?.isDirectory()) return bad("cwd 要是服务文件夹里的目录");
  } catch (err) {
    return bad("cwd 只能在这个服务的文件夹里：" + errorText(err));
  }
  if (text(raw.connect)) {
    const file = resolve(def.dir, text(raw.connect));
    try {
      if (keyPath(file) === keyPath(config) || (process.platform === "win32" && relative(def.dir, file).includes(":"))) return bad("connect 必须指向独立的连接文件");
      const st = plainPath(def.dir, file, true);
      if (st && !st.isFile()) return bad("connect 要是服务文件夹里的普通文件");
      def.connect = file;
    } catch (err) {
      return bad("connect 只能在这个服务的文件夹里：" + errorText(err));
    }
  }
  try {
    def.identity = { command, cwd: relPath(def.dir, def.cwd) || ".", port: def.port, connect: def.connect ? relPath(def.dir, def.connect) : null, fingerprint: codeDigest(def.dir, config, def.connect) };
    // A concurrent edit of the definition must not pair old settings with the new fingerprint.
    if (!plainPath(realpathSync(root), config)?.isFile()) return bad("service.json 要是普通文件");
    const latest = JSON.parse(readFileSync(config, "utf8").replace(/^\uFEFF/, "")) as unknown;
    if (JSON.stringify(latest) !== JSON.stringify(raw)) return bad("service.json 在检查期间发生变化");
  } catch (err) {
    return bad("检查服务文件失败：" + errorText(err));
  }
  return def;
}

/** Recheck the running service's original output path immediately before removing it. */
export function removeConnectFile(def: Def): void {
  if (def.connect && plainPath(def.dir, def.connect, true)?.isFile()) unlinkSync(def.connect);
}

export function serviceNames(root: string): string[] {
  try {
    const anchor = realpathSync(root);
    const folder = join(anchor, DESK_SERVICE_DIR);
    if (!plainPath(anchor, folder)?.isDirectory()) return [];
    return readdirSync(folder, { withFileTypes: true }).filter((entry) => {
      if (entry.isSymbolicLink()) return true;
      if (!entry.isDirectory()) return false;
      try {
        plainPath(anchor, join(folder, entry.name, DESK_SERVICE_FILE));
        return true;
      } catch (err) {
        // Keep broken or linked definitions visible, but skip ordinary folders with no service.json.
        return (err as NodeJS.ErrnoException).code !== "ENOENT";
      }
    }).map((entry) => entry.name);
  } catch {
    return [];
  }
}

const FIELDS: readonly DeskServiceApprovalField[] = ["command", "cwd", "port", "connect"];
export const serviceFolderKey = (root: string) => keyPath(resolve(root));

export function approvalDetails(root: string, name: string, identity: ServiceIdentity, previous?: ServiceIdentity): DeskServiceApproval {
  // The revision binds the full details the UI displayed, including the code fingerprint.
  const revision = createHash("sha256").update(JSON.stringify([serviceFolderKey(root), name, identity])).digest("hex");
  return {
    revision, fingerprint: identity.fingerprint, port: identity.port, connect: identity.connect,
    first: !previous, fieldsChanged: previous ? FIELDS.filter((field) => identity[field] !== previous[field]) : [],
    codeChanged: !!previous && identity.fingerprint !== previous.fingerprint,
  };
}
