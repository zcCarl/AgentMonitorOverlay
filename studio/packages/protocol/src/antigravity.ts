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

export const ANTIGRAVITY_ATTACHMENT_MIMES: readonly string[] = [
  "application/pdf", "text/plain", "text/markdown", "audio/mpeg", "audio/wav", "audio/x-wav",
  "audio/mp4", "audio/aac", "audio/ogg", "audio/flac", "audio/webm",
];
