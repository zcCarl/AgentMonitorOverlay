import type {SelectionReceipt as Receipt} from "@amo-studio/protocol";
export function SelectionReceipt({receipt}:{receipt:Receipt}){
  return <details className="my-2 rounded-lg border border-[var(--border)] bg-[var(--panel)] px-3 py-2 text-xs" data-testid="selection-receipt"><summary className="cursor-pointer">{receipt.source==="person"?"按你的选择":"AI 自主选型"} · {receipt.tier?`${receipt.tier} 档 · `:""}{receipt.model} · {receipt.effort??"型号默认"} · {{started:"新会话",reused:"复用会话",queued:"排队续发"}[receipt.action]}</summary><p className="mt-2 whitespace-pre-wrap break-words">{receipt.reason}</p>{receipt.notes.map((n,i)=><p key={i} className="mt-1 text-[var(--text-dim)]">{n}</p>)}</details>;
}
