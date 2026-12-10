import { useRef, type ReactNode } from "react";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../orca/components/ui/sheet.js";
import { Button } from "../orca/components/ui/button.js";

/** The conversation remains mounted at its original size; a narrow inspector owns a temporary focus layer. */
export interface InspectorBounds { width: number; height: number; top: number; right: number; bottom: number }

export function SessionInspector({ bounds, open, onClose, children }: { bounds: InspectorBounds | null; open: boolean; onClose(): void; children: ReactNode }) {
  const returnFocus = useRef<HTMLElement | null>(null);
  if (!bounds) return null;
  if (bounds.width > 600) return open ? children : null;
  return <Sheet open={open} onOpenChange={value => { if (!value) onClose(); }}>
    <SheetContent side="right" className="w-[min(360px,calc(100vw-32px))] max-w-none" showCloseButton={false}
      style={{ top: bounds.top, bottom: bounds.bottom, right: bounds.right, height: "auto", width: Math.min(360, bounds.width) }}
      overlayStyle={{ top: bounds.top, bottom: bounds.bottom, right: bounds.right, left: window.innerWidth - bounds.right - bounds.width }}
      onOpenAutoFocus={() => { returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
      onCloseAutoFocus={event => { event.preventDefault(); const target = returnFocus.current; if (target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true }); }}>
      <SheetHeader className="shrink-0 border-b border-border">
        <div className="flex items-center justify-between gap-2"><SheetTitle>会话批注</SheetTitle><SheetClose asChild><Button variant="ghost" size="xs" aria-label="关闭批注检查器">关闭</Button></SheetClose></div>
        <SheetDescription>关闭后回到对话，已写的消息草稿会保留。</SheetDescription>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 [&>.anno-panel]:w-full [&>.anno-panel]:max-w-none [&>.anno-panel]:flex-1 [&>.anno-panel]:border-0">{children}</div>
    </SheetContent>
  </Sheet>;
}
