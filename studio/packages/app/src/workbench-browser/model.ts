export interface BrowserBounds { x: number; y: number; width: number; height: number }

export type BrowserRequest =
  | { id: string; action: "open"; url?: string }
  | { id: string; action: "navigate"; url: string }
  | { id: string; action: "bounds"; rect: BrowserBounds | null }
  | { id: string; action: "back" | "forward" | "reload" | "stop" | "close" | "inspect" | "cancel-inspect" };

export interface BrowserState {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  inspecting: boolean;
  error?: string;
  notice?: string;
  pendingUrl?: string;
}

export interface BrowserInspection {
  url: string;
  selector: string;
  html: string;
  styles: Record<string, string>;
  width: number;
  height: number;
}

export type BrowserReply =
  | { ok: true; state?: BrowserState; inspection?: BrowserInspection | null }
  | { ok: false; error: string };

function addressText(input: string): string | null {
  const text = input.trim();
  return text && text.length <= 16_384 && !/[\u0000-\u001f\u007f\\]/u.test(text) ? text : null;
}

export function acceptBrowserUrl(input: string): string | null {
  const text = addressText(input);
  if (!text || !/^https?:\/\/[^/?#]/i.test(text)) return null;
  try {
    const url = new URL(text);
    return url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function normalizeBrowserAddress(input: string): string | null {
  const text = addressText(input);
  if (!text) return null;
  if (/^https?:/i.test(text)) return acceptBrowserUrl(text);
  if (!/^(?:[\w.-]+|\[[\da-f:]+\])(?::\d+)?(?:[/?#]|$)/i.test(text)) return null;
  const candidate = acceptBrowserUrl("https://" + text);
  if (!candidate) return null;
  const url = new URL(candidate);
  if (url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname.startsWith("127.") || url.hostname === "[::1]") url.protocol = "http:";
  return url.href;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

const validMetric = (input: unknown): input is number => typeof input === "number" && Number.isFinite(input);

export function parseBrowserRequest(input: unknown): BrowserRequest | null {
  const command = record(input);
  if (!command) return null;
  const { id, action, url } = command;
  if (typeof id !== "string" || !/^[a-z0-9_-]{1,100}$/i.test(id)) return null;
  switch (action) {
    case "open":
      if (url === undefined) return { id, action };
      return typeof url === "string" && url.length <= 16_384 ? { id, action, url } : null;
    case "navigate":
      return typeof url === "string" && url.length <= 16_384 ? { id, action, url } : null;
    case "bounds": {
      if (command.rect === null) return { id, action, rect: null };
      const rect = record(command.rect);
      if (!rect) return null;
      const { x, y, width, height } = rect;
      return validMetric(x) && validMetric(y) && validMetric(width) && validMetric(height) ? { id, action, rect: { x, y, width, height } } : null;
    }
    case "back":
    case "forward":
    case "reload":
    case "stop":
    case "close":
    case "inspect":
    case "cancel-inspect":
      return { id, action };
    default:
      return null;
  }
}

export function toNativeBrowserBounds(rect: BrowserBounds, zoom: number, area: { width: number; height: number }): BrowserBounds | null {
  const left = Math.max(0, Math.floor(rect.x * zoom));
  const top = Math.max(0, Math.floor(rect.y * zoom));
  const right = Math.min(area.width, Math.floor((rect.x + rect.width) * zoom));
  const bottom = Math.min(area.height, Math.floor((rect.y + rect.height) * zoom));
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}
