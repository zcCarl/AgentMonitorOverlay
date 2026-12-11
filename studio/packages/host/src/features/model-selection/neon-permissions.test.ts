import {afterEach,beforeEach,expect,it} from "vitest";
import {selectionFixture} from "./selection.test-support.js";
import {catalogFor} from "./catalog.js";
import {deliveryId} from "./records.js";

let f:Awaited<ReturnType<typeof selectionFixture>>;
beforeEach(async()=>{f=await selectionFixture();f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});});
afterEach(async()=>f.close());
it.each(["write","full"])("subsession defaults do not cap an authorized explicit %s launch or its continuation",async permission=>{
  f.store.updateSession(f.caller.id,{options:{...f.store.getSession(f.caller.id)!.options,permission:"full-auto"}});
  f.service.config.updateSettings({subsessionNotes:[{profileId:"p-test",model:null,note:"",permission:"read-only"}]});
  const catalog=await catalogFor(f.service,f.caller.id,{});
  const child=await f.service.sessions.startPeer(f.caller.id,{text:"first",permission,selection:{requestId:"explicit-permission",catalogId:catalog.id,tier:"B",profileId:"p-test",model:"fake-model",reason:"implement",newSessionReason:"new work"}});
  expect(child.options.permission).toBe(permission==="write"?"workspace-write":"full-auto");
  await expect(f.service.sessions.sendPeer(f.caller.id,{sessionId:child.id,text:"second"})).resolves.toMatchObject({session:{id:child.id}});
});
it.each(["full-auto","read-only"])("cross-runtime pending defaults never reuse old permissionFromPerson (caller=%s)",async permission=>{
  f.store.updateSession(f.caller.id,{options:{...f.store.getSession(f.caller.id)!.options,permission}});
  f.service.config.updateSettings({modelPrefs:{"p-test":{permission:"workspace-write"}}});
  const target=f.store.createSession({taskId:f.task.id,topicId:null,parentId:null,kind:"main",runtime:"claude",profileId:"old-claude",workspaceId:f.workspace.id,title:"old",status:"idle",writer:"workbench",runtimeRef:null,options:{permission:"bypassPermissions",governance:{callerId:f.caller.id,permissionFromPerson:"bypassPermissions",receipt:{requestId:"old-first",source:"person",profileId:"old-claude",model:"opus",reason:"user",action:"started",notes:[]}}},pendingHandoff:{profileId:"p-test",runtime:"codex",options:{},requestedAt:new Date().toISOString()}});
  const result=f.service.sessions.preflightContinuation(f.caller.id,target,deliveryId(f.caller.id,"old-first"));
  if(permission==="read-only")await expect(result).rejects.toThrow(/权限/);else await expect(result).resolves.toBeUndefined();
});
it("checks a model-specific exhausted window using the pending target's saved default model",async()=>{
  f.service.config.updateSettings({modelPrefs:{"p-test":{model:"fake-model"}}});
  f.service.runtime.cachedUsage=()=>({profileId:"p-test",label:"test",updatedAt:new Date().toISOString(),note:null,windows:[{label:"model window",model:"fake-model",usedPercent:100,resetsAt:new Date(Date.now()+3600000).toISOString()}]});
  const target={...f.store.getSession(f.caller.id)!,pendingHandoff:{profileId:"p-test",runtime:"codex" as const,options:{},requestedAt:new Date().toISOString()}};
  await expect(f.service.sessions.preflightContinuation(f.caller.id,target)).rejects.toThrow(/quota_blocked/);
});
