import {useState} from "react";
import type {UsageRecoveryPreview} from "@amo-studio/protocol";
import {call,type HostLink} from "../host/client.js";
const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;};
export function UsageRecovery({link,enabled}:{link:HostLink;enabled:boolean}){
  const [from,setFrom]=useState(today),[to,setTo]=useState(today),[preview,setPreview]=useState<UsageRecoveryPreview|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState<string|null>(null),[error,setError]=useState(false);
  async function run(apply:boolean){setBusy(true);setMessage(null);try{if(apply&&preview){const r=await call(link,"POST /api/stats/claude-recovery/apply",{},{previewId:preview.previewId});setMessage(`已修复 ${r.changed} 轮，${r.unchanged} 轮无需重复修复。`);setPreview(null);}else{const end=new Date(`${to}T00:00:00`);end.setDate(end.getDate()+1);setPreview(await call(link,"POST /api/stats/claude-recovery/preview",{},{from:new Date(`${from}T00:00:00`).toISOString(),to:end.toISOString()}));}setError(false);}catch(e){setError(true);setMessage(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
  return <section className="border-t border-[var(--border)] pt-3 flex flex-col gap-2" aria-label="Claude 历史用量修复">
    <b className="text-sm">Claude 历史用量修复</b><p className="text-xs text-[var(--text-dim)]">只检查 AMO 已知会话的原始日志，先预览差额。找不到或无法确认归属的记录保留为未匹配。</p>
    <div className="flex gap-2 flex-wrap"><label className="text-sm">开始日期 <input className="field" aria-label="补账开始日期" type="date" value={from} onChange={e=>{setFrom(e.target.value);setPreview(null);}}/></label><label className="text-sm">结束日期 <input className="field" aria-label="补账结束日期" type="date" value={to} onChange={e=>{setTo(e.target.value);setPreview(null);}}/></label></div>
    <button className="btn-ghost self-start" disabled={!enabled||busy} onClick={()=>void run(false)}>{busy?"正在处理…":"预览历史用量修复"}</button>
    {preview&&<div className="text-sm flex flex-col gap-2" data-testid="usage-recovery-preview"><p>可匹配 {preview.matched} 轮，未匹配 {preview.unmatched} 轮。</p><p>输入（含缓存）：{(preview.before.input+preview.before.cacheWrite+preview.before.cacheRead).toLocaleString()} → {(preview.after.input+preview.after.cacheWrite+preview.after.cacheRead).toLocaleString()}；输出：{preview.before.output.toLocaleString()} → {preview.after.output.toLocaleString()}</p>{preview.notes.map((x,i)=><p key={i} className="text-xs text-[var(--text-faint)]">{x}</p>)}<button className="btn-primary self-start" disabled={!enabled||busy||!preview.matched} onClick={()=>void run(true)}>应用这次修复</button></div>}
    {message&&<p role={error?"alert":"status"} className={error?"form-error":"text-sm"}>{message}</p>}
  </section>;
}
