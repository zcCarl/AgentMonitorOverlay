/** Public provider state. The CLI sign-in and API keys are kept on the Host. */
export type AntigravityAuthMethod = "oauth-personal" | "oauth-business" | "gemini-api-key" | "agent-platform";

export interface AntigravityAccountInput {
  id?: string;
  label: string;
  enabled?: boolean;
  method: AntigravityAuthMethod;
  binaryPath?: string | null;
  project?: string | null;
  location?: string | null;
  apiKey?: string | null;
}

export interface AntigravityLogin {
  id: string;
  accountId: string;
  phase: "starting" | "waiting" | "verifying" | "succeeded" | "failed" | "cancelled";
  url?: string;
  needsCode: boolean;
  expiresAt?: number;
  error?: string;
}

export interface AntigravityBinary {
  path: string | null;
  version: string | null;
  error?: string;
}

export interface AntigravityAccount {
  id: string;
  label: string;
  enabled: boolean;
  method: AntigravityAuthMethod;
  binaryPath: string | null;
  project: string | null;
  location: string | null;
  keySaved: boolean;
  signedIn: boolean;
  email?: string;
  error?: string;
  login?: AntigravityLogin;
  runtime?: AntigravityBinary;
}

export interface AntigravityStatus {
  runtime: AntigravityBinary & {
    source: "managed" | "path" | null;
    managedVersion: string | null;
    latestVersion: string | null;
    installing: boolean;
    phase?: "idle" | "checking" | "downloading" | "verifying" | "installing" | "failed";
  };
  accounts: AntigravityAccount[];
}

export const antigravityProfileId = (accountId: string): string => `antigravity:${accountId}`;

const ANTIGRAVITY_VIDEO_EXTENSIONS: Readonly<Record<string, string>> = {
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", avi: "video/x-msvideo",
};
const ANTIGRAVITY_VIDEO_MIMES = Object.values(ANTIGRAVITY_VIDEO_EXTENSIONS);

/** Browsers and older attachment records may only report a generic MIME type. */
export function antigravityVideoMime(name: string, mime: string): string | undefined {
  const type = mime.split(";", 1)[0]!.trim().toLowerCase();
  if (ANTIGRAVITY_VIDEO_MIMES.includes(type)) return type;
  if (type === "video/avi" || type === "video/msvideo") return ANTIGRAVITY_VIDEO_EXTENSIONS.avi;
  if (type && type !== "application/octet-stream") return undefined;
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  return extension && Object.hasOwn(ANTIGRAVITY_VIDEO_EXTENSIONS, extension) ? ANTIGRAVITY_VIDEO_EXTENSIONS[extension] : undefined;
}

export const ANTIGRAVITY_ATTACHMENT_MIMES: readonly string[] = [
  "application/pdf", "text/plain", "text/markdown", "audio/mpeg", "audio/wav", "audio/x-wav",
  "audio/mp4", "audio/aac", "audio/ogg", "audio/flac", "audio/webm",
  ...ANTIGRAVITY_VIDEO_MIMES,
];
