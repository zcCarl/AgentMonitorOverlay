import { open, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { antigravityVideoMime, splitFileRefItems, withFileRefs, type Attachment } from "@amo-studio/protocol";
import { AcpError } from "../dsh/acp.js";

export type PromptBlock =
  | { type: "text"; text: string }
  | { type: "image" | "audio"; mimeType: string; data: string }
  | { type: "resource"; resource: { uri: string; mimeType: string; text: string } }
  | { type: "resource"; resource: { uri: string; mimeType: string; blob: string } }
  | { type: "resource_link"; uri: string; mimeType: string; name: string; size: number };

export interface PromptCapabilities { image?: boolean; audio?: boolean; embeddedContext?: boolean; video?: boolean; inlineMediaLimit?: number }

const MIB = 1024 * 1024;
const MAX_INLINE_VIDEO_BYTES = 20 * MIB;
const IMAGES = new Set(["image/bmp", "image/jpeg", "image/png", "image/webp"]);
const AUDIO = new Set(["audio/aac", "audio/aiff", "audio/flac", "audio/m4a", "audio/mp3", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm", "audio/x-aiff", "audio/x-flac", "audio/x-m4a", "audio/x-wav"]);
const TEXT = new Set(["application/json", "application/ld+json", "application/xml", "application/yaml", "application/x-yaml", "application/toml", "application/javascript"]);
const TEXT_EXT = new Set([".txt", ".md", ".csv", ".tsv", ".log", ".json", ".jsonl", ".xml", ".yaml", ".yml", ".toml", ".ini", ".conf", ".html", ".css", ".js", ".jsx", ".ts", ".tsx", ".py", ".cs", ".java", ".go", ".rs", ".sh", ".sql", ".ps1", ".diff", ".patch"]);

async function readLimited(path: string, limit: number): Promise<Buffer> {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) throw new Error("文件太大或不是普通文件");
    const result = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < result.length) {
      const { bytesRead } = await file.read(result, offset, result.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > info.size) throw new Error("文件在读取时发生变化");
    return result.subarray(0, offset);
  } finally {
    await file.close();
  }
}

function decodeText(bytes: Buffer): string {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (text.includes("\0")) throw new Error("文件包含二进制内容");
  return text;
}

export function isVideoAttachment(file: Attachment): boolean {
  return file.mime.trimStart().toLowerCase().startsWith("video/") || !!antigravityVideoMime(file.name, file.mime);
}

export async function buildPrompt(text: string, files: readonly Attachment[], caps: PromptCapabilities): Promise<PromptBlock[]> {
  const blocks: PromptBlock[] = [];
  const references: string[] = [];
  let remaining = 50 * MIB;
  let remainingMedia = caps.inlineMediaLimit ?? remaining;
  for (const file of files) {
    const mimeType = file.mime.split(";", 1)[0]!.trim().toLowerCase() || "application/octet-stream";
    const image = caps.image && IMAGES.has(mimeType);
    const audio = caps.audio && AUDIO.has(mimeType);
    const utf = caps.embeddedContext && (mimeType.startsWith("text/") || TEXT.has(mimeType) || TEXT_EXT.has(extname(file.name).toLowerCase()));
    try {
      const info = await stat(file.path);
      if (!info.isFile()) throw new Error("附件不是普通文件");
      const uri = pathToFileURL(file.path).href;
      if (isVideoAttachment(file)) {
        const videoMime = antigravityVideoMime(file.name, mimeType);
        const limit = Math.min(remaining, remainingMedia, MAX_INLINE_VIDEO_BYTES);
        if (caps.video && videoMime && info.size > 0 && info.size <= limit) {
          const data = await readLimited(file.path, limit);
          if (data.length) {
            remaining -= data.length;
            remainingMedia -= data.length;
            blocks.push({ type: "resource", resource: { uri, mimeType: videoMime, blob: data.toString("base64") } });
            continue;
          }
        }
        references.push(file.path);
        continue;
      }
      const limit = image ? Math.min(remaining, remainingMedia, 10 * MIB) : audio ? Math.min(remaining, remainingMedia, 20 * MIB) : Math.min(remaining, MIB);
      if ((image || audio || utf) && info.size <= limit) {
        const data = await readLimited(file.path, limit);
        remaining -= data.length;
        if (image || audio) {
          remainingMedia -= data.length;
          blocks.push({ type: image ? "image" : "audio", data: data.toString("base64"), mimeType });
        }
        else blocks.push({ type: "resource", resource: { uri, mimeType, text: decodeText(data) } });
      } else {
        blocks.push({ type: "resource_link", uri, mimeType, name: file.name, size: info.size });
      }
    } catch (err) {
      throw Object.assign(new Error(`读取附件「${file.name}」失败：${err instanceof Error ? err.message : String(err)}`), { code: "bad_request" });
    }
  }
  if (references.length) {
    const original = splitFileRefItems(text);
    text = withFileRefs(original.text, [...original.refs, ...references]);
  }
  if (text.trim()) blocks.unshift({ type: "text", text });
  if (!blocks.length) throw Object.assign(new Error("请先输入消息或添加附件"), { code: "bad_request" });
  return blocks;
}

export async function readClientFile(params: Record<string, unknown>, cwd: string, attachments: ReadonlySet<string>): Promise<{ content: string }> {
  const { path, line = 1, limit } = params;
  if (typeof path !== "string" || !isAbsolute(path) || typeof line !== "number" || !Number.isSafeInteger(line) || line < 1 ||
      (limit !== undefined && (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 0))) {
    throw new AcpError("Antigravity 请求的文件路径或行号无效", -32602);
  }
  try {
    const target = await realpath(path);
    const root = await realpath(resolve(cwd));
    const rel = relative(root, target);
    const inside = rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    if (!inside && !attachments.has(target)) throw new Error("文件不在该会话的项目或已发送的附件内");
    const text = decodeText(await readLimited(target, 8 * MIB));
    return { content: line === 1 && limit === undefined ? text : text.split(/\r?\n/).slice(line - 1, limit === undefined ? undefined : line - 1 + limit).join("\n") };
  } catch (err) {
    throw new AcpError(`Antigravity 无法读取文件：${err instanceof Error ? err.message : String(err)}`, -32000);
  }
}
