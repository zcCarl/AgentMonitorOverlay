export interface SshTerminalTarget {
  host: string;
  user?: string;
  port?: number;
}

export interface TerminalStartRequest {
  id: string;
  cwd: string;
  cols: number;
  rows: number;
  ssh?: SshTerminalTarget;
}

export type TerminalEvent =
  | { id: string; type: "data"; data: string; sequence: number }
  | { id: string; type: "connected" }
  | { id: string; type: "exit"; exitCode: number }
  | { id: string; type: "error"; error: string };

export interface TerminalBridge {
  start(request: TerminalStartRequest): Promise<{ cwd: string }>;
  write(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  ack(id: string, sequence: number): Promise<void>;
  close(id: string): Promise<void>;
  onEvent(listener: (event: TerminalEvent) => void): () => void;
}

export function workbenchTerminal(): TerminalBridge | undefined {
  const bridge = window.amo as typeof window.amo & { workbenchTerminal?: TerminalBridge };
  return bridge?.workbenchTerminal;
}
