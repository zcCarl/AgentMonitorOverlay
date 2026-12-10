import type { Id,PlannedTask,Task,TaskPlan,SelectionReceipt } from "@amo-studio/protocol";
import type { FeatureHost } from "../../core/feature.js";
import { HostError } from "../../core/shared.js";
import { deliveryId,requestHash } from "../model-selection/records.js";
import { launchQuota } from "../model-selection/preflight.js";
import { delegationStatus } from "../sessions/delegation-delivery.js";
type Host=FeatureHost<"tasks"|"sessions"|"canvases"|"channels">;
export async function executeApprovedPlan(host:Host,plan:TaskPlan,kept:PlannedTask[],run:boolean,topicId:Id|null):Promise<Array<{key:string;task:Task}>>{
  const fingerprint=requestHash([kept,run,topicId]);
  const latest=host.store.getTaskPlan(plan.id)!;
  if(latest.execution&&latest.execution.fingerprint!==fingerprint)throw new HostError("conflict","这份提案已开始执行，请保持原确认内容重试，不能覆盖已开始的任务。");
  // Validate every target before creating even the first task.
  const accepted=(t:PlannedTask)=>{
    const checkpoint=latest.execution?.items[t.key];
    if(!checkpoint?.sessionId)return false;
    if(!t.firstMessage)return true;
    const status=delegationStatus(host.store.getItem(deliveryId(plan.fromSessionId,`plan/${plan.id}/${t.key}`)));
    return status==="queued"||status==="delivered";
  };
  if(run)for(const t of kept)if(t.profileId&&!accepted(t))await launchQuota(host,t.profileId,t.options?.model??host.profiles.find(p=>p.id===t.profileId)?.model??"",false,host.channels);
  plan.execution=latest.execution??{fingerprint,groups:{},items:{}};
  const persist=()=>host.store.putTaskPlan({...host.store.getTaskPlan(plan.id)!,execution:plan.execution});
  persist();
  const projects=[...new Set(kept.map(t=>t.workspaceId))];
  if(topicId&&projects.length>1)for(const id of projects)if(!plan.execution.groups[id])host.store.transaction(()=>{
    plan.execution!.groups[id]=host.canvases.canvasCreateGroup(topicId,{title:host.store.getWorkspace(id)?.name??"项目",workspace:id}).groupId;persist();
  });
  const made:Array<{key:string;task:Task}>=[];
  for(const t of kept){
    const workspace=host.requireLiveWorkspace(t.workspaceId);
    let checkpoint=plan.execution.items[t.key];
    let task=checkpoint?host.store.getTask(checkpoint.taskId):undefined;
    if(checkpoint&&!task)throw new HostError("conflict","执行中的提案任务已删除，不能自动重建。");
    if(!task){
      host.store.transaction(()=>{
        task=host.store.createTask({title:t.title,workspaceId:t.workspaceId,topicId,column:run?"doing":"todo",description:t.description,...(!run&&t.firstMessage?{firstMessage:t.firstMessage}:{})});
        checkpoint={taskId:task.id};plan.execution!.items[t.key]=checkpoint;persist();
      });
      host.publish({type:"task.upserted",task:task!});
    }
    if(run&&t.profileId){
      const requestId=`plan/${plan.id}/${t.key}`;
      let session=checkpoint!.sessionId?host.store.getSession(checkpoint!.sessionId):host.store.listSessions({taskId:task!.id}).find(s=>s.options.governance?.callerId===plan.fromSessionId&&s.options.governance.receipt.requestId===requestId);
      if(!session){
        const receipt:SelectionReceipt={requestId,source:"person",profileId:t.profileId,model:t.options?.model??host.profiles.find(p=>p.id===t.profileId)?.model??"",effort:t.options?.effort,reason:"用户确认的拆任务提案",action:"started",notes:[]};
        session=await host.tasks.startSession({taskId:task!.id,topicId:null},workspace,{profileId:t.profileId,options:t.options},undefined,{callerId:plan.fromSessionId,receipt});
      }
      checkpoint!.sessionId=session.id;persist();
      if(t.firstMessage)await host.sessions.inbox.put(session.id,t.firstMessage,undefined,deliveryId(plan.fromSessionId,requestId));
    }
    if(topicId)host.canvases.canvasPlaceTask(task!.id,plan.execution.groups[t.workspaceId]??null);
    made.push({key:t.key,task:host.store.getTask(task!.id)!});
  }
  return made;
}
