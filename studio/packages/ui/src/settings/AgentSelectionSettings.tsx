import { useEffect,useState } from "react";
import { DEFAULT_AGENT_SELECTION,type AgentSelectionPolicy,type StudioSettings } from "@amo-studio/protocol";
import { call,type HostLink } from "../host/client.js";
import { UsageRecovery } from "./UsageRecovery.js";

export function AgentSelectionSettings({link,settings,enabled}:{link:HostLink;settings:StudioSettings|null;enabled:boolean}){
  const saved=settings?.agentSelection??DEFAULT_AGENT_SELECTION;
  const [value,setValue]=useState<AgentSelectionPolicy>(saved);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState<string|null>(null),[error,setError]=useState(false);
  useEffect(()=>setValue(saved),[saved.mode,saved.warningPercent,saved.criticalPercent,saved.compactTokens]);
  async function save(){setBusy(true);setMessage(null);try{await call(link,"PUT /api/settings",{},{agentSelection:value});setMessage("选型设置已保存。");setError(false);}catch(e){setMessage(e instanceof Error?e.message:String(e));setError(true);}finally{setBusy(false);}}
  return <div className="flex flex-col gap-4 py-3" data-testid="agent-selection-settings">
    <p className="text-sm text-[var(--text-dim)]">AI 根据实际任务选择档位和具体型号；你指定的型号优先。关闭实验不会打断当前任务或删除用量记录。工具加载在安全重连后更新。</p>
    <fieldset disabled={!enabled||busy} className="grid grid-cols-2 gap-3 border-0 p-0 min-w-0">
      <label className="flex flex-col gap-1 text-sm">选型方式<select className="field" aria-label="选型方式" value={value.mode} onChange={e=>setValue({...value,mode:e.target.value as AgentSelectionPolicy["mode"]})}><option value="agent">AI 自己选择</option><option value="legacy">沿用现有默认</option></select></label>
      <label className="flex flex-col gap-1 text-sm">默认思考强度<input className="field" aria-label="默认思考强度" value="high" readOnly/><span className="text-xs text-[var(--text-faint)]">型号不支持时会说明实际设置。</span></label>
      <label className="flex flex-col gap-1 text-sm">额度提醒阈值<input className="field" aria-label="额度提醒阈值" type="number" min={0} max={98} value={value.warningPercent} onChange={e=>setValue({...value,warningPercent:Number(e.target.value)})}/></label>
      <label className="flex flex-col gap-1 text-sm">额度强提醒阈值<input className="field" aria-label="额度强提醒阈值" type="number" min={1} max={99} value={value.criticalPercent} onChange={e=>setValue({...value,criticalPercent:Number(e.target.value)})}/></label>
      <label className="flex flex-col gap-1 text-sm col-span-2">阶段压缩点（tokens）<input className="field" aria-label="阶段压缩点" type="number" min={20000} max={1000000} step={10000} value={value.compactTokens} onChange={e=>setValue({...value,compactTokens:Number(e.target.value)})}/><span className="text-xs text-[var(--text-faint)]">阶段交接后、会话空闲且模型支持时执行；你在模型设置中明确选过的压缩点优先。</span></label>
      <button type="button" className="btn-primary justify-self-start" onClick={()=>void save()}>保存选型设置</button>
    </fieldset>
    {message&&<p className={error?"form-error":"text-sm text-[var(--text-dim)]"} role={error?"alert":"status"}>{message}</p>}
    <UsageRecovery link={link} enabled={enabled}/>
  </div>;
}
