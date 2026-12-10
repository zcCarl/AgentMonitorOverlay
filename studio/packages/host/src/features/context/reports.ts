import { z } from "zod";
import type { Store } from "../../store/store.js";
import { HostError } from "../../core/shared.js";
import { startedPeer } from "../../core/owner.js";
import { memberOfLead } from "../../core/squads.js";
export const digestSchema = z.object({ outcome: z.string().max(800), files: z.array(z.string().max(300)).max(20), verification: z.array(z.string().max(300)).max(10), pending: z.array(z.string().max(300)).max(10), references: z.array(z.string().max(300)).max(20) });
export type HandoffDigest = z.infer<typeof digestSchema>;
export function digestText(d: HandoffDigest): string {
  return [`结果：${d.outcome}`,`遗留：${d.pending.join("；") || "无"}`,`验证：${d.verification.join("；")}`,`文件：${d.files.join("、")}`,`证据：${d.references.join("、")}`].join("\n");
}
export function reportPreview(summary: string, digest: HandoffDigest | undefined, ref: string): { text: string; truncated: boolean } {
  const full = digest ? `${digestText(digest)}\n${summary}` : summary;
  if (full.length <= 6000) return { text: full, truncated: false };
  const suffix = `\n（后文省略；全文用 report_read，ref: ${ref} 分页读取。）`;
  return { text: full.slice(0,6000-suffix.length)+suffix, truncated:true };
}
export function readReport(store: Store, callerId: string, ref: string, offset: number, limit: number): { text: string; nextOffset: number | null } {
  if (!Number.isInteger(offset) || offset<0 || !Number.isInteger(limit) || limit<1 || limit>6000) throw new HostError("bad_request","offset/limit 无效，单页最多 6000 字符。");
  const caller=store.getSession(callerId);
  let sessionId:string | undefined, text="";
  if (ref.startsWith("note:")) {
    const row=store.db.prepare("SELECT session_id,body FROM task_notes WHERE id=?").get(ref.slice(5)) as {session_id:string;body:string}|undefined;
    if(row){sessionId=row.session_id;text=String(JSON.parse(row.body).text ?? "");}
  } else if(ref.startsWith("item:")) {
    const item=store.getItem(ref.slice(5));
    if(item?.type==="agent"){sessionId=item.sessionId;text=item.markdown;}
  }
  const source=sessionId ? store.getSession(sessionId) : undefined;
  if(!caller || !source || !(caller.id===source.id || startedPeer(caller,source) || source.reportTo===caller.id || memberOfLead(store,source.id,caller.id))) throw new HostError("not_found","报告不存在或无权读取。");
  return {text:text.slice(offset,offset+limit),nextOffset:offset+limit<text.length?offset+limit:null};
}
