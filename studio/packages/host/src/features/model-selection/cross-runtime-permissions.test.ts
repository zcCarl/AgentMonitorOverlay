import {afterEach,expect,it,vi} from "vitest";
import {multiRuntimeFixture,type LocalRuntime} from "./multi-runtime.test-support.js";
import {PERMISSIONS} from "../sessions/peer-permissions.js";

let f:Awaited<ReturnType<typeof multiRuntimeFixture>>;
afterEach(async()=>{vi.restoreAllMocks();if(f)await f.close();});
const pairs: [LocalRuntime,LocalRuntime][]=[["codex","claude"],["claude","codex"],["codex","antigravity"],["claude","antigravity"],["codex","dsh"],["claude","dsh"]];
const launches=pairs.flatMap(([from,to])=>(["write","full"] as const).map(level=>({from,to,level})));
it.each(launches)("$from -> $to $level delivers the first message, session_send, desk_message and implicit-permission reuse",async({from,to,level})=>{
  f=await multiRuntimeFixture(from,level);
  const child=await f.service.sessions.startPeer(f.caller.id,{text:"first",permission:level,selection:await f.selection(to,"first")});
  expect(child).toMatchObject({runtime:to,options:{permission:PERMISSIONS[to][level]}});
  const first=f.store.findItems(child.id,"user");expect(first).toHaveLength(1);
  expect(first[0]?.type==="user"?first[0].delivery:"missing").toBeUndefined();
  await f.service.sessions.sendPeer(f.caller.id,{sessionId:child.id,text:"second"});
  expect(await f.service.desk.message(f.caller.id,{sessionId:child.id,text:"third"})).toMatchObject({mode:"start"});
  const reused=await f.service.sessions.startPeer(f.caller.id,{text:"fourth",selection:await f.selection(to,"reuse",child.id)});
  expect(reused.id).toBe(child.id);
  expect(f.store.findItems(child.id,"user")).toHaveLength(4);
  expect(f.runtime.resend).toHaveBeenCalledTimes(4);
});
it.each(pairs.slice(0,2))("desk_session_start %s -> %s accepts explicit full",async(from,to)=>{
  f=await multiRuntimeFixture(from);
  const child=await f.service.desk.startSession(f.caller.id,{taskId:f.task.id,text:"desk first",permission:"full",selection:await f.selection(to,"desk-first")});
  expect(child.runtime).toBe(to);expect(f.runtime.resend).toHaveBeenCalledTimes(1);
});
it.each(pairs)("%s caller can continue a pending handoff to %s at its actual permission",async(from,to)=>{
  f=await multiRuntimeFixture(from);
  const child=await f.service.tasks.addSession(f.task.id,{profileId:from,options:{permission:PERMISSIONS[from].full}});
  f.store.setSessionStartedBy(child.id,f.caller.id);
  f.service.config.updateSettings({modelPrefs:{[to]:{permission:PERMISSIONS[to].full,model:`${to}-model`}}});
  await f.service.sessions.setPendingHandoff(child.id,{profileId:to});
  await f.service.sessions.sendPeer(f.caller.id,{sessionId:child.id,text:"switch and continue"});
  expect(f.store.getSession(child.id)).toMatchObject({runtime:to,pendingHandoff:null,options:{permission:PERMISSIONS[to].full}});
  expect(f.runtime.sendMessage).toHaveBeenCalledTimes(1);
});
it.each(pairs)("read-only %s cannot drive %s even with a full remote grant",async(from,to)=>{
  f=await multiRuntimeFixture(from,"read-only");
  const child=await f.service.tasks.addSession(f.task.id,{profileId:to,options:{permission:PERMISSIONS[to].full}});
  f.store.setSessionStartedBy(child.id,f.caller.id);
  vi.spyOn(f.service.remote.grants,"limitDelegation").mockReturnValue({profileId:to,note:null,permission:PERMISSIONS[to].full});
  await expect(f.service.sessions.sendPeer(f.caller.id,{sessionId:child.id,text:"forbidden"})).rejects.toThrow(/权限/);
  await expect(f.service.desk.message(f.caller.id,{sessionId:child.id,text:"forbidden"})).rejects.toThrow(/权限/);
  await expect(f.service.sessions.startPeer(f.caller.id,{text:"forbidden",selection:await f.selection(to,"reuse-denied",child.id)})).rejects.toThrow(/权限/);
  expect(f.runtime.sendMessage).not.toHaveBeenCalled();
});
it.each(pairs)("read-only %s cannot activate a person's full pending handoff to %s",async(from,to)=>{
  f=await multiRuntimeFixture(from,"read-only");
  const child=await f.service.tasks.addSession(f.task.id,{profileId:from,options:{permission:PERMISSIONS[from]["read-only"]}});
  f.store.setSessionStartedBy(child.id,f.caller.id);
  await f.service.sessions.setPendingHandoff(child.id,{profileId:to,options:{permission:PERMISSIONS[to].full}});
  await expect(f.service.sessions.sendPeer(f.caller.id,{sessionId:child.id,text:"forbidden"})).rejects.toThrow(/权限/);
  await expect(f.service.desk.message(f.caller.id,{sessionId:child.id,text:"forbidden"})).rejects.toThrow(/权限/);
  expect(f.runtime.prepareBinding).not.toHaveBeenCalled();expect(f.runtime.sendMessage).not.toHaveBeenCalled();
});
it.each(["codex","claude","antigravity","dsh"] as const)("existing %s CLI defaults do not become full when new-session preferences change",async to=>{
  f=await multiRuntimeFixture(to,"write");
  const child=await f.service.tasks.addSession(f.task.id,{profileId:to});
  f.store.setSessionStartedBy(child.id,f.caller.id);
  f.service.config.updateSettings({modelPrefs:{[to]:{permission:PERMISSIONS[to].full}}});
  await f.service.sessions.sendPeer(f.caller.id,{sessionId:child.id,text:"existing defaults"});
  expect(f.store.getSession(child.id)!.options.permission).toBeUndefined();
  expect(f.runtime.resend).toHaveBeenCalledTimes(1);
});
it.each(["codex","claude","antigravity","dsh"] as const)("%s caller's implicit CLI permission is not widened by new-session preferences",async from=>{
  f=await multiRuntimeFixture(from);
  f.store.updateSession(f.caller.id,{options:{governanceReady:true}});
  const child=await f.service.tasks.addSession(f.task.id,{profileId:from,options:{permission:PERMISSIONS[from].full}});
  f.store.setSessionStartedBy(child.id,f.caller.id);
  f.service.config.updateSettings({modelPrefs:{[from]:{permission:PERMISSIONS[from].full}}});
  await expect(f.service.sessions.sendPeer(f.caller.id,{sessionId:child.id,text:"forbidden"})).rejects.toThrow(/权限/);
  expect(f.runtime.sendMessage).not.toHaveBeenCalled();
});
it.each(pairs)("full %s caller still respects a narrower %s remote cap",async(from,to)=>{
  f=await multiRuntimeFixture(from);
  const child=await f.service.tasks.addSession(f.task.id,{profileId:to,options:{permission:PERMISSIONS[to].full}});
  f.store.setSessionStartedBy(child.id,f.caller.id);
  vi.spyOn(f.service.remote.grants,"limitDelegation").mockReturnValue({profileId:to,note:null,permission:PERMISSIONS[to]["read-only"]});
  await expect(f.service.sessions.sendPeer(f.caller.id,{sessionId:child.id,text:"forbidden"})).rejects.toThrow(/权限/);
  expect(f.runtime.sendMessage).not.toHaveBeenCalled();
});
