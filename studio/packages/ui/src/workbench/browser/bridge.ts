interface BrowserBounds { x: number; y: number; width: number; height: number }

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

export interface WorkbenchBrowserBridge {
  request(input: BrowserRequest): Promise<BrowserReply>;
  onState(listener: (state: BrowserState) => void): () => void;
}

export function browserBridge(): WorkbenchBrowserBridge | undefined {
  return (window.amo as { workbenchBrowser?: WorkbenchBrowserBridge } | undefined)?.workbenchBrowser;
}

export function closeWorkbenchBrowser(id: string): void {
  void browserBridge()?.request({ id, action: "close" }).catch(() => undefined);
}
