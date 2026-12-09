import { ANTIGRAVITY_ATTACHMENT_MIMES, ATTACHMENT_MIMES, MAX_ATTACHMENT_BYTES, antigravityVideoMime, type Attachment } from "@amo-studio/protocol";
import { request, type HostLink } from "../host/client.js";

// Images pasted or dropped into Studio (stage 11): uploaded to the Host, which keeps them in the data folder.

/** Whether a dropped or pasted file can be attached. */
export function attachable(file: Blob): boolean {
  return (ATTACHMENT_MIMES as readonly string[]).includes(file.type) && file.size > 0 && file.size <= MAX_ATTACHMENT_BYTES;
}

const NATIVE_TYPES_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", markdown: "text/markdown",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", oga: "audio/ogg", ogg: "audio/ogg", flac: "audio/flac",
};

/** Browsers can omit a File's type even when its name has a recognized document or media extension. */
export function antigravityAttachmentMime(file: File): string | null {
  if (!file.size || file.size > MAX_ATTACHMENT_BYTES) return null;
  const video = antigravityVideoMime(file.name, file.type);
  if (video) return video;
  const extension = /\.([\w-]+)$/.exec(file.name)?.[1]?.toLowerCase();
  const type = file.type === "" || file.type === "application/octet-stream" ? NATIVE_TYPES_BY_EXTENSION[extension ?? ""] : file.type;
  return type && (ANTIGRAVITY_ATTACHMENT_MIMES as readonly string[]).includes(type) ? type : null;
}

export async function uploadAttachment(link: HostLink, file: Blob, name = (file as File).name ?? "", nativeMime?: string): Promise<Attachment> {
  const query = new URLSearchParams({ type: nativeMime ?? file.type, ...(name ? { name } : {}), ...(nativeMime ? { kind: "antigravity" } : {}) });
  const body = nativeMime && file.type !== nativeMime ? new Blob([file], { type: nativeMime }) : file;
  return request<Attachment>(link, "POST", `/api/attachments?${query.toString()}`, body);
}

/** A URL an <img> can load (the token rides in the query; the Host only accepts that for attachments). */
export function attachmentUrl(link: HostLink, id: string): string {
  return `${link.url}/api/attachments/${encodeURIComponent(id)}?token=${encodeURIComponent(link.token)}`;
}

/** The images among pasted or dropped data. */
export function imagesOf(data: DataTransfer | null): File[] {
  if (!data) return [];
  return [...data.files].filter(attachable);
}
