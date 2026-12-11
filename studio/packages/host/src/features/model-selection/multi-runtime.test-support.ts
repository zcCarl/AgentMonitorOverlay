import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { removeTempDir } from "@amo-studio/testkit";
import type { Attachment, ModelProfile, ProfileChoices, Session, SessionOptions } from "@amo-studio/protocol";
import type { SessionRuntimeApi, SendOptions } from "../../runtime/runtime.js";
import { HostService } from "../../service.js";
import { Store, newId } from "../../store/store.js";
import { PERMISSIONS, type PermissionLevel } from "../sessions/peer-permissions.js";
import { catalogFor } from "./catalog.js";

export type LocalRuntime = keyof typeof PERMISSIONS;
export async function multiRuntimeFixture(from: LocalRuntime, level: PermissionLevel = "full") {
  const root=mkdtempSync(join(tmpdir(),"amo-studio-test-multi-runtime-"));
  const oldDesk=process.env.AMO_STUDIO_DESK_DIR;
  process.env.AMO_STUDIO_DESK_DIR=join(root,"desk");
  const store=new Store(join(root,"studio.db"));
  const profiles:ModelProfile[]=(Object.keys(PERMISSIONS) as LocalRuntime[]).map(runtime=>({id:runtime,label:runtime,runtime,provider:runtime,model:null}));
  const defaults={codex:"ask",claude:"default",antigravity:"approval-required",dsh:"workspace-write"};
  const events=new EventEmitter();
  // Only the provider boundary is simulated; Host selection, ownership, inbox, handoff and storage are real.
  const sendMessage=vi.fn(async(id:string,text:string,_images:readonly Attachment[]=[],options:SendOptions={})=>{
    const old=options.userItemId?store.getItem(options.userItemId):null;
    if(old?.type==="user")store.replaceItem({...old,delivery:undefined});
    else store.appendItem({id:newId("i"),sessionId:id,type:"user",text,createdAt:new Date().toISOString()});
    return {mode:"start" as const};
  });
  const runtime={
    on:events.on.bind(events),sendMessage,
    choices:vi.fn(async(id:string):Promise<ProfileChoices>=>({profileId:id,source:"cli",models:[{id:`${id}-model`,label:id,isDefault:true,efforts:["high"],defaultEffort:"high"}],permissions:[...new Set([...Object.values(PERMISSIONS[id as LocalRuntime]),defaults[id as LocalRuntime]])].map(id=>({id,label:id,description:id})),defaultPermission:defaults[id as LocalRuntime]})),
    startSession:vi.fn(async(input:Parameters<SessionRuntimeApi["startSession"]>[0])=>store.createSession({taskId:input.taskId,topicId:input.topicId,parentId:null,kind:"main",runtime:profiles.find(p=>p.id===input.profileId)!.runtime,profileId:input.profileId,workspaceId:input.workspace.id,title:input.title??"child",status:"idle",writer:"workbench",runtimeRef:newId("ref"),options:input.options})),
    resend:vi.fn(async(id:string,itemId:string,images:readonly Attachment[]=[],options:SendOptions={})=>{const item=store.getItem(itemId)!;return sendMessage(id,item.type==="user"?item.text:"",images,{...options,userItemId:itemId});}),
    prepareBinding:vi.fn(async(input:Parameters<NonNullable<SessionRuntimeApi["prepareBinding"]>>[0])=>({runtimeRef:newId("ref"),resumed:false})),
    detachSession:vi.fn(async()=>{}),namespaceFingerprint:vi.fn(async()=>null),
    setOptions:vi.fn(async(id:string,options:SessionOptions)=>store.updateSession(id,{options})),
    rename:vi.fn(async(id:string,title:string)=>store.updateSession(id,{title})),
    fork:vi.fn(async(id:string)=>store.getSession(id)!),archive:vi.fn(async(id:string)=>store.archiveSubtree(id)),unarchive:vi.fn(async(id:string)=>store.unarchiveSubtree(id)),
    interrupt:vi.fn(async()=>{}),putAway:vi.fn(async()=>{}),takeBack:vi.fn(async()=>{}),respondApproval:vi.fn(async()=>{}),answerQuestion:vi.fn(async()=>{}),
    attachInfo:vi.fn(async()=>({url:"",token:"",threadId:""})),setWriter:vi.fn((id:string,writer:Session["writer"])=>store.updateSession(id,{writer})),
  } satisfies SessionRuntimeApi;
  const service=new HostService(store,runtime,profiles,{commonDir:join(root,"common")});
  service.config.updateSettings({experimentalFeatures:["desk","agent-governance"]});
  const desk=await service.desk.setup();
  const workspace=store.getWorkspace(desk.workspaceId!)!;
  const task=store.createTask({title:"dispatch",workspaceId:workspace.id});
  service.desk.markTask({taskId:task.id});
  const caller=await service.tasks.addSession(task.id,{profileId:from,options:{permission:PERMISSIONS[from][level]}});
  store.updateSession(caller.id,{options:{...caller.options,governanceReady:true}});
  const selection=async(target:LocalRuntime,requestId:string,reuseSessionId?:string)=>({requestId,catalogId:(await catalogFor(service,caller.id,{})).id,tier:"B" as const,profileId:target,model:`${target}-model`,reason:"test cross-runtime delegation",...(reuseSessionId?{reuseSessionId}:{newSessionReason:"separate work"})});
  return {root,store,runtime,service,task,workspace,caller,selection,close:async()=>{service.desk.close();store.close();if(oldDesk===undefined)delete process.env.AMO_STUDIO_DESK_DIR;else process.env.AMO_STUDIO_DESK_DIR=oldDesk;removeTempDir(root);}};
}
