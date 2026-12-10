import { Modal } from "../lib/Modal.js";
import { Button } from "../orca/components/ui/button.js";

export function SquadArchiveDialog({ name, own, busy, onClose, onConfirm, error, testId = "squad-end-go" }: { name: string; own: number; busy: boolean; onClose(): void; onConfirm(): void; testId?: string; error?: string }) {
  return <Modal portal label={`归档小队「${name}」`} busy={busy} onClose={onClose} className="w-[min(420px,calc(100vw-32px))] gap-4">
    <h2 className="m-0 text-base font-semibold">归档小队「{name}」</h2>
    <p className="m-0 text-sm leading-relaxed text-muted-foreground">{own ? `小队自己的 ${own} 个会话会一起归档，恢复时一起回来。` : "这个小队没有自己的会话。"}属于其它任务的会话留在原任务，不会归档。</p>
    {error && <p role="alert" className="m-0 text-sm text-destructive wrap-anywhere">{error}</p>}
    <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button><Button variant="destructive" disabled={busy} onClick={onConfirm} data-testid={testId}>{busy ? "正在归档…" : "归档小队"}</Button></div>
  </Modal>;
}
