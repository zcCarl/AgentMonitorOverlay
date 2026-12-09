import type { AutoArchived } from "@amo-studio/protocol";
import { X } from "lucide-react";
import { call, type HostLink } from "../host/client.js";
import { showToast } from "../lib/toast.js";
import { Button } from "../orca/components/ui/button.js";

export function AutoArchiveNotice({ link, info }: { link: HostLink; info: AutoArchived }) {
  const end = (undo: boolean) => {
    void call(link, "POST /api/retention/notice", {}, { undo }).catch((error: unknown) =>
      showToast({ text: error instanceof Error ? error.message : String(error), error: true }),
    );
  };
  return (
    <div role="status" className="fixed right-4 bottom-9 z-30 flex items-center gap-2 rounded-lg border border-border bg-popover py-1 pr-1 pl-3 text-sm text-popover-foreground shadow-md" data-testid="auto-archived-bar">
      <span>自动归档了 {info.taskIds.length} 个任务</span>
      <Button size="sm" variant="ghost" onClick={() => end(true)} data-testid="auto-archived-undo">撤销</Button>
      <Button size="icon-sm" variant="ghost" onClick={() => end(false)} aria-label="关掉自动归档提示"><X /></Button>
    </div>
  );
}
