import type { EmbeddedTerminalEvent } from "@amo-studio/protocol";

export type TerminalEvent = (EmbeddedTerminalEvent | { type: "connected" }) & { id: string };

export interface PtyStartRequest {
  id: string;
  cwd: string;
  cols: number;
  rows: number;
  program?: { file: string; args: string[]; env: Record<string, string>; observeSsh?: boolean };
}

export type PtyCommand =
  | { type: "start"; request: PtyStartRequest }
  | { type: "write"; data: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "ack"; sequence: number }
  | { type: "close" };

export type PtyMessage = TerminalEvent | { type: "ready"; pid: number } | { type: "start-error"; error: string };
