import { createHash } from "node:crypto";
import type { Store } from "../../store/store.js";
import type { SelectionReceipt, Task } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";

export interface DelegationRecord { callerId: string; requestId: string; hash: string; receipt: SelectionReceipt; state: "prepared" | "created" | "queued" | "delivered"; sessionId?: string; taskId?: string; effects?:string[] }
export const requestHash = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const deliveryId = (callerId: string, requestId: string): string => `i-delegation-${requestHash([callerId,requestId]).slice(0,32)}`;
export function readDelegation(store: Store, callerId: string, requestId: string): DelegationRecord | null {
  const row = store.db.prepare("SELECT body FROM delegation_requests WHERE caller_id=? AND request_id=?").get(callerId,requestId) as { body: string } | undefined;
  return row ? JSON.parse(row.body) as DelegationRecord : null;
}
export function saveDelegation(store: Store, row: DelegationRecord): void {
  const old = readDelegation(store,row.callerId,row.requestId);
  if (old && old.hash !== row.hash) throw new HostError("conflict", "requestId 已用于另一份派活内容，请使用新 requestId。");
  store.db.prepare("INSERT INTO delegation_requests(caller_id,request_id,body) VALUES(?,?,?) ON CONFLICT(caller_id,request_id) DO UPDATE SET body=excluded.body").run(row.callerId,row.requestId,JSON.stringify(row));
}
/** Reserve the task in the same transaction as its idempotency record, before any async model startup. */
export function delegationTask(store:Store,callerId:string,requestId:string,payload:unknown,receipt:SelectionReceipt|undefined,title:string,workspaceId:string):Task|null{
  return store.transaction(()=>{
    const id=`task/${requestId}`,old=readDelegation(store,callerId,id),hash=requestHash(payload);
    if(old){if(old.hash!==hash)throw new HostError("conflict","requestId 已用于另一份建任务内容。");const task=old.taskId?store.getTask(old.taskId):undefined;if(!task)throw new HostError("conflict","这次派活关联的任务已删除，不能自动重建。");return task;}
    if(!receipt)return null;
    const task=store.createTask({title,workspaceId});
    saveDelegation(store,{callerId,requestId:id,hash,receipt,state:"prepared",taskId:task.id});return task;
  });
}
export function selectionRequestId(input:Record<string,unknown>):string|null{
  const s=input.selection&&typeof input.selection==="object"?input.selection as Record<string,unknown>:{};
  const id=s.requestId??input.requestId;return typeof id==="string"?id:null;
}
export function delegationEffect(store:Store,callerId:string,requestId:string|null,effect:string,apply:(row:DelegationRecord|null)=>void):void{
  store.transaction(()=>{
    const row=requestId?readDelegation(store,callerId,requestId):null;
    if(row?.effects?.includes(effect))return;
    apply(row);
    if(row){row.effects=[...(row.effects??[]),effect];saveDelegation(store,row);}
  });
}
